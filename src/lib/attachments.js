'use strict';

/** Slip screenshots attached to /betslip and /parlay. */

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

/**
 * Validate an optional image attachment before anything else happens.
 * The filename is normalised so `attachment://` references stay predictable.
 *
 * @returns {{ok: true, image: {url: string, name: string}|null} | {ok: false, reason: string}}
 */
function validateImage(attachment) {
  if (!attachment) return { ok: true, image: null };

  if (!attachment.contentType?.startsWith('image/')) {
    return { ok: false, reason: 'That attachment is not an image. Upload a PNG, JPG, GIF, or WebP.' };
  }
  if (attachment.size > MAX_IMAGE_BYTES) {
    return { ok: false, reason: 'That image is larger than 8 MB. Compress it and try again.' };
  }

  const extension = (attachment.name?.split('.').pop() || 'png').toLowerCase().replace(/[^a-z0-9]/g, '');
  return { ok: true, image: { url: attachment.url, name: `slip.${extension || 'png'}` } };
}

module.exports = { validateImage, MAX_IMAGE_BYTES };
