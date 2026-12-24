'use strict';

/**
 * Looks up the bot's own emoji (src/config/emoji.js) by name or by the
 * Unicode emoji the code is written with.
 *
 * IDs come from src/config/emoji-ids.json, written by `npm run emoji`. Until
 * that has run, every lookup falls back to the Unicode emoji, so a fresh
 * install still works.
 */

const SET = require('../config/emoji');

const VS16 = /\uFE0F/g;
const bare = (value) => String(value).replace(VS16, '');
const escapeRe = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Code spans and blocks: Discord shows custom emoji there as raw text. */
const CODE = /(```[\s\S]*?```|`[^`\n]*`)/;

/** Any emoji: a custom one, or a Unicode one with its modifiers. © ® ™ are text. */
const ANY_EMOJI = /(?:<a?:\w{2,32}:\d{15,25}>|(?![\u00A9\u00AE\u2122])\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*\uFE0F?|[\u{1F1E6}-\u{1F1FF}]{2})\s?/gu;

const byName = new Map(SET.ALL.map((entry) => [entry.name, entry]));
const tileFor = new Map();
const buttonFor = new Map();
for (const entry of [...SET.TILES, ...SET.GLYPHS]) for (const char of entry.unicode) tileFor.set(bare(char), entry);
for (const entry of SET.BUTTONS) for (const char of entry.unicode) buttonFor.set(bare(char), entry);

const PATTERN = new RegExp(
  `(?:${[...tileFor.keys()].sort((a, b) => b.length - a.length).map(escapeRe).join('|')})\\uFE0F?`,
  'gu',
);

function loadIds() {
  try {
    return require('../config/emoji-ids.json');
  } catch {
    return {};
  }
}

/** Build a lookup over a set of uploaded IDs ({ name: id }). */
function create(ids = {}) {
  /** `<:name:id>` for an uploaded emoji, or null. */
  const custom = (name) => (ids[name] ? `<:${name}:${ids[name]}>` : null);

  /** A named emoji for message text, falling back to its Unicode spelling. */
  function inline(name) {
    const entry = byName.get(name);
    if (!entry) throw new Error(`Unknown emoji "${name}"`);
    return custom(name) ?? entry.fallback ?? entry.unicode[0] ?? '';
  }

  /** Swap Unicode emoji in message text for the bot's own, leaving code alone. */
  function text(value) {
    if (typeof value !== 'string' || !value) return value;
    return value
      .split(CODE)
      .map((part, index) => (index % 2 ? part : part.replace(PATTERN, (match) => custom(tileFor.get(bare(match)).name) ?? match)))
      .join('');
  }

  /** Remove emoji from text Discord shows as plain text: footers, authors, labels, placeholders. */
  function strip(value) {
    if (typeof value !== 'string' || !value) return value;
    const out = value.replace(ANY_EMOJI, '').trim();
    return out || value;
  }

  /**
   * Emoji for a component. Accepts a Unicode emoji (swapped through `map`) or
   * the name of one of the bot's emoji, e.g. 'b_trophy', which falls back to
   * its Unicode spelling until the set is uploaded.
   */
  const component = (map) => (value) => {
    if (!value) return value;
    if (typeof value === 'string' && byName.has(value)) {
      const entry = byName.get(value);
      return ids[value] ? { id: ids[value], name: value } : (entry.fallback ?? entry.unicode[0] ?? undefined);
    }
    const raw = typeof value === 'string' ? value : (!value.id && value.name) || null;
    const entry = raw ? map.get(bare(raw)) : null;
    return entry && ids[entry.name] ? { id: ids[entry.name], name: entry.name } : value;
  };

  return {
    ids,
    custom,
    inline,
    text,
    strip,
    /** Emoji for a button: the white icon. */
    forButton: component(buttonFor),
    /** Emoji for a select menu option: the tile. */
    forOption: component(tileFor),
    /** Every named emoji in its inline form, e.g. E.props. */
    E: Object.freeze(Object.fromEntries([...byName.keys()].map((name) => [name, inline(name)]))),
  };
}

module.exports = { ...create(loadIds()), create, tileFor, buttonFor, byName };
