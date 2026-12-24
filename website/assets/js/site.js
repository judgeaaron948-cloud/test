/*
 * BetBuddies site behaviour: navigation, scroll reveals, counters, the
 * command filter, and the Discord showcase in the hero.
 * Every block checks for its elements first, so the docs page can load this too.
 */
(() => {
  'use strict';

  document.documentElement.classList.add('js');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

  // ── Navigation ────────────────────────────────────────────────────────────
  const nav = $('[data-nav]');
  if (nav) {
    const sync = () => nav.classList.toggle('scrolled', scrollY > 12);
    addEventListener('scroll', sync, { passive: true });
    sync();
  }
  const toggle = $('.nav-toggle');
  const links = $('#nav-links');
  if (toggle && links) {
    toggle.addEventListener('click', () => {
      const open = links.classList.toggle('open');
      toggle.setAttribute('aria-expanded', String(open));
    });
    links.addEventListener('click', (event) => {
      if (!event.target.closest('a')) return;
      links.classList.remove('open');
      toggle.setAttribute('aria-expanded', 'false');
    });
  }

  // ── Scroll reveals ────────────────────────────────────────────────────────
  const reveals = $$('.reveal');
  if (reduce || !('IntersectionObserver' in window)) {
    reveals.forEach((element) => element.classList.add('in'));
  } else {
    const observer = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        entry.target.classList.add('in');
        observer.unobserve(entry.target);
      });
    }, { rootMargin: '0px 0px -8% 0px', threshold: .1 });
    reveals.forEach((element) => observer.observe(element));
  }

  // ── Fit the Discord replicas to their column ──────────────────────────────
  const fits = $$('[data-fit]');
  if (fits.length) {
    const fitAll = () => fits.forEach((element) => {
      const native = parseFloat(getComputedStyle(element).getPropertyValue('--fit-width')) || element.offsetWidth;
      const available = element.parentElement.clientWidth;
      element.style.zoom = String(Math.min(1, available / native));
    });
    let frame = 0;
    addEventListener('resize', () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(fitAll); }, { passive: true });
    fitAll();
    document.fonts?.ready.then(fitAll);
  }

  // ── Counters ──────────────────────────────────────────────────────────────
  const counters = $$('.stats [data-count]');
  if (counters.length && !reduce && 'IntersectionObserver' in window) {
    const run = (element) => {
      const target = Number(element.textContent) || 0;
      const started = performance.now();
      const step = (now) => {
        const progress = Math.min(1, (now - started) / 1300);
        element.textContent = String(Math.round(target * (1 - (1 - progress) ** 3)));
        if (progress < 1) requestAnimationFrame(step);
      };
      element.textContent = '0';
      requestAnimationFrame(step);
    };
    const observer = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        run(entry.target);
        observer.unobserve(entry.target);
      });
    }, { threshold: .6 });
    counters.forEach((element) => observer.observe(element));
  }

  // ── Feature card spotlight ────────────────────────────────────────────────
  $$('.feature').forEach((card) => {
    card.addEventListener('pointermove', (event) => {
      const box = card.getBoundingClientRect();
      card.style.setProperty('--mx', `${event.clientX - box.left}px`);
      card.style.setProperty('--my', `${event.clientY - box.top}px`);
    });
  });

  // ── Command filter ────────────────────────────────────────────────────────
  const pills = $$('.cat-pill');
  const cards = $$('.cmd-card');
  // Phones see the first eight commands, with a button for the rest.
  const grid = $('.cmd-grid');
  if (grid && cards.length > 8) {
    grid.classList.add('collapsed');
    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'cmd-more';
    more.textContent = `Show all ${cards.length} commands`;
    more.addEventListener('click', () => { grid.classList.remove('collapsed'); more.remove(); });
    grid.after(more);
    pills.forEach((pill) => pill.addEventListener('click', () => { grid.classList.remove('collapsed'); more.remove(); }));
  }
  pills.forEach((pill) => pill.addEventListener('click', () => {
    pills.forEach((other) => other.classList.toggle('active', other === pill));
    let shown = 0;
    cards.forEach((card) => {
      const match = pill.dataset.filter === 'all' || card.dataset.cat === pill.dataset.filter;
      card.hidden = !match;
      card.classList.remove('pop');
      if (!match) return;
      card.style.animationDelay = `${shown * 22}ms`;
      shown += 1;
      void card.offsetWidth;
      card.classList.add('pop');
    });
  }));

  // ── The Discord showcase ──────────────────────────────────────────────────
  const stage = $('[data-showcase]');
  if (!stage) return;

  const timers = new Set();
  const later = (fn, ms) => {
    const id = setTimeout(() => { timers.delete(id); fn(); }, ms);
    timers.add(id);
  };
  const clearTimers = () => { timers.forEach(clearTimeout); timers.clear(); };
  const press = (element) => {
    if (!element) return;
    element.classList.add('press');
    setTimeout(() => element.classList.remove('press'), 240);
  };
  const showMessage = (element) => {
    if (!element) return;
    element.classList.remove('in');
    void element.offsetWidth;
    element.classList.add('in');
  };
  const typeInto = (element, text, start, speed) => {
    later(() => element.classList.add('typing'), start);
    for (let i = 1; i <= text.length; i += 1) later(() => { element.textContent = text.slice(0, i); }, start + i * speed);
    later(() => element.classList.remove('typing'), start + text.length * speed + 300);
    return start + text.length * speed;
  };

  const tabs = $$('.scene-tab', stage);
  const scenes = $$('.dc-scene', stage);
  const channels = $$('[data-channel]', stage);
  const topName = $('[data-top-name]', stage);
  const topTopic = $('[data-top-topic]', stage);
  const input = $('[data-input]', stage);
  const typing = $('[data-typing]', stage);
  const autocomplete = $('[data-ac]', stage);
  const acRows = $$('[data-ac-row]', stage);
  const modal = $('[data-modal]', stage);
  const modalTitle = $('[data-modal-title]', stage);
  const modalText = $('[data-modal-text]', stage);
  const modalSubmit = $('[data-modal-submit]', stage);
  const newTicket = $('[data-new-ticket]', stage);

  // Picks: a real grade changes the card, the buttons and the capper's totals,
  // the way the bot redraws a posted pick.
  const pick = {
    result: $('[data-pick-result]', stage),
    icon: $('[data-pick-icon]', stage),
    footer: $('[data-pick-footer]', stage),
    time: $('[data-pick-time]', stage),
    grades: $$('[data-grade]', stage),
    gradeRow: $('[data-grade-row]', stage),
    gradedRow: $('[data-graded-row]', stage),
    graded: $('[data-graded]', stage),
    sides: $$('[data-side]', stage),
    reply: $('[data-pick-reply]', stage),
    replyCard: $('[data-reply-card]', stage),
    replyTitle: $('[data-reply-title]', stage),
    replyTotals: $('[data-reply-totals]', stage),
    counts: { tail: 5, fade: 1 },
    side: null,
  };
  // Icons come from the inline sprite (Phosphor, fill weight); emoji are the bot's own.
  const icon = (name, color = '') => `<svg class="i${color ? ` ${color}` : ''}"><use href="#i-${name}"/></svg>`;
  const emoji = (name) => `<img class="e" src="assets/img/emoji/${name}.webp" alt="">`;

  const GRADES = {
    win: { accent: '#3ddc84', emoji: 'win', label: 'WIN', name: 'Win', style: 'success', icon: 'check-circle', net: '+1.82U', totals: `The Closer is now <code>+56.24U</code> · 63-32-2 · +36.4% ROI · ${emoji('fire')} W6` },
    push: { accent: '#8b8d97', emoji: 'push', label: 'PUSH', name: 'Push', style: 'secondary', icon: 'minus-circle', net: '0.00U', totals: `The Closer is now <code>+54.42U</code> · 62-32-3 · +35.2% ROI · ${emoji('fire')} W5` },
    loss: { accent: '#ff5a5f', emoji: 'loss', label: 'LOSS', name: 'Loss', style: 'danger', icon: 'x-circle', net: '-2.00U', totals: `The Closer is now <code>+52.42U</code> · 62-33-2 · +34.0% ROI · ${emoji('dot_red')} L1` },
  };

  function renderSides() {
    pick.sides.forEach((button) => {
      button.querySelector('[data-n]').textContent = pick.counts[button.dataset.side];
      button.setAttribute('aria-pressed', String(pick.side === button.dataset.side));
    });
  }
  function takeSide(which) {
    const leaving = pick.side === which;
    if (pick.side) pick.counts[pick.side] -= 1;
    pick.side = leaving ? null : which;
    if (pick.side) pick.counts[pick.side] += 1;
    renderSides();
  }
  function gradePick(outcome) {
    const grade = GRADES[outcome];
    pick.result.innerHTML = `${emoji(grade.emoji)} ${grade.label} · ${grade.net}`;
    pick.result.hidden = false;
    pick.icon.src = `assets/img/emoji/${grade.emoji}.webp`;
    pick.footer.textContent = `Graded ${grade.name.toLowerCase()}`;
    pick.time.textContent = 'Today at 9:58 PM';
    pick.graded.className = `dc-btn ${grade.style}`;
    pick.graded.innerHTML = `${icon(grade.icon)}<span>Graded ${grade.name}</span>`;
    pick.gradeRow.hidden = true;
    pick.gradedRow.hidden = false;
    pick.sides.forEach((button) => { button.disabled = true; });
    pick.replyCard.style.setProperty('--accent', grade.accent);
    pick.replyTitle.innerHTML = `${emoji(grade.emoji)} Graded <b>${grade.label}</b> · <code>${grade.net}</code>`;
    pick.replyTotals.innerHTML = grade.totals;
    showMessage(pick.reply);
  }
  function resetPick() {
    pick.result.hidden = true;
    pick.icon.src = 'assets/img/emoji/pending.webp';
    pick.footer.textContent = 'Pending · tap a result once the game ends';
    pick.time.textContent = 'Today at 7:42 PM';
    pick.gradeRow.hidden = false;
    pick.gradedRow.hidden = true;
    pick.sides.forEach((button) => { button.disabled = false; });
    pick.counts = { tail: 5, fade: 1 };
    pick.side = null;
    renderSides();
    pick.reply.classList.remove('in');
  }

  // Leaderboard: a slash command typed into the composer.
  const thinking = $('[data-thinking]', stage);
  const leaderboard = $('[data-lb]', stage);
  function filterAutocomplete(text) {
    let first = true;
    acRows.forEach((row) => {
      const match = `/${row.dataset.acRow}`.startsWith(text);
      row.hidden = !match;
      row.classList.toggle('hot', match && first);
      if (match) first = false;
    });
  }
  function resetComposer() {
    input.textContent = '';
    input.classList.remove('typing');
    autocomplete.classList.remove('open');
    typing.classList.remove('on');
  }

  // Tickets: button, form, private channel, confirmation.
  const ticketReply = $('[data-ticket-reply]', stage);
  const SUBJECTS = {
    general: 'How do I see my own record?',
    vip: 'My VIP role didn\'t apply',
    payment: 'I was charged twice this month',
    technical: 'The grade buttons aren\'t working',
    other: 'Partnership question',
  };
  let ticketNumber = 42;
  function resetTickets() {
    modal.classList.remove('open');
    modalText.textContent = '';
    newTicket.classList.remove('in');
    ticketReply.classList.remove('in');
  }
  function openTicket(type, button) {
    resetTickets();
    const label = button.textContent.trim();
    const number = String(ticketNumber).padStart(4, '0');
    ticketNumber += 1;
    press(button);
    later(() => { modalTitle.textContent = label; modal.classList.add('open'); }, 250);
    const typed = typeInto(modalText, SUBJECTS[type], 700, 42);
    later(() => press(modalSubmit), typed + 400);
    later(() => modal.classList.remove('open'), typed + 650);
    later(() => {
      newTicket.lastChild.textContent = `ticket-${number}-mike`;
      newTicket.classList.add('in');
    }, typed + 900);
    later(() => {
      const text = $('.dc-ed p', ticketReply);
      text.innerHTML = `${icon('check-circle', 'c-win')} Your ticket <b>#${number}</b> is open: <span class="dc-mention">#ticket-${number}-mike</span>. The team has been notified.`;
      showMessage(ticketReply);
    }, typed + 1150);
  }

  // Roles: a multi-select menu that opens upward, like Discord near the bottom.
  const select = $('[data-select]', stage);
  const selectLabel = $('[data-select-label]', stage);
  const menu = $('[data-menu]', stage);
  const options = $$('.dc-opt', stage);
  const rolesReply = $('[data-roles-reply]', stage);
  const rolesText = $('[data-roles-text]', stage);
  const SPORT_ICON = Object.fromEntries(options.map((option) => [option.dataset.opt, option.dataset.icon]));
  const DEFAULT_LABEL = `${icon('basketball')}Pick the sports you follow`;
  let before = [];
  const chosen = () => options.filter((option) => option.getAttribute('aria-checked') === 'true').map((option) => option.dataset.opt);
  const mention = (name) => `<span class="dc-mention">@${name}</span>`;
  function openMenu() {
    before = chosen();
    menu.classList.add('open');
    select.classList.add('open');
    select.setAttribute('aria-expanded', 'true');
  }
  function closeMenu() {
    menu.classList.remove('open');
    select.classList.remove('open');
    select.setAttribute('aria-expanded', 'false');
    const now = chosen();
    selectLabel.innerHTML = now.length ? now.map((name) => `${icon(SPORT_ICON[name])}${name}`).join(', ') : DEFAULT_LABEL;
    select.classList.toggle('filled', now.length > 0);
    const added = now.filter((name) => !before.includes(name));
    const removed = before.filter((name) => !now.includes(name));
    if (!added.length && !removed.length) return;
    rolesText.innerHTML = [
      added.length ? `${icon('check-circle', 'c-win')} <b>Added</b> ${added.map(mention).join(' ')}` : '',
      removed.length ? `${icon('check-circle', 'c-win')} <b>Removed</b> ${removed.map(mention).join(' ')}` : '',
      `<br><b>Your roles:</b> ${now.length ? now.map(mention).join(' ') : 'none yet'}`,
    ].filter(Boolean).join('<br>');
    showMessage(rolesReply);
  }
  const toggleOption = (option) => option.setAttribute('aria-checked', String(option.getAttribute('aria-checked') !== 'true'));
  function resetRoles() {
    options.forEach((option) => option.setAttribute('aria-checked', 'false'));
    menu.classList.remove('open');
    select.classList.remove('open', 'filled');
    selectLabel.innerHTML = DEFAULT_LABEL;
    rolesReply.classList.remove('in');
  }

  // ── Scenes ────────────────────────────────────────────────────────────────
  const SCENES = {
    picks: {
      channel: 'free-picks', topic: 'Free picks from our cappers. Tail or fade with the buttons.', duration: 9500,
      run(scene) {
        typing.classList.add('on');
        later(() => { typing.classList.remove('on'); showMessage($('[data-step]', scene)); }, 900);
        later(() => { const tail = $('[data-side="tail"]', scene); press(tail); takeSide('tail'); }, 3400);
        later(() => { const win = $('[data-grade="win"]', scene); press(win); gradePick('win'); }, 5600);
      },
    },
    results: {
      channel: 'results-and-tracking', topic: 'Every graded pick, tracked automatically.', duration: 8000,
      run(scene) {
        const steps = $$('[data-step]', scene);
        later(() => showMessage(steps[0]), 300);
        later(() => showMessage(steps[1]), 1300);
        later(() => typing.classList.add('on'), 2200);
        later(() => { typing.classList.remove('on'); showMessage(steps[2]); }, 3300);
      },
    },
    stats: {
      channel: 'bot-commands', topic: 'Run BetBuddies commands here: /mystats, /leaderboard, /odds and more.', duration: 9000,
      run(scene) {
        const text = '/leaderboard';
        later(() => { autocomplete.classList.add('open'); filterAutocomplete('/'); }, 450);
        for (let i = 1; i <= text.length; i += 1) later(() => filterAutocomplete(text.slice(0, i)), 450 + i * 85);
        const typed = typeInto(input, text, 450, 85);
        later(() => {
          resetComposer();
          thinking.hidden = false;
          leaderboard.hidden = true;
          showMessage($('[data-step]', scene));
        }, typed + 450);
        later(() => { thinking.hidden = true; leaderboard.hidden = false; }, typed + 1500);
      },
    },
    tickets: {
      channel: 'open-a-ticket', topic: 'Need help? Open a private ticket with the team.', duration: 10500,
      run(scene) {
        later(() => showMessage($('[data-step]', scene)), 300);
        later(() => openTicket('vip', $('[data-ticket="vip"]', scene)), 2300);
      },
    },
    roles: {
      channel: 'role-selection', topic: 'Pick your sports and alerts.', duration: 9000,
      run(scene) {
        later(() => showMessage($('[data-step]', scene)), 300);
        later(() => { press(select); openMenu(); }, 2000);
        later(() => toggleOption(options.find((option) => option.dataset.opt === 'NBA')), 2700);
        later(() => toggleOption(options.find((option) => option.dataset.opt === 'NFL')), 3300);
        later(closeMenu, 4200);
      },
    },
  };

  let current = 0;
  let autoplay = !reduce;
  let visible = true;

  function resetAll() {
    clearTimers();
    resetComposer();
    resetPick();
    resetTickets();
    resetRoles();
    thinking.hidden = false;
    leaderboard.hidden = true;
    scenes.forEach((scene) => $$('.dc-msg', scene).forEach((message) => message.classList.remove('in')));
  }

  function show(index) {
    current = (index + scenes.length) % scenes.length;
    const scene = scenes[current];
    const def = SCENES[scene.dataset.scene];
    resetAll();

    scenes.forEach((item, i) => item.classList.toggle('active', i === current));
    tabs.forEach((tab, i) => {
      const active = i === current;
      tab.classList.toggle('active', active);
      tab.setAttribute('aria-selected', String(active));
      tab.classList.remove('timed');
    });
    channels.forEach((channel) => channel.classList.toggle('active', channel.dataset.channel === def.channel));
    topName.textContent = def.channel;
    topTopic.textContent = def.topic;
    input.dataset.placeholder = `Message #${def.channel}`;

    if (reduce) {
      $$('[data-step]', scene).forEach((message) => message.classList.add('in'));
      thinking.hidden = true;
      leaderboard.hidden = false;
      return;
    }

    def.run(scene);
    if (autoplay) {
      const tab = tabs[current];
      tab.style.setProperty('--dur', `${def.duration}ms`);
      void tab.offsetWidth;
      tab.classList.add('timed');
      later(() => { if (visible) show(current + 1); }, def.duration);
    }
  }

  // The visitor takes over: stop the tour and cancel anything scheduled.
  function takeOver() {
    if (!autoplay && !timers.size) return;
    autoplay = false;
    tabs.forEach((tab) => tab.classList.remove('timed'));
    clearTimers();
    typing.classList.remove('on');
  }

  tabs.forEach((tab, i) => tab.addEventListener('click', () => { autoplay = false; show(i); }));

  pick.grades.forEach((button) => button.addEventListener('click', () => { takeOver(); gradePick(button.dataset.grade); }));
  pick.sides.forEach((button) => button.addEventListener('click', () => { takeOver(); takeSide(button.dataset.side); }));
  $('[data-undo]', stage)?.addEventListener('click', () => { takeOver(); resetPick(); });
  $$('[data-ticket]', stage).forEach((button) => button.addEventListener('click', () => { takeOver(); openTicket(button.dataset.ticket, button); }));
  select.addEventListener('click', () => { takeOver(); if (menu.classList.contains('open')) closeMenu(); else openMenu(); });
  options.forEach((option) => option.addEventListener('click', () => { takeOver(); toggleOption(option); }));

  // Only run the tour while it is on screen; restart the scene when it comes back.
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(([entry]) => {
      const was = visible;
      visible = entry.isIntersecting;
      if (visible && !was && autoplay) show(current);
    }, { threshold: .25 }).observe(stage);
  }

  // ?scene=tickets opens straight on a feature, for sharing a link to it.
  const wanted = new URLSearchParams(location.search).get('scene');
  show(Math.max(0, scenes.findIndex((scene) => scene.dataset.scene === wanted)));
})();
