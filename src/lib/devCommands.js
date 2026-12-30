'use strict';

/**
 * Owner-only `$` prefix commands, hidden from everyone else.
 *
 *   $dmuser <user id> <message>   send a direct message to any user
 *   $eval <code>                  run JavaScript in the bot's process
 *
 * These never appear in the slash-command list and do nothing at all for
 * anyone whose ID is not in OWNER_IDS: a non-owner's `$eval` is indistinguishable
 * from an ordinary message. $eval is powerful and dangerous, so its output has
 * every known secret stripped out, is truncated to one message, and every run
 * is logged.
 */

const util = require('node:util');
const { ActionRowBuilder, ButtonStyle, MessageFlags } = require('discord.js');
const { ButtonBuilder } = require('./ui');
const db = require('./db');
const fmt = require('./format');
const { isOwner } = require('./permissions');
const logger = require('./logger').child('dev');

/**
 * Who asked the team not to DM them. top.gg's rules: a command that lets one
 * user message another must say who sent it and let people opt out.
 * Swappable for tests.
 */
let optOuts = {
  has: async (userId) => (await db.query('SELECT 1 FROM dm_optouts WHERE user_id = $1', [String(userId)])).rows.length > 0,
  add: async (userId) => { await db.query('INSERT INTO dm_optouts (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [String(userId)]); },
};
const setOptOutStore = (store) => { optOuts = store; };
const OPT_OUT_ID = 'devdm:optout';

const PREFIX = '$';
const SNOWFLAKE = /^\d{15,25}$/;
const MAX_OUTPUT = 1800;
const DM_LIMIT = 2000;

// Values of these are blanked out of any $eval output, so a dump of process.env
// or client.token can never print a live secret into a channel.
const SECRET_ENV = ['DISCORD_TOKEN', 'DATABASE_URL', 'DISCORD_CLIENT_SECRET', 'SESSION_SECRET', 'TEST_DATABASE_URL'];

function redact(text) {
  let out = String(text ?? '');
  for (const key of SECRET_ENV) {
    const value = process.env[key];
    if (value && value.length >= 6) out = out.split(value).join(`\u2039${key} redacted\u203a`);
  }
  return out;
}

const codeBlock = (lang, body) => {
  const trimmed = body.length > MAX_OUTPUT ? `${body.slice(0, MAX_OUTPUT)}\n… (truncated)` : body;
  return `\`\`\`${lang}\n${trimmed || ' '}\n\`\`\``;
};

const reply = (message, content) => message.reply({ content, allowedMentions: { parse: [], repliedUser: false } }).catch(() => null);

/** Drop a surrounding ```js … ``` fence, if the owner pasted one. */
function stripFence(code) {
  const text = String(code ?? '').trim();
  const fenced = /^```(?:js|javascript)?\n?([\s\S]*?)\n?```$/i.exec(text);
  return (fenced ? fenced[1] : text).trim();
}

// ── $dmuser ──────────────────────────────────────────────────────────────────

/** The DM: who it is from, the message, and the opt-out button. */
function dmPayload(sender, body) {
  const name = fmt.clean(sender?.globalName || sender?.username || 'Someone');
  const row = new ActionRowBuilder().addComponents(new ButtonBuilder()
    .setCustomId(OPT_OUT_ID).setLabel('Don\'t message me again').setEmoji('b_cancel').setStyle(ButtonStyle.Secondary));
  return {
    content: `**${name} from the BetBuddies team**\n${body}\n-# Don't want messages like this? Press the button and the team won't DM you again.`,
    components: [row],
    allowedMentions: { parse: [] },
  };
}

/** The opt-out button on a team DM. */
async function optOut(interaction) {
  await optOuts.add(interaction.user.id);
  logger.info(`${interaction.user.id} opted out of DMs from the team`);
  return interaction.reply({ content: '✅ Done. The BetBuddies team won\'t message you again.', flags: MessageFlags.Ephemeral });
}

async function dmUser(client, message, rest) {
  const match = /^(\d{15,25})\s+([\s\S]+)$/.exec(rest.trim());
  if (!match) return reply(message, '❌ Usage: `$dmuser <user id> <message>`');
  const [, id, body] = match;
  if (!SNOWFLAKE.test(id)) return reply(message, '❌ That is not a valid user ID.');
  const payload = dmPayload(message.author, body);
  if (payload.content.length > DM_LIMIT) {
    return reply(message, `❌ That message is too long by ${payload.content.length - DM_LIMIT} characters (Discord's limit is ${DM_LIMIT}).`);
  }

  const user = await client.users.fetch(id).catch(() => null);
  if (!user) return reply(message, `❌ No user found with ID \`${id}\`.`);
  if (user.bot) return reply(message, '❌ You cannot DM a bot.');

  let blocked;
  try {
    blocked = await optOuts.has(id);
  } catch (error) {
    return reply(message, `❌ Could not check the opt-out list (${error.message}), so nothing was sent.`);
  }
  if (blocked) return reply(message, `❌ **${user.tag ?? user.username}** asked the team not to DM them, so nothing was sent.`);

  try {
    await user.send(payload);
  } catch (error) {
    return reply(message, `❌ Could not DM **${user.tag ?? user.username}**: ${error.message}. They share no server with the bot, or their DMs are closed.`);
  }
  logger.warn(`${message.author.tag ?? message.author.id} used $dmuser to message ${user.tag ?? id}`);
  return reply(message, `✅ Sent to **${user.tag ?? user.username}** (\`${id}\`).`);
}

// ── $eval ──────────────────────────────────────────────────────────────────

async function runEval(client, message, rest) {
  const code = stripFence(rest);
  if (!code) return reply(message, '❌ Usage: `$eval <code>`');
  logger.warn(`$eval by ${message.author.tag ?? message.author.id}: ${code.slice(0, 300).replace(/\s+/g, ' ')}`);

  // In scope for the evaluated code, alongside `client` (this function's argument).
  const guild = message.guild; // eslint-disable-line no-unused-vars
  const channel = message.channel; // eslint-disable-line no-unused-vars
  const author = message.author; // eslint-disable-line no-unused-vars

  const started = process.hrtime.bigint();
  let output;
  let ok = true;
  try {
    let result;
    try {
      // Expression form first, so `$eval client.guilds.cache.size` needs no return.
      result = await eval(`(async () => (${code}))()`); // eslint-disable-line no-eval
    } catch (error) {
      if (error instanceof SyntaxError) {
        result = await eval(`(async () => { ${code} })()`); // eslint-disable-line no-eval
      } else throw error;
    }
    output = typeof result === 'string' ? result : util.inspect(result, { depth: 1, maxArrayLength: 100, breakLength: 100 });
  } catch (error) {
    ok = false;
    output = error instanceof Error ? (error.stack ?? error.message) : String(error);
  }
  const ms = (Number(process.hrtime.bigint() - started) / 1e6).toFixed(1);
  return reply(message, `${ok ? '✅' : '❌'} \`${ms}ms\`\n${codeBlock('js', redact(output))}`);
}

// ── Dispatch ────────────────────────────────────────────────────────────────

const HANDLERS = { dmuser: dmUser, eval: runEval };

/**
 * Run an owner `$` command, if this message is one. Returns true when it was
 * handled. Anyone who is not an owner is ignored silently.
 */
async function maybeHandle(client, message) {
  if (!message || message.author?.bot || message.system) return false;
  const content = message.content ?? '';
  if (!content.startsWith(PREFIX)) return false;
  if (!isOwner(message.author?.id)) return false;

  const afterPrefix = content.slice(PREFIX.length).trim();
  const space = afterPrefix.search(/\s/);
  const name = (space === -1 ? afterPrefix : afterPrefix.slice(0, space)).toLowerCase();
  const rest = space === -1 ? '' : afterPrefix.slice(space + 1);
  const handler = HANDLERS[name];
  if (!handler) return false;

  try {
    await handler(client, message, rest);
  } catch (error) {
    logger.error(`$${name} failed:`, error);
    await reply(message, `❌ ${error.message}`);
  }
  return true;
}

module.exports = { PREFIX, maybeHandle, redact, stripFence, HANDLERS, dmPayload, optOut, setOptOutStore, OPT_OUT_ID };
