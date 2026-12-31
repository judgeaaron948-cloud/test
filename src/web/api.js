'use strict';

/**
 * The dashboard's JSON API. Every route checks the member's role in that
 * server through the bot (src/web/access.js) before it reads or changes
 * anything, and every change goes through the same code the commands use.
 */

const { ChannelType, PermissionFlagsBits } = require('discord.js');
const { Betslip, Capper } = require('../models');
const { STATUS, PERIODS, METRICS } = require('../config/constants');
const stats = require('../lib/stats');
const grading = require('../lib/grading');
const live = require('../lib/live');
const { getSettings, updateSettings, playsChannelId } = require('../lib/settings');
const { missingChannelPermissions, inviteUrl } = require('../lib/permissions');
const { avatarsFor } = require('../views/shared');
const { HttpError, readJson } = require('./http');
const { roleIn, forget, can, managesFromOAuth, SNOWFLAKE } = require('./access');
const serialize = require('./serialize');
const record = require('./record');
const { validatePick, readImage, publish } = require('./publish');
const votes = require('../lib/votes');
const logger = require('../lib/logger').child('dashboard');

/** The same daily top.gg vote the slash commands ask for. */
async function requireVote(ctx, found, action) {
  const verdict = await votes.check(ctx.session.userId, { guildId: found.guildId });
  if (!verdict.allowed) throw new HttpError(403, votes.lockMessage(action), { vote: votes.voteUrl(ctx.client) });
}

const PER_PAGE = 20;
const POST_LIMIT_BYTES = 12 * 1024 * 1024; // an 8 MB screenshot, base64 encoded
const REMINDER_HOURS = [0, 3, 6, 12, 24, 48, 72];
const POST_CHANNELS = [ChannelType.GuildText, ChannelType.GuildAnnouncement];
const PERIOD_VALUES = new Set(PERIODS.map((period) => period.value));
const METRIC_VALUES = new Set(METRICS.map((metric) => metric.value));
const STATUS_VALUES = new Set([STATUS.PENDING, STATUS.WIN, STATUS.LOSS, STATUS.PUSH]);
const SSE_PER_SESSION = 6;

const text = (value, max) => String(value ?? '').trim().slice(0, max);
const appId = (client) => client.application?.id ?? client.user?.id ?? process.env.CLIENT_ID;

/** Run `fn` over items, a few at a time. */
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next;
      next += 1;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/** The member's access to a server, or an error saying why there is none. */
async function access(ctx, { admin = false } = {}) {
  const guildId = ctx.params.guild;
  if (!SNOWFLAKE.test(guildId)) throw new HttpError(404, 'There is no such server.');
  const found = await roleIn(ctx.client, guildId, ctx.session.userId);
  if (!found.role) {
    const reasons = {
      'no-bot': 'BetBuddies is not in that server.',
      'not-member': 'You are not a member of that server.',
      inactive: 'Your capper profile in that server is deactivated. Ask an admin to add you again.',
    };
    throw new HttpError(403, reasons[found.reason] ?? 'You need to be an admin or a capper in that server.');
  }
  if (admin && found.role !== 'admin') throw new HttpError(403, 'Only server admins can do that.');
  return { ...found, guildId };
}

const avatarsOf = (client, ids) => avatarsFor(client, [...new Set(ids.filter(Boolean))], 64);

// ── Account ────────────────────────────────────────────────────────────────

async function me(ctx) {
  const { client, session } = ctx;
  // One read for every server the member is a registered capper in.
  const rows = await Capper.find({ userId: session.userId });
  const capperIn = new Map(rows.map((row) => [row.guildId, row]));
  const servers = (await mapLimit(session.guilds, 4, async (entry) => {
    const guild = client.guilds.cache.get(entry.id);
    if (guild) {
      const found = await roleIn(client, entry.id, session.userId);
      const capper = capperIn.get(entry.id);
      return found.role ? {
        ...serialize.guild(guild),
        role: found.role,
        botIn: true,
        capper: capper ? { active: capper.active !== false, public: Boolean(capper.publicSlug) } : null,
      } : null;
    }
    if (!managesFromOAuth(entry)) return null;
    return {
      id: entry.id,
      name: entry.name,
      icon: entry.icon ? `https://cdn.discordapp.com/icons/${entry.id}/${entry.icon}.webp?size=128` : null,
      role: 'admin',
      botIn: false,
      invite: `${inviteUrl(appId(client))}&guild_id=${entry.id}&disable_guild_select=true`,
    };
  })).filter(Boolean);

  const rank = (server) => (server.botIn ? 0 : 2) + (server.role === 'admin' ? 0 : 1);
  servers.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));

  return {
    user: { id: session.userId, name: session.username, avatar: serialize.userAvatar(session.userId, session.avatar, 128) },
    csrf: session.csrf,
    servers,
    bot: { name: client.user?.username ?? 'BetBuddies', avatar: client.user?.displayAvatarURL?.({ extension: 'webp', size: 128 }) ?? null },
    invite: inviteUrl(appId(client)),
  };
}

// ── Overview ───────────────────────────────────────────────────────────────

function checklist(guild, settings, cappers) {
  const plays = playsChannelId(settings);
  const channel = plays ? guild.channels.cache.get(plays) : null;
  const missing = channel ? missingChannelPermissions(channel, guild) : [];
  const results = settings?.resultsChannelId ? guild.channels.cache.get(settings.resultsChannelId) : null;
  const ping = settings?.pingRoleId ? guild.roles.cache.get(settings.pingRoleId) : null;
  const active = cappers.filter((capper) => capper.active).length;
  const remindersOn = settings?.reminderHours > 0 && settings?.reminderMode !== 'off';
  return [
    {
      key: 'plays',
      label: 'Plays channel',
      done: Boolean(channel) && !missing.length,
      detail: !plays ? 'Not set. Picks cannot be posted until it is.'
        : !channel ? 'The channel was deleted. Choose another.'
          : missing.length ? `#${channel.name}: BetBuddies is missing ${missing.join(', ')}`
            : `#${channel.name}`,
      page: 'settings',
    },
    {
      key: 'cappers',
      label: 'Cappers',
      done: active > 0 || Boolean(settings?.capperRoleId),
      detail: active ? `${active} active` : settings?.capperRoleId ? 'Everyone with the capper role' : 'Nobody can post picks yet.',
      page: 'cappers',
    },
    { key: 'results', label: 'Results channel', optional: true, done: Boolean(results), detail: results ? `#${results.name}` : 'Optional: graded results and recaps', page: 'settings' },
    { key: 'ping', label: 'Ping role', optional: true, done: Boolean(ping), detail: ping ? `@${ping.name}` : 'Optional: a role pinged on every new pick', page: 'settings' },
    { key: 'reminders', label: 'Grading reminders', optional: true, done: remindersOn, detail: remindersOn ? `After ${settings.reminderHours}h, by ${settings.reminderMode === 'channel' ? 'channel message' : 'DM'}` : 'Off', page: 'settings' },
  ];
}

async function overview(ctx) {
  const found = await access(ctx);
  const { client } = ctx;
  const { guild, guildId } = found;
  const [settings, cappers, bets] = await Promise.all([
    getSettings(guildId, { fresh: true }),
    Capper.find({ guildId }),
    Betslip.find({ guildId }, { order: 'desc' }),
  ]);
  const all = stats.computeStats(bets);
  const today = stats.computeStats(stats.filterByPeriod(bets, 'today'));
  const month = stats.filterByPeriod(bets, '30d');
  const top = stats.buildLeaderboard(cappers.filter((capper) => capper.active), month, { metric: 'profit', minBets: 1 })
    .filter((row) => row.stats.settled > 0)
    .slice(0, 5);
  const recent = bets.slice(0, 12);
  const avatars = await avatarsOf(client, [...recent.map((bet) => bet.capperId), ...top.map((row) => row.capper.userId)]);
  const plays = playsChannelId(settings);

  return {
    guild: serialize.guild(guild),
    role: found.role,
    stats: { all: serialize.statsOf(all), today: serialize.statsOf(today), month: serialize.statsOf(stats.computeStats(month)) },
    curve: record.curve(month),
    cappers: { active: cappers.filter((capper) => capper.active).length, total: cappers.length },
    plays: plays ? { id: plays, name: guild.channels.cache.get(plays)?.name ?? null } : null,
    recent: recent.map((bet) => serialize.pick(bet, { access: found, userId: ctx.session.userId, avatars })),
    top: top.map((row) => ({
      capper: { id: row.capper.userId, name: row.capper.displayName || row.capper.username, avatar: avatars.get(row.capper.userId) ?? serialize.defaultAvatar(row.capper.userId) },
      ...serialize.statsOf(row.stats),
    })),
    checklist: found.role === 'admin' ? checklist(guild, settings, cappers) : null,
  };
}

// ── Picks ──────────────────────────────────────────────────────────────────

async function listPicks(ctx) {
  const found = await access(ctx);
  const { client, query, session } = ctx;
  const period = PERIOD_VALUES.has(query.get('period')) ? query.get('period') : 'all';
  const status = STATUS_VALUES.has(query.get('status')) ? query.get('status') : null;
  const search = text(query.get('q'), 60).toLowerCase();

  const filter = { guildId: found.guildId, ...stats.periodQuery(period) };
  if (status) filter.status = status;
  // A capper sees their own picks; an admin sees everyone's, or one capper's.
  if (found.role !== 'admin') filter.capperId = session.userId;
  else if (SNOWFLAKE.test(query.get('capper') ?? '')) filter.capperId = query.get('capper');

  let bets = await Betslip.find(filter, { order: 'desc', limit: 2000 });
  if (search) bets = bets.filter((bet) => `${bet.title} ${bet.capperName ?? ''} ${bet.sport} ${bet.platform}`.toLowerCase().includes(search));

  const pages = Math.max(1, Math.ceil(bets.length / PER_PAGE));
  const page = Math.min(Math.max(1, Number(query.get('page')) || 1), pages);
  const shown = bets.slice((page - 1) * PER_PAGE, page * PER_PAGE);
  const avatars = await avatarsOf(client, shown.map((bet) => bet.capperId));
  const cappers = found.role === 'admin'
    ? (await Capper.find({ guildId: found.guildId })).map((capper) => ({ id: capper.userId, name: capper.displayName || capper.username }))
    : null;

  return {
    role: found.role,
    picks: shown.map((bet) => serialize.pick(bet, { access: found, userId: session.userId, avatars })),
    page,
    pages,
    total: bets.length,
    summary: serialize.statsOf(stats.computeStats(bets)),
    cappers,
  };
}

async function form(ctx) {
  const found = await access(ctx);
  const settings = await getSettings(found.guildId, { fresh: true });
  const plays = playsChannelId(settings);
  const channel = plays ? found.guild.channels.cache.get(plays) : null;
  const missing = channel ? missingChannelPermissions(channel, found.guild) : [];
  const [user, verdict] = await Promise.all([
    ctx.client.users.fetch(ctx.session.userId).catch(() => null),
    votes.check(ctx.session.userId, { guildId: found.guildId }),
  ]);
  return {
    role: found.role,
    vote: { needed: !verdict.allowed, url: votes.voteUrl(ctx.client), until: verdict.until ?? null },
    options: serialize.formOptions(),
    requireImage: Boolean(settings?.requireImage),
    unitValue: settings?.unitValue > 0 ? { value: settings.unitValue, symbol: settings.currencySymbol || '$' } : null,
    plays: { set: Boolean(plays), name: channel?.name ?? null, ok: Boolean(channel) && !missing.length, missing },
    me: {
      name: found.capper?.displayName || user?.globalName || user?.username || ctx.session.username,
      avatar: user?.displayAvatarURL?.({ extension: 'webp', size: 64 }) ?? serialize.userAvatar(ctx.session.userId, ctx.session.avatar),
    },
    pingRole: settings?.pingRoleId ? found.guild.roles.cache.get(settings.pingRoleId)?.name ?? null : null,
  };
}

async function createPick(ctx) {
  const found = await access(ctx);
  await requireVote(ctx, found, 'post picks');
  const body = await readJson(ctx.req, POST_LIMIT_BYTES);
  const pick = validatePick(body);
  const image = readImage(body.image);
  const { bet, url, channel } = await publish({ client: ctx.client, guildId: found.guildId, userId: ctx.session.userId, access: found, pick, image });
  return { ok: true, pick: serialize.pick(bet, { access: found, userId: ctx.session.userId }), url, channel: { id: channel.id, name: channel.name } };
}

async function loadPick(found, id) {
  const bet = await Betslip.findOne({ id, guildId: found.guildId });
  if (!bet) throw new HttpError(404, 'That pick no longer exists.');
  return bet;
}

async function gradePick(ctx) {
  const found = await access(ctx);
  const body = await readJson(ctx.req);
  const outcome = String(body.outcome ?? '');
  if (!grading.OUTCOMES.has(outcome)) throw new HttpError(400, 'Choose win, push or loss.');
  const bet = await loadPick(found, ctx.params.pick);
  if (!can.grade(found, bet, ctx.session.userId)) throw new HttpError(403, 'You can only grade your own picks.');
  if (bet.status !== STATUS.PENDING) throw new HttpError(409, 'That pick is already graded. An admin can undo it first.');

  const settings = await getSettings(found.guildId);
  const result = await grading.gradeBet({ bet, outcome, graderId: ctx.session.userId, client: ctx.client, settings });
  if (!result.ok) throw new HttpError(409, result.reason === 'already-graded' ? 'That pick is already graded.' : 'That pick could not be graded.');
  logger.info(`${ctx.session.username} graded ${bet.id} ${outcome} from the dashboard`);
  return { ok: true, pick: serialize.pick(result.bet, { access: found, userId: ctx.session.userId }), net: result.net };
}

async function undoPick(ctx) {
  const found = await access(ctx, { admin: true });
  const bet = await loadPick(found, ctx.params.pick);
  if (bet.status === STATUS.PENDING) throw new HttpError(409, 'That pick is still pending.');
  const settings = await getSettings(found.guildId);
  const result = await grading.undoGrade({ bet, graderId: ctx.session.userId, client: ctx.client, settings });
  if (!result.ok) throw new HttpError(409, 'That grade could not be undone.');
  logger.info(`${ctx.session.username} undid the grade on ${bet.id} from the dashboard`);
  return { ok: true, pick: serialize.pick(result.bet, { access: found, userId: ctx.session.userId }) };
}

async function deletePick(ctx) {
  const found = await access(ctx, { admin: true });
  const bet = await loadPick(found, ctx.params.pick);
  const message = await grading.fetchSlipMessage(ctx.client, bet);
  const messageDeleted = message ? await message.delete().then(() => true).catch(() => false) : false;
  await Betslip.deleteById(bet.id);
  await stats.syncCapperCache({ Capper, Betslip }, bet.guildId, bet.capperId);
  logger.warn(`${ctx.session.username} deleted ${bet.id} (${bet.status}) from the dashboard`);
  return { ok: true, messageDeleted, messageMissing: !message };
}

// ── Leaderboard ────────────────────────────────────────────────────────────

async function leaderboard(ctx) {
  const found = await access(ctx);
  const { query } = ctx;
  const period = PERIOD_VALUES.has(query.get('period')) ? query.get('period') : '30d';
  const metric = METRIC_VALUES.has(query.get('metric')) ? query.get('metric') : 'profit';
  const min = [1, 5, 10, 25].includes(Number(query.get('min'))) ? Number(query.get('min')) : 1;
  const [cappers, bets] = await Promise.all([
    Capper.find({ guildId: found.guildId, active: true }),
    Betslip.find({ guildId: found.guildId, ...stats.periodQuery(period) }),
  ]);
  const ranked = stats.buildLeaderboard(cappers, bets, { metric, minBets: min }).slice(0, 100);
  const avatars = await avatarsOf(ctx.client, ranked.map((row) => row.capper.userId));
  return {
    period,
    metric,
    min,
    periods: serialize.periods(),
    metrics: serialize.metrics(),
    rows: ranked.map((row, i) => ({
      rank: i + 1,
      capper: {
        id: row.capper.userId,
        name: row.capper.displayName || row.capper.username,
        tier: row.capper.tier ?? null,
        avatar: avatars.get(row.capper.userId) ?? serialize.defaultAvatar(row.capper.userId),
        me: row.capper.userId === ctx.session.userId,
      },
      ...serialize.statsOf(row.stats),
    })),
  };
}

// ── Cappers ────────────────────────────────────────────────────────────────

/** A public record page's address, or null while it is off. */
const publicUrl = (ctx, capper) => (capper?.publicSlug ? `${ctx.base}/c/${capper.publicSlug}` : null);

function capperJson(capper, avatars, ctx) {
  return {
    id: capper.userId,
    name: capper.displayName || capper.username,
    username: capper.username,
    displayName: capper.displayName ?? null,
    tier: capper.tier ?? null,
    active: capper.active !== false,
    publicUrl: publicUrl(ctx, capper),
    avatar: avatars.get(capper.userId) ?? serialize.defaultAvatar(capper.userId),
    record: `${capper.wins ?? 0}-${capper.losses ?? 0}${capper.pushes ? `-${capper.pushes}` : ''}`,
    profit: capper.profit ?? 0,
    roi: capper.roi ?? 0,
    winRate: capper.winRate ?? 0,
    picks: capper.totalBets ?? 0,
    pending: capper.pendingBets ?? 0,
    createdAt: capper.createdAt,
  };
}

async function listCappers(ctx) {
  const found = await access(ctx, { admin: true });
  const [cappers, settings] = await Promise.all([Capper.find({ guildId: found.guildId }, { order: 'profit' }), getSettings(found.guildId)]);
  const avatars = await avatarsOf(ctx.client, cappers.map((capper) => capper.userId));
  const role = settings?.capperRoleId ? found.guild.roles.cache.get(settings.capperRoleId) : null;
  return {
    cappers: cappers.map((capper) => capperJson(capper, avatars, ctx)),
    capperRole: role ? { id: role.id, name: role.name } : null,
    publicProfiles: settings?.publicProfiles !== false,
  };
}

/** HQ logs who did it; the dashboard has no channel, so none is given. */
const actor = (ctx, guildId) => ({ user: { id: ctx.session.userId, username: ctx.session.username }, guildId, channelId: null });

async function addCapper(ctx) {
  const found = await access(ctx, { admin: true });
  await requireVote(ctx, found, 'add cappers');
  const body = await readJson(ctx.req);
  const userId = String(body.userId ?? '');
  if (!SNOWFLAKE.test(userId)) throw new HttpError(400, 'Choose a member to add.');
  const member = await found.guild.members.fetch(userId).catch(() => null);
  if (!member) throw new HttpError(404, 'That member is not in this server.');
  if (member.user.bot) throw new HttpError(400, 'Bots cannot be cappers.');

  const displayName = text(body.displayName, 32) || null;
  const tier = text(body.tier, 24) || null;
  const existing = await Capper.findOne({ guildId: found.guildId, userId });
  if (existing?.active) throw new HttpError(409, `${existing.displayName || existing.username} is already a capper.`);
  if (existing) {
    existing.active = true;
    existing.username = member.user.username;
    if (displayName) existing.displayName = displayName;
    if (tier) existing.tier = tier;
    await Capper.save(existing);
  } else {
    await Capper.create({ guildId: found.guildId, userId, username: member.user.username, displayName, tier, addedBy: ctx.session.userId });
  }
  await stats.syncCapperCache({ Capper, Betslip }, found.guildId, userId);
  forget(found.guildId, userId);
  require('../hq').capper(ctx.client, actor(ctx, found.guildId), member.user, existing ? 'reactivated from the dashboard' : 'added from the dashboard');
  return { ok: true, reactivated: Boolean(existing) };
}

async function updateCapper(ctx) {
  const found = await access(ctx, { admin: true });
  const userId = ctx.params.user;
  if (!SNOWFLAKE.test(userId)) throw new HttpError(404, 'There is no such capper.');
  const capper = await Capper.findOne({ guildId: found.guildId, userId });
  if (!capper) throw new HttpError(404, 'There is no such capper.');
  const body = await readJson(ctx.req);
  const patch = {};
  if ('displayName' in body) patch.displayName = text(body.displayName, 32) || null;
  if ('tier' in body) patch.tier = text(body.tier, 24) || null;
  if ('active' in body) patch.active = Boolean(body.active);
  if (!Object.keys(patch).length) throw new HttpError(400, 'Nothing to change.');
  await Capper.update({ guildId: found.guildId, userId }, patch);
  forget(found.guildId, userId);
  if ('active' in patch && patch.active !== capper.active) {
    const user = await ctx.client.users.fetch(userId).catch(() => ({ id: userId, username: capper.username }));
    require('../hq').capper(ctx.client, actor(ctx, found.guildId), user, patch.active ? 'reactivated from the dashboard' : 'deactivated from the dashboard');
  }
  return { ok: true };
}

async function searchMembers(ctx) {
  const found = await access(ctx, { admin: true });
  const q = text(ctx.query.get('q'), 32);
  if (!q) return { members: [] };
  const [members, cappers] = await Promise.all([
    found.guild.members.search({ query: q, limit: 10 }).catch(() => new Map()),
    Capper.find({ guildId: found.guildId }),
  ]);
  const known = new Map(cappers.map((capper) => [capper.userId, capper]));
  return {
    members: [...members.values()].filter((member) => !member.user.bot).map((member) => ({
      id: member.id,
      name: member.displayName,
      username: member.user.username,
      avatar: member.displayAvatarURL({ extension: 'webp', size: 64 }),
      capper: known.has(member.id) ? (known.get(member.id).active ? 'active' : 'inactive') : null,
    })),
  };
}

// ── Profiles ───────────────────────────────────────────────────────────────

const BIO_MAX = 280;
const SLUG_TRIES = 5;

/** Where a capper's public page stands, for the capper and for admins. */
function publicState(ctx, capper, settings) {
  const allowed = settings?.publicProfiles !== false;
  const on = Boolean(capper.publicSlug);
  return { allowed, on, live: on && allowed && capper.active !== false, url: publicUrl(ctx, capper) };
}

/**
 * One capper's record: the same numbers as /capperstats, the curve, form,
 * splits and graded picks. Anyone who can open the server sees it, as anyone
 * there can run /capperstats; the public page's controls are only theirs.
 */
async function profile(ctx) {
  const found = await access(ctx);
  const userId = ctx.params.user === 'me' ? ctx.session.userId : ctx.params.user;
  if (!SNOWFLAKE.test(userId)) throw new HttpError(404, 'There is no such capper.');
  const own = userId === ctx.session.userId;
  const [capper, settings] = await Promise.all([Capper.findOne({ guildId: found.guildId, userId }), getSettings(found.guildId)]);
  if (!capper) {
    if (own) return { own, registered: false, role: found.role };
    throw new HttpError(404, 'That member is not a registered capper here.');
  }

  const period = record.periodOf(ctx.query.get('period'));
  const [bets, user] = await Promise.all([
    Betslip.find({ guildId: found.guildId, capperId: userId }, { order: 'desc' }),
    ctx.client.users.fetch(userId).catch(() => null),
  ]);
  return {
    own,
    registered: true,
    role: found.role,
    capper: {
      id: userId,
      name: capper.displayName || capper.username,
      username: capper.username,
      tier: capper.tier ?? null,
      bio: capper.bio ?? null,
      active: capper.active !== false,
      avatar: user?.displayAvatarURL?.({ extension: 'webp', size: 128 }) ?? serialize.defaultAvatar(userId),
      since: capper.createdAt,
    },
    record: record.buildRecord(bets, { period }),
    public: own || found.role === 'admin' ? publicState(ctx, capper, settings) : null,
    bioMax: BIO_MAX,
  };
}

/** A capper turns their public page on or off, or changes the bio it shows. */
async function updateProfile(ctx) {
  const found = await access(ctx);
  const body = await readJson(ctx.req);
  const fail = (message) => { throw new HttpError(400, message); };
  const where = { guildId: found.guildId, userId: ctx.session.userId };
  const capper = await Capper.findOne(where);
  if (!capper) throw new HttpError(409, 'Only registered cappers have a record page. Ask an admin to add you on the Cappers page.');
  if (capper.active === false) throw new HttpError(409, 'Your capper profile here is deactivated. Ask an admin to add you again.');

  const patch = {};
  if ('bio' in body) {
    if (body.bio !== null && typeof body.bio !== 'string') fail('The bio must be text.');
    const bio = String(body.bio ?? '').replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    if ([...bio].length > BIO_MAX) fail(`Keep the bio to ${BIO_MAX} characters.`);
    patch.bio = bio || null;
  }
  const settings = await getSettings(found.guildId, { fresh: true });
  if ('public' in body) {
    if (typeof body.public !== 'boolean') fail('Public takes true or false.');
    if (body.public && settings?.publicProfiles === false) {
      throw new HttpError(409, 'An admin has turned public record pages off for this server.');
    }
    if (body.public && !capper.publicSlug) patch.publicSlug = record.newSlug(capper.displayName || capper.username);
    if (!body.public) patch.publicSlug = null;
  }
  if (!('bio' in body) && !('public' in body)) fail('Nothing to change.');
  // Turning on a page that is already on keeps its link.
  if (!Object.keys(patch).length) return { ok: true, bio: capper.bio ?? null, public: publicState(ctx, capper, settings) };

  let saved = null;
  for (let attempt = 1; !saved; attempt += 1) {
    try {
      saved = await Capper.update(where, patch);
      if (!saved) throw new HttpError(404, 'Your capper profile no longer exists.');
    } catch (error) {
      // Two links can only collide by chance: draw another.
      if (error.code !== '23505' || !patch.publicSlug || attempt >= SLUG_TRIES) throw error;
      patch.publicSlug = record.newSlug(capper.displayName || capper.username);
    }
  }
  if ('publicSlug' in patch) {
    logger.info(`${ctx.session.username} turned their public record page ${patch.publicSlug ? 'on' : 'off'} in ${found.guild.name}`);
  }
  return { ok: true, bio: saved.bio ?? null, public: publicState(ctx, saved, settings) };
}

// ── Settings ───────────────────────────────────────────────────────────────

function settingsJson(settings) {
  return {
    playsChannelId: playsChannelId(settings),
    resultsChannelId: settings?.resultsChannelId ?? null,
    pingRoleId: settings?.pingRoleId ?? null,
    capperRoleId: settings?.capperRoleId ?? null,
    allowTailing: settings?.allowTailing !== false,
    requireImage: Boolean(settings?.requireImage),
    autoThread: Boolean(settings?.autoThread),
    reminderHours: settings && settings.reminderMode !== 'off' ? settings.reminderHours ?? 0 : 0,
    reminderMode: settings?.reminderMode === 'channel' ? 'channel' : 'dm',
    unitValue: settings?.unitValue ?? 0,
    currencySymbol: settings?.currencySymbol || '$',
    publicProfiles: settings?.publicProfiles !== false,
  };
}

async function getSettingsRoute(ctx) {
  const found = await access(ctx, { admin: true });
  const { guild } = found;
  const settings = await getSettings(found.guildId, { fresh: true });
  const position = (channel) => [channel.parent?.rawPosition ?? -1, channel.rawPosition ?? 0];
  const channels = [...guild.channels.cache.values()]
    .filter((channel) => POST_CHANNELS.includes(channel.type))
    .sort((a, b) => {
      const [pa, ca] = position(a);
      const [pb, cb] = position(b);
      return pa - pb || ca - cb;
    })
    .map((channel) => ({ id: channel.id, name: channel.name, parent: channel.parent?.name ?? null, missing: missingChannelPermissions(channel, guild) }));
  const roles = [...guild.roles.cache.values()]
    .filter((role) => role.id !== guild.id && !role.managed)
    .sort((a, b) => b.position - a.position)
    .map((role) => ({ id: role.id, name: role.name, color: role.hexColor === '#000000' ? null : role.hexColor, mentionable: role.mentionable }));
  return {
    settings: settingsJson(settings),
    channels,
    roles,
    reminderHours: REMINDER_HOURS,
    canMentionEveryone: guild.members.me?.permissions?.has(PermissionFlagsBits.MentionEveryone) ?? false,
  };
}

async function patchSettings(ctx) {
  const found = await access(ctx, { admin: true });
  const { guild } = found;
  const body = await readJson(ctx.req);
  const fail = (message) => { throw new HttpError(400, message); };
  const patch = {};
  const warnings = [];

  const channelFor = (id, label) => {
    const channel = guild.channels.cache.get(String(id));
    if (!channel || !POST_CHANNELS.includes(channel.type)) fail(`Choose a text channel in this server for the ${label}.`);
    const missing = missingChannelPermissions(channel, guild);
    if (missing.length) fail(`BetBuddies cannot post in #${channel.name}. Give it ${missing.join(', ')} there first.`);
    return channel.id;
  };
  const roleFor = (id, label) => {
    const role = guild.roles.cache.get(String(id));
    if (!role || role.id === guild.id || role.managed) fail(`Choose a role in this server for the ${label}.`);
    return role;
  };

  if ('playsChannelId' in body) {
    if (!body.playsChannelId) fail('Picks need a plays channel, so it cannot be cleared.');
    const id = channelFor(body.playsChannelId, 'plays channel');
    // The legacy field stays in step so an older running instance still works.
    patch.playsChannelId = id;
    patch.logsChannelId = id;
  }
  if ('resultsChannelId' in body) patch.resultsChannelId = body.resultsChannelId ? channelFor(body.resultsChannelId, 'results channel') : null;
  if ('pingRoleId' in body) {
    if (body.pingRoleId) {
      const role = roleFor(body.pingRoleId, 'ping role');
      const canMentionEveryone = guild.members.me?.permissions?.has(PermissionFlagsBits.MentionEveryone) ?? false;
      if (!role.mentionable && !canMentionEveryone) {
        warnings.push(`@${role.name} is not mentionable and BetBuddies lacks Mention Everyone, so the ping may not notify anyone.`);
      }
      patch.pingRoleId = role.id;
    } else patch.pingRoleId = null;
  }
  if ('capperRoleId' in body) patch.capperRoleId = body.capperRoleId ? roleFor(body.capperRoleId, 'capper role').id : null;
  for (const key of ['allowTailing', 'requireImage', 'autoThread', 'publicProfiles']) {
    if (key in body) {
      if (typeof body[key] !== 'boolean') fail('Switches take true or false.');
      patch[key] = body[key];
    }
  }
  if ('reminderHours' in body || 'reminderMode' in body) {
    const current = await getSettings(found.guildId, { fresh: true });
    const hours = 'reminderHours' in body ? Number(body.reminderHours) : (current?.reminderMode === 'off' ? 0 : current?.reminderHours ?? 0);
    if (!REMINDER_HOURS.includes(hours)) fail(`Reminders can be ${REMINDER_HOURS.filter(Boolean).join(', ')} hours, or off.`);
    const mode = 'reminderMode' in body ? body.reminderMode : (current?.reminderMode === 'channel' ? 'channel' : 'dm');
    if (!['dm', 'channel'].includes(mode)) fail('Reminders go by DM or to the results channel.');
    patch.reminderHours = hours;
    patch.reminderMode = hours === 0 ? 'off' : mode;
  }
  if ('unitValue' in body) {
    const value = Number(body.unitValue);
    if (!Number.isFinite(value) || value < 0 || value > 1_000_000) fail('The unit value must be a number between 0 and 1,000,000.');
    patch.unitValue = Math.round(value * 100) / 100;
  }
  if ('currencySymbol' in body) {
    const symbol = text(body.currencySymbol, 3);
    if (!symbol) fail('Add a currency symbol, like $.');
    patch.currencySymbol = symbol;
  }
  if (!Object.keys(patch).length) fail('Nothing to change.');

  const saved = await updateSettings(found.guildId, patch);
  logger.info(`${ctx.session.username} changed ${Object.keys(patch).join(', ')} in ${guild.name} from the dashboard`);
  return { ok: true, warnings, settings: settingsJson(saved) };
}

// ── Live ───────────────────────────────────────────────────────────────────

const streams = new Map(); // session key → open stream count

/** Server-sent events: one "change" per change to this server's picks, cappers or settings. */
async function liveStream(ctx) {
  const found = await access(ctx);
  const { req, res, session } = ctx;
  const open = streams.get(session.key) ?? 0;
  if (open >= SSE_PER_SESSION) throw new HttpError(429, 'Too many live views are open. Close a tab and try again.');
  streams.set(session.key, open + 1);

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 5000\n\n');
  res.write(`event: ready\ndata: ${JSON.stringify({ role: found.role })}\n\n`);

  const stop = live.subscribe((event) => {
    if (event.guildId !== found.guildId) return;
    res.write(`event: change\ndata: ${JSON.stringify({ kind: event.kind, betId: event.betId ?? null })}\n\n`);
  });
  const heartbeat = setInterval(() => res.write(': keep-alive\n\n'), 25_000);
  heartbeat.unref?.();

  const close = () => {
    clearInterval(heartbeat);
    stop();
    const left = (streams.get(session.key) ?? 1) - 1;
    if (left > 0) streams.set(session.key, left);
    else streams.delete(session.key);
  };
  req.on('close', close);
  return undefined;
}

/** [method, path, handler, options]: `write` routes need the CSRF header and use the write limit. */
const ROUTES = [
  ['GET', '/api/me', me],
  ['GET', '/api/guilds/:guild', overview],
  ['GET', '/api/guilds/:guild/picks', listPicks],
  ['GET', '/api/guilds/:guild/form', form],
  ['POST', '/api/guilds/:guild/picks', createPick, { write: true, post: true }],
  ['POST', '/api/guilds/:guild/picks/:pick/grade', gradePick, { write: true }],
  ['POST', '/api/guilds/:guild/picks/:pick/undo', undoPick, { write: true }],
  ['DELETE', '/api/guilds/:guild/picks/:pick', deletePick, { write: true }],
  ['GET', '/api/guilds/:guild/leaderboard', leaderboard],
  ['GET', '/api/guilds/:guild/cappers', listCappers],
  ['POST', '/api/guilds/:guild/cappers', addCapper, { write: true }],
  ['PATCH', '/api/guilds/:guild/cappers/:user', updateCapper, { write: true }],
  ['GET', '/api/guilds/:guild/members', searchMembers],
  ['GET', '/api/guilds/:guild/profile/:user', profile],
  ['PATCH', '/api/guilds/:guild/profile', updateProfile, { write: true }],
  ['GET', '/api/guilds/:guild/settings', getSettingsRoute],
  ['PATCH', '/api/guilds/:guild/settings', patchSettings, { write: true }],
  ['GET', '/api/guilds/:guild/live', liveStream, { stream: true }],
];

module.exports = { ROUTES, checklist, settingsJson, mapLimit, REMINDER_HOURS };
