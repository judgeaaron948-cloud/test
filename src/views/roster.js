'use strict';

/**
 * The capper roster behind /cappers: everyone registered, best first, with a
 * menu that opens any capper's profile.
 *
 * State: inactive ('1' to include deactivated cappers), page.
 */

const { ButtonStyle } = require('discord.js');
const { ButtonBuilder, StringSelectMenuBuilder } = require('../lib/ui');
const { Capper } = require('../models');
const views = require('../lib/views');
const v2 = require('../lib/v2');
const fmt = require('../lib/format');
const { mention } = require('../lib/mentions');
const profile = require('./profile');
const { safe, pager, count, updated } = require('./shared');

const PER_PAGE = 10;
const MEDALS = ['🥇', '🥈', '🥉'];

let view;

async function render(ctx, state) {
  const { client, guildId, owner } = ctx;
  const inactive = state.inactive === '1';
  const query = { guildId };
  if (!inactive) query.active = true;
  const cappers = await Capper.find(query, { order: 'profit' });

  const toggle = new ButtonBuilder()
    .setCustomId(view.id(owner, { inactive: inactive ? null : '1', page: 1 }))
    .setLabel(inactive ? 'Hide inactive' : 'Show inactive')
    .setEmoji('b_users')
    .setStyle(ButtonStyle.Secondary);

  const card = v2.card();
  card.head('Capper roster', { icon: '👥', meta: [count(cappers.length, inactive ? 'capper' : 'active capper'), 'ranked by all-time profit'] });
  if (!cappers.length) {
    card.text(inactive
      ? 'Nobody has ever been registered here.'
      : `No active cappers yet. Add one with ${mention(client, 'addcapper')}.`);
    card.divider();
    card.row(toggle);
    return card.toMessage();
  }

  const pageCount = Math.ceil(cappers.length / PER_PAGE);
  const page = Math.min(Math.max(1, Number(state.page) || 1), pageCount);
  const shown = cappers.slice((page - 1) * PER_PAGE, page * PER_PAGE);
  card.divider();
  card.text(shown.map((capper, i) => {
    const rank = (page - 1) * PER_PAGE + i;
    const tags = [capper.tier ? `\`${capper.tier}\`` : null, capper.active ? null : '`inactive`'].filter(Boolean).join(' ');
    return `${MEDALS[rank] ?? `\`#${rank + 1}\``} **${safe(capper.displayName || capper.username, 28)}** ${tags}`
      + `\n-# ${fmt.record(capper)} · ${fmt.units(capper.profit)} · ${fmt.signedPercent(capper.roi)} ROI · ${count(capper.totalBets, 'pick')} posted`;
  }));
  card.divider();
  card.row(new StringSelectMenuBuilder()
    .setCustomId(profile.id(owner, { target: null, period: 'all' }, '=target'))
    .setPlaceholder('Open a capper\'s profile')
    .addOptions(shown.map((capper) => ({
      label: fmt.truncate(capper.displayName || capper.username, 100),
      value: capper.userId,
      description: `${fmt.units(capper.profit)} · ${fmt.record(capper)} · ${fmt.signedPercent(capper.roi)} ROI`,
      emoji: '👤',
    }))));
  card.row(toggle);
  if (pageCount > 1) card.row(pager(view.id, owner, { inactive: state.inactive, page }, pageCount));
  card.foot(updated());
  return card.toMessage();
}

view = views.define('roster', {
  keys: ['inactive', 'page'],
  render,
  actions: { noop: (i) => i.deferUpdate(), page: (i) => i.deferUpdate(), end: (i) => i.deferUpdate() },
});

module.exports = view;
