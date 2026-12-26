'use strict';

/**
 * Posting a pick from the dashboard. It is checked by the same rules as
 * /betslip and /parlay, saved the same way, and posted as the same card with
 * the same buttons, so a pick looks and grades the same wherever it came from.
 */

const crypto = require('node:crypto');
const { ChannelType } = require('discord.js');
const { Betslip, Capper } = require('../models');
const {
  STATUS, SPORT_MAP, PLATFORM_MAP, BET_TYPE_MAP, CONFIDENCE_MAP,
} = require('../config/constants');
const odds = require('../lib/odds');
const fmt = require('../lib/format');
const stats = require('../lib/stats');
const pickCard = require('../lib/pickCard');
const { getSettings, playsChannelId } = require('../lib/settings');
const { missingChannelPermissions } = require('../lib/permissions');
const { MAX_IMAGE_BYTES } = require('../lib/attachments');
const { HttpError } = require('./http');
const logger = require('../lib/logger').child('dashboard');

const MAX_LEGS = 12;
const MULTI_LEG = new Set(['Parlay', 'Same Game Parlay', 'Teaser', 'Round Robin']);

// The first bytes of each image type the screenshot may be.
const IMAGE_TYPES = [
  { ext: 'png', mime: 'image/png', test: (b) => b.length > 8 && b[0] === 0x89 && b.toString('ascii', 1, 4) === 'PNG' },
  { ext: 'jpg', mime: 'image/jpeg', test: (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { ext: 'gif', mime: 'image/gif', test: (b) => b.length > 6 && b.toString('ascii', 0, 4) === 'GIF8' },
  { ext: 'webp', mime: 'image/webp', test: (b) => b.length > 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP' },
];

const text = (value, max) => String(value ?? '').trim().slice(0, max);

/**
 * A screenshot sent as a data URL. The type is read from the bytes, not
 * trusted from the browser.
 * @returns {{ buffer: Buffer, ext: string } | null}
 */
function readImage(dataUrl) {
  if (dataUrl === null || dataUrl === undefined || dataUrl === '') return null;
  const match = /^data:image\/[a-z0-9.+-]+;base64,([a-z0-9+/=\s]+)$/i.exec(String(dataUrl));
  if (!match) throw new HttpError(400, 'The screenshot must be a PNG, JPG, GIF or WebP image.');
  const buffer = Buffer.from(match[1], 'base64');
  if (!buffer.length) throw new HttpError(400, 'The screenshot is empty.');
  if (buffer.length > MAX_IMAGE_BYTES) throw new HttpError(400, 'The screenshot is larger than 8 MB. Compress it and try again.');
  const type = IMAGE_TYPES.find((candidate) => candidate.test(buffer));
  if (!type) throw new HttpError(400, 'The screenshot must be a PNG, JPG, GIF or WebP image.');
  return { buffer, ext: type.ext };
}

/**
 * Check a pick from the form. Throws an HttpError naming the first problem.
 * @returns {object} the pick, ready to save
 */
function validatePick(input = {}) {
  const fail = (message) => { throw new HttpError(400, message); };

  const platform = text(input.platform, 40);
  const sport = text(input.sport, 40);
  let betType = text(input.betType, 40);
  const confidence = text(input.confidence, 20) || 'standard';
  if (!PLATFORM_MAP[platform]) fail('Choose the sportsbook.');
  if (!SPORT_MAP[sport]) fail('Choose the sport.');
  if (!BET_TYPE_MAP[betType]) fail('Choose the bet type.');
  if (!CONFIDENCE_MAP[confidence]) fail('Choose how confident you are.');

  const title = text(input.title, 100);
  const description = text(input.description, 1000);
  if (!title) fail('Add the game or event.');
  if (!description) fail('Add the pick and your reasoning.');

  const units = odds.parseUnits(String(input.units ?? '').trim());
  if (units === null) fail('The stake must be a positive number of units, up to 100.');

  const legs = Array.isArray(input.legs) ? input.legs : [];
  if (legs.length > MAX_LEGS) fail(`A parlay can have up to ${MAX_LEGS} legs.`);
  if (legs.length === 1) fail('A parlay needs at least 2 legs. Remove the leg to post a single pick.');
  const cleanLegs = legs.map((leg, i) => {
    const legText = text(leg?.description, 100);
    const price = odds.parseAmericanOdds(String(leg?.odds ?? '').trim());
    if (!legText) fail(`Leg ${i + 1} needs a description.`);
    if (price === null) fail(`Leg ${i + 1} has an odds value that is not valid. Use American odds like -110 or +150.`);
    return { description: legText, americanOdds: odds.formatAmerican(price) };
  });

  let american;
  if (cleanLegs.length) {
    american = odds.parlayOdds(cleanLegs.map((leg) => leg.americanOdds));
    if (!MULTI_LEG.has(betType)) betType = 'Parlay';
  } else {
    american = odds.parseAmericanOdds(String(input.odds ?? '').trim());
    if (american === null) fail('The odds are not valid. Use American odds like -110 or +150, or decimal like 1.91.');
  }

  let betslipLink = null;
  const rawLink = text(input.betslipLink, 400);
  if (rawLink) {
    try {
      const parsed = new URL(rawLink);
      if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('protocol');
      betslipLink = parsed.toString();
    } catch {
      fail('The betslip link must be a full URL starting with http:// or https://.');
    }
  }

  return {
    platform,
    sport,
    betType,
    confidence,
    title,
    description,
    units,
    americanOdds: odds.formatAmerican(american),
    decimalOdds: odds.americanToDecimal(american),
    betslipLink,
    legs: cleanLegs,
  };
}

/**
 * Save the pick and post it in the plays channel.
 * @returns {Promise<{ bet: object, url: string, channel: object }>}
 */
async function publish({ client, guildId, userId, access, pick, image = null }) {
  const guild = client.guilds.cache.get(guildId);
  if (!guild) throw new HttpError(404, 'BetBuddies is not in that server any more.');
  const settings = await getSettings(guildId, { fresh: true });

  const channelId = playsChannelId(settings);
  if (!channelId) {
    throw new HttpError(409, access.role === 'admin'
      ? 'No plays channel is set yet. Choose one in Settings first.'
      : 'No plays channel is set yet. Ask an admin to choose one.');
  }
  const channel = guild.channels.cache.get(channelId) ?? await guild.channels.fetch(channelId).catch(() => null);
  if (!channel?.isTextBased?.()) throw new HttpError(409, 'The plays channel no longer exists. An admin can choose a new one in Settings.');
  const missing = missingChannelPermissions(channel, guild);
  if (missing.length) throw new HttpError(409, `BetBuddies cannot post in #${channel.name}: it is missing ${missing.join(', ')}.`);
  if (settings?.requireImage && !image) throw new HttpError(400, 'This server requires a slip screenshot with every pick.');

  const [user, capper] = await Promise.all([
    client.users.fetch(userId),
    access.capper ? Promise.resolve(access.capper) : Capper.findOne({ guildId, userId }),
  ]);

  const bet = await Betslip.create({
    guildId,
    capperId: userId,
    capperName: capper?.displayName || capper?.username || user.globalName || user.username,
    messageId: `pending-web-${crypto.randomUUID()}`,
    channelId: channel.id,
    platform: pick.platform,
    sport: pick.sport,
    betType: pick.betType,
    confidence: pick.confidence,
    title: pick.title,
    description: pick.description,
    units: pick.units,
    americanOdds: pick.americanOdds,
    decimalOdds: pick.decimalOdds,
    betslipLink: pick.betslipLink,
    legs: pick.legs,
    imageUrl: null,
    imageName: image ? `slip.${image.ext}` : null,
    status: STATUS.PENDING,
  });

  let posted;
  try {
    const payload = pickCard.postPayload(bet, { capperUser: user, settings });
    if (image) payload.files = [{ attachment: image.buffer, name: bet.imageName }];
    posted = await channel.send(payload);
  } catch (error) {
    // Never leave a saved pick behind that nobody can see.
    await Betslip.deleteById(bet.id).catch(() => {});
    logger.warn(`Dashboard pick by ${userId} in ${guildId} was not posted: ${error.message}`);
    throw new HttpError(502, `Discord did not accept the pick (${error.message}). Nothing was saved.`);
  }

  bet.messageId = posted.id;
  const lasting = pickCard.postedImageUrl(posted);
  if (lasting) bet.imageUrl = lasting;
  await Betslip.save(bet);

  // Required lazily: hq pulls in the pick card, which needs the models loaded.
  require('../hq').pick(client, bet, { url: posted.url });
  if (settings?.autoThread && channel.type === ChannelType.GuildText) {
    await posted.startThread({ name: fmt.truncate(pick.title, 90), autoArchiveDuration: 1440 })
      .catch((error) => logger.debug('Thread creation skipped:', error.message));
  }
  await stats.syncCapperCache({ Capper, Betslip }, guildId, userId);
  logger.info(`${user.username} posted ${bet.id} from the dashboard (${pick.units}U @ ${pick.americanOdds})`);
  return { bet, url: posted.url, channel };
}

module.exports = { validatePick, readImage, publish, MAX_LEGS, MULTI_LEG };
