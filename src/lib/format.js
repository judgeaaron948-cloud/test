'use strict';

/**
 * Presentation helpers: numbers, bars, sparklines, and monospace tables.
 * These produce the visual texture of every embed in the bot.
 */

const { EMOJI } = require('../config/constants');

// ── Numbers ─────────────────────────────────────────────────────────────────

/** Always show a sign: 2.5 → "+2.5", -1 → "-1", 0 → "0". */
function signed(value, decimals = 2) {
  const num = Number(value) || 0;
  const fixed = num.toFixed(decimals);
  if (Number(fixed) === 0) return (0).toFixed(decimals);
  return num > 0 ? `+${fixed}` : fixed;
}

/** Unit result with a trailing U, e.g. "+2.50U". */
function units(value, decimals = 2) {
  return `${signed(value, decimals)}U`;
}

/** Percentage with a fixed precision, e.g. "54.3%". */
function percent(value, decimals = 1) {
  const num = Number(value);
  if (!Number.isFinite(num)) return '—';
  return `${num.toFixed(decimals)}%`;
}

/** Percentage that carries a sign, used for ROI. */
function signedPercent(value, decimals = 1) {
  const num = Number(value);
  if (!Number.isFinite(num)) return '—';
  return `${signed(num, decimals)}%`;
}

/** 1500 → "1.5K", 2_400_000 → "2.4M". */
function compact(value) {
  const num = Number(value) || 0;
  const abs = Math.abs(num);
  if (abs >= 1_000_000) return `${(num / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${(num / 1_000).toFixed(1)}K`;
  return String(num);
}

/** Money with thousands separators, e.g. 1234.5 → "$1,234.50". */
function currency(value, symbol = '$') {
  const num = Number(value) || 0;
  const sign = num < 0 ? '-' : '';
  return `${sign}${symbol}${Math.abs(num).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

// ── Text ────────────────────────────────────────────────────────────────────

/** Shorten to `max` characters with a single-character ellipsis. */
function truncate(text, max) {
  const value = String(text ?? '');
  if (value.length <= max) return value;
  return `${value.slice(0, Math.max(0, max - 1))}…`;
}

/** Strip markdown control characters so user text cannot break an embed. */
function clean(text) {
  return String(text ?? '').replace(/([*_~`|\\>])/g, '\\$1');
}

/** Render text as a Discord blockquote, preserving line breaks. */
function quote(text) {
  return String(text ?? '')
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n');
}

/** A thin horizontal rule that reads well inside an embed. */
const divider = (length = 30) => '─'.repeat(length);

/** Pick the right singular/plural form. */
const plural = (count, one, many = `${one}s`) => (Math.abs(count) === 1 ? one : many);

// ── Discord primitives ──────────────────────────────────────────────────────

/** `<t:1700000000:R>` — Discord renders this in the viewer's own timezone. */
function timestamp(date, style = 'f') {
  const ms = date instanceof Date ? date.getTime() : new Date(date).getTime();
  if (!Number.isFinite(ms)) return '—';
  return `<t:${Math.floor(ms / 1000)}:${style}>`;
}

const relative = (date) => timestamp(date, 'R');
const shortDate = (date) => timestamp(date, 'D');

/** Wrap in a fenced code block for monospace alignment. */
const codeBlock = (content, language = '') => `\`\`\`${language}\n${content}\n\`\`\``;

const inlineCode = (content) => `\`${content}\``;

// ── Charts drawn with characters ────────────────────────────────────────────

/**
 * Horizontal progress bar.
 * bar(0.62) → "████████████▒▒▒▒▒▒▒▒"
 */
function bar(ratio, length = 20, { filled = '█', empty = '▒' } = {}) {
  const clamped = Math.max(0, Math.min(1, Number(ratio) || 0));
  const count = Math.round(clamped * length);
  return filled.repeat(count) + empty.repeat(Math.max(0, length - count));
}

/**
 * Win/loss split bar showing both sides of a record.
 * splitBar(7, 3) → "██████████████░░░░░░"
 */
function splitBar(wins, losses, length = 20) {
  const total = wins + losses;
  if (total === 0) return '░'.repeat(length);
  const winCells = Math.round((wins / total) * length);
  return '█'.repeat(winCells) + '░'.repeat(Math.max(0, length - winCells));
}

const SPARK_CHARS = ['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█'];

/**
 * Compress a numeric series into one line of block characters.
 * sparkline([1,3,2,5,4]) → "▁▅▃█▆"
 */
function sparkline(values = []) {
  const nums = values.map(Number).filter(Number.isFinite);
  if (nums.length === 0) return '';
  const min = Math.min(...nums);
  const max = Math.max(...nums);
  const span = max - min;
  if (span === 0) return SPARK_CHARS[3].repeat(nums.length);
  return nums
    .map((value) => {
      const index = Math.round(((value - min) / span) * (SPARK_CHARS.length - 1));
      return SPARK_CHARS[index];
    })
    .join('');
}

/**
 * Multi-row bar chart for cumulative profit, drawn with a zero baseline.
 * Returns the rows already joined, ready for a code block.
 */
function profitChart(series = [], { height = 7, width = 24 } = {}) {
  const points = series.map(Number).filter(Number.isFinite);
  if (points.length < 2) return null;

  // Downsample to `width` buckets so long histories still fit.
  const sampled = [];
  const step = points.length / width;
  for (let i = 0; i < width; i += 1) {
    const index = Math.min(points.length - 1, Math.floor(i * step));
    sampled.push(points[index]);
  }
  sampled[sampled.length - 1] = points[points.length - 1];

  const max = Math.max(...sampled, 0);
  const min = Math.min(...sampled, 0);
  const span = max - min || 1;

  const rows = [];
  for (let row = 0; row < height; row += 1) {
    // Value represented by the top of this row.
    const upper = max - (span / height) * row;
    const lower = max - (span / height) * (row + 1);
    let line = '';
    for (const value of sampled) {
      if (value >= upper) line += '█';
      else if (value > lower) line += '▄';
      else if (lower <= 0 && upper >= 0) line += '·'; // zero baseline
      else line += ' ';
    }
    rows.push(line);
  }

  return rows.join('\n');
}

// ── Monospace tables ────────────────────────────────────────────────────────

/**
 * Build an aligned table. Columns describe their own width and alignment:
 *   table({
 *     columns: [{ key: 'name', header: 'Capper', width: 14 },
 *               { key: 'profit', header: 'Profit', width: 8, align: 'right' }],
 *     rows: [...]
 *   })
 */
function table({ columns, rows, separator = ' │ ', rule = true }) {
  const pad = (value, width, align) => {
    const text = truncate(String(value ?? ''), width);
    return align === 'right' ? text.padStart(width) : text.padEnd(width);
  };

  const header = columns.map((c) => pad(c.header, c.width, c.align)).join(separator);
  const lines = [header];

  if (rule) {
    lines.push(columns.map((c) => '─'.repeat(c.width)).join(separator.replace(/│/g, '┼')));
  }

  for (const row of rows) {
    lines.push(columns.map((c) => pad(row[c.key], c.width, c.align)).join(separator));
  }

  return lines.join('\n');
}

/** Medal for the top three, otherwise a padded rank number. */
function rankBadge(index) {
  return EMOJI.medals[index] ?? `\`#${String(index + 1).padStart(2, '0')}\``;
}

/** 🔥 for a hot streak, 🧊 for a cold one, neutral dot otherwise. */
function streakBadge(streak) {
  if (!streak || !streak.count) return '—';
  if (streak.type === 'win') {
    return `${streak.count >= 3 ? EMOJI.fire : '🟢'} W${streak.count}`;
  }
  if (streak.type === 'loss') {
    return `${streak.count >= 3 ? EMOJI.ice : '🔴'} L${streak.count}`;
  }
  return `⚪ P${streak.count}`;
}

/** Arrow reflecting direction of a number. */
const trendArrow = (value) => {
  const num = Number(value) || 0;
  if (num > 0) return EMOJI.arrowUp;
  if (num < 0) return EMOJI.arrowDown;
  return EMOJI.dot;
};

/** Format a W-L-P record, hiding pushes when there are none. */
function record({ wins = 0, losses = 0, pushes = 0 }) {
  return pushes > 0 ? `${wins}-${losses}-${pushes}` : `${wins}-${losses}`;
}

/** Convert seconds of uptime into "2d 4h 13m". */
function duration(ms) {
  const totalSeconds = Math.floor(Number(ms) / 1000);
  if (!Number.isFinite(totalSeconds) || totalSeconds < 0) return '—';
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const parts = [];
  if (days) parts.push(`${days}d`);
  if (hours) parts.push(`${hours}h`);
  if (minutes) parts.push(`${minutes}m`);
  if (!days && !hours) parts.push(`${seconds}s`);
  return parts.join(' ');
}

module.exports = {
  signed,
  units,
  percent,
  signedPercent,
  compact,
  currency,
  truncate,
  clean,
  quote,
  divider,
  plural,
  timestamp,
  relative,
  shortDate,
  codeBlock,
  inlineCode,
  bar,
  splitBar,
  sparkline,
  profitChart,
  table,
  rankBadge,
  streakBadge,
  trendArrow,
  record,
  duration,
};
