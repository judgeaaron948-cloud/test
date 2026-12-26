'use strict';

const path = require('node:path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const { Client, GatewayIntentBits, Partials } = require('discord.js');

const logger = require('./lib/logger');
const db = require('./lib/db');
const { loadCommands } = require('./handlers/loadCommands');
const { loadEvents } = require('./handlers/loadEvents');
const hq = require('./hq');
const dashboard = require('./web');

/** Fail fast with a clear message instead of a cryptic login error. */
function requireEnv() {
  const missing = ['DISCORD_TOKEN', 'CLIENT_ID', 'DATABASE_URL'].filter((key) => !process.env[key]);
  if (missing.length) {
    logger.error(`Missing required environment ${missing.length > 1 ? 'variables' : 'variable'}: ${missing.join(', ')}`);
    logger.error('Copy .env.example to .env and fill it in, then start again.');
    process.exit(1);
  }
}

// Message Content lets transcripts and edit/delete logs show what was written.
// It must also be switched on in the Developer Portal; set the variable to
// "false" to run without it.
const messageContent = process.env.MESSAGE_CONTENT_INTENT !== 'false';

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    // Member roles for the capper-role check, plus join and leave logs.
    GatewayIntentBits.GuildMembers,
    // Flood protection and message edit/delete logs.
    GatewayIntentBits.GuildMessages,
    // Audit log events for the moderation log.
    GatewayIntentBits.GuildModeration,
    ...(messageContent ? [GatewayIntentBits.MessageContent] : []),
  ],
  partials: [Partials.Channel, Partials.Message, Partials.GuildMember],
  allowedMentions: { parse: ['roles'], repliedUser: false },
});

async function main() {
  requireEnv();

  client.commands = loadCommands();
  loadEvents(client);

  await db.connect(process.env.DATABASE_URL);
  await client.login(process.env.DISCORD_TOKEN);

  // The web dashboard runs in this process. It stays off without DISCORD_CLIENT_SECRET.
  dashboard.start(client);
}

// ── Resilience ──────────────────────────────────────────────────────────────

// An unhandled rejection used to take the process down silently. Log it and
// keep serving: one bad interaction should not end the bot.
process.on('unhandledRejection', (reason) => {
  logger.error('Unhandled promise rejection:', reason instanceof Error ? reason.stack : reason);
  hq.failure(client, { title: 'Unhandled promise rejection', error: reason });
});

process.on('uncaughtException', (error) => {
  logger.error('Uncaught exception:', error.stack ?? error);
  hq.failure(client, { title: 'Uncaught exception', error });
});

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;

  logger.info(`${signal} received — shutting down cleanly…`);
  try {
    // Tell HQ, but never let a slow network hold up the exit.
    await Promise.race([
      hq.status(client, { title: '🔴 BetBuddies is shutting down', lines: [`Signal \`${signal}\` after ${Math.round((client.uptime ?? 0) / 60000)} minutes up.`], kind: 'warning' }),
      new Promise((resolve) => { setTimeout(resolve, 3000); }),
    ]);
    await Promise.race([dashboard.stop(), new Promise((resolve) => { setTimeout(resolve, 2000); })]);
    client.destroy();
    await db.disconnect();
  } catch (error) {
    logger.warn('Problem during shutdown:', error.message);
  }
  process.exit(0);
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => shutdown(signal));
}

main().catch((error) => {
  logger.error('Startup failed:', error.message);
  logger.error(error.stack);
  process.exit(1);
});
