'use strict';

/**
 * The dashboard at dashboard.betbuddies.xyz, served by the bot itself so it
 * can read every server's channels and roles from the bot's own connection
 * and show picks and grades the moment they happen.
 *
 *   GET  /login     off to Discord to log in
 *   GET  /callback  back from Discord: start a session
 *   GET  /healthz   "ok", for Railway
 *   /api/*          JSON (src/web/api.js), behind the session cookie
 *   GET  /c/*       public record pages (src/web/recordPage.js), no login
 *   GET  /s/*       slip pages and links to each book (src/web/slipPage.js), no login
 *   anything else   the single-page app in src/web/public
 *
 * Off unless DISCORD_CLIENT_SECRET is set. Listens on PORT (Railway sets it),
 * or 8080.
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const {
  HttpError, securityHeaders, sendJson, redirect, readBody, parseCookies, cookie, clientIp, limiter, router, serveFile,
} = require('./http');
const sessions = require('./sessions');
const oauth = require('./oauth');
const votes = require('../lib/votes');
const { ROUTES } = require('./api');
const { createRecordPages } = require('./recordPage');
const { createSlipPages } = require('./slipPage');
const slipShares = require('../services/slipShares');
const logger = require('../lib/logger').child('dashboard');

const PUBLIC = path.join(__dirname, 'public');
const DEFAULT_URL = 'https://dashboard.betbuddies.xyz';

function settings(overrides = {}) {
  const base = String(overrides.base ?? process.env.DASHBOARD_URL ?? DEFAULT_URL).replace(/\/+$/, '');
  const secure = base.startsWith('https://');
  return {
    base,
    origin: new URL(base).origin,
    secure,
    redirectUri: `${base}/callback`,
    clientSecret: overrides.clientSecret ?? process.env.DISCORD_CLIENT_SECRET ?? null,
    // The __Host- prefix makes the browser refuse the cookie from anywhere but this exact host over HTTPS.
    sessionCookie: secure ? '__Host-bb_session' : 'bb_session',
    stateCookie: secure ? '__Host-bb_login' : 'bb_login',
    version: String(overrides.version ?? process.env.RAILWAY_DEPLOYMENT_ID ?? process.env.RAILWAY_GIT_COMMIT_SHA ?? Date.now()).slice(0, 12),
  };
}

/** Only paths on this site may be returned to after login. */
const safeNext = (value) => (typeof value === 'string' && /^\/(?!\/)[\w\-/]*$/.test(value) ? value : '/');

function createApp(client, overrides = {}) {
  const cfg = settings(overrides);
  const appId = () => client.application?.id ?? client.user?.id ?? process.env.CLIENT_ID;
  const routes = router();
  for (const [method, pattern, handler, options] of ROUTES) routes.add(method, pattern, handler, options);

  const loginLimit = limiter({ windowMs: 10 * 60_000, max: 30 });
  const readLimit = limiter({ windowMs: 60_000, max: 300 });
  const writeLimit = limiter({ windowMs: 60_000, max: 60 });
  const postLimit = limiter({ windowMs: 60_000, max: 10 });
  const webhookLimit = limiter({ windowMs: 60_000, max: 120 });
  const recordPages = createRecordPages({ client, base: cfg.base, version: cfg.version });
  const slipPages = createSlipPages({ base: cfg.base, version: cfg.version });

  /**
   * top.gg's vote webhook. Only a request signed with TOPGG_WEBHOOK_SECRET is
   * read. A 2xx tells top.gg it arrived; a 5xx (say, the database is down)
   * makes it retry.
   */
  async function topggWebhook(req, res) {
    if (req.method !== 'POST') throw new HttpError(405, 'Use POST.');
    if (!webhookLimit.allow(clientIp(req))) throw new HttpError(429, 'Too many requests.');
    const raw = (await readBody(req, 16 * 1024)).toString('utf8');
    const verdict = votes.verify(raw, req.headers);
    if (!verdict.ok) {
      logger.warn(`Refused a top.gg webhook: ${verdict.reason}`);
      return sendJson(res, verdict.reason === 'not-configured' ? 503 : 401, { error: 'Not verified.' });
    }
    let body;
    try {
      body = JSON.parse(raw);
    } catch {
      return sendJson(res, 400, { error: 'Not JSON.' });
    }
    const entry = votes.parseWebhook(body);
    // Anything else, or a vote for another project, is acknowledged and ignored.
    if (!entry || (entry.projectId && entry.projectId !== String(appId()))) return sendJson(res, 200, { ok: true, ignored: true });
    // Required lazily: hq pulls in the pick card and the models.
    const hq = require('../hq');
    if (entry.kind === 'test') {
      hq.voteTest(client, entry);
      return sendJson(res, 200, { ok: true, test: true });
    }
    const fresh = await votes.recordVote({ ...entry, source: 'webhook' });
    sendJson(res, 200, { ok: true });
    if (fresh) {
      logger.info(`${entry.username ?? entry.userId} voted on top.gg`);
      votes.counts(entry.userId).then((tally) => hq.vote(client, entry, tally)).catch(() => hq.vote(client, entry));
    }
    return undefined;
  }

  const indexHtml = () => fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8').replaceAll('{{v}}', cfg.version);
  let index = null;

  async function login(req, res, url) {
    if (!loginLimit.allow(clientIp(req))) throw new HttpError(429, 'Too many logins from here. Wait a few minutes.');
    if (!cfg.clientSecret) throw new HttpError(503, 'Login is not set up on this server.');
    const nonce = sessions.randomToken();
    const next = safeNext(url.searchParams.get('next'));
    res.setHeader('Set-Cookie', cookie(cfg.stateCookie, sessions.sign(`${nonce}|${next}`), { maxAge: 600, secure: cfg.secure }));
    redirect(res, oauth.authorizeUrl({ clientId: appId(), redirectUri: cfg.redirectUri, state: nonce }));
  }

  async function callback(req, res, url) {
    if (!loginLimit.allow(clientIp(req))) throw new HttpError(429, 'Too many logins from here. Wait a few minutes.');
    const cookies = parseCookies(req.headers.cookie);
    const saved = sessions.unsign(cookies[cfg.stateCookie]);
    const clear = cookie(cfg.stateCookie, '', { maxAge: 0, secure: cfg.secure });
    const [nonce, next] = (saved ?? '').split('|');
    const code = url.searchParams.get('code');

    if (url.searchParams.get('error')) return redirect(res, '/?login=cancelled', { 'Set-Cookie': clear });
    if (!saved || !code || !sessions.safeEqual(nonce, url.searchParams.get('state') ?? '')) {
      return redirect(res, '/?login=expired', { 'Set-Cookie': clear });
    }

    let token;
    try {
      token = await oauth.exchange({ clientId: appId(), clientSecret: cfg.clientSecret, redirectUri: cfg.redirectUri, code });
      const { user, guilds } = await oauth.profile(token.access_token);
      const session = await sessions.create({ user, guilds });
      logger.info(`${user.username} (${user.id}) logged in to the dashboard`);
      return redirect(res, safeNext(next), {
        'Set-Cookie': [clear, cookie(cfg.sessionCookie, session.token, { maxAge: sessions.SESSION_DAYS * 86_400, secure: cfg.secure })],
      });
    } catch (error) {
      logger.warn(`Dashboard login failed: ${error.message}`);
      return redirect(res, '/?login=failed', { 'Set-Cookie': clear });
    } finally {
      if (token?.access_token) oauth.revoke({ clientId: appId(), clientSecret: cfg.clientSecret, token: token.access_token });
    }
  }

  async function apiRequest(req, res, url) {
    const method = req.method === 'HEAD' ? 'GET' : req.method;
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[cfg.sessionCookie];

    if (url.pathname === '/api/logout' && method === 'POST') {
      const session = await sessions.find(token);
      if (session && !sessions.checkCsrf(session, req.headers['x-csrf-token'])) throw new HttpError(403, 'Reload the page and try again.');
      await sessions.destroy(token);
      return sendJson(res, 200, { ok: true }, { 'Set-Cookie': cookie(cfg.sessionCookie, '', { maxAge: 0, secure: cfg.secure }) });
    }

    const found = routes.match(method, url.pathname);
    if (!found) throw new HttpError(404, 'There is nothing here.');
    if (found.notAllowed) throw new HttpError(405, 'That is not allowed here.');

    const session = await sessions.find(token);
    if (!session) throw new HttpError(401, 'Log in with Discord first.');

    const { options = {}, handler } = found.route;
    if (options.write) {
      // A change must come from this site: the CSRF token, and the browser's Origin when it sends one.
      const origin = req.headers.origin;
      if ((origin && origin !== cfg.origin) || !sessions.checkCsrf(session, req.headers['x-csrf-token'])) {
        throw new HttpError(403, 'Reload the page and try again.');
      }
      if (!writeLimit.allow(session.key) || (options.post && !postLimit.allow(session.key))) {
        throw new HttpError(429, 'Slow down a little and try again in a minute.');
      }
    } else if (!readLimit.allow(session.key)) {
      throw new HttpError(429, 'Slow down a little and try again in a minute.');
    }

    if (!client.isReady?.()) throw new HttpError(503, 'BetBuddies is starting up. Try again in a few seconds.');
    const body = await handler({ client, session, req, res, params: found.params, query: url.searchParams, base: cfg.base });
    if (!res.headersSent) sendJson(res, 200, body);
    return undefined;
  }

  return async function handle(req, res) {
    securityHeaders(res, { secure: cfg.secure });
    let url;
    try {
      url = new URL(req.url, cfg.base);
    } catch {
      return sendJson(res, 400, { error: 'That address is not valid.' });
    }

    try {
      if (url.pathname === '/healthz') {
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end('ok');
      }
      if (url.pathname === '/webhooks/topgg') return await topggWebhook(req, res);
      if (url.pathname === '/login' && req.method === 'GET') return await login(req, res, url);
      if (url.pathname === '/callback' && req.method === 'GET') return await callback(req, res, url);
      if (url.pathname.startsWith('/api/')) return await apiRequest(req, res, url);
      if (await slipPages.handle(req, res, url)) return undefined;
      if (await recordPages.handle(req, res, url)) return undefined;

      if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'That is not allowed here.');
      if (url.pathname !== '/' && url.pathname !== '/index.html'
        && await serveFile(req, res, PUBLIC, url.pathname, { cache: url.searchParams.has('v') ? 'public, max-age=31536000, immutable' : 'public, max-age=300' })) {
        return undefined;
      }
      // Every other path is a page of the app, which routes itself.
      if (path.extname(url.pathname) && url.pathname !== '/index.html') throw new HttpError(404, 'There is nothing here.');
      index = index ?? indexHtml();
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
      return res.end(req.method === 'HEAD' ? undefined : index);
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 500;
      if (status >= 500 && !(error instanceof HttpError)) logger.error(`Dashboard ${req.method} ${url.pathname} failed:`, error);
      if (res.headersSent) return res.end();
      if (url.pathname.startsWith('/api/')) {
        return sendJson(res, status, { error: status === 500 ? 'Something went wrong. Try again in a moment.' : error.message, ...(error.extra ?? {}) },
          status === 413 ? { Connection: 'close' } : {});
      }
      res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(status === 500 ? 'Something went wrong.' : error.message);
    }
  };
}

let server = null;

/** Start the dashboard when it is configured. Returns the server, or null. */
function start(client, { port = Number(process.env.PORT) || 8080 } = {}) {
  // The same server takes top.gg's vote webhook, so either secret turns it on.
  if (!process.env.DISCORD_CLIENT_SECRET && !process.env.TOPGG_WEBHOOK_SECRET) {
    logger.info('Dashboard is off: set DISCORD_CLIENT_SECRET to turn it on.');
    return null;
  }
  if (server) return server;
  server = http.createServer(createApp(client));
  server.headersTimeout = 20_000;
  server.requestTimeout = 120_000;
  server.keepAliveTimeout = 65_000;
  server.on('error', (error) => logger.error(`Dashboard server error: ${error.message}`));
  server.listen(port, () => logger.info(`Dashboard listening on port ${port} for ${settings().base}`));
  // Slip links point at this server's /s/ pages from now on.
  slipShares.serveFrom(settings().base);

  const sweep = setInterval(() => {
    sessions.sweep().catch((error) => logger.debug('Session sweep failed:', error.message));
    votes.sweep().catch((error) => logger.debug('Vote sweep failed:', error.message));
  }, 6 * 3_600_000);
  sweep.unref?.();
  return server;
}

function stop() {
  if (!server) return Promise.resolve();
  const closing = server;
  server = null;
  slipShares.serveFrom(null);
  return new Promise((resolve) => {
    closing.close(() => resolve());
    closing.closeAllConnections?.();
  });
}

module.exports = { createApp, start, stop, settings, safeNext };
