'use strict';

/**
 * The website: the command reference must match the real commands, and every
 * link and asset must resolve.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { build, FILES } = require('../src/scripts/build-docs');

// Compared as LF: git on Windows may check the files out with CRLF.
const read = (file) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
const home = read(FILES.home);
const docs = read(FILES.docs);
const ids = (html) => new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]));

test('the command reference is regenerated from the current commands', () => {
  const next = build({ home, docs });
  assert.equal(next.docs, docs, 'website/docs/index.html is stale: run npm run docs');
  assert.equal(next.home, home, 'website/index.html is stale: run npm run docs');
});

test('every registered command has a docs entry', () => {
  const { registered } = build({ home, docs });
  const docIds = ids(docs);
  for (const name of registered) assert.ok(docIds.has(`cmd-${name}`), `/${name} is missing from the docs`);
});

test('every link into the docs lands on a real section', () => {
  const docIds = ids(docs);

  for (const [, target] of home.matchAll(/href="docs\/#([^"]+)"/g)) {
    assert.ok(docIds.has(target), `landing page links to missing docs section #${target}`);
  }
  for (const [, target] of docs.matchAll(/href="#([^"]+)"/g)) {
    assert.ok(docIds.has(target), `docs link to missing section #${target}`);
  }

  const homeIds = ids(home);
  for (const [, target] of home.matchAll(/href="#([^"]+)"/g)) {
    assert.ok(homeIds.has(target), `landing page link to missing section #${target}`);
  }
});

test('every local asset the pages load exists', () => {
  for (const [file, html] of [[FILES.home, home], [FILES.docs, docs]]) {
    for (const [, ref] of html.matchAll(/(?:src|href)="((?!https?:|#|mailto:)[^"]+)"/g)) {
      const resolved = path.resolve(path.dirname(file), ref.split('#')[0]);
      const target = fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()
        ? path.join(resolved, 'index.html')
        : resolved;
      assert.ok(fs.existsSync(target), `${path.basename(path.dirname(file))}/${path.basename(file)}: ${ref} does not exist`);
    }
  }
});

test('the website draws icons, not emoji', () => {
  // © ® ™ count as pictographic in Unicode but render as plain text.
  const emoji = /(?![\u00A9\u00AE\u2122])[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\uFE0F\u20E3]/u;
  const files = [
    FILES.home,
    FILES.docs,
    ...['js/site.js', 'js/docs.js', 'css/site.css', 'css/docs.css'].map((file) => path.join(path.dirname(FILES.home), 'assets', file)),
  ];
  for (const file of files) {
    fs.readFileSync(file, 'utf8').split(/\r?\n/).forEach((line, index) => {
      const found = line.match(emoji);
      assert.equal(found, null, `${path.relative(path.dirname(FILES.home), file)}:${index + 1} has an emoji (${found?.[0]}); use an icon from the sprite`);
    });
  }
});

test('every icon the site asks for is in the sprite', () => {
  const sprite = fs.readFileSync(path.join(path.dirname(FILES.home), 'assets', 'img', 'icons.svg'), 'utf8');
  const symbols = new Set([...sprite.matchAll(/<symbol id="i-([a-z0-9-]+)"/g)].map((match) => match[1]));
  const script = fs.readFileSync(path.join(path.dirname(FILES.home), 'assets', 'js', 'site.js'), 'utf8');
  const wanted = [
    ...[...home.matchAll(/href="#i-([a-z0-9-]+)"/g)].map((match) => match[1]),
    ...[...home.matchAll(/data-icon="([a-z0-9-]+)"/g)].map((match) => match[1]),
    ...[...script.matchAll(/icon\('([a-z0-9-]+)'/g)].map((match) => match[1]),
  ];
  assert.ok(wanted.length > 0);
  for (const name of wanted) assert.ok(symbols.has(name), `icon "${name}" is not in assets/img/icons.svg`);
});

test('invite links ask for the permissions the bot needs and nothing more', () => {
  const { INVITE_PERMISSIONS } = require('../src/lib/permissions');
  for (const html of [home, docs]) {
    const links = [...html.matchAll(/data-invite href="([^"]+)"/g)].map((match) => match[1].replace(/&amp;/g, '&'));
    assert.ok(links.length > 0);
    for (const link of links) {
      assert.equal(new URL(link).searchParams.get('permissions'), String(INVITE_PERMISSIONS));
    }
  }
});
