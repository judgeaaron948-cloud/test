'use strict';

/**
 * discord.js builders that draw with the bot's own emoji (see lib/emoji.js).
 *
 * - Titles, descriptions and fields: Unicode emoji become the custom tiles.
 * - Footers, authors, button and option labels, placeholders: Discord shows
 *   these as plain text, so emoji are removed instead.
 * - Buttons get the white icon; select menu options get the tile.
 *
 * A swap never pushes a value past Discord's length limits: if it would, the
 * original text is kept.
 */

const djs = require('discord.js');
const emoji = require('./emoji');

const LIMITS = { title: 256, description: 4096, name: 256, value: 1024, embed: 6000 };

const list = (items) => (items.length === 1 && Array.isArray(items[0]) ? items[0] : items);
const fences = (text) => (text.match(/```/g) ?? []).length;

/**
 * Swap the emoji in one piece of text. A custom emoji is ~30 characters to a
 * Unicode emoji's 2, so a long list can outgrow its limit: then whole lines
 * are kept while they fit (the code already cut the list to size before),
 * and if that cannot be done cleanly the original text is used.
 */
function fit(value, max) {
  if (typeof value !== 'string') return value;
  const swapped = emoji.text(value);
  if (swapped.length <= max) return swapped;

  const kept = [];
  let length = 0;
  for (const line of swapped.split('\n')) {
    const next = length + (kept.length ? 1 : 0) + line.length;
    if (next > max) break;
    kept.push(line);
    length = next;
  }
  const text = kept.join('\n');
  return kept.length > 1 && fences(text) % 2 === 0 ? text : value;
}

const field = (data) => ({ ...data, name: fit(data.name, LIMITS.name), value: fit(data.value, LIMITS.value) });

const embedLength = (json) => [json.title, json.description, json.footer?.text, json.author?.name,
  ...(json.fields ?? []).flatMap((item) => [item.name, item.value])].reduce((sum, part) => sum + (part?.length ?? 0), 0);

class EmbedBuilder extends djs.EmbedBuilder {
  constructor(data = {}) {
    super(data);
    // The text as written, used if the swapped embed outgrows Discord's 6000 total.
    this.plain = { title: data.title, description: data.description, fields: [...(data.fields ?? [])] };
  }

  setTitle(title) {
    this.plain.title = title;
    return super.setTitle(fit(title, LIMITS.title));
  }

  setDescription(description) {
    this.plain.description = description;
    return super.setDescription(fit(description, LIMITS.description));
  }

  addFields(...fields) {
    const items = list(fields);
    this.plain.fields.push(...items);
    return super.addFields(items.map(field));
  }

  setFields(...fields) {
    return this.spliceFields(0, this.data.fields?.length ?? 0, ...list(fields));
  }

  spliceFields(index, deleteCount, ...fields) {
    this.plain.fields.splice(index, deleteCount, ...fields);
    return super.spliceFields(index, deleteCount, ...fields.map(field));
  }

  toJSON() {
    const json = super.toJSON();
    if (embedLength(json) <= LIMITS.embed) return json;
    return {
      ...json,
      title: this.plain.title ?? json.title,
      description: this.plain.description ?? json.description,
      fields: json.fields ? this.plain.fields.map((item) => ({ ...item })) : json.fields,
    };
  }

  setFooter(options) {
    return super.setFooter(options && { ...options, text: emoji.strip(options.text) });
  }

  setAuthor(options) {
    return super.setAuthor(options && { ...options, name: emoji.strip(options.name) });
  }
}

class ButtonBuilder extends djs.ButtonBuilder {
  setEmoji(value) {
    return super.setEmoji(emoji.forButton(value));
  }

  setLabel(label) {
    return super.setLabel(emoji.strip(label));
  }
}

class StringSelectMenuOptionBuilder extends djs.StringSelectMenuOptionBuilder {
  setEmoji(value) {
    return super.setEmoji(emoji.forOption(value));
  }

  setLabel(label) {
    return super.setLabel(emoji.strip(label));
  }

  setDescription(description) {
    return super.setDescription(emoji.strip(description));
  }
}

/** Options may arrive as builders or plain objects; both get the same treatment. */
function option(value) {
  const data = djs.isJSONEncodable(value) ? value.toJSON() : { ...value };
  data.label = emoji.strip(data.label);
  if (data.description) data.description = emoji.strip(data.description);
  if (data.emoji) data.emoji = emoji.forOption(data.emoji);
  return data;
}

class StringSelectMenuBuilder extends djs.StringSelectMenuBuilder {
  setPlaceholder(placeholder) {
    return super.setPlaceholder(emoji.strip(placeholder));
  }

  addOptions(...options) {
    return super.addOptions(list(options).map(option));
  }

  setOptions(...options) {
    return super.setOptions(list(options).map(option));
  }
}

module.exports = { EmbedBuilder, ButtonBuilder, StringSelectMenuBuilder, StringSelectMenuOptionBuilder };
