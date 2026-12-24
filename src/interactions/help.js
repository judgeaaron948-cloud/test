'use strict';

/**
 * Buttons and menus on /help. The person who ran /help moves their message
 * between views; anyone else gets the view they picked as a private copy.
 */

const { MessageFlags } = require('discord.js');

const views = require('../lib/helpViews');

async function execute(interaction, action, ownerId, key) {
  let view = 'home';
  if (action === 'go') view = interaction.values?.[0] ?? 'home';
  else if (action === 'cmd') view = `cmd:${interaction.values?.[0] ?? ''}`;
  else if (action === 'cat') view = `cat:${key}`;

  const body = views.render(interaction.client, view, interaction.user.id);
  if (interaction.user.id === ownerId) return interaction.update(body);
  return interaction.reply({ ...body, flags: body.flags | MessageFlags.Ephemeral });
}

module.exports = { namespace: views.NAMESPACE, execute };
