'use strict';

const { Settings } = require('../models');

/**
 * Guild settings are read on nearly every interaction, so they are cached in
 * memory for a short window. The TTL is deliberately small: a config change
 * should feel immediate.
 */
const CACHE_TTL_MS = 30_000;
const cache = new Map(); // guildId → { value, expiresAt }

async function getSettings(guildId, { fresh = false } = {}) {
  if (!guildId) return null;

  if (!fresh) {
    const hit = cache.get(guildId);
    if (hit && hit.expiresAt > Date.now()) return hit.value;
  }

  const settings = await Settings.findOne({ guildId });
  cache.set(guildId, { value: settings, expiresAt: Date.now() + CACHE_TTL_MS });
  return settings;
}

/** Create the settings row on first write. */
async function updateSettings(guildId, patch) {
  const settings = await Settings.upsert(guildId, patch);
  cache.set(guildId, { value: settings, expiresAt: Date.now() + CACHE_TTL_MS });
  return settings;
}

const invalidate = (guildId) => cache.delete(guildId);

/** The channel picks are posted to, honouring the legacy field name. */
const playsChannelId = (settings) => settings?.playsChannelId || settings?.logsChannelId || null;

module.exports = { getSettings, updateSettings, invalidate, playsChannelId };
