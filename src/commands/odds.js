'use strict';

/**
 * /odds — a calculator over lib/odds. No database, no permissions.
 *
 * Useful on its own, and it makes the maths behind every stat in the bot
 * inspectable: anyone can check what the tracker thinks a price is worth.
 */

const { SlashCommandBuilder } = require('discord.js');

const fmt = require('../lib/format');
const odds = require('../lib/odds');
const v2 = require('../lib/v2');
const calculator = require('../views/odds');


module.exports = {
  cooldown: 2,
  guildOnly: false,

  data: new SlashCommandBuilder()
    .setName('odds')
    .setDescription('Convert odds and work out payouts')
    .addSubcommand((sub) =>
      sub
        .setName('convert')
        .setDescription('Convert a price and show what it pays')
        .addStringOption((option) =>
          option
            .setName('price')
            .setDescription('American (-110, +150) or decimal (1.91)')
            .setRequired(true))
        .addNumberOption((option) =>
          option
            .setName('units')
            .setDescription('Stake, for the payout figure (default 1)')
            .setMinValue(0.01)
            .setMaxValue(1000)
            .setRequired(false)))
    .addSubcommand((sub) =>
      sub
        .setName('parlay')
        .setDescription('Combine legs into a parlay price')
        .addStringOption((option) =>
          option
            .setName('legs')
            .setDescription('Comma-separated prices, e.g. -110, -110, +120')
            .setRequired(true))
        .addNumberOption((option) =>
          option
            .setName('units')
            .setDescription('Stake, for the payout figure (default 1)')
            .setMinValue(0.01)
            .setMaxValue(1000)
            .setRequired(false)))
    .addSubcommand((sub) =>
      sub
        .setName('novig')
        .setDescription('Strip the book\'s margin from a two-way market')
        .addStringOption((option) =>
          option.setName('side-a').setDescription('Price on one side, e.g. -110').setRequired(true))
        .addStringOption((option) =>
          option.setName('side-b').setDescription('Price on the other side, e.g. -110').setRequired(true))),

  async execute(interaction) {
    const sub = interaction.options.getSubcommand();
    const units = interaction.options.getNumber('units') ?? 1;
    const fail = (message) => interaction.reply(v2.notice(message, { kind: 'error' }).toMessage({ ephemeral: true }));

    if (sub === 'convert') {
      const raw = interaction.options.getString('price');
      if (odds.parseAmericanOdds(raw) === null) {
        return fail(`\`${fmt.truncate(raw, 20)}\` is not a valid price. Use American odds like \`-110\` or \`+150\`, or decimal odds like \`1.91\`. Nothing between \`-100\` and \`+100\` exists in American format.`);
      }
      return calculator.open(interaction, { mode: 'convert', a: raw.trim(), units });
    }

    if (sub === 'parlay') {
      const legs = calculator.parseList(interaction.options.getString('legs'));
      if (legs.length < 2) return fail('A parlay needs at least two legs. Separate them with commas, e.g. `-110, -110, +120`.');
      if (legs.length > calculator.MAX_LEGS) return fail(`That is ${legs.length} legs. Keep it to ${calculator.MAX_LEGS} or fewer.`);
      const invalid = legs.filter((leg) => leg.american === null);
      if (invalid.length) return fail(`These legs are not valid prices: ${invalid.map((leg) => `\`${fmt.truncate(leg.raw, 12)}\``).join(', ')}.`);
      // Stored compactly so the stake buttons' custom IDs stay short.
      return calculator.open(interaction, { mode: 'parlay', a: legs.map((leg) => odds.formatAmerican(leg.american)).join(','), units });
    }

    const rawA = interaction.options.getString('side-a');
    const rawB = interaction.options.getString('side-b');
    const bad = [rawA, rawB].filter((raw) => odds.parseAmericanOdds(raw) === null);
    if (bad.length) return fail(`Not a valid price: ${bad.map((raw) => `\`${fmt.truncate(raw, 12)}\``).join(', ')}.`);
    return calculator.open(interaction, { mode: 'novig', a: rawA.trim(), b: rawB.trim() });
  },
};
