'use strict';

/**
 * The server's visual system: the same palette as the website, one footer
 * style, and the header artwork in assets/discord.
 *
 * Panels lead with an image-only embed carrying the artwork, so the art sits
 * above the content instead of under it.
 */

const fs = require('node:fs');
const path = require('node:path');
const { EmbedBuilder } = require('../lib/ui');

// The logo's reds, plus the result colours the website uses.
const COLOR = {
  crimson: 0xd42735,
  crimsonDeep: 0xcc244c,
  amber: 0xf5b942,
  green: 0x3ddc84,
  red: 0xff5a5f,
  blue: 0x5b8def,
  grey: 0x8b8d97,
};

const ART_DIR = path.join(__dirname, '..', '..', 'assets', 'discord');

/** Artwork file for a panel, or null when it has not been rendered. */
function art(name) {
  const file = path.join(ART_DIR, `${name}.png`);
  if (!fs.existsSync(file)) return null;
  return { name: `${name}.png`, data: fs.readFileSync(file) };
}

/** An embed in the house style. */
function embed({ color = COLOR.crimson, section, iconURL } = {}) {
  const built = new EmbedBuilder().setColor(color);
  if (section) built.setFooter({ text: `BetBuddies • ${section}`, iconURL: iconURL ?? undefined });
  return built;
}

/** The image-only header embed that tops a panel. */
const header = (file, color = COLOR.crimson) => new EmbedBuilder().setColor(color).setImage(`attachment://${file.name}`);

/** Guild icon URL from a raw API guild or a discord.js Guild. */
function guildIcon(guild) {
  if (!guild) return null;
  if (typeof guild.iconURL === 'function') return guild.iconURL({ size: 128 });
  return guild.icon ? `https://cdn.discordapp.com/icons/${guild.id}/${guild.icon}.png?size=128` : null;
}

/** `<#id>` for a configured channel, or a readable fallback. */
const channel = (config, key, fallback = `#${key.replace(/_/g, '-')}`) =>
  (config.channels?.[key] ? `<#${config.channels[key]}>` : `\`${fallback}\``);

/** `<@&id>` for a configured role, or its name. */
const role = (config, key, fallback) => (config.roles?.[key] ? `<@&${config.roles[key]}>` : `\`${fallback ?? key}\``);

/** A field-sized spacer, to lay inline fields out two to a row. */
const spacer = () => ({ name: '\u200b', value: '\u200b', inline: true });

module.exports = { COLOR, art, embed, header, guildIcon, channel, role, spacer, ART_DIR };
