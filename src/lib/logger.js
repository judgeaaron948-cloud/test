'use strict';

/**
 * Tiny dependency-free logger with levels, colour, and timestamps.
 * Level is read once from LOG_LEVEL (debug | info | warn | error).
 */

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 99 };

const ANSI = {
  reset: '\x1b[0m',
  dim: '\x1b[2m',
  bold: '\x1b[1m',
  gray: '\x1b[90m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  magenta: '\x1b[35m',
  cyan: '\x1b[36m',
};

// Respect NO_COLOR and non-TTY output (log files, Docker, PM2).
const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (color, text) => (useColor ? `${ANSI[color]}${text}${ANSI.reset}` : text);

const threshold = LEVELS[(process.env.LOG_LEVEL || 'info').toLowerCase()] ?? LEVELS.info;

const BADGES = {
  debug: { color: 'gray', text: 'DEBUG' },
  info: { color: 'cyan', text: ' INFO' },
  warn: { color: 'yellow', text: ' WARN' },
  error: { color: 'red', text: 'ERROR' },
};

const timestamp = () => {
  const now = new Date();
  const pad = (n, width = 2) => String(n).padStart(width, '0');
  return `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}.${pad(now.getMilliseconds(), 3)}`;
};

function emit(level, scope, args) {
  if (LEVELS[level] < threshold) return;

  const badge = BADGES[level];
  const prefix = [
    paint('gray', timestamp()),
    paint(badge.color, badge.text),
    scope ? paint('magenta', `[${scope}]`) : null,
  ]
    .filter(Boolean)
    .join(' ');

  const stream = level === 'error' || level === 'warn' ? console.error : console.log;
  stream(prefix, ...args);
}

/** Create a logger bound to a scope name, e.g. `logger.child('betslip')`. */
function createLogger(scope) {
  return {
    scope,
    debug: (...args) => emit('debug', scope, args),
    info: (...args) => emit('info', scope, args),
    warn: (...args) => emit('warn', scope, args),
    error: (...args) => emit('error', scope, args),
    child: (childScope) => createLogger(scope ? `${scope}:${childScope}` : childScope),

    /** Print a boxed banner — used once on startup. */
    banner(lines) {
      if (LEVELS.info < threshold) return;
      const width = Math.max(...lines.map((line) => line.length)) + 2;
      const top = `╭${'─'.repeat(width)}╮`;
      const bottom = `╰${'─'.repeat(width)}╯`;
      console.log(paint('magenta', top));
      for (const line of lines) {
        console.log(paint('magenta', '│') + ` ${line.padEnd(width - 1)}` + paint('magenta', '│'));
      }
      console.log(paint('magenta', bottom));
    },
  };
}

module.exports = createLogger(null);
module.exports.createLogger = createLogger;
module.exports.paint = paint;
