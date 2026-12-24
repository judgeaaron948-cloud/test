'use strict';

/**
 * Structured custom IDs: `namespace:action:arg1:arg2`.
 *
 * The previous version used bare IDs like `win`, which meant the grade handler
 * fired for any button with that ID on any message. Encoding the namespace and
 * the target document ID removes that ambiguity entirely.
 *
 * Discord caps custom IDs at 100 characters.
 */

const SEPARATOR = ':';
const MAX_LENGTH = 100;

function build(namespace, action, ...args) {
  const id = [namespace, action, ...args.map((arg) => String(arg ?? ''))].join(SEPARATOR);
  if (id.length > MAX_LENGTH) {
    throw new Error(`Custom ID exceeds ${MAX_LENGTH} characters: ${id}`);
  }
  return id;
}

function parse(customId) {
  const [namespace, action, ...args] = String(customId ?? '').split(SEPARATOR);
  return { namespace, action, args };
}

module.exports = { build, parse, SEPARATOR, MAX_LENGTH };
