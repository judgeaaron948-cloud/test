'use strict';

/**
 * Buttons and menus on the welcome, guide and FAQ panels. Each answers
 * privately, so a panel never changes for anyone else.
 */

const { MessageFlags } = require('discord.js');

const embeds = require('../lib/embeds');
const serverConfig = require('../server/config');
const { replies } = require('../server/panels');

async function execute(interaction, action, section) {
  const config = await serverConfig.getConfig(interaction.guildId);
  let payload = null;

  switch (action) {
    case 'start': payload = replies.start(config, interaction.guildId); break;
    case 'rules': payload = replies.rules(config); break;
    case 'support': payload = replies.support(config); break;
    case 'vip': payload = replies.vip(config); break;
    case 'guide': payload = replies.guide(config, section); break;
    case 'faq': payload = replies.faq(config, interaction.values?.[0]); break;
    case 'roles': {
      const member = await interaction.guild.members.fetch(interaction.user.id).catch(() => null);
      payload = replies.roles(config, member);
      break;
    }
    default: break;
  }

  if (!payload) {
    return interaction.reply({ embeds: [embeds.error('That option isn\'t available any more.')], flags: MessageFlags.Ephemeral });
  }
  return interaction.reply(payload);
}

module.exports = { namespace: 'hub', execute };
