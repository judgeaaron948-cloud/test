'use strict';

/**
 * CSV generation for /export.
 *
 * Kept separate from the command so the escaping rules can be tested directly —
 * they are the part most likely to be got wrong, and the consequences land in
 * someone else's spreadsheet.
 */

const odds = require('./odds');
const { STATUS } = require('../config/constants');

const COLUMNS = [
  'date_posted',
  'date_graded',
  'capper',
  'capper_id',
  'sport',
  'bet_type',
  'platform',
  'title',
  'description',
  'confidence',
  'legs',
  'units',
  'american_odds',
  'decimal_odds',
  'implied_probability',
  'status',
  'net_units',
  'running_profit',
  'tails',
  'fades',
  'message_link',
];

/**
 * Escape one cell.
 *
 * Two separate concerns:
 *  - Standard CSV quoting for commas, quotes, and newlines.
 *  - Formula injection. Excel, Sheets, and LibreOffice execute a cell starting
 *    with =, +, -, @, tab, or carriage return. A pick titled `=HYPERLINK(...)`
 *    would run when the capper opens their own export, so those are prefixed
 *    with an apostrophe. This also stops `-110` being read as a number.
 */
function cell(value) {
  if (value === null || value === undefined) return '';

  let text = String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;

  if (/["\n\r,]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

/** Build the full CSV document, oldest bet first, with a running profit column. */
function betsToCsv(bets) {
  const lines = [COLUMNS.join(',')];
  let running = 0;

  for (const bet of bets) {
    const decimal = bet.decimalOdds || odds.americanToDecimal(bet.americanOdds) || 0;
    const net = bet.status === STATUS.PENDING
      ? 0
      : (bet.netUnits ?? odds.netUnits(bet.status, bet.units, decimal));
    running = odds.round(running + net, 2);

    const implied = odds.impliedProbability(bet.americanOdds);

    const link = bet.channelId && bet.messageId && !String(bet.messageId).startsWith('pending-')
      ? `https://discord.com/channels/${bet.guildId}/${bet.channelId}/${bet.messageId}`
      : '';

    const legs = bet.legs?.length
      ? bet.legs.map((leg) => `${leg.description} (${leg.americanOdds})`).join(' | ')
      : '';

    lines.push(
      [
        new Date(bet.createdAt).toISOString(),
        bet.gradedAt ? new Date(bet.gradedAt).toISOString() : '',
        bet.capperName ?? '',
        bet.capperId,
        bet.sport,
        bet.betType,
        bet.platform,
        bet.title,
        bet.description,
        bet.confidence ?? '',
        legs,
        bet.units,
        bet.americanOdds,
        decimal.toFixed(4),
        implied === null ? '' : implied.toFixed(4),
        bet.status,
        net.toFixed(2),
        running.toFixed(2),
        bet.tailedBy?.length ?? 0,
        bet.fadedBy?.length ?? 0,
        link,
      ]
        .map(cell)
        .join(','),
    );
  }

  return lines.join('\r\n');
}

module.exports = { COLUMNS, cell, betsToCsv };
