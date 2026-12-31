'use strict';

/**
 * Slip links: turn a pick, typed or a slip screenshot, into links that open a
 * sportsbook with the bet already in the slip.
 *
 * The matching runs on the Gambly + Unabated API (https://docs.unabated.com):
 * submit the pick, poll until it is matched, then read one slip per
 * sportsbook with its price, how many legs matched, and the link. A Free API
 * key belongs to a content partner, and the links it returns already carry
 * that partner's attribution, so they are published exactly as returned.
 *
 * Off until UNABATED_API_KEY is set. A pick is matched once however many
 * people ask at the same moment, and the result is kept for a few minutes.
 */

const odds = require('../lib/odds');

const DEFAULT_BASE_URL = 'https://data.unabated.com';
const USER_AGENT = 'BetBuddies (+https://betbuddies.xyz)';

const REQUEST_TIMEOUT_MS = 20_000;
const POLL_INTERVAL_MS = 2_000;
// The documented examples give up after a minute; a pick has two tries at most.
const DEADLINE_MS = 60_000;
const MAX_RETRY_WAIT_MS = 10_000;

const CACHE_TTL_MS = 3 * 60_000;
const CACHE_MAX = 500;
const MAX_IN_FLIGHT = 8;

// Discord refuses a link button whose URL is longer than this.
const MAX_URL_LENGTH = 512;

/**
 * A failure the reply can explain. `code` is one of: auth (the key was
 * refused), rate (the API asked us to slow down), busy (too many lookups at
 * once here), timeout, bad (the API rejected the request), upstream (the API
 * or the network failed).
 */
class SlipError extends Error {
  constructor(code, message, { retryAfterMs = null } = {}) {
    super(message);
    this.name = 'SlipError';
    this.code = code;
    this.retryAfterMs = retryAfterMs;
  }
}

// Not unref'd: a lookup in progress is real work, and the process should wait for it.
const defaultSleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const lower = (value) => String(value ?? '').trim().toLowerCase();
const str = (value) => (typeof value === 'string' && value.trim() ? value.trim() : null);
const count = (value) => (Number.isInteger(value) && value >= 0 ? value : 0);

/** An https link Discord will accept on a button, or null. */
function safeUrl(value) {
  if (typeof value !== 'string' || value.length > MAX_URL_LENGTH) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' ? url.toString() : null;
  } catch {
    return null;
  }
}

/** A Retry-After header in milliseconds: seconds or an HTTP date. */
function retryAfter(headers, now = Date.now()) {
  const value = headers?.get?.('retry-after');
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const at = Date.parse(value);
  return Number.isFinite(at) ? Math.max(0, at - now) : null;
}

/** The API's error text, short enough for a log line. Never includes the key. */
function detail(body) {
  if (!body) return '';
  try {
    const json = JSON.parse(body);
    const text = json.detail ?? json.title ?? json.message ?? json.details ?? '';
    return text ? `: ${String(text).slice(0, 200)}` : '';
  } catch {
    return `: ${String(body).slice(0, 200)}`;
  }
}

/** An American price, or null for a missing or impossible one (the API sends 0 when it has none). */
const priceOf = (value) => (value === null || value === undefined || value === '' ? null : odds.parseAmericanOdds(value));

// `odds.type` carries the odds format ("american"), not the side of the bet.
const ODDS_FORMATS = /^(?:american|decimal|fractional|us|eu|uk)$/i;

/**
 * A slip's price: the book's own, else worked out from its legs. One leg is
 * that leg's price. Several legs from different games pay the product of
 * their prices, as a normal parlay does; legs from one game are a same-game
 * parlay, which books price differently, so that is left blank.
 */
function slipPrice(slip, legs) {
  const own = priceOf(slip?.overallOdds);
  if (own !== null) return own;
  if (!legs.length || legs.some((leg) => leg.odds === null)) return null;
  if (legs.length === 1) return legs[0].odds;
  const events = legs.map((leg) => leg.event?.toLowerCase());
  if (events.some((event) => !event) || new Set(events).size < events.length) return null;
  return odds.parlayOdds(legs.map((leg) => leg.odds));
}

/** A status response, reduced to what the reply shows. */
function normalize(result) {
  const slips = (Array.isArray(result?.betSlips) ? result.betSlips : []).map((slip) => {
    const legs = (Array.isArray(slip?.betslipBets) ? slip.betslipBets : []).map((bet) => {
      const side = str(bet?.odds?.type);
      return {
        player: str(bet?.player),
        event: str(bet?.event),
        betType: str(bet?.betType),
        period: str(bet?.periodType),
        side: side && !ODDS_FORMATS.test(side) ? side : null,
        points: str(bet?.odds?.points),
        odds: priceOf(bet?.odds?.value),
        live: bet?.isLive === true,
        league: str(bet?.metadata?.league),
        startsAt: Number.isFinite(Date.parse(bet?.metadata?.timestamp)) ? new Date(bet.metadata.timestamp).toISOString() : null,
        link: safeUrl(bet?.deepLink?.url),
      };
    });
    // A one-leg slip can fall back on its leg's own link.
    const link = safeUrl(slip?.deepLink) ?? (legs.length === 1 ? legs[0].link : null);
    return {
      book: str(slip?.book) ?? 'Sportsbook',
      odds: slipPrice(slip, legs),
      matched: count(slip?.legsMatched),
      requested: count(slip?.legsRequested),
      legs,
      link,
    };
  });
  return { requestId: str(result?.requestId), slips, shareUrl: safeUrl(result?.shareUrl) };
}

/** Whether anything came back that a member could open. */
const matchedAny = (result) => result.slips.some((slip) => slip.matched > 0 && slip.link);

/**
 * A client for one API key.
 *
 * @param {object} options
 * @param {string} options.apiKey
 * @param {string} [options.baseUrl]
 * @param {Function} [options.fetch]   injected in tests
 * @param {Function} [options.sleep]
 * @param {Function} [options.now]
 */
function createClient({
  apiKey,
  baseUrl = DEFAULT_BASE_URL,
  fetch: fetchImpl = globalThis.fetch,
  sleep = defaultSleep,
  now = Date.now,
  pollMs = POLL_INTERVAL_MS,
  deadlineMs = DEADLINE_MS,
  timeoutMs = REQUEST_TIMEOUT_MS,
  mobileLinks = true,
} = {}) {
  if (!apiKey) throw new Error('Slip links need an API key');
  const base = new URL(baseUrl);
  if (base.protocol !== 'https:') throw new Error('The slip API base URL must use https');
  if (typeof fetchImpl !== 'function') throw new Error('fetch is not available; Node 18 or later is required');

  async function call(method, path, body = null) {
    let response;
    try {
      response = await fetchImpl(new URL(path, base), {
        method,
        headers: {
          'X-Api-Key': apiKey,
          Accept: 'application/json',
          'User-Agent': USER_AGENT,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError';
      throw new SlipError(timedOut ? 'timeout' : 'upstream', `${method} ${path} failed: ${error?.message ?? error}`);
    }

    const text = await response.text().catch(() => '');
    if (!response.ok) {
      const { status } = response;
      let code = 'bad';
      if (status === 401 || status === 403) code = 'auth';
      else if (status === 429) code = 'rate';
      else if (status >= 500) code = 'upstream';
      throw new SlipError(code, `${method} ${path}: HTTP ${status}${detail(text)}`, { retryAfterMs: retryAfter(response.headers, now()) });
    }
    try {
      return text ? JSON.parse(text) : {};
    } catch {
      throw new SlipError('upstream', `${method} ${path}: the response was not JSON`);
    }
  }

  /** Submit one input and poll until it is matched, fails, or runs out of time. */
  async function generateOne(input, deadline = now() + deadlineMs) {
    const body = input.kind === 'image'
      ? { type: 'image', generateMobileLinks: mobileLinks, content: { imageUrl: input.imageUrl } }
      : { type: 'text', generateMobileLinks: mobileLinks, content: { text: input.text } };

    const submitted = await call('POST', '/api/v1/bet/generate', body);
    if (lower(submitted.status) === 'error' || !submitted.requestId) {
      throw new SlipError('bad', `The pick was not accepted: ${String(submitted.details ?? 'no details').slice(0, 200)}`);
    }

    const path = `/api/v1/bet/status/${encodeURIComponent(submitted.requestId)}`;
    let wait = pollMs;
    while (now() < deadline) {
      await sleep(Math.min(wait, Math.max(0, deadline - now())));
      wait = pollMs;

      let result;
      try {
        result = await call('GET', path);
      } catch (error) {
        // A read can be retried: keep polling until the deadline, slower if asked.
        if (['rate', 'timeout', 'upstream'].includes(error.code)) {
          wait = Math.min(MAX_RETRY_WAIT_MS, Math.max(pollMs, error.retryAfterMs ?? pollMs));
          continue;
        }
        throw error;
      }

      const status = lower(result.status);
      if (status === 'complete' || status === 'completed') return normalize(result);
      // The API answers a pick it could not match with status Error ("No
      // sportsbook bet slips or share link could be generated"): that is an
      // empty result, not an outage. Outages arrive as HTTP errors.
      if (status === 'error' || status === 'failed') {
        return { ...normalize({ requestId: result.requestId }), unmatched: String(result.message ?? result.details ?? '').slice(0, 200) };
      }
    }
    throw new SlipError('timeout', 'Matching took too long');
  }

  /**
   * Try each input in order (a screenshot, then the text) and keep the first
   * one that matched something, all inside one deadline. A refused key, a
   * request to slow down, or running out of time stops at once.
   */
  async function generate(inputs) {
    if (!inputs?.length) throw new SlipError('bad', 'There was nothing to match');
    const deadline = now() + deadlineMs;
    let last = null;
    let failure = null;
    for (const input of inputs) {
      if (now() >= deadline) break;
      try {
        last = await generateOne(input, deadline);
        if (matchedAny(last)) return last;
      } catch (error) {
        if (['auth', 'rate', 'timeout'].includes(error.code)) throw error;
        failure = error;
      }
    }
    if (last) return last;
    throw failure ?? new SlipError('timeout', 'Matching took too long');
  }

  return { generate, generateOne };
}

/**
 * Lookups through a client, shared and remembered: the same pick asked for
 * twice at once is matched once, and its result is reused for a few minutes.
 * Failures are not remembered, so the next ask tries again.
 */
function createService({
  client,
  ttlMs = CACHE_TTL_MS,
  max = CACHE_MAX,
  maxInFlight = MAX_IN_FLIGHT,
  now = Date.now,
} = {}) {
  const cache = new Map(); // key → { at, promise }
  let inFlight = 0;

  function sweep() {
    const time = now();
    for (const [key, entry] of cache) if (entry.settled && time - entry.at >= ttlMs) cache.delete(key);
    while (cache.size > max) cache.delete(cache.keys().next().value);
  }

  function lookup(key, inputs) {
    sweep();
    const hit = cache.get(key);
    if (hit && (!hit.settled || now() - hit.at < ttlMs)) return hit.promise;
    if (inFlight >= maxInFlight) return Promise.reject(new SlipError('busy', 'Too many slips are being built right now'));

    inFlight += 1;
    const entry = { at: now(), settled: false, promise: null };
    let started;
    try {
      started = Promise.resolve(client.generate(inputs));
    } catch (error) {
      started = Promise.reject(error);
    }
    entry.promise = started
      .finally(() => {
        inFlight -= 1;
        entry.settled = true;
        entry.at = now();
      });
    entry.promise.catch(() => {
      if (cache.get(key) === entry) cache.delete(key);
    });
    cache.set(key, entry);
    return entry.promise;
  }

  return { lookup, size: () => cache.size, inFlight: () => inFlight };
}

// ── The bot's own instance, from the environment ────────────────────────────

const enabled = () => Boolean(process.env.UNABATED_API_KEY?.trim());

let shared = null;

/** The shared service, or null while slip links are off. */
function getService() {
  if (!enabled()) return null;
  shared ??= createService({
    client: createClient({
      apiKey: process.env.UNABATED_API_KEY.trim(),
      baseUrl: process.env.UNABATED_API_BASE_URL?.trim() || DEFAULT_BASE_URL,
    }),
  });
  return shared;
}

module.exports = {
  SlipError,
  createClient,
  createService,
  getService,
  enabled,
  normalize,
  safeUrl,
  DEFAULT_BASE_URL,
  MAX_URL_LENGTH,
};
