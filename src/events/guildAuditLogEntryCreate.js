'use strict';

/**
 * The moderation log, from Discord's audit log: bans, kicks, timeouts and
 * role changes go to mod-logs; channel and role changes to server-logs.
 * Changes the bot makes itself (tickets, self-roles) are logged where they
 * happen instead, so they are skipped here.
 */

const { Events, AuditLogEvent } = require('discord.js');

const brand = require('../server/brand');
const logs = require('../server/logs');

const { COLOR } = brand;

module.exports = {
  name: Events.GuildAuditLogEntryCreate,
  async execute(client, entry, guild) {
    if (entry.executorId === client.user.id) return;

    const executor = entry.executorId ? await client.users.fetch(entry.executorId).catch(() => null) : null;
    const target = entry.targetId ? `<@${entry.targetId}>` : 'unknown';
    const by = executor ? `by ${executor}` : '';
    const reason = entry.reason ? [`Reason: ${entry.reason}`] : [];

    const send = (where, color, title, lines) => logs[where](client, guild.id, { color, title, user: executor, lines: [...lines, ...reason] });

    switch (entry.action) {
      case AuditLogEvent.MemberBanAdd: return send('mod', COLOR.red, '🔨 Member banned', [`${target} ${by}`]);
      case AuditLogEvent.MemberBanRemove: return send('mod', COLOR.green, '♻️ Ban lifted', [`${target} ${by}`]);
      case AuditLogEvent.MemberKick: return send('mod', COLOR.red, '👢 Member kicked', [`${target} ${by}`]);
      case AuditLogEvent.MemberUpdate: {
        const change = entry.changes.find((item) => item.key === 'communication_disabled_until');
        if (!change) return undefined;
        return change.new
          ? send('mod', COLOR.amber, '⏳ Member timed out', [`${target} ${by}`, `Until <t:${Math.floor(new Date(change.new).getTime() / 1000)}:f>`])
          : send('mod', COLOR.green, '✅ Timeout removed', [`${target} ${by}`]);
      }
      case AuditLogEvent.MemberRoleUpdate: {
        const added = entry.changes.find((item) => item.key === '$add')?.new ?? [];
        const removed = entry.changes.find((item) => item.key === '$remove')?.new ?? [];
        return send('mod', COLOR.blue, '🎭 Roles changed', [
          `${target} ${by}`,
          added.length ? `**Added** ${added.map((role) => `<@&${role.id}>`).join(' ')}` : null,
          removed.length ? `**Removed** ${removed.map((role) => `<@&${role.id}>`).join(' ')}` : null,
        ]);
      }
      case AuditLogEvent.ChannelCreate: return send('server', COLOR.green, '📁 Channel created', [`<#${entry.targetId}> ${by}`]);
      case AuditLogEvent.ChannelDelete: return send('server', COLOR.red, '📁 Channel deleted', [`\`#${entry.changes.find((item) => item.key === 'name')?.old ?? entry.targetId}\` ${by}`]);
      case AuditLogEvent.RoleCreate: return send('server', COLOR.green, '🏷️ Role created', [`<@&${entry.targetId}> ${by}`]);
      case AuditLogEvent.RoleDelete: return send('server', COLOR.red, '🏷️ Role deleted', [`\`${entry.changes.find((item) => item.key === 'name')?.old ?? entry.targetId}\` ${by}`]);
      case AuditLogEvent.MessageBulkDelete: return send('server', COLOR.red, '🧹 Messages bulk deleted', [`${entry.extra?.count ?? 'Several'} messages in <#${entry.targetId}> ${by}`]);
      default: return undefined;
    }
  },
};
