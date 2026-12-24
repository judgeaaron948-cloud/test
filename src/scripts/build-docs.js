'use strict';

/**
 * Regenerate the website's command reference from the real command
 * definitions, so the docs cannot drift from what the bot registers.
 *
 * Also keeps the invite links (from CLIENT_ID) and the counts on the landing
 * page in step with the code.
 *
 *   node src/scripts/build-docs.js           rewrite the website files
 *   node src/scripts/build-docs.js --check   exit 1 if they are out of date
 */

const fs = require('node:fs');
const path = require('node:path');

const WEBSITE = path.join(__dirname, '..', '..', 'website');
const FILES = {
  home: path.join(WEBSITE, 'index.html'),
  docs: path.join(WEBSITE, 'docs', 'index.html'),
};

const OPTION_TYPES = {
  3: 'Text',
  4: 'Whole number',
  5: 'True / false',
  6: 'User',
  7: 'Channel',
  8: 'Role',
  9: 'User or role',
  10: 'Number',
  11: 'Attachment',
};
const SUBCOMMAND = 1;
const CHANNEL_TYPES = { 0: 'text', 5: 'announcement', 15: 'forum' };
const MANAGE_GUILD = 1n << 5n;

const escapeHtml = (value) => String(value)
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

/** The little markdown the /help text uses: `code`, **bold**, *italic*. */
const markdown = (value) => escapeHtml(value)
  .replace(/`([^`]+)`/g, '<code>$1</code>')
  .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  .replace(/\*([^*]+)\*/g, '<em>$1</em>');

const plain = (value) => String(value ?? '').replace(/[`*]/g, '').toLowerCase();

function optionDetails(option) {
  const parts = [escapeHtml(option.description)];

  if (option.choices?.length) {
    parts.push(`<span class="choices">One of: ${option.choices.map((choice) => escapeHtml(choice.name)).join(', ')}</span>`);
  }

  const limits = [];
  if (option.min_value !== undefined) limits.push(`at least ${option.min_value}`);
  if (option.max_value !== undefined) limits.push(`at most ${option.max_value.toLocaleString('en-US')}`);
  if (option.max_length !== undefined) limits.push(`up to ${option.max_length} characters`);
  if (option.channel_types?.length) {
    limits.push(`${option.channel_types.map((type) => CHANNEL_TYPES[type] ?? type).join(' or ')} channels`);
  }
  if (option.autocomplete) limits.push('suggests matches as you type');
  if (limits.length) parts.push(`<span class="choices">${escapeHtml(limits.join(', '))}</span>`);

  return parts.join('');
}

function optionsTable(options = []) {
  if (!options.length) return '';

  const rows = options.map((option) => `
              <tr>
                <td><code>${escapeHtml(option.name)}</code>${option.required ? ' <span class="req" title="Required">*</span>' : ''}</td>
                <td>${OPTION_TYPES[option.type] ?? 'Value'}</td>
                <td>${optionDetails(option)}</td>
              </tr>`).join('');

  return `
          <div class="table-wrap">
            <table>
              <thead><tr><th scope="col">Option</th><th scope="col">Type</th><th scope="col">Details</th></tr></thead>
              <tbody>${rows}
              </tbody>
            </table>
          </div>`;
}

const usage = (prefix, options = []) => [
  `/${prefix}`,
  ...options.map((option) => (option.required ? option.name : `[${option.name}]`)),
].join(' ');

function tags({ json, module: command, help }) {
  const list = [];
  const permission = help?.permission
    ?? (json.default_member_permissions && (BigInt(json.default_member_permissions) & MANAGE_GUILD) ? 'Manage Server' : 'Everyone');
  const adminish = /manage server|admin/i.test(permission) && !/owner or admin/i.test(permission);
  list.push(`<span class="tag${adminish ? ' admin' : ''}">${escapeHtml(permission)}</span>`);

  if (command.cooldown) list.push(`<span class="tag quiet">${command.cooldown}s cooldown</span>`);
  if (command.guildOnly === false) list.push('<span class="tag quiet">Works in DMs</span>');
  return list.join('');
}

function commandCard({ json, module: command, help, subHelp }) {
  const subcommands = (json.options ?? []).filter((option) => option.type === SUBCOMMAND);
  const options = (json.options ?? []).filter((option) => option.type !== SUBCOMMAND);

  const search = [
    json.name,
    json.description,
    help?.description,
    ...options.map((option) => `${option.name} ${option.description}`),
    ...subcommands.map((sub) => `${sub.name} ${sub.description} ${subHelp.get(sub.name)?.description ?? ''}`),
  ].map(plain).join(' ').replace(/\s+/g, ' ').trim();

  const subs = subcommands.map((sub) => `
          <div class="sub" id="cmd-${json.name}-${sub.name}">
            <h5>${escapeHtml(usage(`${json.name} ${sub.name}`, sub.options))}</h5>
            <p>${escapeHtml(sub.description)}.</p>${subHelp.get(sub.name) ? `
            <p>${markdown(subHelp.get(sub.name).description)}</p>` : ''}${optionsTable(sub.options)}
          </div>`).join('');

  return `
        <article class="cmd" id="cmd-${json.name}" data-search="${escapeHtml(search)}">
          <div class="cmd-head">
            <h4><a href="#cmd-${json.name}">/${escapeHtml(json.name)}</a></h4>
            <div class="tags">${tags({ json, module: command, help })}</div>
          </div>
          <p class="summary">${escapeHtml(json.description)}.</p>${help?.description ? `
          <p>${markdown(help.description)}</p>` : ''}${subcommands.length ? '' : `
          <p class="usage"><code>${escapeHtml(usage(json.name, options))}</code></p>`}${optionsTable(options)}${subs}
        </article>`;
}

function buttonCard(entry) {
  const id = `cmd-${entry.name.toLowerCase().replace(/[^a-z]+/g, '-').replace(/^-|-$/g, '')}`;
  return `
        <article class="cmd" id="${id}" data-search="${escapeHtml(plain(`${entry.name} button ${entry.description}`))}">
          <div class="cmd-head">
            <h4>${escapeHtml(entry.name)}</h4>
            <div class="tags"><span class="tag${/^admin$/i.test(entry.permission ?? '') ? ' admin' : ''}">${escapeHtml(entry.permission ?? 'Everyone')}</span></div>
          </div>
          <p>${markdown(entry.description)}</p>
        </article>`;
}

/** Group every registered command under the /help category that documents it. */
function collect() {
  process.env.LOG_LEVEL = process.env.LOG_LEVEL || 'warn';
  const { loadCommands } = require('../handlers/loadCommands');
  const { CATEGORIES } = require('../commands/help');

  const registered = loadCommands();
  const placed = new Set();
  const groups = [];

  for (const category of CATEGORIES) {
    const items = [];

    for (const entry of category.commands) {
      const [root, sub] = entry.name.split(' ');
      const command = registered.get(root);

      if (!command) {
        items.push({ kind: 'button', entry });
        continue;
      }

      let item = items.find((candidate) => candidate.kind === 'command' && candidate.json.name === root);
      if (!item && !placed.has(root)) {
        item = { kind: 'command', json: command.data.toJSON(), module: command, help: null, subHelp: new Map() };
        items.push(item);
        placed.add(root);
      }
      if (!item) continue;

      if (sub) item.subHelp.set(sub, entry);
      else item.help = entry;
    }

    groups.push({ category, items });
  }

  const leftovers = [...registered.values()].filter((command) => !placed.has(command.data.name));
  if (leftovers.length) {
    groups.push({
      category: { key: 'more', name: 'More', emoji: '➕', description: 'Commands without a /help entry yet.' },
      items: leftovers.map((command) => ({ kind: 'command', json: command.data.toJSON(), module: command, help: null, subHelp: new Map() })),
    });
  }

  return { groups, registered };
}

function renderReference(groups) {
  return groups.map(({ category, items }) => `
      <div class="cmd-group" id="group-${category.key}">
        <h3>${escapeHtml(category.name)}</h3>
        <p>${markdown(category.description)}</p>${items.map((item) => (item.kind === 'command' ? commandCard(item) : buttonCard(item.entry))).join('')}
      </div>`).join('') + '\n        ';
}

function renderNav(groups) {
  return groups
    .flatMap(({ items }) => items.filter((item) => item.kind === 'command'))
    .map((item) => `\n            <a href="#cmd-${item.json.name}">/${escapeHtml(item.json.name)}</a>`)
    .join('') + '\n            ';
}

/** Filter pills and one card per registered command, for the homepage. */
function renderHomeCommands(groups) {
  const withCommands = groups
    .map(({ category, items }) => ({ category, commands: items.filter((item) => item.kind === 'command') }))
    .filter((group) => group.commands.length);

  const pills = [
    '<button class="cat-pill active" type="button" data-filter="all">All</button>',
    ...withCommands.map(({ category }) => `<button class="cat-pill" type="button" data-filter="${category.key}">${escapeHtml(category.name)}</button>`),
  ];
  const cards = withCommands.flatMap(({ category, commands }) => commands.map(({ json }) =>
    `<a class="cmd-card" href="docs/#cmd-${json.name}" data-cat="${category.key}"><code>/${escapeHtml(json.name)}</code><span>${escapeHtml(json.description)}</span></a>`));

  return `
          <div class="cat-pills" role="toolbar" aria-label="Filter commands">
            ${pills.join('\n            ')}
          </div>
          <div class="cmd-grid">
            ${cards.join('\n            ')}
          </div>
          `;
}

function replaceBlock(html, name, content) {
  const pattern = new RegExp(`(<!-- generated:${name} -->)[\\s\\S]*?(<!-- /generated:${name} -->)`);
  if (!pattern.test(html)) throw new Error(`Missing <!-- generated:${name} --> markers`);
  return html.replace(pattern, `$1${content}$2`);
}

function counts(registered) {
  const constants = require('../config/constants');
  return {
    commands: registered.size,
    sports: constants.SPORTS.length,
    books: constants.PLATFORMS.length,
    types: constants.BET_TYPES.length,
    periods: constants.PERIODS.length,
  };
}

function applyShared(html, { clientId, numbers }) {
  let out = html;
  if (clientId) {
    const { inviteUrl } = require('../lib/permissions');
    out = out.replace(/data-invite href="[^"]*"/g, `data-invite href="${escapeHtml(inviteUrl(clientId))}"`);
  }
  for (const [key, value] of Object.entries(numbers)) {
    out = out.replace(new RegExp(`(data-count="${key}">)[^<]*(<)`, 'g'), `$1${value}$2`);
  }
  return out;
}

/**
 * Produce the updated website files from their current contents.
 * Invite links are left as they are when no client ID is given.
 */
function build({ home, docs }, { clientId = null } = {}) {
  const { groups, registered } = collect();
  const numbers = counts(registered);

  let nextDocs = replaceBlock(docs, 'commands', renderReference(groups));
  nextDocs = replaceBlock(nextDocs, 'command-nav', renderNav(groups));

  // The homepage blocks are optional, so pages without the markers still build.
  let nextHome = home.includes('<!-- generated:home-commands -->')
    ? replaceBlock(home, 'home-commands', renderHomeCommands(groups))
    : home;
  // The icon sprite is inlined so <use href="#i-…"> works even from a file:// preview.
  if (nextHome.includes('<!-- generated:icons -->')) {
    // LF whatever the checkout used (git on Windows may write CRLF), so the output never depends on it.
    const sprite = fs.readFileSync(path.join(WEBSITE, 'assets', 'img', 'icons.svg'), 'utf8').replace(/\r\n/g, '\n').trim();
    nextHome = replaceBlock(nextHome, 'icons', `\n  ${sprite}\n  `);
  }

  return {
    home: applyShared(nextHome, { clientId, numbers }),
    docs: applyShared(nextDocs, { clientId, numbers }),
    registered: [...registered.keys()],
  };
}

function main() {
  require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env') });
  const check = process.argv.includes('--check');

  const read = (file) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  const current = { home: read(FILES.home), docs: read(FILES.docs) };
  const next = build(current, { clientId: process.env.CLIENT_ID || null });

  const stale = Object.keys(FILES).filter((key) => current[key] !== next[key]);

  if (check) {
    if (stale.length) {
      console.error(`Out of date: ${stale.map((key) => path.relative(process.cwd(), FILES[key])).join(', ')}. Run npm run docs.`);
      process.exit(1);
    }
    console.log('Website docs are up to date.');
    return;
  }

  for (const key of stale) fs.writeFileSync(FILES[key], next[key]);
  console.log(stale.length
    ? `Updated ${stale.map((key) => path.relative(process.cwd(), FILES[key])).join(', ')} (${next.registered.length} commands).`
    : `Already up to date (${next.registered.length} commands).`);
}

if (require.main === module) main();

module.exports = { build, FILES };
