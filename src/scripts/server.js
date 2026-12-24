'use strict';

/**
 * Bring a Discord server in line with the BetBuddies layout.
 *
 *   node src/scripts/server.js audit                     save a snapshot of the server to backups/
 *   node src/scripts/server.js plan                      show what apply would do (changes nothing)
 *   node src/scripts/server.js apply                     back up, then create, rename, move and re-permission
 *   node src/scripts/server.js apply --delete --confirm <token>
 *                                                        also delete what plan listed, and only that
 *   node src/scripts/server.js panels                    publish or refresh the panels
 *
 * Add --guild <id> for a server other than GUILD_ID. Every step is safe to
 * repeat: a second apply changes nothing.
 */

const fs = require('node:fs');
const path = require('node:path');
require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env') });

const { REST } = require('discord.js');
const db = require('../lib/db');
const { Settings } = require('../models');
const { snapshot } = require('../server/snapshot');
const { reconcile } = require('../server/layout');
const { ensureRules } = require('../server/automod');
const panels = require('../server/panels');
const serverConfig = require('../server/config');

const args = process.argv.slice(2);
const command = args[0];
const flag = (name) => args.includes(name);
const value = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const guildId = value('--guild') ?? process.env.GUILD_ID;
const say = (line = '') => console.log(line);

async function backup(rest) {
  const snap = await snapshot(rest, guildId);
  const dir = path.join(__dirname, '..', '..', 'backups');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `guild-${guildId}-${snap.takenAt.replace(/[:.]/g, '-')}.json`);
  fs.writeFileSync(file, JSON.stringify(snap, null, 2));
  say(`Backup saved: ${path.relative(process.cwd(), file)}`);
  return snap;
}

function report(result) {
  const changes = result.actions.filter((action) => action.op !== 'delete');
  say('');
  say(changes.length ? `${changes.length} changes.` : 'No changes: the server already matches the layout.');
  if (result.deletions.length || result.cleanup.length) {
    say('');
    say('Not part of the layout (only deleted with --delete --confirm):');
    for (const item of result.deletions) say(`  ✖ ${item.type} "${item.name}"${item.parent ? ` in "${item.parent}"` : ''}`);
    for (const item of result.cleanup) say(`  ✖ old message by ${item.author} in ${item.channel}`);
    say(`  Confirmation token: ${result.token}`);
  }
}

async function main() {
  if (!['audit', 'plan', 'apply', 'panels'].includes(command)) {
    say('Usage: node src/scripts/server.js <audit|plan|apply|panels> [--guild <id>] [--delete --confirm <token>]');
    process.exit(1);
  }
  if (!guildId) throw new Error('Pass --guild <id> or set GUILD_ID in .env');

  const rest = new REST({ version: '10' }).setToken(process.env.DISCORD_TOKEN);
  await db.connect(process.env.DATABASE_URL);

  if (command === 'audit') {
    const snap = await backup(rest);
    say(`${snap.guild.name}: ${snap.channels.length} channels, ${snap.roles.length} roles, ${snap.members.humans ?? '?'} people`);
    return;
  }

  if (command === 'plan') {
    say(`Plan for ${guildId} (nothing is changed):`);
    report(await reconcile(rest, guildId, { apply: false, log: say }));
    return;
  }

  if (command === 'panels') {
    await panels.publishAll(rest, guildId, { log: say });
    return;
  }

  // ── apply ────────────────────────────────────────────────────────────────
  await backup(rest);
  const allowDelete = flag('--delete');
  const result = await reconcile(rest, guildId, { apply: true, allowDelete, confirm: value('--confirm'), log: say });

  const config = await serverConfig.getConfig(guildId, { fresh: true });
  const { channels, roles } = config;

  // Point the pick tracker at the new channels and roles.
  await Settings.upsert(guildId, {
    playsChannelId: channels.free_picks,
    logsChannelId: channels.free_picks,
    resultsChannelId: channels.results,
    capperRoleId: roles.capper,
    pingRoleId: roles.alert_picks,
  });
  say('✔ update tracker settings (plays, results, capper role, pick alerts)');

  await ensureRules(rest, guildId, { alertChannelId: channels.mod_logs, exemptRoles: [].concat(roles.staff ?? []), log: say });
  await panels.publishAll(rest, guildId, { log: say });

  report(allowDelete ? { ...result, deletions: [], cleanup: [] } : result);

  // Prove it is idempotent: a fresh plan should find nothing to do.
  const again = await reconcile(rest, guildId, { apply: false });
  const leftover = again.actions.filter((action) => action.op !== 'delete');
  say(leftover.length ? `⚠️ A second pass still sees ${leftover.length} changes.` : '✔ A second pass finds nothing to change.');
}

main()
  .catch((error) => {
    console.error(`Failed: ${error.message}`);
    if (error.rawError) console.error(JSON.stringify(error.rawError, null, 2));
    process.exitCode = 1;
  })
  .finally(() => db.disconnect().catch(() => {}));
