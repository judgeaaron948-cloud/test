'use strict';

const { Events, MessageFlags, Collection } = require('discord.js');
const embeds = require('../lib/embeds');
const customId = require('../lib/customId');
const { handlers, COLLECTOR_NAMESPACES } = require('../interactions');
const serverLogs = require('../server/logs');
const hq = require('../hq');
const logger = require('../lib/logger').child('interaction');

// command name → (userId → last used timestamp)
const cooldowns = new Collection();

/**
 * Per-user rate limit. Returns remaining seconds, or 0 when the user is clear.
 */
function checkCooldown(command, userId) {
  const seconds = command.cooldown ?? 0;
  if (!seconds) return 0;

  if (!cooldowns.has(command.data.name)) cooldowns.set(command.data.name, new Collection());
  const timestamps = cooldowns.get(command.data.name);
  const expiresAt = (timestamps.get(userId) ?? 0) + seconds * 1000;

  if (Date.now() < expiresAt) return (expiresAt - Date.now()) / 1000;

  timestamps.set(userId, Date.now());
  setTimeout(() => timestamps.delete(userId), seconds * 1000).unref?.();
  return 0;
}

/** Reply with an error whether or not the interaction was already answered. */
async function respondWithError(interaction, embed) {
  const payload = { embeds: [embed], flags: MessageFlags.Ephemeral };
  try {
    if (interaction.deferred) await interaction.editReply({ embeds: [embed] });
    else if (interaction.replied) await interaction.followUp(payload);
    else await interaction.reply(payload);
  } catch (error) {
    logger.warn('Could not deliver error response:', error.message);
  }
}

async function handleCommand(client, interaction) {
  const command = client.commands.get(interaction.commandName);

  if (!command) {
    logger.warn(`No handler for /${interaction.commandName}`);
    return respondWithError(
      interaction,
      embeds.error('That command is not available right now. It may have been removed or renamed.'),
    );
  }

  if (command.guildOnly !== false && !interaction.inGuild()) {
    return respondWithError(interaction, embeds.error('This command only works inside a server.'));
  }

  const remaining = checkCooldown(command, interaction.user.id);
  if (remaining > 0) {
    return respondWithError(
      interaction,
      embeds.warning(`Slow down — try \`/${command.data.name}\` again in **${remaining.toFixed(1)}s**.`),
    );
  }

  const startedAt = Date.now();
  try {
    await command.execute(interaction, client);
    logger.debug(`/${interaction.commandName} by ${interaction.user.tag} in ${Date.now() - startedAt}ms`);
    hq.command(client, interaction, { ok: true, ms: Date.now() - startedAt });
  } catch (error) {
    logger.error(`/${interaction.commandName} failed:`, error);
    hq.command(client, interaction, { ok: false, ms: Date.now() - startedAt, error });
    reportToStaff(client, interaction, `\`/${interaction.commandName}\``, error);
    await respondWithError(
      interaction,
      embeds.error(
        'Something broke while running that command. The error has been logged — try again in a moment.',
      ),
    );
  }
  return undefined;
}

async function handleComponent(client, interaction) {
  const { namespace, action, args } = customId.parse(interaction.customId);

  // Components owned by a command's own collector are left alone.
  if (COLLECTOR_NAMESPACES.has(namespace)) return;

  const handler = handlers.get(namespace);
  if (!handler) {
    logger.debug(`Unrouted component: ${interaction.customId}`);
    return;
  }

  try {
    await handler(interaction, action, ...args);
  } catch (error) {
    logger.error(`Component ${interaction.customId} failed:`, error);
    reportToStaff(client, interaction, `Component \`${interaction.customId}\``, error);
    await respondWithError(
      interaction,
      embeds.error('That action could not be completed. Please try again.'),
    );
  }
}

/** Post a failure to HQ and to the server's staff bot-logs channel, without ever throwing. */
function reportToStaff(client, interaction, what, error) {
  hq.failure(client, { title: `${what.replace(/`/g, '')} failed`, error, interaction });
  if (!interaction.guildId) return;
  serverLogs.bot(client, interaction.guildId, {
    color: 0xff5a5f,
    title: '⚠️ Something failed',
    user: interaction.user,
    lines: [`${what} in <#${interaction.channelId}>`, `\`\`\`${String(error?.message ?? error).slice(0, 900)}\`\`\``],
  }).catch(() => {});
}

async function handleAutocomplete(client, interaction) {
  const command = client.commands.get(interaction.commandName);
  if (typeof command?.autocomplete !== 'function') return;

  try {
    await command.autocomplete(interaction, client);
  } catch (error) {
    logger.warn(`Autocomplete for /${interaction.commandName} failed:`, error.message);
    if (!interaction.responded) await interaction.respond([]).catch(() => {});
  }
}

module.exports = {
  name: Events.InteractionCreate,
  async execute(client, interaction) {
    if (interaction.isChatInputCommand()) return handleCommand(client, interaction);
    if (interaction.isAutocomplete()) return handleAutocomplete(client, interaction);
    // Modal forms route like buttons; forms awaited by a command use collector namespaces and are skipped.
    if (interaction.isButton() || interaction.isAnySelectMenu() || interaction.isModalSubmit()) {
      return handleComponent(client, interaction);
    }
    return undefined;
  },
};
