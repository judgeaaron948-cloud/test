'use strict';

/**
 * Shared plumbing for the Postgres-backed models.
 *
 * Each model declares its columns once. This maps rows to the camelCase
 * objects the rest of the bot works with, builds parameterised SQL, and keeps
 * a snapshot of every loaded object so `save()` writes only the fields that
 * changed. That matters for betslips: a Tail click and a grade can land at the
 * same moment, and a full-row write from the grade would undo the tail.
 *
 * Values always travel as query parameters. Column names come from the model
 * definitions, never from user input.
 */

const db = require('../lib/db');

const SNAPSHOT = Symbol('snapshot');

/** camelCase field → snake_case column. */
const toColumn = (field) => field.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);

/** Comparable form of a value, so dates and lists compare by content. */
const fingerprint = (value) => JSON.stringify(value ?? null);

/**
 * @param {object}   definition
 * @param {string}   definition.name     table name
 * @param {string[]} definition.key      fields that identify one row
 * @param {object}   definition.columns  field → { type, readOnly, parse }
 *   - type `json` is a jsonb list, `array` a text[] list; omit for plain values
 *   - readOnly fields are set on insert or by the database, never by save()
 *   - parse converts the stored value on the way out
 */
function defineTable({ name, key, columns }) {
  const specs = Object.entries(columns).map(([field, spec]) => ({ field, column: toColumn(field), ...spec }));
  const byField = new Map(specs.map((spec) => [spec.field, spec]));

  function specFor(field) {
    const spec = byField.get(field);
    if (!spec) throw new Error(`${name} has no field "${field}"`);
    return spec;
  }

  // pg sends a JS array as a Postgres array literal, which jsonb rejects, so
  // JSON lists are serialised here.
  function encode(spec, value) {
    if (spec.type === 'json') return JSON.stringify(value ?? []);
    if (spec.type === 'array') return value ?? [];
    return value;
  }

  // Explicit casts keep `||` unambiguous when appending to a list.
  const cast = (spec) => ({ json: '::jsonb', array: '::text[]' }[spec.type] ?? '');

  /** Add a value to the parameter list and return its placeholder. */
  function bind(values, value, spec = null) {
    values.push(spec ? encode(spec, value) : value);
    return `$${values.length}${spec ? cast(spec) : ''}`;
  }

  function remember(doc) {
    const state = {};
    for (const spec of specs) state[spec.field] = fingerprint(doc[spec.field]);
    Object.defineProperty(doc, SNAPSHOT, { value: state, configurable: true, enumerable: false, writable: true });
    return doc;
  }

  function fromRow(row) {
    if (!row) return null;
    const doc = {};
    for (const spec of specs) {
      const value = row[spec.column];
      doc[spec.field] = spec.parse ? spec.parse(value) : value;
    }
    return remember(doc);
  }

  /** Copy a row returned by an UPDATE onto the object the caller already holds. */
  function refresh(doc, row) {
    Object.assign(doc, fromRow(row));
    return remember(doc);
  }

  /**
   * WHERE clause for a filter object. Fields compare for equality (null
   * matches NULL, undefined is ignored); `custom` handles anything richer.
   */
  function where(filter, values, custom = {}) {
    const clauses = [];
    for (const [field, value] of Object.entries(filter ?? {})) {
      if (value === undefined) continue;
      if (custom[field]) {
        clauses.push(custom[field](value, (item) => bind(values, item)));
        continue;
      }
      const spec = specFor(field);
      clauses.push(value === null ? `${spec.column} IS NULL` : `${spec.column} = ${bind(values, value)}`);
    }
    return clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  }

  /** INSERT … RETURNING *. Omitted fields take their column default. */
  function insert(data) {
    const values = [];
    const used = Object.keys(data).filter((field) => data[field] !== undefined).map((field) => specFor(field));
    if (!used.length) return { text: `INSERT INTO ${name} DEFAULT VALUES RETURNING *`, values };

    const placeholders = used.map((spec) => bind(values, data[spec.field], spec));
    return {
      text: `INSERT INTO ${name} (${used.map((spec) => spec.column).join(', ')}) `
        + `VALUES (${placeholders.join(', ')}) RETURNING *`,
      values,
    };
  }

  /** `column = $n` assignments for an explicit patch object. */
  function assignments(patch, values) {
    return Object.keys(patch)
      .filter((field) => patch[field] !== undefined)
      .map((field) => {
        const spec = specFor(field);
        if (spec.readOnly) throw new Error(`${name}.${field} cannot be changed`);
        return `${spec.column} = ${bind(values, patch[field], spec)}`;
      });
  }

  /**
   * UPDATE for whatever changed on a loaded object, or null when nothing did.
   * A list that only grew is appended to rather than replaced, so two people
   * adding history entries at the same moment both keep theirs.
   */
  function update(doc) {
    const state = doc?.[SNAPSHOT];
    if (!state) throw new Error(`${name}: save() needs an object that was loaded from the database`);

    const values = [];
    const sets = [];

    for (const spec of specs) {
      if (spec.readOnly) continue;
      const current = doc[spec.field];
      if (fingerprint(current) === state[spec.field]) continue;

      if (spec.type && Array.isArray(current)) {
        const before = JSON.parse(state[spec.field]) ?? [];
        const onlyGrew = current.length > before.length
          && fingerprint(current.slice(0, before.length)) === state[spec.field];

        if (onlyGrew) {
          sets.push(`${spec.column} = ${spec.column} || ${bind(values, current.slice(before.length), spec)}`);
          continue;
        }
      }

      sets.push(`${spec.column} = ${bind(values, current, spec)}`);
    }

    if (!sets.length) return null;
    sets.push('updated_at = now()');

    // Match the row by the key it was loaded with.
    const match = key.map((field) => `${specFor(field).column} = ${bind(values, JSON.parse(state[field]))}`);

    return {
      text: `UPDATE ${name} SET ${sets.join(', ')} WHERE ${match.join(' AND ')} RETURNING *`,
      values,
    };
  }

  async function create(data) {
    const { rows } = await db.query(insert(data));
    return fromRow(rows[0]);
  }

  async function save(doc) {
    const statement = update(doc);
    if (!statement) return doc;

    const { rows } = await db.query(statement);
    if (!rows.length) throw new Error(`Cannot save: that ${name} row no longer exists`);
    return refresh(doc, rows[0]);
  }

  return { name, specs, specFor, bind, fromRow, refresh, where, insert, assignments, update, create, save };
}

module.exports = { defineTable, toColumn, SNAPSHOT };
