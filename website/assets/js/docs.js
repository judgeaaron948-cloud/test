/*
 * Docs behaviour: the command finder, the contents rail that follows your
 * scroll position, copy buttons on code blocks, and the mobile contents menu.
 */
(() => {
  'use strict';

  // ── Mobile contents menu ──────────────────────────────────────────────────
  const sidebar = document.querySelector('.sidebar');
  const sidebarToggle = document.querySelector('.sidebar-toggle');
  if (sidebar && sidebarToggle) {
    sidebarToggle.addEventListener('click', () => {
      const open = sidebar.classList.toggle('open');
      sidebarToggle.setAttribute('aria-expanded', String(open));
    });
    sidebar.addEventListener('click', (event) => {
      if (event.target.closest('nav a')) {
        sidebar.classList.remove('open');
        sidebarToggle.setAttribute('aria-expanded', 'false');
      }
    });
  }

  // ── Command finder ────────────────────────────────────────────────────────
  const finder = document.getElementById('finder');
  const status = document.getElementById('finder-status');
  const commands = [...document.querySelectorAll('.cmd')];
  const groups = [...document.querySelectorAll('.cmd-group')];
  const navLinks = [...document.querySelectorAll('#cmd-nav a')];
  const reference = document.getElementById('commands');

  const empty = document.createElement('p');
  empty.className = 'no-results';
  empty.hidden = true;
  groups.at(-1)?.after(empty);

  function filter(query) {
    const terms = query.toLowerCase().replace(/^\//, '').split(/\s+/).filter(Boolean);
    let shown = 0;

    for (const command of commands) {
      const haystack = command.dataset.search;
      const match = terms.every((term) => haystack.includes(term));
      command.hidden = !match;
      if (match) shown += 1;
    }

    for (const group of groups) {
      group.hidden = !group.querySelector('.cmd:not([hidden])');
    }

    for (const link of navLinks) {
      const target = document.getElementById(link.hash.slice(1));
      link.hidden = Boolean(target?.hidden);
    }

    empty.hidden = shown > 0;
    empty.textContent = `No command matches "${query}". Try a word like "grade", "parlay" or "leaderboard".`;
    status.textContent = terms.length ? `Showing ${shown} of ${commands.length}.` : '';
  }

  if (finder) {
    finder.addEventListener('input', () => {
      filter(finder.value);
      if (finder.value && reference) {
        const top = reference.getBoundingClientRect().top;
        if (top > window.innerHeight || top < -reference.offsetHeight) {
          reference.scrollIntoView({ block: 'start' });
        }
      }
    });

    finder.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        finder.value = '';
        filter('');
        finder.blur();
      }
      if (event.key === 'Enter') {
        const first = commands.find((command) => !command.hidden);
        if (first) {
          first.scrollIntoView({ block: 'start' });
          history.replaceState(null, '', `#${first.id}`);
        }
      }
    });

    // Press "/" anywhere to search, as in Discord.
    document.addEventListener('keydown', (event) => {
      const typing = /^(input|textarea|select)$/i.test(document.activeElement?.tagName ?? '');
      if (event.key === '/' && !typing && !event.metaKey && !event.ctrlKey) {
        event.preventDefault();
        if (sidebar && window.matchMedia('(max-width: 900px)').matches) sidebar.classList.add('open');
        finder.focus();
      }
    });
  }

  // ── Contents rail follows the reader ──────────────────────────────────────
  const railLinks = [...document.querySelectorAll('.sidebar nav a[href^="#"]')];
  const byId = new Map(railLinks.map((link) => [link.hash.slice(1), link]));
  const targets = [...document.querySelectorAll('.doc h1[id], .doc h2[id], .doc h3[id], .cmd[id]')]
    .filter((element) => byId.has(element.id));

  if ('IntersectionObserver' in window && targets.length) {
    const visible = new Set();
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) visible.add(entry.target);
        else visible.delete(entry.target);
      }
      const current = targets.find((element) => visible.has(element));
      if (!current) return;

      railLinks.forEach((link) => link.classList.remove('active'));
      const link = byId.get(current.id);
      link.classList.add('active');

      // Keep the active command visible inside the rail itself.
      if (sidebar && !window.matchMedia('(max-width: 900px)').matches) {
        const rail = sidebar.getBoundingClientRect();
        const box = link.getBoundingClientRect();
        if (box.top < rail.top + 40 || box.bottom > rail.bottom - 40) {
          sidebar.scrollTop += box.top - rail.top - rail.height / 2;
        }
      }
    }, { rootMargin: '-80px 0px -65% 0px' });

    targets.forEach((element) => observer.observe(element));
  }

  // ── Copy buttons ──────────────────────────────────────────────────────────
  for (const block of document.querySelectorAll('.doc pre')) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'copy';
    button.textContent = 'Copy';
    button.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(block.querySelector('code')?.innerText ?? block.innerText);
        button.textContent = 'Copied';
      } catch {
        button.textContent = 'Press Ctrl+C';
      }
      setTimeout(() => { button.textContent = 'Copy'; }, 1600);
    });
    block.appendChild(button);
  }
})();
