'use strict';

/**
 * Interactive views whose state lives in their own controls.
 *
 * Every button and menu on a view carries a custom ID of the form
 *
 *   v:<view>:<owner>:<state>[:<op>]
 *
 * where <state> is the view's state values joined by dots, and <op> is
 * `=key` for a menu whose choice sets one state value, or `!action` for a
 * button with its own handler. Nothing is held in memory, so views keep
 * working after a restart.
 *
 * The owner's clicks update the message in place; anyone else gets the view
 * they clicked as a private copy of their own, so a public message never
 * changes under the person who posted it.
 */

const { MessageFlags } = require('discord.js');
const customId = require('./customId');
const v2 = require('./v2');
const logger = require('./logger').child('views');

const NAMESPACE = 'v';
const registry = new Map();

const escapeValue = (value) => String(value).replace(/[%.:]/g, (char) => `%${char.charCodeAt(0).toString(16)}`);
const unescapeValue = (value) => value.replace(/%([0-9a-f]{2})/g, (_, code) => String.fromCharCode(parseInt(code, 16)));

const encode = (view, state) => view.keys.map((key) => (state[key] === null || state[key] === undefined ? '' : escapeValue(state[key]))).join('.');

function decode(view, text) {
  const parts = String(text ?? '').split('.');
  return Object.fromEntries(view.keys.map((key, i) => [key, parts[i] ? unescapeValue(parts[i]) : null]));
}

/**
 * Register a view.
 * @param {string} name
 * @param {object} spec
 * @param {string[]} spec.keys      state values, in custom ID order
 * @param {(ctx, state) => Promise<object>} spec.render  returns a V2 payload
 * @param {object} [spec.actions]   button handlers: (interaction, ctx, state) => Promise
 */
function define(name, { keys, render, actions = {} }) {
  const view = { name, keys, render, actions };
  registry.set(name, view);
  return {
    name,
    /** Custom ID for a control that opens this view in `state`. */
    id: (owner, state, op = null) => customId.build(NAMESPACE, name, owner, encode(view, state), ...(op ? [op] : [])),
    /** Answer a slash command with this view. */
    open: (interaction, state, options) => open(view, interaction, state, options),
    render: (ctx, state) => render(ctx, state),
  };
}

function context(interaction, owner) {
  return {
    client: interaction.client,
    interaction,
    guild: interaction.guild,
    guildId: interaction.guildId,
    viewer: interaction.user,
    owner,
  };
}

async function safeRender(view, ctx, state) {
  try {
    return await view.render(ctx, state);
  } catch (error) {
    logger.error(`View ${view.name} failed:`, error);
    return v2.notice('Something went wrong while building this view. Try again in a moment.', { kind: 'error' }).toMessage();
  }
}

/** Reply to a slash command with a view. Defers first: views can take a moment. */
async function open(view, interaction, state, { ephemeral = false } = {}) {
  if (!interaction.deferred && !interaction.replied) {
    await interaction.deferReply(ephemeral ? { flags: MessageFlags.Ephemeral } : {});
  }
  const body = await safeRender(view, context(interaction, interaction.user.id), state);
  // The visibility was fixed by the defer; only the layout flag goes on the edit.
  return interaction.editReply({ ...body, flags: MessageFlags.IsComponentsV2 });
}

/** Component router entry: v:<view>:<owner>:<state>[:<op>]. */
async function handle(interaction, name, owner, encoded, op) {
  const view = registry.get(name);
  if (!view) {
    return interaction.reply({
      ...v2.notice('This view is from an older version of the bot. Run the command again.', { kind: 'warning' }).toMessage({ ephemeral: true }),
    });
  }

  const state = decode(view, encoded);
  if (op?.startsWith('=') && interaction.values) state[op.slice(1)] = interaction.values[0] ?? null;

  if (op?.startsWith('!')) {
    const action = view.actions[op.slice(1)];
    if (!action) return interaction.deferUpdate();
    return action(interaction, context(interaction, interaction.user.id), state);
  }

  const mine = interaction.user.id === owner;
  if (mine) await interaction.deferUpdate();
  else await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const body = await safeRender(view, context(interaction, interaction.user.id), state);
  // `attachments: []` drops the previous image so the new one replaces it.
  return interaction.editReply({ ...body, flags: MessageFlags.IsComponentsV2, ...(mine ? { attachments: [] } : {}) });
}

module.exports = { NAMESPACE, define, handle, open, encode, decode, registry };
