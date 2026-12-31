'use strict';

/**
 * The few HTTP pieces the dashboard needs, on Node's own http module: a
 * router, JSON bodies with a size limit, cookies, security headers, static
 * files and a rate limiter. No framework, so nothing new to install.
 */

const fs = require('node:fs');
const path = require('node:path');

class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

/**
 * Scripts only from this site; images from Discord's CDN (avatars, server
 * icons, the bot's emoji) and from the browser itself (a screenshot preview);
 * fonts from Google, as on the website.
 */
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  'font-src https://fonts.gstatic.com',
  "img-src 'self' data: blob: https://cdn.discordapp.com https://media.discordapp.net",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "object-src 'none'",
].join('; ');

function securityHeaders(res, { secure }) {
  res.setHeader('Content-Security-Policy', CSP);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  if (secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
}

function sendJson(res, status, body, headers = {}) {
  const text = JSON.stringify(body ?? {});
  res.writeHead(status, { 'Content-Type': TYPES['.json'], 'Cache-Control': 'no-store', ...headers });
  res.end(text);
}

function redirect(res, location, headers = {}) {
  res.writeHead(302, { Location: location, 'Cache-Control': 'no-store', ...headers });
  res.end();
}

/** The raw body, refusing anything over `limit` bytes. */
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > limit) {
      reject(new HttpError(413, 'That is too large to send.'));
      req.resume();
      return;
    }
    const chunks = [];
    let size = 0;
    let failed = false;
    req.on('data', (chunk) => {
      if (failed) return;
      size += chunk.length;
      if (size > limit) {
        failed = true;
        reject(new HttpError(413, 'That is too large to send.'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => { if (!failed) resolve(Buffer.concat(chunks)); });
    req.on('error', (error) => { if (!failed) reject(error); });
  });
}

/** A JSON request body. Anything else is refused. */
async function readJson(req, limit = 64 * 1024) {
  if (!String(req.headers['content-type'] ?? '').toLowerCase().startsWith('application/json')) {
    throw new HttpError(415, 'Send the request as JSON.');
  }
  const raw = await readBody(req, limit);
  if (!raw.length) return {};
  try {
    const body = JSON.parse(raw.toString('utf8'));
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('not an object');
    return body;
  } catch {
    throw new HttpError(400, 'That request is not valid JSON.');
  }
}

function parseCookies(header = '') {
  const out = {};
  for (const part of String(header).split(';')) {
    const index = part.indexOf('=');
    if (index < 1) continue;
    const name = part.slice(0, index).trim();
    try {
      out[name] = decodeURIComponent(part.slice(index + 1).trim());
    } catch {
      // A malformed cookie is ignored rather than failing the request.
    }
  }
  return out;
}

function cookie(name, value, { maxAge = null, secure = true, path: cookiePath = '/', sameSite = 'Lax' } = {}) {
  return [
    `${name}=${encodeURIComponent(value)}`,
    `Path=${cookiePath}`,
    maxAge === null ? null : `Max-Age=${Math.max(0, Math.floor(maxAge))}`,
    'HttpOnly',
    secure ? 'Secure' : null,
    `SameSite=${sameSite}`,
  ].filter(Boolean).join('; ');
}

/** The visitor's address, from Railway's proxy header when there is one. */
const clientIp = (req) => String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim() || req.socket.remoteAddress || 'unknown';

/**
 * A fixed-window limiter: `allow(key)` is false once a key has made `max`
 * requests in the current window.
 */
function limiter({ windowMs, max }) {
  const hits = new Map();
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of hits) if (entry.reset <= now) hits.delete(key);
  }, windowMs);
  timer.unref?.();
  return {
    allow(key) {
      const now = Date.now();
      let entry = hits.get(key);
      if (!entry || entry.reset <= now) {
        entry = { count: 0, reset: now + windowMs };
        hits.set(key, entry);
      }
      entry.count += 1;
      return entry.count <= max;
    },
  };
}

/** Routes like `/api/guilds/:guild/picks/:pick`, matched in the order added. */
function router() {
  const routes = [];
  const add = (method, pattern, handler, options = {}) => {
    const keys = [];
    const source = pattern.replace(/\/:(\w+)/g, (_, key) => {
      keys.push(key);
      return '/([^/]+)';
    });
    routes.push({ method, regex: new RegExp(`^${source}/?$`), keys, handler, options });
  };
  const match = (method, pathname) => {
    let allowed = false;
    for (const route of routes) {
      const found = route.regex.exec(pathname);
      if (!found) continue;
      if (route.method !== method && !(route.method === 'GET' && method === 'HEAD')) {
        allowed = true;
        continue;
      }
      const params = {};
      route.keys.forEach((key, i) => {
        try {
          params[key] = decodeURIComponent(found[i + 1]);
        } catch {
          params[key] = '';
        }
      });
      return { route, params };
    }
    return allowed ? { notAllowed: true } : null;
  };
  return { add, match, get: (...args) => add('GET', ...args), post: (...args) => add('POST', ...args), patch: (...args) => add('PATCH', ...args), delete: (...args) => add('DELETE', ...args) };
}

/**
 * A file from `root`, or false when there is none. Paths are resolved inside
 * root, so `..` can never reach outside it.
 */
async function serveFile(req, res, root, pathname, { cache = 'public, max-age=3600' } = {}) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return false;
  }
  if (decoded.includes('\0')) return false;
  const file = path.resolve(root, `.${path.posix.normalize(`/${decoded}`)}`);
  if (!file.startsWith(root + path.sep)) return false;
  const stat = await fs.promises.stat(file).catch(() => null);
  if (!stat?.isFile()) return false;
  res.writeHead(200, {
    'Content-Type': TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
    'Content-Length': stat.size,
    'Cache-Control': cache,
  });
  if (req.method === 'HEAD') {
    res.end();
    return true;
  }
  fs.createReadStream(file).pipe(res);
  return true;
}

module.exports = {
  HttpError, CSP, securityHeaders, sendJson, redirect, readBody, readJson, parseCookies, cookie, clientIp, limiter, router, serveFile,
};
