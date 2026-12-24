'use strict';

/**
 * /help: the command guide.
 *
 * Opens on a home view with a three-step start and every section. Pass a
 * section or a command to jump straight to it; the command option suggests
 * matches as you type. The views live in lib/helpViews.js and the catalogue
 * in config/help.js.
 */

const { SlashCommandBuilder } = require('discord.js');

const { CATEGORIES } = require('../config/help');
const views = require('../lib/helpViews');

const clip = (value, max) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);

module.exports = {
  cooldown: 3,
  guildOnly: false,

  data: new SlashCommandBuilder()
    .setName('help')
    .setDescription('Everything BetBuddies can do')
    .addStringOption((option) =>
      option
        .setName('category')
        .setDescription('Jump straight to one section')
        .addChoices(...CATEGORIES.map((category) => ({ name: category.name, value: category.key })))
        .setRequired(false))
    .addStringOption((option) =>
      option
        .setName('command')
        .setDescription('Look up one command')
        .setAutocomplete(true)
        .setMaxLength(60)
        .setRequired(false)),

  async execute(interaction, client) {
    await views.ensureCommandIds(client);

    const asked = interaction.options.getString('command');
    const category = interaction.options.getString('category');

    let view = 'home';
    if (asked) {
      const name = asked.toLowerCase().replace(/^\//, '').trim();
      const entry = views.findEntry(name) ?? views.search(client, name)[0];
      if (entry) view = `cmd:${entry.name}`;
    } else if (category && views.findCategory(category)) {
      view = `cat:${category}`;
    }

    return interaction.reply(views.render(client, view, interaction.user.id));
  },

  async autocomplete(interaction, client) {
    const matches = views.search(client, interaction.options.getFocused());
    return interaction.respond(matches.slice(0, 25).map((entry) => ({
      name: clip(`/${entry.name} · ${entry.description.replace(/[`*]/g, '')}`, 100),
      value: entry.name,
    })));
  },
};

module.exports.CATEGORIES = CATEGORIES;
