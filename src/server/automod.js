'use strict';

/**
 * Anti-spam with Discord's own AutoMod, so it works even when the bot is
 * offline and never needs to read messages itself. Rules are matched by name,
 * so running this again updates them instead of adding copies. Rules someone
 * else created are left alone.
 */

const { Routes } = require('discord.js');

const TRIGGER = { KEYWORD: 1, SPAM: 3, KEYWORD_PRESET: 4, MENTION_SPAM: 5 };
const ACTION = { BLOCK: 1, ALERT: 2, TIMEOUT: 3 };
const PRESET = { SEXUAL_CONTENT: 2, SLURS: 3 };
const ONE_PER_GUILD = new Set([TRIGGER.SPAM, TRIGGER.KEYWORD_PRESET, TRIGGER.MENTION_SPAM]);

function desiredRules({ alertChannelId, exemptRoles = [] }) {
  const alert = alertChannelId ? [{ type: ACTION.ALERT, metadata: { channel_id: alertChannelId } }] : [];
  const block = (message) => ({ type: ACTION.BLOCK, metadata: message ? { custom_message: message } : {} });
  const base = { event_type: 1, enabled: true, exempt_roles: exemptRoles.slice(0, 20), exempt_channels: [] };

  return [
    { ...base, name: 'BetBuddies · Spam', trigger_type: TRIGGER.SPAM, actions: [block(), ...alert] },
    {
      ...base,
      name: 'BetBuddies · Mention spam',
      trigger_type: TRIGGER.MENTION_SPAM,
      trigger_metadata: { mention_total_limit: 5, mention_raid_protection_enabled: true },
      actions: [block('Too many mentions in one message.'), ...alert, { type: ACTION.TIMEOUT, metadata: { duration_seconds: 600 } }],
    },
    {
      ...base,
      name: 'BetBuddies · Invite links',
      trigger_type: TRIGGER.KEYWORD,
      trigger_metadata: { regex_patterns: ['(?:discord(?:app)?\\.com/invite|discord\\.gg)/[a-z0-9-]+'] },
      actions: [block('Server invites aren\'t allowed here. Ask staff if you want to share one.'), ...alert],
    },
    {
      ...base,
      name: 'BetBuddies · Slurs and explicit content',
      trigger_type: TRIGGER.KEYWORD_PRESET,
      trigger_metadata: { presets: [PRESET.SEXUAL_CONTENT, PRESET.SLURS] },
      actions: [block(), ...alert],
    },
  ];
}

async function ensureRules(rest, guildId, { alertChannelId, exemptRoles, apply = true, log = () => {} }) {
  const existing = await rest.get(Routes.guildAutoModerationRules(guildId));
  const results = [];

  for (const rule of desiredRules({ alertChannelId, exemptRoles })) {
    const ours = existing.find((item) => item.name === rule.name);
    const taken = !ours && ONE_PER_GUILD.has(rule.trigger_type) && existing.find((item) => item.trigger_type === rule.trigger_type);

    if (taken) {
      results.push({ name: rule.name, op: 'skip', detail: `"${taken.name}" already covers this` });
    } else if (ours) {
      if (apply) {
        const { trigger_type: _type, ...editable } = rule;
        await rest.patch(Routes.guildAutoModerationRule(guildId, ours.id), { body: editable, reason: 'BetBuddies anti-spam' });
      }
      results.push({ name: rule.name, op: 'update' });
    } else {
      if (apply) await rest.post(Routes.guildAutoModerationRules(guildId), { body: rule, reason: 'BetBuddies anti-spam' });
      results.push({ name: rule.name, op: 'create' });
    }
    const last = results.at(-1);
    log(`${apply ? '✔' : '·'} ${last.op} automod ${last.name}${last.detail ? ` (${last.detail})` : ''}`);
  }
  return results;
}

module.exports = { ensureRules, desiredRules };
