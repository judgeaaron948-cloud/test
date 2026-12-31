// BetBuddies dashboard: one small single-page app, no framework.
// Every value put on the page goes through the html`` tag, which escapes it.

const V = new URL(import.meta.url).searchParams.get('v') ?? '1';
const app = document.getElementById('app');
// The profit curve is shared with the public record page, which draws it on the server.
const { curveSvg } = await import(`/chart.mjs?v=${encodeURIComponent(V)}`);

// ── Templates ───────────────────────────────────────────────────────────────

const RAW = Symbol('raw');
const raw = (value) => ({ [RAW]: String(value ?? '') });
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (char) => ESC[char]);

function part(value) {
  if (value === null || value === undefined || value === false) return '';
  if (Array.isArray(value)) return value.map(part).join('');
  if (typeof value === 'object' && RAW in value) return value[RAW];
  return escapeHtml(value);
}

function html(strings, ...values) {
  let out = strings[0];
  values.forEach((value, i) => { out += part(value) + strings[i + 1]; });
  return raw(out);
}

const mount = (el, template) => { el.innerHTML = template[RAW]; };
const icon = (name, cls = '') => raw(`<svg class="i ${cls}" aria-hidden="true"><use href="/icons.svg?v=${encodeURIComponent(V)}#i-${name}"></use></svg>`);
const pic = (src, cls = '', alt = '') => (src ? html`<img class="${cls}" src="${src}" alt="${alt}" loading="lazy" decoding="async">` : '');
/** Links are only ever http(s): nothing like javascript: reaches an href. */
const safeUrl = (url) => (/^https?:\/\//i.test(url ?? '') ? url : null);

// ── Numbers and dates ───────────────────────────────────────────────────────

const MINUS = '\u2212';
const signed = (n, digits = 2) => `${n > 0 ? '+' : n < 0 ? MINUS : ''}${Math.abs(n).toFixed(digits)}`;
const units = (n) => `${signed(Number(n) || 0)}U`;
const pct = (n, digits = 1) => (n === null || n === undefined || !Number.isFinite(n) ? '—' : `${n.toFixed(digits)}%`);
const signedPct = (n) => (n === null || n === undefined || !Number.isFinite(n) ? '—' : `${signed(n, 1)}%`);
const tone = (n) => (n > 0 ? 'up' : n < 0 ? 'down' : 'flat');
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function ago(value) {
  const date = new Date(value);
  const seconds = Math.round((Date.now() - date.getTime()) / 1000);
  if (!Number.isFinite(seconds)) return '';
  if (seconds < 45) return 'just now';
  if (seconds < 3600) return `${Math.round(seconds / 60)}m ago`;
  if (seconds < 86_400) return `${Math.round(seconds / 3600)}h ago`;
  if (seconds < 7 * 86_400) return `${Math.round(seconds / 86_400)}d ago`;
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
}

/** American odds from what a capper types: -110, +150, 150, or decimal 1.91. */
function parseOdds(input) {
  const text = String(input ?? '').trim().replace(/,/g, '');
  if (/^\d+\.\d+$/.test(text)) {
    const decimal = Number(text);
    if (!(decimal > 1 && decimal <= 1000)) return null;
    return decimal >= 2 ? Math.round((decimal - 1) * 100) : Math.round(-100 / (decimal - 1));
  }
  if (!/^[-+]?\d+$/.test(text)) return null;
  const value = Number(text);
  return value > -100 && value < 100 ? null : value;
}
const toDecimal = (american) => (american > 0 ? 1 + american / 100 : 1 + 100 / Math.abs(american));
const fromDecimal = (decimal) => (decimal >= 2 ? Math.round((decimal - 1) * 100) : Math.round(-100 / (decimal - 1)));
const formatOdds = (american) => (american > 0 ? `+${american}` : String(american));
const parseUnits = (input) => {
  const value = Number(String(input ?? '').trim().replace(/[u,]/gi, ''));
  return Number.isFinite(value) && value > 0 && value <= 100 ? Math.round(value * 100) / 100 : null;
};

// ── State and the API ───────────────────────────────────────────────────────

const state = { me: null, page: null, guildId: null, live: null, refresh: null, dirty: false };

class ApiError extends Error {
  constructor(message, status, data = {}) { super(message); this.status = status; this.data = data; }
}

async function api(path, { method = 'GET', body = undefined } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (method !== 'GET') headers['X-CSRF-Token'] = state.me?.csrf ?? '';
  let res;
  try {
    res = await fetch(`/api${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), credentials: 'same-origin' });
  } catch {
    throw new ApiError('Could not reach BetBuddies. Check your connection.', 0);
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/me') {
    location.href = `/login?next=${encodeURIComponent(location.pathname)}`;
    throw new ApiError('Log in again.', 401);
  }
  if (!res.ok) throw new ApiError(data.error || 'Something went wrong. Try again.', res.status, data);
  return data;
}

// ── Toasts and dialogs ──────────────────────────────────────────────────────

function toast(message, { kind = 'info', link = null, linkLabel = 'Open in Discord' } = {}) {
  const box = document.getElementById('toasts');
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  const glyph = { success: 'check-circle', error: 'x-circle', warning: 'warning', info: 'info' }[kind] ?? 'info';
  mount(el, html`${icon(glyph)}<span>${message}</span>${link && safeUrl(link) ? html`<a href="${link}" target="_blank" rel="noopener">${linkLabel}</a>` : ''}`);
  box.append(el);
  requestAnimationFrame(() => el.classList.add('in'));
  setTimeout(() => { el.classList.remove('in'); setTimeout(() => el.remove(), 300); }, kind === 'error' ? 7000 : 4500);
}

function confirmDialog({ title, body, confirm = 'Confirm', danger = false }) {
  return new Promise((resolve) => {
    const dialog = document.createElement('dialog');
    dialog.className = 'dialog';
    mount(dialog, html`
      <form method="dialog">
        <h3>${title}</h3>
        <p>${body}</p>
        <div class="dialog-actions">
          <button class="btn ghost" value="no">Cancel</button>
          <button class="btn ${danger ? 'danger' : 'primary'}" value="yes">${confirm}</button>
        </div>
      </form>`);
    document.body.append(dialog);
    dialog.addEventListener('close', () => { resolve(dialog.returnValue === 'yes'); dialog.remove(); });
    dialog.showModal();
  });
}

/** A button that shows it is working until the action settles. */
async function busy(button, action) {
  if (!button || button.disabled) return undefined;
  button.disabled = true;
  button.classList.add('loading');
  try {
    return await action();
  } finally {
    button.disabled = false;
    button.classList.remove('loading');
  }
}

// ── Router ──────────────────────────────────────────────────────────────────

const PAGES = ['overview', 'post', 'picks', 'profile', 'leaderboard', 'cappers', 'settings'];
const TITLES = { overview: 'Overview', post: 'Post a pick', picks: 'Picks', profile: 'Record', leaderboard: 'Leaderboard', cappers: 'Cappers', settings: 'Settings' };

function parseRoute(pathname) {
  const match = /^\/s\/(\d{15,25})(?:\/([a-z]+)(?:\/(\d{15,25}))?)?\/?$/.exec(pathname);
  if (match) {
    const page = match[2] ?? 'overview';
    // Only a profile takes a member: /s/<server>/profile/<member>.
    if (!PAGES.includes(page) || (match[3] && page !== 'profile')) return { page: null };
    return { guildId: match[1], page, member: match[3] ?? null };
  }
  if (pathname === '/' || pathname === '') return { page: 'servers' };
  return { page: null };
}

/** The tab title: the page, then the server. */
function setTitle(...parts) {
  document.title = [...parts.filter(Boolean), 'BetBuddies'].join(' · ');
}

function navigate(path, { replace = false } = {}) {
  if (state.dirty && !window.confirm('You have unsaved changes. Leave without saving?')) return;
  state.dirty = false;
  history[replace ? 'replaceState' : 'pushState']({}, '', path);
  route();
}

document.addEventListener('click', (event) => {
  const link = event.target.closest('a[data-link]');
  if (!link || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  navigate(link.getAttribute('href'));
});
window.addEventListener('popstate', () => { state.dirty = false; route(); });
window.addEventListener('beforeunload', (event) => { if (state.dirty) { event.preventDefault(); event.returnValue = ''; } });

async function route() {
  const { page, guildId, member } = parseRoute(location.pathname);
  closeMenus();
  if (page === 'servers') { stopLive(); setTitle('Your servers'); return renderServers(); }
  if (!page) { setTitle('Not found'); return renderMissing(); }
  const server = state.me.servers.find((entry) => entry.id === guildId);
  if (!server || !server.botIn) { stopLive(); setTitle('Not found'); return renderMissing(server); }
  if (['cappers', 'settings'].includes(page) && server.role !== 'admin') return navigate(`/s/${guildId}`, { replace: true });
  state.page = page;
  state.guildId = guildId;
  state.member = page === 'profile' && member !== state.me.user.id ? member : null;
  setTitle(TITLES[page], server.name);
  // Someone else's record is reached from the leaderboard, so that tab stays lit.
  renderShell(server, page === 'profile' && state.member ? 'leaderboard' : page);
  startLive(guildId);
  return renderPage();
}

// ── Shell ───────────────────────────────────────────────────────────────────

function serverIcon(server, cls = 'srv-icon') {
  if (server.icon) return pic(server.icon, cls, '');
  const letters = server.name.split(/\s+/).map((word) => word[0]).join('').slice(0, 2).toUpperCase();
  return html`<span class="${cls} initials">${letters}</span>`;
}

const roleBadge = (role) => html`<span class="badge ${role}">${role === 'admin' ? 'Admin' : 'Capper'}</span>`;

function topbar(server = null) {
  const { me } = state;
  return html`
    <header class="top">
      <a class="brand" href="/" data-link aria-label="Your servers">
        <img src="/logo-128.png" alt="" width="34" height="34"><span class="brand-name">BetBuddies</span><span class="brand-tag">Dashboard</span>
      </a>
      ${server ? html`
        <div class="switch">
          <button class="switch-btn" type="button" data-menu="servers" aria-haspopup="true" aria-expanded="false">
            ${serverIcon(server, 'srv-icon sm')}<span>${server.name}</span>${icon('caret-down', 'caret')}
          </button>
          <div class="menu" data-menu-panel="servers" hidden>
            ${state.me.servers.filter((entry) => entry.botIn).map((entry) => html`
              <a href="/s/${entry.id}" data-link class="${entry.id === server.id ? 'current' : ''}">${serverIcon(entry, 'srv-icon sm')}<span>${entry.name}</span>${roleBadge(entry.role)}</a>`)}
            <a href="/" data-link class="all">${icon('caret-left')}<span>All servers</span></a>
          </div>
        </div>` : ''}
      <div class="top-end">
        ${server ? html`<span class="live" data-live title="Updates the moment a pick is posted or graded"><i></i><span>Live</span></span>` : ''}
        <div class="switch">
          <button class="me-btn" type="button" data-menu="me" aria-haspopup="true" aria-expanded="false" aria-label="Account">
            ${pic(me.user.avatar, 'me-av')}<span class="me-name">${me.user.name}</span>${icon('caret-down', 'caret')}
          </button>
          <div class="menu right" data-menu-panel="me" hidden>
            <a href="https://betbuddies.xyz/docs/" target="_blank" rel="noopener">${icon('list-checks')}<span>Docs</span></a>
            <a href="https://discord.gg/w9yaBpPaRM" target="_blank" rel="noopener">${icon('discord-logo')}<span>Support server</span></a>
            <button type="button" data-action="logout">${icon('sign-out')}<span>Log out</span></button>
          </div>
        </div>
      </div>
    </header>`;
}

function closeMenus() {
  document.querySelectorAll('[data-menu-panel]').forEach((panel) => { panel.hidden = true; });
  document.querySelectorAll('[data-menu]').forEach((button) => button.setAttribute('aria-expanded', 'false'));
}

document.addEventListener('click', async (event) => {
  const toggle = event.target.closest('[data-menu]');
  if (toggle) {
    const panel = document.querySelector(`[data-menu-panel="${toggle.dataset.menu}"]`);
    const open = panel.hidden;
    closeMenus();
    panel.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    return;
  }
  if (!event.target.closest('.menu')) closeMenus();
  if (event.target.closest('[data-action="logout"]')) {
    await api('/logout', { method: 'POST' }).catch(() => {});
    location.href = '/';
  }
});
document.addEventListener('keydown', (event) => { if (event.key === 'Escape') closeMenus(); });

function renderShell(server, page) {
  const base = `/s/${server.id}`;
  const admin = server.role === 'admin';
  // Registered cappers have a record; an admin who never posted has none to show.
  const hasRecord = Boolean(server.capper) || server.role === 'capper';
  const nav = [
    ['overview', base, 'house', 'Overview'],
    ['post', `${base}/post`, 'paper-plane-tilt', 'Post a pick'],
    ['picks', `${base}/picks`, 'ticket', admin ? 'Picks' : 'My picks'],
    ...(hasRecord ? [['profile', `${base}/profile`, 'chart-line-up', 'My record']] : []),
    ['leaderboard', `${base}/leaderboard`, 'trophy', 'Leaderboard'],
    ...(admin ? [['cappers', `${base}/cappers`, 'users', 'Cappers'], ['settings', `${base}/settings`, 'gear-six', 'Settings']] : []),
  ];
  mount(app, html`
    ${topbar(server)}
    <div class="layout">
      <aside class="side">
        <div class="side-server">${serverIcon(server, 'srv-icon lg')}<div><b>${server.name}</b>${roleBadge(server.role)}</div></div>
        <nav class="side-nav" aria-label="Server">
          ${nav.map(([key, href, glyph, label]) => html`<a href="${href}" data-link class="${key === page ? 'active' : ''}" ${key === page ? raw('aria-current="page"') : ''}>${icon(glyph)}<span>${label}</span></a>`)}
        </nav>
        <a class="side-foot" href="https://discord.com/channels/${server.id}" target="_blank" rel="noopener">${icon('discord-logo')}<span>Open in Discord</span>${icon('arrow-square-out', 'ext')}</a>
      </aside>
      <section class="content" id="content" tabindex="-1">${skeleton()}</section>
    </div>`);
}

/** Grey shapes where the page will be, while it loads. */
const skeleton = () => html`
  <div class="loading-page" aria-busy="true" aria-label="Loading">
    <div class="sk sk-title"></div><div class="sk sk-line"></div>
    <div class="sk-row"><div class="sk sk-tile"></div><div class="sk sk-tile"></div><div class="sk sk-tile"></div><div class="sk sk-tile"></div></div>
    <div class="sk sk-card"></div>
  </div>`;

const content = () => document.getElementById('content');

function pageHead(title, sub, actions = '') {
  return html`<div class="page-head"><div><h1>${title}</h1>${sub ? html`<p>${sub}</p>` : ''}</div>${actions ? html`<div class="page-actions">${actions}</div>` : ''}</div>`;
}

function errorCard(error, retry = true) {
  return html`<div class="card empty error">${icon('warning')}<h3>That did not load</h3><p>${error.message}</p>${retry ? html`<button class="btn ghost" type="button" data-action="retry">${icon('arrows-clockwise')}Try again</button>` : ''}</div>`;
}

const PAGE_RENDERERS = {};

async function renderPage({ quiet = false } = {}) {
  const el = content();
  if (!el) return;
  const page = state.page;
  const renderer = PAGE_RENDERERS[page];
  try {
    await renderer(el, { quiet });
  } catch (error) {
    if (error.status === 403) {
      // Access changed (for example the capper was removed): reload the server list.
      state.me = await api('/me').catch(() => state.me);
    }
    if (!quiet) mount(el, html`${errorCard(error)}`);
  }
}

document.addEventListener('click', (event) => {
  if (event.target.closest('[data-action="retry"]')) renderPage();
});

// ── Live updates ────────────────────────────────────────────────────────────

const REFRESH_ON = {
  overview: ['picks', 'cappers', 'settings'],
  picks: ['picks'],
  profile: ['picks', 'cappers', 'settings'],
  leaderboard: ['picks', 'cappers'],
  cappers: ['cappers', 'picks', 'settings'],
  post: ['settings'],
  settings: ['settings'],
};

function setLive(on) {
  const el = document.querySelector('[data-live]');
  if (!el) return;
  el.classList.toggle('on', on);
  el.lastElementChild.textContent = on ? 'Live' : 'Reconnecting';
}

function startLive(guildId) {
  if (state.live?.guildId === guildId) { setLive(state.live.open); return; }
  stopLive();
  const source = new EventSource(`/api/guilds/${guildId}/live`);
  const entry = { guildId, source, open: false };
  state.live = entry;
  source.addEventListener('ready', () => { entry.open = true; setLive(true); });
  source.addEventListener('change', (event) => {
    let kind = 'picks';
    try { kind = JSON.parse(event.data).kind; } catch { /* keep the default */ }
    if (!(REFRESH_ON[state.page] ?? []).includes(kind)) return;
    // Never repaint over something being edited.
    if (state.dirty) return;
    clearTimeout(state.refresh);
    state.refresh = setTimeout(() => renderPage({ quiet: true }), 500);
  });
  source.onerror = () => { entry.open = false; setLive(false); };
}

function stopLive() {
  state.live?.source.close();
  state.live = null;
}

// ── Login and server list ───────────────────────────────────────────────────

const LOGIN_NOTES = {
  cancelled: 'Login was cancelled. Try again when you are ready.',
  expired: 'That login link expired. Start again.',
  failed: 'Discord did not let that login through. Try again in a moment.',
};

function renderLogin() {
  const note = LOGIN_NOTES[new URLSearchParams(location.search).get('login')];
  const next = location.pathname === '/' ? '' : `?next=${encodeURIComponent(location.pathname)}`;
  mount(app, html`
    <main class="login">
      <div class="login-glow" aria-hidden="true"></div>
      <div class="login-card">
        <img src="/logo-128.png" alt="" width="72" height="72">
        <p class="eyebrow">Dashboard</p>
        <h1>Run your picks from one place</h1>
        <p class="lede">Set up BetBuddies, post picks and watch every record update live.</p>
        ${note ? html`<p class="login-note">${icon('warning')}${note}</p>` : ''}
        <a class="btn discord lg" href="/login${next}">${icon('discord-logo')}Log in with Discord</a>
        <p class="fine">BetBuddies sees your Discord name, avatar and server list, nothing else.
          <a href="https://betbuddies.xyz/privacy/" target="_blank" rel="noopener">Privacy Policy</a></p>
      </div>
    </main>`);
}

function renderServers() {
  state.page = 'servers';
  state.guildId = null;
  const { servers } = state.me;
  const ready = servers.filter((server) => server.botIn);
  const addable = servers.filter((server) => !server.botIn);
  mount(app, html`
    ${topbar()}
    <main class="servers">
      ${pageHead('Your servers', 'Servers where you are an admin or a capper. Admins manage everything; cappers post and grade their own picks.')}
      ${ready.length ? html`
        <div class="server-grid">
          ${ready.map((server) => html`
            <a class="server-card" href="/s/${server.id}" data-link>
              ${serverIcon(server, 'srv-icon xl')}
              <div class="server-info"><b>${server.name}</b><span>${server.members ? `${server.members.toLocaleString()} members` : ''}</span></div>
              ${roleBadge(server.role)}
              ${icon('caret-right', 'go')}
            </a>`)}
        </div>` : html`
        <div class="card empty">${icon('discord-logo')}<h3>No servers yet</h3><p>Add BetBuddies to a server you manage, or ask an admin to make you a capper.</p>
          <a class="btn primary" href="${state.me.invite}" target="_blank" rel="noopener">${icon('plus')}Add to Discord</a></div>`}
      ${addable.length ? html`
        <h2 class="section-title">Add BetBuddies</h2>
        <div class="server-grid">
          ${addable.map((server) => html`
            <div class="server-card muted">
              ${serverIcon(server, 'srv-icon xl')}
              <div class="server-info"><b>${server.name}</b><span>You manage this server</span></div>
              <a class="btn ghost sm" href="${server.invite}" target="_blank" rel="noopener">${icon('plus')}Add</a>
            </div>`)}
        </div>` : ''}
      <p class="hint"><span>Missing a server? <a href="/login?next=/">Log in again</a> to refresh the list.</span></p>
    </main>`);
}

function renderMissing(server = null) {
  mount(app, html`
    ${topbar()}
    <main class="servers">
      <div class="card empty">${icon('warning')}<h3>${server && !server.botIn ? 'BetBuddies is not in that server yet' : 'You cannot open that server'}</h3>
        <p>${server && !server.botIn ? 'Add it first, then come back here.' : 'You need to be an admin or a capper there. If that just changed, log in again.'}</p>
        <div class="row">${server?.invite ? html`<a class="btn primary" href="${server.invite}" target="_blank" rel="noopener">${icon('plus')}Add BetBuddies</a>` : ''}
        <a class="btn ghost" href="/" data-link>${icon('caret-left')}Your servers</a></div></div>
    </main>`);
}

// ── Shared pieces ───────────────────────────────────────────────────────────

/** A capper's record in this server; your own lives at /profile. */
const profileHref = (userId) => `/s/${state.guildId}/profile${userId && userId !== state.me.user.id ? `/${userId}` : ''}`;

function shortDate(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
}

/** The profit curve, with its first date and "Today" under it. */
function curveBlock(points, { id, label, empty, height = 220 }) {
  const plot = curveSvg(points, { id, label, height });
  if (!plot) return html`<div class="empty small">${icon('chart-line-up')}<p>${empty}</p></div>`;
  return html`<div class="curve">${raw(plot)}</div><div class="curve-foot"><span>${shortDate(points[0].at)}</span><span>Today</span></div>`;
}

function statusPill(pick) {
  if (pick.status === 'pending') return html`<span class="pill pending">${icon('clock')}Pending</span>`;
  const label = pick.status === 'win' ? 'Win' : pick.status === 'loss' ? 'Loss' : pick.status === 'push' ? 'Push' : pick.statusLabel;
  return html`<span class="pill ${pick.status}">${label} <b>${units(pick.net)}</b></span>`;
}

const chipIcon = (src) => (src ? pic(src, 'emo') : '');

function pickRow(pick, { actions = false, compact = false } = {}) {
  const url = safeUrl(pick.url);
  const meta = html`${chipIcon(pick.sport.icon)}${pick.sport.value}<i>·</i>${chipIcon(pick.betType.icon)}${pick.betType.value}<i>·</i>${chipIcon(pick.platform.icon)}${pick.platform.value}`;
  const buttons = [];
  if (actions && pick.can.grade) {
    buttons.push(html`<button class="btn xs win" type="button" data-grade="win" data-pick="${pick.id}">${icon('check-circle')}Win</button>`,
      html`<button class="btn xs push" type="button" data-grade="push" data-pick="${pick.id}">${icon('minus-circle')}Push</button>`,
      html`<button class="btn xs loss" type="button" data-grade="loss" data-pick="${pick.id}">${icon('x-circle')}Loss</button>`);
  }
  if (actions && pick.can.undo) buttons.push(html`<button class="btn xs ghost" type="button" data-undo="${pick.id}">${icon('arrow-counter-clockwise')}Undo</button>`);
  if (actions && pick.can.remove) buttons.push(html`<button class="btn xs ghost icon-only" type="button" data-delete="${pick.id}" aria-label="Delete pick" title="Delete pick">${icon('trash')}</button>`);
  return html`
    <article class="pick ${compact ? 'compact' : ''}" data-id="${pick.id}">
      ${pic(pick.capper.avatar, 'pick-av')}
      <div class="pick-main">
        <div class="pick-top"><b>${pick.capper.name}</b><span>${ago(pick.createdAt)}</span>${pick.legs.length ? html`<span class="tag">${plural(pick.legs.length, 'leg')}</span>` : ''}</div>
        ${url ? html`<a class="pick-title" href="${url}" target="_blank" rel="noopener">${pick.title}${icon('arrow-square-out', 'ext')}</a>` : html`<span class="pick-title">${pick.title}</span>`}
        <div class="pick-meta">${meta}<i>·</i><span class="stake">${pick.units}U at ${pick.odds}</span></div>
      </div>
      <div class="pick-side">${statusPill(pick)}${buttons.length ? html`<div class="pick-actions">${buttons}</div>` : ''}</div>
    </article>`;
}

/** Grade, undo and delete buttons on any list of picks. */
function bindPickActions(el, reload) {
  el.addEventListener('click', async (event) => {
    const grade = event.target.closest('[data-grade]');
    const undo = event.target.closest('[data-undo]');
    const remove = event.target.closest('[data-delete]');
    const base = `/guilds/${state.guildId}/picks`;
    try {
      if (grade) {
        await busy(grade, async () => {
          const result = await api(`${base}/${grade.dataset.pick}/grade`, { method: 'POST', body: { outcome: grade.dataset.grade } });
          toast(`Graded ${grade.dataset.grade.toUpperCase()} · ${units(result.net)}. The pick in Discord is updated too.`, { kind: 'success', link: result.pick.url });
        });
        await reload();
      } else if (undo) {
        if (!await confirmDialog({ title: 'Undo this grade?', body: 'The pick goes back to pending and its result comes out of every stat.', confirm: 'Undo grade' })) return;
        await busy(undo, () => api(`${base}/${undo.dataset.undo}/undo`, { method: 'POST' }));
        toast('Grade undone. The pick is pending again.', { kind: 'success' });
        await reload();
      } else if (remove) {
        if (!await confirmDialog({ title: 'Delete this pick?', body: 'It is removed from the record and its message in Discord is deleted. This cannot be undone.', confirm: 'Delete pick', danger: true })) return;
        const result = await busy(remove, () => api(`${base}/${remove.dataset.delete}`, { method: 'DELETE' }));
        toast(result?.messageDeleted || result?.messageMissing ? 'Pick deleted.' : 'Pick deleted. Its message in Discord could not be removed; check BetBuddies can manage messages there.', { kind: 'success' });
        await reload();
      }
    } catch (error) {
      toast(error.message, { kind: 'error' });
    }
  });
}

const streak = (s) => (s ? html`<span class="streak ${s.type}">${s.type === 'win' ? 'W' : s.type === 'loss' ? 'L' : 'P'}${s.count}</span>` : html`<span class="muted">—</span>`);

// ── Overview ────────────────────────────────────────────────────────────────

PAGE_RENDERERS.overview = async (el) => {
  const data = await api(`/guilds/${state.guildId}`);
  const { all, today, month } = data.stats;
  const missing = (data.checklist ?? []).filter((item) => !item.done && !item.optional);
  // The full list while something required is missing; then only the optional extras left; then nothing.
  const shown = missing.length ? data.checklist : (data.checklist ?? []).filter((item) => !item.done);
  const base = `/s/${state.guildId}`;
  mount(el, html`
    ${pageHead('Overview', 'Everything updates on its own as picks are posted and graded.',
    html`<a class="btn primary" href="${base}/post" data-link>${icon('paper-plane-tilt')}Post a pick</a>`)}
    ${shown.length ? html`
      <section class="card checklist ${missing.length ? 'todo' : 'extras'}">
        <div class="card-head"><h2>${missing.length ? 'Finish setting up' : 'Optional extras'}</h2><span class="muted">${data.checklist.filter((item) => item.done).length} of ${data.checklist.length} done</span></div>
        <ul>
          ${shown.map((item) => html`
            <li class="${item.done ? 'ok' : item.optional ? 'optional' : 'needed'}">
              ${icon(item.done ? 'check-circle' : item.optional ? 'plus-circle' : 'warning')}
              <div><b>${item.label}</b>${item.optional && !item.done ? html`<span class="tag">Optional</span>` : ''}<span>${item.detail}</span></div>
              ${item.done ? '' : html`<a class="btn xs ghost" href="${base}/${item.page}" data-link>Set up</a>`}
            </li>`)}
        </ul>
      </section>` : ''}
    <section class="tiles">
      <div class="tile hero ${tone(all.profit)}"><span>Profit · all time</span><b>${units(all.profit)}</b><em>${signedPct(all.roi)} ROI · ${plural(all.settled, 'graded pick')}</em></div>
      <div class="tile"><span>Record</span><b>${all.record}</b><em>${pct(all.winRate)} win rate</em></div>
      <div class="tile"><span>Pending</span><b>${all.pending}</b><em>waiting on a result</em></div>
      <div class="tile"><span>Today</span><b class="${tone(today.profit)}">${units(today.profit)}</b><em>${plural(today.total, 'pick')} posted</em></div>
      <div class="tile"><span>Cappers</span><b>${data.cappers.active}</b><em>active${data.cappers.total > data.cappers.active ? ` of ${data.cappers.total}` : ''}</em></div>
    </section>
    <div class="cols">
      <section class="card">
        <div class="card-head"><h2>${icon('broadcast')}Latest picks</h2><a class="link" href="${base}/picks" data-link>All picks</a></div>
        ${data.recent.length ? html`<div class="pick-list" data-picks>${data.recent.map((pick) => pickRow(pick, { compact: true }))}</div>`
    : html`<div class="empty small">${icon('ticket')}<p>No picks yet. The first one will show up here the moment it is posted.</p></div>`}
      </section>
      <div class="stack">
        <section class="card">
          <div class="card-head"><h2>${icon('chart-line-up')}Server profit · 30 days</h2><strong class="card-figure ${tone(month.profit)}">${units(month.profit)}</strong></div>
          ${curveBlock(data.curve, { id: 'overview', label: 'Server profit over the last 30 days', empty: 'The curve starts with the first pick graded in the last 30 days.' })}
          ${month.settled ? html`<p class="curve-note">${month.record} · ${pct(month.winRate)} win rate · ${signedPct(month.roi)} ROI</p>` : ''}
        </section>
        <section class="card">
          <div class="card-head"><h2>${icon('trophy')}Top cappers · 30 days</h2><a class="link" href="${base}/leaderboard" data-link>Leaderboard</a></div>
          ${data.top.length ? html`<ol class="rank-list">
            ${data.top.map((row, i) => html`<li><a href="${profileHref(row.capper.id)}" data-link><span class="rank r${i + 1}">${i + 1}</span>${pic(row.capper.avatar, 'av')}<div><b>${row.capper.name}</b><span>${row.record} · ${pct(row.winRate)}</span></div><strong class="${tone(row.profit)}">${units(row.profit)}</strong></a></li>`)}
          </ol>` : html`<div class="empty small">${icon('trophy')}<p>No graded picks in the last 30 days.</p></div>`}
        </section>
      </div>
    </div>`);
};

// ── Picks ───────────────────────────────────────────────────────────────────

const pickFilters = { status: '', period: 'all', capper: '', q: '', page: 1 };

PAGE_RENDERERS.picks = async (el, { quiet }) => {
  const params = new URLSearchParams(Object.entries(pickFilters).filter(([, value]) => value !== '' && value !== null));
  const data = await api(`/guilds/${state.guildId}/picks?${params}`);
  const admin = data.role === 'admin';
  const periods = [['all', 'All time'], ['today', 'Today'], ['yesterday', 'Yesterday'], ['7d', 'Last 7 days'], ['30d', 'Last 30 days'], ['week', 'This week'], ['month', 'This month'], ['year', 'Year to date']];
  const tabs = [['', 'All'], ['pending', 'Pending'], ['win', 'Wins'], ['loss', 'Losses'], ['push', 'Pushes']];
  const s = data.summary;
  const searchFocused = document.activeElement?.matches?.('[data-filter="q"]');
  mount(el, html`
    ${pageHead(admin ? 'Picks' : 'My picks', `${plural(data.total, 'pick')} · ${s.record} · ${units(s.profit)} · ${signedPct(s.roi)} ROI`,
    html`<a class="btn primary" href="/s/${state.guildId}/post" data-link>${icon('paper-plane-tilt')}Post a pick</a>`)}
    <div class="filters">
      <div class="tabs" role="tablist">${tabs.map(([value, label]) => html`<button type="button" role="tab" class="${pickFilters.status === value ? 'on' : ''}" data-status="${value}">${label}</button>`)}</div>
      <div class="filter-row">
        <label class="search">${icon('magnifying-glass')}<input type="search" placeholder="Search picks" value="${pickFilters.q}" data-filter="q" aria-label="Search picks"></label>
        <select data-filter="period" aria-label="Period">${periods.map(([value, label]) => html`<option value="${value}" ${value === pickFilters.period ? raw('selected') : ''}>${label}</option>`)}</select>
        ${admin && data.cappers?.length ? html`<select data-filter="capper" aria-label="Capper"><option value="">Every capper</option>${data.cappers.map((capper) => html`<option value="${capper.id}" ${capper.id === pickFilters.capper ? raw('selected') : ''}>${capper.name}</option>`)}</select>` : ''}
      </div>
    </div>
    <section class="card flush">
      ${data.picks.length ? html`<div class="pick-list" data-picks>${data.picks.map((pick) => pickRow(pick, { actions: true }))}</div>`
    : html`<div class="empty">${icon('ticket')}<h3>No picks here</h3><p>${pickFilters.status || pickFilters.q || pickFilters.capper || pickFilters.period !== 'all' ? 'Nothing matches these filters.' : 'Posted picks show up here.'}</p></div>`}
    </section>
    ${data.pages > 1 ? html`<nav class="pager" aria-label="Pages">
      <button class="btn ghost sm" type="button" data-page="${data.page - 1}" ${data.page <= 1 ? raw('disabled') : ''}>${icon('caret-left')}Newer</button>
      <span>Page ${data.page} of ${data.pages}</span>
      <button class="btn ghost sm" type="button" data-page="${data.page + 1}" ${data.page >= data.pages ? raw('disabled') : ''}>Older${icon('caret-right')}</button>
    </nav>` : ''}`);

  if (searchFocused) {
    const input = el.querySelector('[data-filter="q"]');
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }
  if (!el.dataset.bound) {
    el.dataset.bound = 'picks';
    bindPickActions(el, () => renderPage({ quiet: true }));
  }
  el.querySelectorAll('[data-status]').forEach((button) => button.addEventListener('click', () => { pickFilters.status = button.dataset.status; pickFilters.page = 1; renderPage(); }));
  el.querySelectorAll('select[data-filter]').forEach((select) => select.addEventListener('change', () => { pickFilters[select.dataset.filter] = select.value; pickFilters.page = 1; renderPage(); }));
  let timer;
  el.querySelector('[data-filter="q"]').addEventListener('input', (event) => {
    clearTimeout(timer);
    timer = setTimeout(() => { pickFilters.q = event.target.value.trim(); pickFilters.page = 1; renderPage(); }, 300);
  });
  el.querySelectorAll('[data-page]').forEach((button) => button.addEventListener('click', () => { pickFilters.page = Number(button.dataset.page); renderPage(); window.scrollTo({ top: 0 }); }));
  if (!quiet) el.focus({ preventScroll: true });
};

// ── Record: one capper's profile, and their public page ────────────────────

const recordFilters = { period: 'all' };
const currentServer = () => state.me.servers.find((entry) => entry.id === state.guildId) ?? null;
const STREAK_LETTER = { win: 'W', loss: 'L', push: 'P' };

function formStrip(form) {
  return html`<ol class="form-strip" aria-label="Last ${form.length} graded picks, oldest first">
    ${form.map((entry) => html`<li class="${entry.status}" title="${shortDate(entry.at)} · ${entry.title} · ${units(entry.net)}"><span aria-hidden="true">${STREAK_LETTER[entry.status] ?? '·'}</span><span class="sr">${entry.status}, ${units(entry.net)}</span></li>`)}
  </ol>`;
}

function splitList(rows, scale) {
  if (!rows.length) return html`<div class="empty small"><p>Nothing graded in this period.</p></div>`;
  return html`<ul class="split-list">
    ${rows.map((row) => html`<li>
      <span class="split-name">${chipIcon(row.icon)}<b>${row.key}</b><em>${row.record}</em></span>
      <span class="split-bar ${tone(row.profit)}" aria-hidden="true"><i style="width:${scale ? Math.min(100, (Math.abs(row.profit) / scale) * 100).toFixed(1) : 0}%"></i></span>
      <strong class="${tone(row.profit)}">${units(row.profit)}</strong>
      <span class="split-roi">${signedPct(row.roi)}</span>
    </li>`)}
  </ul>`;
}

/** A graded pick on a record: read-only, with the day it was posted. */
function recordPickRow(pick) {
  const posted = new Date(pick.postedAt);
  return html`
    <article class="pick record-pick">
      <span class="pick-day" title="Posted ${posted.toLocaleString()}"><b>${posted.toLocaleDateString(undefined, { month: 'short' })}</b>${posted.getDate()}</span>
      <div class="pick-main">
        <span class="pick-title">${pick.title}</span>
        ${pick.pick ? html`<p class="pick-text">${pick.pick}</p>` : ''}
        <div class="pick-meta">${chipIcon(pick.sport.icon)}${pick.sport.value}<i>·</i>${chipIcon(pick.betType.icon)}${pick.betType.value}<i>·</i>${chipIcon(pick.platform.icon)}${pick.platform.value}<i>·</i><span class="stake">${pick.units}U at ${pick.odds}</span>${pick.legs.length ? html`<span class="tag">${plural(pick.legs.length, 'leg')}</span>` : ''}${pick.imported ? html`<span class="tag">Imported</span>` : ''}</div>
      </div>
      <div class="pick-side">${statusPill(pick)}</div>
    </article>`;
}

/** The public page's controls, for the capper; a status line for admins. */
function publicCard(data) {
  const pub = data.public;
  if (!pub) return '';
  if (!data.own) {
    return html`<p class="notice ${pub.live ? 'ok' : 'neutral'}">${icon('globe-simple')}<span>${pub.live
      ? html`<b>Their public record page is on.</b> <a href="${safeUrl(pub.url)}" target="_blank" rel="noopener">Open it</a>`
      : pub.on && !pub.allowed ? 'Their public page is hidden: public record pages are off in Settings.' : 'Their public record page is off.'}</span></p>`;
  }
  const bio = html`
    <label class="field bio-field"><span>Bio <em>shown on your public page, ${data.bioMax} characters at most</em></span>
      <textarea data-bio maxlength="${data.bioMax}" rows="2" placeholder="NBA sides and totals. Every pick posted before tip-off.">${data.capper.bio ?? ''}</textarea></label>
    <div class="bio-actions" data-bio-actions hidden><button class="btn ghost sm" type="button" data-bio-reset>Cancel</button><button class="btn primary sm" type="button" data-bio-save>${icon('check')}Save bio</button></div>`;
  if (!pub.allowed) {
    return html`<section class="card share off">
      <div class="share-head">${icon('globe-simple', 'share-icon')}<div><h2>Public record page</h2><p>An admin has turned public record pages off for this server, so yours cannot be shown.${pub.on ? ' Your link is kept and works again if they turn them back on.' : ''}</p></div></div>
    </section>`;
  }
  if (!pub.on) {
    return html`<section class="card share">
      <div class="share-head">${icon('globe-simple', 'share-icon')}<div>
        <h2>Share your record outside Discord</h2>
        <p>Turn on a public page with your name, avatar and bio, this server's name, your numbers and your graded picks. Pending picks stay private. Only people you give the link to will find it, and search engines are asked not to list it.</p>
      </div>
      <button class="btn primary" type="button" data-public="on">${icon('globe-simple')}Turn on public page</button></div>
      ${bio}
    </section>`;
  }
  return html`<section class="card share on">
    <div class="share-head">${icon('globe-simple', 'share-icon')}<div>
      <h2>Your public page is on <span class="live-dot" aria-hidden="true"></span></h2>
      <p>Anyone with this link can see your record and graded picks. Pending picks stay private until they are graded.</p>
    </div></div>
    <div class="share-link">
      <input readonly value="${pub.url}" aria-label="Your public page's link" data-share-url>
      <button class="btn ghost sm" type="button" data-copy>${icon('copy')}Copy link</button>
      <a class="btn ghost sm" href="${safeUrl(pub.url)}" target="_blank" rel="noopener">${icon('arrow-square-out')}Open</a>
    </div>
    ${bio}
    <div class="share-foot"><span>Turning it off breaks this link. Turning it on again makes a new one.</span><button class="btn xs ghost" type="button" data-public="off">Turn off</button></div>
  </section>`;
}

PAGE_RENDERERS.profile = async (el, { quiet }) => {
  const member = state.member;
  const data = await api(`/guilds/${state.guildId}/profile/${member ?? 'me'}?period=${encodeURIComponent(recordFilters.period)}`);
  if (state.member !== member || state.page !== 'profile') return;
  if (!data.registered) {
    mount(el, html`
      ${pageHead('My record', null)}
      <div class="card empty">${icon('chart-line-up')}<h3>No record to show yet</h3>
        <p>Records belong to registered cappers. You can post picks through the capper role, but an admin has to add you on the Cappers page before your record, and a public page for it, can be shown.</p></div>`);
    return;
  }

  const { capper, record: r } = data;
  const s = r.stats;
  setTitle(data.own ? 'My record' : capper.name, currentServer()?.name);
  const scale = Math.max(0, ...[...r.sports, ...r.betTypes].map((row) => Math.abs(row.profit)));
  const since = new Date(capper.since);
  // The same six numbers, and the same notes, as the public page.
  const tiles = [
    ['Win rate', pct(s.winRate), s.avgImplied !== null && s.decided ? `break-even ${pct(s.avgImplied)}` : 'graded picks only', ''],
    ['Edge', s.edge === null ? '—' : `${signed(s.edge, 1)} pts`, s.edge === null ? 'win rate − break-even' : s.edge >= 0 ? 'beating the prices' : 'behind the prices', s.edge === null ? '' : tone(s.edge)],
    ['Average odds', s.avgOdds ?? '—', s.avgUnits === null ? 'no graded picks' : `${s.avgUnits.toFixed(2)}U a pick`, ''],
    ['Streak', s.streak ? `${STREAK_LETTER[s.streak.type]}${s.streak.count}` : '—', s.longestWin ? `best run W${s.longestWin}` : 'pushes skip, not break', s.streak ? (s.streak.type === 'win' ? 'up' : s.streak.type === 'loss' ? 'down' : '') : ''],
    ['Best pick', s.biggestWin ? units(s.biggestWin.net) : '—', s.biggestWin ? s.biggestWin.title : 'no wins yet', s.biggestWin ? 'up' : ''],
    ['Pending', String(s.pending), s.pending ? `${s.unitsPending}U in play` : 'nothing open', ''],
  ];

  mount(el, html`
    <div class="profile-head">
      ${pic(capper.avatar, 'profile-av')}
      <div class="profile-id">
        <p class="eyebrow">${data.own ? 'My record' : 'Capper record'}</p>
        <h1>${capper.name}${capper.tier ? html`<span class="tag">${capper.tier}</span>` : ''}${capper.active ? '' : html`<span class="tag off">Inactive</span>`}</h1>
        <p class="profile-sub">@${capper.username}${Number.isNaN(since.getTime()) ? '' : ` · capper here since ${since.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}`}</p>
        ${capper.bio && !data.own ? html`<p class="profile-bio">${capper.bio}</p>` : ''}
      </div>
      <div class="tabs period-tabs" role="tablist" aria-label="Period">${r.periods.map((period) => html`<button type="button" role="tab" class="${period.value === r.period ? 'on' : ''}" aria-selected="${period.value === r.period}" data-period="${period.value}">${period.label}</button>`)}</div>
    </div>

    ${publicCard(data)}

    <section class="card record-hero">
      <div class="record-figure">
        <span class="label">Profit · ${r.periodLabel}</span>
        <b class="${tone(s.profit)}">${units(s.profit)}</b>
        <em>${s.settled ? html`${signedPct(s.roi)} ROI · ${s.record} · ${plural(s.settled, 'graded pick')}` : `No graded picks ${r.period === 'all' ? 'yet' : 'in this period'}`}</em>
      </div>
      ${curveBlock(r.curve, { id: 'record', height: 260, label: `${capper.name}'s profit, ${r.periodLabel.toLowerCase()}`, empty: r.period === 'all' ? 'The curve starts with the first graded pick.' : 'Nothing was graded in this period. Try a longer one.' })}
      <p class="windows">${r.windows.map((window) => html`<span><em>${window.label}</em><b class="${tone(window.profit)}">${units(window.profit)}</b></span>`)}</p>
    </section>

    ${s.settled ? html`<section class="tiles six">${tiles.map(([label, value, note, cls]) => html`<div class="tile"><span>${label}</span><b class="${cls}">${value}</b><em>${note}</em></div>`)}</section>` : ''}

    ${r.form.length ? html`<section class="card">
      <div class="card-head"><h2>${icon('lightning')}Form</h2><span class="muted">Last ${plural(r.form.length, 'graded pick')}, oldest first</span></div>
      ${formStrip(r.form)}
    </section>` : ''}

    ${s.settled ? html`<div class="cols even">
      <section class="card"><div class="card-head"><h2>${icon('target')}By sport</h2></div>${splitList(r.sports, scale)}</section>
      <section class="card"><div class="card-head"><h2>${icon('ticket')}By bet type</h2></div>${splitList(r.betTypes, scale)}</section>
    </div>` : ''}

    <section class="card flush">
      <div class="card-head pad"><h2>${icon('list-checks')}Graded picks</h2><span class="muted">${r.picks.length < s.settled ? `Latest ${r.picks.length} of ${s.settled}` : plural(r.picks.length, 'pick')}</span></div>
      ${r.picks.length ? html`<div class="pick-list">${r.picks.map(recordPickRow)}</div>`
    : html`<div class="empty">${icon('ticket')}<h3>Nothing graded yet</h3><p>${r.period === 'all' ? 'Graded picks show up here, newest first.' : 'Nothing was graded in this period.'}</p></div>`}
    </section>
    ${r.imported ? html`<p class="hint">${icon('info')}<span>${plural(r.imported, 'pick')} in this period came from an imported betting log rather than Discord, and are marked Imported.</span></p>` : ''}`);

  el.querySelectorAll('[data-period]').forEach((button) => button.addEventListener('click', () => {
    recordFilters.period = button.dataset.period;
    renderPage();
  }));
  bindPublicCard(el, data);
  if (!quiet) el.focus({ preventScroll: true });
};

function bindPublicCard(el, data) {
  const bio = el.querySelector('[data-bio]');
  const actions = el.querySelector('[data-bio-actions]');
  if (bio) {
    const saved = data.capper.bio ?? '';
    const sync = () => {
      state.dirty = bio.value.trim() !== saved.trim();
      actions.hidden = !state.dirty;
    };
    bio.addEventListener('input', sync);
    el.querySelector('[data-bio-reset]').addEventListener('click', () => { bio.value = saved; sync(); });
    el.querySelector('[data-bio-save]').addEventListener('click', async (event) => {
      try {
        await busy(event.currentTarget, () => api(`/guilds/${state.guildId}/profile`, { method: 'PATCH', body: { bio: bio.value } }));
        state.dirty = false;
        toast('Bio saved.', { kind: 'success' });
        renderPage({ quiet: true });
      } catch (error) {
        toast(error.message, { kind: 'error' });
      }
    });
  }
  el.querySelector('[data-copy]')?.addEventListener('click', async () => {
    const url = el.querySelector('[data-share-url]').value;
    try {
      await navigator.clipboard.writeText(url);
      toast('Link copied. Paste it anywhere you want to show your record.', { kind: 'success' });
    } catch {
      el.querySelector('[data-share-url]').select();
      toast('Press Ctrl+C to copy the link.', { kind: 'info' });
    }
  });
  el.querySelectorAll('[data-public]').forEach((button) => button.addEventListener('click', async () => {
    const on = button.dataset.public === 'on';
    if (!on && !await confirmDialog({ title: 'Turn off your public page?', body: 'The link stops working straight away. If you turn the page on again later, it gets a new link.', confirm: 'Turn off', danger: true })) return;
    try {
      const result = await busy(button, () => api(`/guilds/${state.guildId}/profile`, { method: 'PATCH', body: { public: on } }));
      const server = currentServer();
      if (server?.capper) server.capper.public = result.public.on;
      state.dirty = false;
      toast(on ? 'Your public page is on. Copy the link to share it.' : 'Your public page is off. The old link no longer works.', { kind: 'success', link: on ? result.public.url : null, linkLabel: 'Open' });
      renderPage({ quiet: true });
    } catch (error) {
      toast(error.message, { kind: 'error' });
    }
  }));
}

// ── Leaderboard ─────────────────────────────────────────────────────────────

const boardFilters = { period: '30d', metric: 'profit', min: 1 };

PAGE_RENDERERS.leaderboard = async (el) => {
  const data = await api(`/guilds/${state.guildId}/leaderboard?${new URLSearchParams(boardFilters)}`);
  const metricLabel = data.metrics.find((metric) => metric.value === data.metric)?.label ?? 'Profit';
  mount(el, html`
    ${pageHead('Leaderboard', `Ranked by ${metricLabel.toLowerCase()}. Built from graded picks only. Open a capper to see their full record.`)}
    <div class="filters"><div class="filter-row">
      <select data-board="period" aria-label="Period">${data.periods.map((period) => html`<option value="${period.value}" ${period.value === data.period ? raw('selected') : ''}>${period.label}</option>`)}</select>
      <select data-board="metric" aria-label="Rank by">${data.metrics.map((metric) => html`<option value="${metric.value}" ${metric.value === data.metric ? raw('selected') : ''}>Rank by ${metric.label}</option>`)}</select>
      <select data-board="min" aria-label="Minimum graded picks">${[1, 5, 10, 25].map((n) => html`<option value="${n}" ${n === data.min ? raw('selected') : ''}>${n === 1 ? 'Everyone' : `${n}+ graded picks`}</option>`)}</select>
    </div></div>
    <section class="card flush">
      ${data.rows.length ? html`
        <div class="board" role="table" aria-label="Leaderboard">
          <div class="board-row head" role="row"><span>#</span><span>Capper</span><span>Record</span><span>Win rate</span><span>ROI</span><span>Streak</span><span>Profit</span></div>
          ${data.rows.map((row) => html`
            <div class="board-row ${row.capper.me ? 'me' : ''}" role="row">
              <span class="rank r${row.rank}">${row.rank}</span>
              <a class="who" href="${profileHref(row.capper.id)}" data-link>${pic(row.capper.avatar, 'av')}<b>${row.capper.name}</b>${row.capper.tier ? html`<span class="tag">${row.capper.tier}</span>` : ''}${row.capper.me ? html`<span class="tag me">You</span>` : ''}</a>
              <span data-label="Record">${row.record}</span>
              <span data-label="Win rate">${pct(row.winRate)}</span>
              <span data-label="ROI" class="${tone(row.roi)}">${signedPct(row.roi)}</span>
              <span data-label="Streak">${streak(row.streak)}</span>
              <span data-label="Profit" class="profit ${tone(row.profit)}">${units(row.profit)}</span>
            </div>`)}
        </div>` : html`<div class="empty">${icon('trophy')}<h3>Nobody qualifies yet</h3><p>No capper has enough graded picks in this period. Try a longer period or everyone.</p></div>`}
    </section>`);
  el.querySelectorAll('[data-board]').forEach((select) => select.addEventListener('change', () => {
    boardFilters[select.dataset.board] = select.value;
    renderPage();
  }));
};

// ── Post a pick ─────────────────────────────────────────────────────────────

let draft = null;
const freshDraft = () => ({ platform: '', sport: '', betType: '', confidence: 'standard', title: '', description: '', units: '', odds: '', betslipLink: '', legs: [], image: null, imageName: '' });

PAGE_RENDERERS.post = async (el, { quiet }) => {
  const data = await api(`/guilds/${state.guildId}/form`);
  if (quiet && el.querySelector('[data-post-form]')) {
    // Only the channel status can change underneath an open form.
    const status = el.querySelector('[data-plays]');
    if (status) mount(status, playsStatus(data));
    return;
  }
  draft = draft && draft.guildId === state.guildId ? draft : { ...freshDraft(), guildId: state.guildId };
  const { options } = data;
  const chips = (field, list, { stars = false } = {}) => html`
    <div class="chips" role="radiogroup">
      ${list.map((option) => html`
        <label class="chip ${draft[field] === option.value ? 'on' : ''}" title="${option.description ?? option.label}">
          <input type="radio" name="${field}" value="${option.value}" ${draft[field] === option.value ? raw('checked') : ''}>
          ${chipIcon(option.icon)}<span>${option.label}</span>${stars ? html`<span class="stars">${'★'.repeat(option.stars)}</span>` : ''}
        </label>`)}
    </div>`;

  mount(el, html`
    ${pageHead('Post a pick', 'It goes to the plays channel as the same card /betslip posts, with the grade and tail buttons.')}
    <div class="post">
      <form class="card post-form" data-post-form novalidate>
        ${data.vote?.needed ? voteNotice(data.vote.url, 'post picks') : ''}
        <div data-plays>${playsStatus(data)}</div>
        <fieldset><legend>Sportsbook</legend>${chips('platform', options.platforms)}</fieldset>
        <fieldset><legend>Sport</legend>${chips('sport', options.sports)}</fieldset>
        <fieldset><legend>Bet type</legend>${chips('betType', options.betTypes)}</fieldset>
        <fieldset><legend>Confidence</legend>${chips('confidence', options.confidence, { stars: true })}</fieldset>
        <fieldset class="fields">
          <legend>The pick</legend>
          <label class="field"><span>Game or event</span><input name="title" maxlength="100" placeholder="Lakers vs Celtics" value="${draft.title}" required></label>
          <label class="field"><span>Pick and reasoning</span><textarea name="description" maxlength="1000" rows="4" placeholder="Celtics -4.5. They are 8-2 against the spread at home and Porzingis is back." required>${draft.description}</textarea></label>
          <div class="legs" data-legs></div>
          <div class="field-row">
            <label class="field"><span>Units</span><input name="units" inputmode="decimal" placeholder="1" value="${draft.units}" required></label>
            <label class="field" data-odds-field><span>Odds</span><input name="odds" inputmode="text" placeholder="-110" value="${draft.odds}" required></label>
          </div>
          <p class="calc" data-calc></p>
          <label class="field"><span>Betslip link <em>optional</em></span><input name="betslipLink" type="url" maxlength="400" placeholder="https://" value="${draft.betslipLink}"></label>
        </fieldset>
        <fieldset>
          <legend>Screenshot ${data.requireImage ? html`<em class="req">required here</em>` : html`<em>optional</em>`}</legend>
          <label class="drop" data-drop>
            <input type="file" accept="image/png,image/jpeg,image/gif,image/webp" data-file hidden>
            <span class="drop-empty">${icon('image')}<b>Add the slip screenshot</b><span>PNG, JPG, GIF or WebP, up to 8 MB. Drop it here or click.</span></span>
            <span class="drop-full"><img alt="Slip screenshot" data-drop-img><button class="btn xs ghost" type="button" data-clear-image>${icon('x')}Remove</button></span>
          </label>
        </fieldset>
        <div class="post-bar">
          <p class="form-error" data-error role="alert"></p>
          <button class="btn primary lg" type="submit" data-submit>${icon('paper-plane-tilt')}Post pick</button>
        </div>
      </form>
      <aside class="preview" aria-label="Preview in Discord">
        <p class="preview-label">${icon('discord-logo')}Preview</p>
        <div class="dc" data-preview></div>
      </aside>
    </div>`);

  const form = el.querySelector('[data-post-form]');
  const update = () => { renderLegs(form); renderCalc(form); renderPreview(el, data); };

  form.addEventListener('change', (event) => {
    const input = event.target;
    if (input.type === 'radio') {
      draft[input.name] = input.value;
      form.querySelectorAll(`input[name="${input.name}"]`).forEach((radio) => radio.closest('.chip').classList.toggle('on', radio.checked));
      if (input.name === 'betType') {
        const multi = options.betTypes.find((type) => type.value === input.value)?.multi;
        if (multi && draft.legs.length < 2) draft.legs = [...draft.legs, ...Array(2 - draft.legs.length).fill(null).map(() => ({ description: '', odds: '' }))];
        if (!multi) draft.legs = [];
      }
      update();
    }
  });
  form.addEventListener('input', (event) => {
    const input = event.target;
    if (input.dataset.leg !== undefined) {
      draft.legs[Number(input.dataset.leg)][input.dataset.key] = input.value;
    } else if (input.name && input.type !== 'radio' && input.type !== 'file') {
      draft[input.name] = input.value;
    }
    renderCalc(form);
    renderPreview(el, data);
  });
  form.addEventListener('click', (event) => {
    if (event.target.closest('[data-add-leg]')) {
      if (draft.legs.length < 12) draft.legs.push({ description: '', odds: '' });
      update();
    }
    const removeLeg = event.target.closest('[data-remove-leg]');
    if (removeLeg) {
      draft.legs.splice(Number(removeLeg.dataset.removeLeg), 1);
      if (draft.legs.length === 1) draft.legs.push({ description: '', odds: '' });
      update();
    }
    if (event.target.closest('[data-clear-image]')) {
      event.preventDefault();
      draft.image = null;
      draft.imageName = '';
      showImage(el);
      renderPreview(el, data);
    }
  });

  const fileInput = el.querySelector('[data-file]');
  const drop = el.querySelector('[data-drop]');
  const takeFile = (file) => {
    if (!file) return;
    if (!/^image\/(png|jpeg|gif|webp)$/.test(file.type)) { toast('That file is not a PNG, JPG, GIF or WebP image.', { kind: 'error' }); return; }
    if (file.size > 8 * 1024 * 1024) { toast('That image is larger than 8 MB. Compress it and try again.', { kind: 'error' }); return; }
    const reader = new FileReader();
    reader.onload = () => { draft.image = reader.result; draft.imageName = file.name; showImage(el); renderPreview(el, data); };
    reader.readAsDataURL(file);
  };
  fileInput.addEventListener('change', () => takeFile(fileInput.files[0]));
  drop.addEventListener('dragover', (event) => { event.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (event) => { event.preventDefault(); drop.classList.remove('over'); takeFile(event.dataTransfer.files[0]); });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const error = form.querySelector('[data-error]');
    error.textContent = '';
    const problem = checkDraft(data);
    if (problem) { error.textContent = problem; return; }
    const body = {
      platform: draft.platform, sport: draft.sport, betType: draft.betType, confidence: draft.confidence,
      title: draft.title, description: draft.description, units: draft.units, odds: draft.odds,
      betslipLink: draft.betslipLink, legs: draft.legs, image: draft.image,
    };
    try {
      const result = await busy(form.querySelector('[data-submit]'), () => api(`/guilds/${state.guildId}/picks`, { method: 'POST', body }));
      toast(`Posted in #${result.channel.name}.`, { kind: 'success', link: result.url });
      draft = { ...freshDraft(), guildId: state.guildId };
      state.page = 'post';
      renderPage();
    } catch (failure) {
      if (failure.data?.vote) mount(error, html`${failure.message} <a href="${safeUrl(failure.data.vote)}" target="_blank" rel="noopener">Vote on top.gg</a>`);
      else error.textContent = failure.message;
    }
  });

  update();
  showImage(el);
  if (!quiet) el.focus({ preventScroll: true });
};

/** The daily top.gg vote, with a button to vote and one to check again afterwards. */
function voteNotice(url, action) {
  return html`<div class="notice vote">${icon('star')}<span><b>Vote to ${action}.</b> BetBuddies is free; one vote on top.gg unlocks this for 24 hours.</span>
    <a class="btn xs primary" href="${safeUrl(url)}" target="_blank" rel="noopener">${icon('arrow-square-out')}Vote on top.gg</a>
    <button class="btn xs ghost" type="button" data-action="recheck">${icon('arrows-clockwise')}I voted</button></div>`;
}

document.addEventListener('click', (event) => {
  if (event.target.closest('[data-action="recheck"]')) renderPage();
});

function playsStatus(data) {
  if (data.plays.ok) return html`<p class="notice ok">${icon('check-circle')}<span>Posts in <b>#${data.plays.name}</b>${data.pingRole ? html` and pings <b>@${data.pingRole}</b>` : ''}.</span></p>`;
  const fix = data.role === 'admin' ? html` <a href="/s/${state.guildId}/settings" data-link>Open Settings</a>` : ' Ask an admin to fix it.';
  if (!data.plays.set) return html`<p class="notice bad">${icon('warning')}<span>No plays channel is set, so picks cannot be posted yet.${fix}</span></p>`;
  if (!data.plays.name) return html`<p class="notice bad">${icon('warning')}<span>The plays channel was deleted.${fix}</span></p>`;
  return html`<p class="notice bad">${icon('warning')}<span>BetBuddies cannot post in #${data.plays.name}: it is missing ${data.plays.missing.join(', ')}.${fix}</span></p>`;
}

function checkDraft(data) {
  if (!data.plays.ok) return 'Picks cannot be posted until the plays channel works.';
  if (!draft.platform) return 'Choose the sportsbook.';
  if (!draft.sport) return 'Choose the sport.';
  if (!draft.betType) return 'Choose the bet type.';
  if (!draft.title.trim()) return 'Add the game or event.';
  if (!draft.description.trim()) return 'Add the pick and your reasoning.';
  if (parseUnits(draft.units) === null) return 'The stake must be a positive number of units, up to 100.';
  if (draft.legs.length) {
    for (const [i, leg] of draft.legs.entries()) {
      if (!leg.description.trim()) return `Leg ${i + 1} needs a description.`;
      if (parseOdds(leg.odds) === null) return `Leg ${i + 1} needs valid odds, like -110 or +150.`;
    }
  } else if (parseOdds(draft.odds) === null) return 'The odds are not valid. Use American odds like -110 or +150, or decimal like 1.91.';
  if (draft.betslipLink && !/^https?:\/\/\S+$/i.test(draft.betslipLink.trim())) return 'The betslip link must start with http:// or https://.';
  if (data.requireImage && !draft.image) return 'This server requires a slip screenshot.';
  return null;
}

/** The pick's price: its own odds, or every leg's combined. */
function draftOdds() {
  if (draft.legs.length) {
    const prices = draft.legs.map((leg) => parseOdds(leg.odds));
    if (prices.some((price) => price === null)) return null;
    return fromDecimal(prices.reduce((product, price) => product * toDecimal(price), 1));
  }
  return parseOdds(draft.odds);
}

function renderLegs(form) {
  const box = form.querySelector('[data-legs]');
  const oddsField = form.querySelector('[data-odds-field]');
  oddsField.hidden = draft.legs.length > 0;
  if (!draft.legs.length) { box.innerHTML = ''; return; }
  mount(box, html`
    <div class="legs-head"><b>Legs</b><span>${draft.legs.length} of 12 · the odds are worked out from the legs</span></div>
    ${draft.legs.map((leg, i) => html`
      <div class="leg">
        <span class="leg-n">${i + 1}</span>
        <input placeholder="Chiefs ML" maxlength="100" value="${leg.description}" data-leg="${i}" data-key="description" aria-label="Leg ${i + 1}">
        <input class="leg-odds" placeholder="-110" value="${leg.odds}" data-leg="${i}" data-key="odds" aria-label="Leg ${i + 1} odds">
        <button class="btn xs ghost icon-only" type="button" data-remove-leg="${i}" aria-label="Remove leg ${i + 1}" ${draft.legs.length <= 2 ? raw('disabled') : ''}>${icon('x')}</button>
      </div>`)}
    ${draft.legs.length < 12 ? html`<button class="btn xs ghost" type="button" data-add-leg>${icon('plus')}Add a leg</button>` : ''}`);
}

function renderCalc(form) {
  const el = form.querySelector('[data-calc]');
  const american = draftOdds();
  const stake = parseUnits(draft.units);
  if (american === null || stake === null) { el.textContent = draft.legs.length ? 'Fill in every leg and the units to see the payout.' : 'Enter units and odds to see the payout.'; return; }
  const decimal = toDecimal(american);
  mount(el, html`${draft.legs.length ? html`<b>${formatOdds(american)}</b> combined · ` : ''}<b>${stake}U</b> returns <b>${(stake * decimal).toFixed(2)}U</b> · profit <b class="up">${units(stake * (decimal - 1))}</b> · ${pct(100 / decimal)} implied`);
}

function showImage(el) {
  const drop = el.querySelector('[data-drop]');
  drop.classList.toggle('has', Boolean(draft.image));
  const img = el.querySelector('[data-drop-img]');
  if (draft.image) img.src = draft.image;
  else img.removeAttribute('src');
}

function renderPreview(el, data) {
  const box = el.querySelector('[data-preview]');
  const { options } = data;
  const find = (list, value) => list.find((option) => option.value === value);
  const sport = find(options.sports, draft.sport);
  const book = find(options.platforms, draft.platform);
  const type = find(options.betTypes, draft.betType);
  const confidence = find(options.confidence, draft.confidence) ?? options.confidence[1];
  const american = draftOdds();
  const stake = parseUnits(draft.units);
  const decimal = american === null ? null : toDecimal(american);
  const cash = data.unitValue && stake ? ` (${data.unitValue.symbol}${(stake * data.unitValue.value).toFixed(2)})` : '';
  const now = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const stars = confidence ? Array(confidence.stars).fill(options.star ? html`<img class="e" src="${options.star}" alt="">` : '★') : [];
  mount(box, html`
    <div class="dc-msg">
      ${pic(state.me.bot.avatar, 'dc-av')}
      <div class="dc-body">
        <div class="dc-head"><b>${state.me.bot.name}</b><span class="dc-app">${icon('check')}APP</span><span class="dc-ts">Today at ${now}</span></div>
        ${data.pingRole ? html`<p class="dc-text"><span class="dc-mention">@${data.pingRole}</span> new pick from <b>${data.me.name}</b></p>` : ''}
        <div class="dc-embed">
          <div class="dc-author">${pic(data.me.avatar, '')}<span>${data.me.name}</span></div>
          <div class="dc-title">${draft.title.trim() || 'Game or event'}</div>
          <p class="dc-sub">${sport ? html`${chipIcon(sport.icon)}${sport.label}` : 'Sport'} · ${type ? html`${chipIcon(type.icon)}${draft.legs.length && !type.multi ? 'Parlay' : type.label}` : 'Bet type'} · ${book ? html`${chipIcon(book.icon)}${book.label}` : 'Sportsbook'}</p>
          <p>${chipIcon(confidence?.icon)} <b>${confidence?.label}</b> <span class="dc-stars">${stars}</span></p>
          ${draft.description.trim() ? html`<blockquote>${draft.description.trim()}</blockquote>` : html`<blockquote class="ph">Your pick and reasoning</blockquote>`}
          ${draft.legs.length ? html`<p class="dc-sub">${draft.legs.length} LEGS</p>${draft.legs.map((leg, i) => html`<p class="dc-leg"><code>${String(i + 1).padStart(2, ' ')}</code> ${leg.description || 'Leg'} · <b>${parseOdds(leg.odds) === null ? '?' : formatOdds(parseOdds(leg.odds))}</b></p>`)}` : ''}
          <p><b>${stake ?? '?'}U</b>${cash} at <b>${american === null ? '?' : formatOdds(american)}</b> · returns <b>${stake && decimal ? (stake * decimal).toFixed(2) : '?'}U</b>${decimal ? ` · ${pct(100 / decimal)} implied` : ''}</p>
          ${draft.image ? html`<img class="dc-img" src="${draft.image}" alt="">` : ''}
          <div class="dc-foot">Pending · tap a result once the game ends • Today at ${now}</div>
        </div>
        <div class="dc-buttons">
          <span class="dcb green">Win</span><span class="dcb grey">Push</span><span class="dcb red">Loss</span>
        </div>
        <div class="dc-buttons">
          <span class="dcb blurple">Tail</span><span class="dcb grey">Fade</span>${draft.betslipLink && /^https?:\/\//.test(draft.betslipLink) && book ? html`<span class="dcb grey">Place on ${book.label} ↗</span>` : ''}
        </div>
      </div>
    </div>`);
}

// ── Cappers ─────────────────────────────────────────────────────────────────

PAGE_RENDERERS.cappers = async (el) => {
  const data = await api(`/guilds/${state.guildId}/cappers`);
  const active = data.cappers.filter((capper) => capper.active);
  const inactive = data.cappers.filter((capper) => !capper.active);
  const row = (capper) => html`
    <div class="capper-row ${capper.active ? '' : 'off'}">
      ${pic(capper.avatar, 'av lg')}
      <div class="capper-main">
        <a class="capper-name" href="${profileHref(capper.id)}" data-link>${capper.name}</a>${capper.tier ? html`<span class="tag">${capper.tier}</span>` : ''}${capper.active ? '' : html`<span class="tag off">Inactive</span>`}
        ${capper.publicUrl && capper.active && data.publicProfiles ? html`<a class="tag public" href="${safeUrl(capper.publicUrl)}" target="_blank" rel="noopener" title="Their public record page">${icon('globe-simple')}Public</a>` : ''}
        <span>@${capper.username} · ${plural(capper.picks, 'pick')}${capper.pending ? ` · ${capper.pending} pending` : ''}</span>
      </div>
      <div class="capper-stats"><span>${capper.record}</span><span class="${tone(capper.profit)}">${units(capper.profit)}</span><span>${signedPct(capper.roi)} ROI</span></div>
      <div class="capper-actions">
        <button class="btn xs ghost" type="button" data-edit="${capper.id}">${icon('pencil-simple')}Edit</button>
        <button class="btn xs ${capper.active ? 'ghost' : 'primary'}" type="button" data-toggle="${capper.id}" data-active="${capper.active ? '1' : ''}">${capper.active ? 'Deactivate' : 'Reactivate'}</button>
      </div>
    </div>`;
  mount(el, html`
    ${pageHead('Cappers', 'Cappers can post picks and grade their own. Their history is kept when you deactivate them.')}
    <section class="card add-capper">
      <div class="card-head"><h2>${icon('user-plus')}Add a capper</h2></div>
      <div class="search-add">
        <label class="search wide">${icon('magnifying-glass')}<input type="search" placeholder="Search members by name" data-member-search aria-label="Search members" autocomplete="off"></label>
        <input class="tier-input" placeholder="Tier (optional), like VIP" maxlength="24" data-tier aria-label="Tier">
      </div>
      <div class="member-results" data-member-results></div>
      ${data.capperRole ? html`<p class="hint">${icon('info')}<span>Everyone with <b>@${data.capperRole.name}</b> can also post, without being added here.</span></p>` : ''}
    </section>
    <section class="card flush">
      ${active.length ? html`<div class="capper-list">${active.map(row)}</div>` : html`<div class="empty">${icon('users')}<h3>No active cappers</h3><p>Search for a member above to add the first one.</p></div>`}
    </section>
    ${inactive.length ? html`<h2 class="section-title">Inactive</h2><section class="card flush"><div class="capper-list">${inactive.map(row)}</div></section>` : ''}`);

  const results = el.querySelector('[data-member-results]');
  const tierInput = el.querySelector('[data-tier]');
  let timer;
  el.querySelector('[data-member-search]').addEventListener('input', (event) => {
    clearTimeout(timer);
    const q = event.target.value.trim();
    if (!q) { results.innerHTML = ''; return; }
    timer = setTimeout(async () => {
      try {
        const { members } = await api(`/guilds/${state.guildId}/members?q=${encodeURIComponent(q)}`);
        mount(results, members.length ? html`${members.map((member) => html`
          <div class="member">${pic(member.avatar, 'av')}<div><b>${member.name}</b><span>@${member.username}</span></div>
            ${member.capper === 'active' ? html`<span class="tag">Already a capper</span>`
    : html`<button class="btn xs primary" type="button" data-add="${member.id}">${icon('plus')}${member.capper === 'inactive' ? 'Reactivate' : 'Add'}</button>`}
          </div>`)}` : html`<p class="muted pad">No members match "${q}".</p>`);
      } catch (error) {
        toast(error.message, { kind: 'error' });
      }
    }, 250);
  });

  el.onclick = async (event) => {
    const add = event.target.closest('[data-add]');
    const toggle = event.target.closest('[data-toggle]');
    const edit = event.target.closest('[data-edit]');
    try {
      if (add) {
        const result = await busy(add, () => api(`/guilds/${state.guildId}/cappers`, { method: 'POST', body: { userId: add.dataset.add, tier: tierInput.value.trim() || undefined } }));
        toast(result.reactivated ? 'Capper reactivated with their history.' : 'Capper added. They can post picks now.', { kind: 'success' });
        renderPage();
      } else if (toggle) {
        const deactivate = Boolean(toggle.dataset.active);
        if (deactivate && !await confirmDialog({ title: 'Deactivate this capper?', body: 'They can no longer post picks. Their picks and record are kept, and you can reactivate them any time.', confirm: 'Deactivate' })) return;
        await busy(toggle, () => api(`/guilds/${state.guildId}/cappers/${toggle.dataset.toggle}`, { method: 'PATCH', body: { active: !deactivate } }));
        toast(deactivate ? 'Capper deactivated.' : 'Capper reactivated.', { kind: 'success' });
        renderPage();
      } else if (edit) {
        const capper = data.cappers.find((entry) => entry.id === edit.dataset.edit);
        const changes = await editCapperDialog(capper);
        if (!changes) return;
        await api(`/guilds/${state.guildId}/cappers/${capper.id}`, { method: 'PATCH', body: changes });
        toast('Saved.', { kind: 'success' });
        renderPage();
      }
    } catch (error) {
      toast(error.message, { kind: 'error', link: error.data?.vote ?? null, linkLabel: 'Vote on top.gg' });
    }
  };
};

function editCapperDialog(capper) {
  return new Promise((resolve) => {
    const dialog = document.createElement('dialog');
    dialog.className = 'dialog';
    mount(dialog, html`
      <form method="dialog">
        <h3>Edit ${capper.name}</h3>
        <label class="field"><span>Display name <em>shown on picks and boards</em></span><input name="displayName" maxlength="32" value="${capper.displayName ?? ''}" placeholder="${capper.username}"></label>
        <label class="field"><span>Tier <em>optional label</em></span><input name="tier" maxlength="24" value="${capper.tier ?? ''}" placeholder="VIP"></label>
        <div class="dialog-actions"><button class="btn ghost" value="no">Cancel</button><button class="btn primary" value="yes">Save</button></div>
      </form>`);
    document.body.append(dialog);
    dialog.addEventListener('close', () => {
      const form = dialog.querySelector('form');
      resolve(dialog.returnValue === 'yes' ? { displayName: form.displayName.value.trim(), tier: form.tier.value.trim() } : null);
      dialog.remove();
    });
    dialog.showModal();
  });
}

// ── Settings ────────────────────────────────────────────────────────────────

PAGE_RENDERERS.settings = async (el) => {
  const data = await api(`/guilds/${state.guildId}/settings`);
  const saved = { ...data.settings };
  const current = { ...data.settings };
  state.dirty = false;

  const channelOptions = (selected, { none = null } = {}) => html`
    ${none ? html`<option value="">${none}</option>` : html`<option value="" disabled ${selected ? '' : raw('selected')}>Choose a channel</option>`}
    ${data.channels.map((channel) => html`<option value="${channel.id}" ${channel.id === selected ? raw('selected') : ''} ${channel.missing.length ? raw('disabled') : ''}>#${channel.name}${channel.parent ? ` · ${channel.parent}` : ''}${channel.missing.length ? ` (BetBuddies cannot post: ${channel.missing.join(', ')})` : ''}</option>`)}`;
  const roleOptions = (selected, none) => html`
    <option value="">${none}</option>
    ${data.roles.map((role) => html`<option value="${role.id}" ${role.id === selected ? raw('selected') : ''}>@${role.name}</option>`)}`;
  const toggle = (key, title, text) => html`
    <label class="toggle"><input type="checkbox" data-key="${key}" ${current[key] ? raw('checked') : ''}><span class="knob" aria-hidden="true"></span><span><b>${title}</b><em>${text}</em></span></label>`;

  mount(el, html`
    ${pageHead('Settings', 'Everything /config does, plus public record pages. Changes apply in Discord as soon as you save.')}
    <form class="settings" data-settings novalidate>
      <section class="card">
        <div class="card-head"><h2>${icon('hash')}Channels</h2></div>
        <div class="setting"><div><b>Plays channel</b><em>Where new picks are posted. Required.</em></div>
          <select data-key="playsChannelId" aria-label="Plays channel">${channelOptions(current.playsChannelId)}</select></div>
        <div class="setting"><div><b>Results channel</b><em>Graded results and recaps. Leave empty to turn off.</em></div>
          <select data-key="resultsChannelId" aria-label="Results channel">${channelOptions(current.resultsChannelId, { none: 'None' })}</select></div>
      </section>
      <section class="card">
        <div class="card-head"><h2>${icon('at')}Roles</h2></div>
        <div class="setting"><div><b>Ping on new picks</b><em>This role is mentioned on every new pick.</em></div>
          <select data-key="pingRoleId" aria-label="Ping role">${roleOptions(current.pingRoleId, 'Nobody')}</select></div>
        <div class="setting"><div><b>Capper role</b><em>Members with it can post picks without being added.</em></div>
          <select data-key="capperRoleId" aria-label="Capper role">${roleOptions(current.capperRoleId, 'None')}</select></div>
      </section>
      <section class="card">
        <div class="card-head"><h2>${icon('sliders-horizontal')}Picks</h2></div>
        ${toggle('allowTailing', 'Tail and Fade buttons', 'Members can tail or fade every pick, and the counts show on the card.')}
        ${toggle('requireImage', 'Screenshot required', 'Every pick needs a slip screenshot.')}
        ${toggle('autoThread', 'Thread on every pick', 'Opens a discussion thread under each new pick.')}
      </section>
      <section class="card">
        <div class="card-head"><h2>${icon('globe-simple')}Public record pages</h2></div>
        ${toggle('publicProfiles', 'Cappers can share their record', 'Each capper chooses whether to turn on a page anyone with the link can open, from My record. It shows graded picks only. Switching this off takes every page in this server down at once.')}
      </section>
      <section class="card">
        <div class="card-head"><h2>${icon('bell-ringing')}Grading reminders</h2></div>
        <div class="setting"><div><b>Remind cappers</b><em>About picks still pending after this long. Ungraded picks stay out of every stat.</em></div>
          <select data-key="reminderHours" aria-label="Reminder delay">${data.reminderHours.map((hours) => html`<option value="${hours}" ${hours === current.reminderHours ? raw('selected') : ''}>${hours ? `After ${hours} hours` : 'Off'}</option>`)}</select></div>
        <div class="setting"><div><b>Send reminders</b><em>By direct message, or in the results channel.</em></div>
          <select data-key="reminderMode" aria-label="Where reminders go" ${current.reminderHours ? '' : raw('disabled')}>
            <option value="dm" ${current.reminderMode === 'dm' ? raw('selected') : ''}>By DM</option>
            <option value="channel" ${current.reminderMode === 'channel' ? raw('selected') : ''}>In the results channel</option>
          </select></div>
      </section>
      <section class="card">
        <div class="card-head"><h2>${icon('coins')}Unit value</h2></div>
        <div class="setting"><div><b>Cash value of one unit</b><em>Shows stakes and profit in money as well. 0 keeps units only.</em></div>
          <div class="money"><input data-key="currencySymbol" maxlength="3" value="${current.currencySymbol}" aria-label="Currency symbol"><input data-key="unitValue" inputmode="decimal" value="${current.unitValue}" aria-label="Unit value"></div></div>
      </section>
      <div class="save-bar" data-save-bar hidden>
        <span>${icon('info')}You have unsaved changes</span>
        <button class="btn ghost sm" type="button" data-reset>Reset</button>
        <button class="btn primary sm" type="submit" data-save>${icon('check')}Save changes</button>
      </div>
    </form>`);

  const form = el.querySelector('[data-settings]');
  const bar = el.querySelector('[data-save-bar]');
  const read = (input) => {
    if (input.type === 'checkbox') return input.checked;
    if (input.dataset.key === 'reminderHours') return Number(input.value);
    if (input.dataset.key === 'unitValue') return input.value.trim() === '' ? 0 : Number(input.value);
    if (['resultsChannelId', 'pingRoleId', 'capperRoleId'].includes(input.dataset.key)) return input.value || null;
    return input.value;
  };
  const changed = () => Object.keys(current).filter((key) => current[key] !== saved[key]);
  const sync = () => {
    state.dirty = changed().length > 0;
    bar.hidden = !state.dirty;
    form.querySelector('[data-key="reminderMode"]').disabled = !current.reminderHours;
  };
  form.addEventListener('input', (event) => {
    const input = event.target.closest('[data-key]');
    if (!input) return;
    current[input.dataset.key] = read(input);
    sync();
  });
  form.addEventListener('change', (event) => {
    const input = event.target.closest('[data-key]');
    if (!input) return;
    current[input.dataset.key] = read(input);
    sync();
  });
  el.querySelector('[data-reset]').addEventListener('click', () => { state.dirty = false; renderPage(); });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const patch = Object.fromEntries(changed().map((key) => [key, current[key]]));
    if (!Object.keys(patch).length) return;
    try {
      const result = await busy(el.querySelector('[data-save]'), () => api(`/guilds/${state.guildId}/settings`, { method: 'PATCH', body: patch }));
      state.dirty = false;
      toast('Saved. BetBuddies uses the new settings straight away.', { kind: 'success' });
      result.warnings?.forEach((warning) => toast(warning, { kind: 'warning' }));
      renderPage({ quiet: true });
    } catch (error) {
      toast(error.message, { kind: 'error' });
    }
  });
};

// ── Start ───────────────────────────────────────────────────────────────────

async function boot() {
  try {
    state.me = await api('/me');
  } catch (error) {
    app.classList.remove('boot');
    if (error.status === 401) return renderLogin();
    mount(app, html`<main class="servers">${errorCard(error, false)}<p class="hint"><a href="/">Reload</a></p></main>`);
    return undefined;
  }
  app.classList.remove('boot');
  if (new URLSearchParams(location.search).has('login')) history.replaceState({}, '', location.pathname);
  return route();
}

boot();
