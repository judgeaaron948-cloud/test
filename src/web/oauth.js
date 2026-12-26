'use strict';

/**
 * Log in with Discord (OAuth2 authorization code flow).
 *
 * Scopes are `identify` and `guilds`: the member's ID, name and avatar, and
 * the servers they are in with their permissions there. No email. The access
 * token is used once at login and thrown away; nothing else is kept from it.
 */

const API = 'https://discord.com/api/v10';
const TIMEOUT_MS = 10_000;

function authorizeUrl({ clientId, redirectUri, state }) {
  const params = new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    redirect_uri: redirectUri,
    scope: 'identify guilds',
    state,
    prompt: 'none',
  });
  return `https://discord.com/oauth2/authorize?${params}`;
}

async function call(url, options) {
  const res = await fetch(url, { ...options, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) {
    const error = new Error(`Discord answered ${res.status}`);
    error.status = res.status;
    throw error;
  }
  return res.json();
}

/** Trade the code from the redirect for an access token. */
function exchange({ clientId, clientSecret, redirectUri, code }) {
  return call(`${API}/oauth2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
    }),
  });
}

/** Who logged in, and the servers they are in. */
async function profile(accessToken) {
  const headers = { Authorization: `Bearer ${accessToken}` };
  const [user, guilds] = await Promise.all([
    call(`${API}/users/@me`, { headers }),
    call(`${API}/users/@me/guilds`, { headers }),
  ]);
  return {
    user: { id: String(user.id), username: String(user.global_name || user.username || 'Discord user').slice(0, 80), avatar: user.avatar ?? null },
    guilds: (Array.isArray(guilds) ? guilds : []).map((guild) => ({
      id: String(guild.id),
      name: String(guild.name ?? '').slice(0, 100),
      icon: guild.icon ?? null,
      owner: Boolean(guild.owner),
      permissions: String(guild.permissions ?? '0'),
    })),
  };
}

/** Hand the token back to Discord: it is not needed after login. */
async function revoke({ clientId, clientSecret, token }) {
  await fetch(`${API}/oauth2/token/revoke`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, token, token_type_hint: 'access_token' }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  }).catch(() => {});
}

module.exports = { authorizeUrl, exchange, profile, revoke, API };
