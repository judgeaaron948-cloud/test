'use strict';

/**
 * Building blocks for Components V2 messages, so every card shares one look:
 *
 *   ## <icon> Title                 head(): one icon, the command's own
 *   -# meta · meta
 *   ─────────
 *   -# SECTION                      block(): a small uppercase label
 *   <tile> **Name** · numbers       one tile per row at most
 *   ─────────
 *   [menus] [buttons]
 *   -# source · updated 2m ago      foot()
 *
 * A container has no colour bar unless the colour is the message: a graded
 * result, or a notice that something worked, needs care, or failed.
 *
 * Discord allows 40 components and 4000 characters of text per message;
 * `check()` reports a payload that would break either.
 */

const {
  ActionRowBuilder,
  AttachmentBuilder,
  ContainerBuilder,
  FileBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  SectionBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  TextDisplayBuilder,
  ThumbnailBuilder,
} = require('discord.js');

const emoji = require('./emoji');
const { COLORS } = require('../config/constants');

const MAX_COMPONENTS = 40;
const MAX_TEXT = 4000;

const textDisplay = (content) => new TextDisplayBuilder().setContent(emoji.text(String(content)).slice(0, MAX_TEXT));

const present = (line) => line !== null && line !== undefined && line !== false && line !== '';

class Card {
  /** @param {number|null} [accent] colour bar; none by default */
  constructor(accent = null) {
    this.container = new ContainerBuilder();
    if (accent !== null && accent !== undefined) this.container.setAccentColor(accent);
    this.files = [];
  }

  /** A block of markdown. Empty input adds nothing. */
  text(...lines) {
    const content = lines.flat().filter((line) => line !== null && line !== undefined && line !== false).join('\n');
    if (content.trim()) this.container.addTextDisplayComponents(textDisplay(content));
    return this;
  }

  /**
   * The card's title: `## icon Title` over a `-#` meta line, with an
   * optional thumbnail on the right. `meta` may be a list, joined with dots.
   */
  head(title, { icon = null, meta = null, thumbnail = null, thumbnailAlt = null } = {}) {
    const metaLine = [meta].flat().filter(present).join(' · ');
    const content = [`## ${icon ? `${icon} ` : ''}${title}`, metaLine ? `-# ${metaLine}` : null].filter(Boolean).join('\n');
    return this.section(content, { thumbnail, thumbnailAlt });
  }

  /** A labelled block: a small uppercase label over its lines. No lines, no block. */
  block(label, ...lines) {
    const body = lines.flat().filter(present);
    if (!body.length) return this;
    return this.text(`-# ${String(label).toUpperCase()}`, body);
  }

  /** The closing line: where the numbers come from and when they were read. */
  foot(...parts) {
    const line = parts.flat().filter(present).join(' · ');
    return line ? this.text(`-# ${line}`) : this;
  }

  /** Text with a thumbnail or a button on the right. */
  section(content, { thumbnail = null, thumbnailAlt = null, button = null } = {}) {
    if (!thumbnail && !button) return this.text(content);
    const section = new SectionBuilder().addTextDisplayComponents(textDisplay(content));
    if (button) section.setButtonAccessory(button);
    else {
      const thumb = new ThumbnailBuilder().setURL(thumbnail);
      if (thumbnailAlt) thumb.setDescription(String(thumbnailAlt).slice(0, 1024));
      section.setThumbnailAccessory(thumb);
    }
    this.container.addSectionComponents(section);
    return this;
  }

  divider({ visible = true, large = false } = {}) {
    this.container.addSeparatorComponents(new SeparatorBuilder()
      .setDivider(visible)
      .setSpacing(large ? SeparatorSpacingSize.Large : SeparatorSpacingSize.Small));
    return this;
  }

  /** An image already attached to the message (`attachment://name`) or at a URL, shown full width. */
  mediaUrl(url, alt = null) {
    if (!url) return this;
    const item = new MediaGalleryItemBuilder().setURL(url);
    if (alt) item.setDescription(String(alt).slice(0, 1024));
    this.container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(item));
    return this;
  }

  /** An attached PNG shown full width. */
  image(buffer, name, alt = null) {
    if (!buffer) return this;
    this.files.push(new AttachmentBuilder(buffer, { name }));
    const item = new MediaGalleryItemBuilder().setURL(`attachment://${name}`);
    if (alt) item.setDescription(String(alt).slice(0, 1024));
    this.container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(item));
    return this;
  }

  /** An attached file, shown inside the card as a download. */
  file(buffer, name) {
    if (!buffer) return this;
    this.files.push(new AttachmentBuilder(buffer, { name }));
    this.container.addFileComponents(new FileBuilder().setURL(`attachment://${name}`));
    return this;
  }

  /** A row of buttons, or one select menu. Empty rows are skipped. A built row is added as it is. */
  row(...parts) {
    const items = parts.flat().filter(Boolean);
    if (items.length === 1 && items[0] instanceof ActionRowBuilder) {
      this.container.addActionRowComponents(items[0]);
    } else if (items.length) {
      this.container.addActionRowComponents(new ActionRowBuilder().addComponents(...items));
    }
    return this;
  }

  /**
   * For editing a message or a deferred reply: only the V2 flag (visibility
   * is fixed when a reply is first sent), and no `files` key unless there
   * are new files, because discord.js reads `files: []` as "delete every
   * attachment".
   */
  toEdit() {
    const { files, flags, ...rest } = this.toMessage();
    return { ...rest, flags: MessageFlags.IsComponentsV2, ...(files.length ? { files } : {}) };
  }

  /** The message payload. */
  toMessage({ ephemeral = false } = {}) {
    return {
      components: [this.container],
      files: this.files,
      flags: MessageFlags.IsComponentsV2 | (ephemeral ? MessageFlags.Ephemeral : 0),
      allowedMentions: { parse: [] },
    };
  }
}

const card = (accent) => new Card(accent);

// Info has no colour bar: only a result or an outcome gets a colour.
const NOTICE = {
  info: { accent: null, icon: 'ℹ️' },
  success: { accent: COLORS.success, icon: '✅' },
  warning: { accent: COLORS.warning, icon: '⚠️' },
  error: { accent: COLORS.error, icon: '❌' },
};

/** Text that already opens with an emoji keeps it instead of getting a second one. */
const LEADING_EMOJI = /^(?:<a?:\w+:\d+>|\p{Extended_Pictographic})/u;

/**
 * How a short notice reads, in V2 and in an embed alike: `### icon Title`
 * over the message, or `icon message` when there is no title.
 */
function noticeText(message, { icon, title = null }) {
  const body = String(message ?? '');
  if (title) return `### ${icon} ${title}${body ? `\n${body}` : ''}`;
  return LEADING_EMOJI.test(body) ? body : `${icon} ${body}`;
}

/** A short message in the V2 style, for views that must stay V2. */
function notice(message, { kind = 'info', title = null } = {}) {
  const { accent, icon } = NOTICE[kind] ?? NOTICE.info;
  return card(accent).text(noticeText(message, { icon, title }));
}

/** Problems Discord would reject this payload for: component count and text length. */
function check(payload) {
  let count = 0;
  let text = 0;
  const ids = [];
  const walk = (node) => {
    count += 1;
    if (node.type === 10) text += node.content.length;
    if (node.custom_id) ids.push(node.custom_id);
    for (const child of node.components ?? []) walk(child);
    if (node.accessory) walk(node.accessory);
  };
  for (const part of payload.components ?? []) walk(part.toJSON ? part.toJSON() : part);

  const problems = [];
  if (count > MAX_COMPONENTS) problems.push(`${count} components (limit ${MAX_COMPONENTS})`);
  if (text > MAX_TEXT) problems.push(`${text} characters of text (limit ${MAX_TEXT})`);
  const long = ids.find((id) => id.length > 100);
  if (long) problems.push(`custom ID over 100 characters: ${long}`);
  if (new Set(ids).size !== ids.length) problems.push('duplicate custom IDs');
  return { count, text, ids, problems };
}

module.exports = { Card, card, notice, noticeText, NOTICE, check, MAX_COMPONENTS, MAX_TEXT };
