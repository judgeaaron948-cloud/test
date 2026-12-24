'use strict';

/**
 * Self-service roles. Only the sports and alert roles listed in the layout
 * can ever be given this way, and a role is refused outright if it carries
 * any moderation or admin permission, whatever its name.
 */

const { MessageFlags, PermissionFlagsBits: P } = require('discord.js');

const embeds = require('../lib/embeds');
const brand = require('../server/brand');
const serverConfig = require('../server/config');
const logs = require('../server/logs');
const { SELF_ROLES } = require('../server/layout');

const DANGEROUS = [
  P.Administrator, P.ManageGuild, P.ManageRoles, P.ManageChannels, P.KickMembers, P.BanMembers,
  P.ManageMessages, P.ModerateMembers, P.MentionEveryone, P.ManageWebhooks, P.ManageNicknames,
].reduce((all, flag) => all | flag, 0n);

/**
 * What to add and remove for a menu choice.
 * @param {{config: object, groups: string[], selected: string[], current: Map|Set}} input
 */
function planRoleChanges({ config, groups, selected = [], current }) {
  const add = [];
  const remove = [];
  const has = (id) => (current.has ? current.has(id) : false);

  for (const group of groups) {
    for (const item of SELF_ROLES[group] ?? []) {
      const id = config.roles[item.key];
      if (!id) continue;
      const wanted = selected.includes(item.key);
      if (wanted && !has(id)) add.push(id);
      if (!wanted && has(id)) remove.push(id);
    }
  }
  return { add, remove };
}

/** Why a role can't be self-assigned, or null if it can. */
function refusal(role, botMember) {
  if (!role) return 'no longer exists';
  if (role.managed) return 'is managed by an integration';
  if ((role.permissions.bitfield & DANGEROUS) !== 0n) return 'carries staff permissions';
  if (botMember && role.position >= botMember.roles.highest.position) return 'is above my highest role';
  return null;
}

async function execute(interaction, action) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const config = await serverConfig.getConfig(interaction.guildId);
  const { guild } = interaction;
  const member = await guild.members.fetch(interaction.user.id);

  if (config.roles.member && !member.roles.cache.has(config.roles.member) && !serverConfig.isStaff(member, config)) {
    return interaction.editReply({
      embeds: [embeds.warning(`Agree to the rules in ${brand.channel(config, 'rules')} first, then pick your roles.`)],
    });
  }

  const groups = action === 'clear' ? Object.keys(SELF_ROLES) : [action];
  if (!groups.every((group) => SELF_ROLES[group])) {
    return interaction.editReply({ embeds: [embeds.error('That menu isn\'t available any more.')] });
  }

  const selected = action === 'clear' ? [] : (interaction.values ?? []);
  const { add, remove } = planRoleChanges({ config, groups, selected, current: member.roles.cache });

  const botMember = guild.members.me ?? await guild.members.fetchMe();
  const problems = [];
  const safe = (ids) => ids.filter((id) => {
    const why = refusal(guild.roles.cache.get(id), botMember);
    if (why) problems.push(`<@&${id}> ${why}`);
    return !why;
  });

  const toAdd = safe(add);
  const toRemove = safe(remove);
  if (toAdd.length) await member.roles.add(toAdd, 'Self-selected role');
  if (toRemove.length) await member.roles.remove(toRemove, 'Self-selected role');

  if (problems.length) {
    await logs.bot(interaction.client, guild.id, {
      color: brand.COLOR.red,
      title: '⚠️ Self-role refused',
      user: interaction.user,
      lines: problems,
    });
  }

  const mine = Object.values(SELF_ROLES).flat()
    .map((item) => config.roles[item.key])
    .filter((id) => id && (member.roles.cache.has(id) || toAdd.includes(id)) && !toRemove.includes(id));

  const lines = [
    toAdd.length ? `**Added** ${toAdd.map((id) => `<@&${id}>`).join(' ')}` : null,
    toRemove.length ? `**Removed** ${toRemove.map((id) => `<@&${id}>`).join(' ')}` : null,
    !toAdd.length && !toRemove.length ? 'Nothing changed.' : null,
    '',
    `**Your roles:** ${mine.length ? mine.map((id) => `<@&${id}>`).join(' ') : 'none yet'}`,
    problems.length ? `\n⚠️ Some roles couldn't be changed; the team has been told.` : null,
  ].filter((line) => line !== null);

  return interaction.editReply({ embeds: [embeds.success(lines.join('\n'))] });
}

module.exports = { namespace: 'roles', execute, planRoleChanges, refusal, DANGEROUS };
