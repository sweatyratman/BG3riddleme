/* Riddle Me, Tav: a Baldur's Gate 3 character guessing game. */
(() => {
  'use strict';

  const sortKey = n => n.replace(/^[^A-Za-z0-9]+/, '');
  const CHARS = (window.BG3_CHARACTERS || []).slice().sort((a, b) => sortKey(a.name).localeCompare(sortKey(b.name)));
  const BY_NAME = new Map(CHARS.map(c => [c.name, c]));
  CHARS.forEach(c => { c.first = Math.min(...c.acts); });  // the act you first meet them in
  const LAUNCH_DAY = Math.floor(Date.UTC(2026, 10, 29) / 86400000); // puzzle #1
  const STORE_KEY = 'riddle-me-tav:v1';

  const COLUMNS = [
    { key: 'gender', label: 'Gender' },
    { key: 'race', label: 'Race' },
    { key: 'type', label: 'Type' },
    { key: 'class', label: 'Class' },
    { key: 'role', label: 'Role' },
    { key: 'factions', label: 'Faction' },
    { key: 'regions', label: 'Region' },
    { key: 'first', label: 'First act' },
  ];
  const POOLS = {
    iconic: { label: 'Iconic', test: c => c.tier === 1 },
    notable: { label: 'Notable', test: c => c.tier <= 2 },
    everyone: { label: 'Everyone', test: () => true },
  };

  // Races that count as a partial match for each other.
  const RACE_FAMILIES = [
    ['Elf', 'Half-Elf', 'Drow'],
    ['Human', 'Half-Elf', 'Half-Orc'],
    ['Dwarf', 'Duergar'],
    ['Gnome', 'Deep Gnome'],
    ['Goblin', 'Hobgoblin', 'Bugbear'],
    ['Githyanki', 'Githzerai'],
    ['Devil', 'Demon', 'Fiend', 'Tiefling', 'Hag'],
    ['Undead', 'Vampire'],
    ['Celestial', 'Deity'],
    ['Mind Flayer', 'Aberration'],
    ['Beast', 'Monstrosity', 'Harpy'],
    ['Giant', 'Ogre'],
  ];

  // ---------- storage (best effort; the game works without it) ----------
  let store = { games: {}, stats: {}, prefs: {} };
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) store = Object.assign(store, JSON.parse(raw));
  } catch (_) { /* private mode etc. */ }
  const save = () => { try { localStorage.setItem(STORE_KEY, JSON.stringify(store)); } catch (_) {} };

  // ---------- helpers ----------
  const $ = sel => document.querySelector(sel);
  const el = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v);
    }
    for (const kid of kids) if (kid != null) n.append(kid);
    return n;
  };
  function avatar(c, cls = '') {
    // A gold hexagon with the portrait cut into it.
    if (c && c.img) return el('span', { class: 'av ' + cls }, el('img', { src: c.img, alt: '', loading: 'lazy', decoding: 'async' }));
    const initials = c ? c.name.replace(/^(The|Lord|Lady|Fist|Harper) /, '').split(/\s+/).slice(0, 2).map(w => w[0]).join('') : '?';
    return el('span', { class: 'av av-blank ' + cls, 'aria-hidden': 'true' }, el('b', { text: initials }));
  }
  const norm = s => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();

  function hashStr(s) {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }
  function mulberry32(a) {
    return () => {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const today = () => Math.floor(Date.now() / 86400000);
  const puzzleNo = () => today() - LAUNCH_DAY + 1;

  const IMG_COUNT = CHARS.reduce((m, c) => (c.img && m.set(c.img, (m.get(c.img) || 0) + 1), m), new Map());
  const poolChars = () => CHARS.filter(c => POOLS[pool].test(c) && (mode !== 'portrait' || (c.img && IMG_COUNT.get(c.img) === 1)) &&
    (mode !== 'quote' || (c.quotes && c.quotes.length)));

  function dailyTarget(mode) {
    // A fixed shuffled order per mode and pool, so days don't repeat until the pool is exhausted.
    const rand = mulberry32(hashStr('tav-' + mode + '-' + pool));
    const order = poolChars().map(c => c.name);
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    const idx = ((today() % order.length) + order.length) % order.length;
    return order[idx];
  }
  function randomTarget(exclude) {
    const list = poolChars();
    let pick;
    do { pick = list[Math.floor(Math.random() * list.length)].name; } while (list.length > 1 && pick === exclude);
    return pick;
  }

  const LIST_KEYS = new Set(['acts', 'factions', 'regions']);
  const fmt = (key, c) => {
    const v = c[key];
    if (key === 'first') return 'Act ' + v;
    if (key === 'acts') return v.length === 3 ? 'Acts 1–3' : (v.length === 1 ? 'Act ' : 'Acts ') + v.join(' & ');
    if (Array.isArray(v)) return v.slice(0, 3).join(' / ');
    return v == null || v === '' ? 'None' : String(v);
  };

  // A guess is right if it is the answer, or (Portrait mode only) a doppelganger wearing the answer's face.
  const isMatch = (name, answer) => name === answer || (mode === 'portrait' && (BY_NAME.get(name) || {}).twin === answer);

  function compare(key, guess, target) {
    const g = guess[key], t = target[key];
    if (LIST_KEYS.has(key)) {
      const gs = new Set(g), ts = new Set(t);
      if (gs.size === ts.size && [...gs].every(x => ts.has(x))) return 'correct';
      return [...gs].some(x => ts.has(x) && x !== 'None' && x !== 'Unknown') ? 'partial' : 'wrong';
    }
    if (g === t) return 'correct';
    if (key === 'race') {
      if (RACE_FAMILIES.some(f => f.includes(g) && f.includes(t))) return 'partial';
      if (guess.type === target.type && guess.type !== 'Humanoid') return 'partial';
    }
    return 'wrong';
  }

  // ---------- state ----------
  const MODES = ['classic', 'riddle', 'quote', 'portrait'];
  let mode = MODES.includes(store.prefs.mode) ? store.prefs.mode : 'classic';
  let play = store.prefs.play === 'endless' ? 'endless' : 'daily';
  let pool = POOLS[store.prefs.pool] ? store.prefs.pool : 'iconic';

  const gameKey = () => play === 'daily' ? `${mode}:${pool}:daily:${today()}` : `${mode}:${pool}:endless`;
  const statKey = () => `${mode}:${play}`;

  function currentGame() {
    const key = gameKey();
    let g = store.games[key];
    if (!g || !BY_NAME.has(g.target)) {
      g = { target: play === 'daily' ? dailyTarget(mode) : randomTarget(), guesses: [], done: false, won: false };
      store.games[key] = g;
      // Drop stale daily games so storage stays small.
        for (const k of Object.keys(store.games)) {
        if (k.includes(':daily:') && !k.endsWith(':' + today())) delete store.games[k];
      }
      save();
    }
    return g;
  }

  function recordResult(won, guesses) {
    const k = statKey();
    const s = store.stats[k] || (store.stats[k] = { played: 0, won: 0, streak: 0, best: 0, dist: {}, lastDay: null });
    s.played++;
    if (won) {
      s.won++;
      if (play === 'daily') s.streak = s.lastDay === today() ? s.streak : s.lastDay === today() - 1 ? s.streak + 1 : 1;
      else s.streak++;
      s.best = Math.max(s.best, s.streak);
      const bucket = guesses > 10 ? '11+' : String(guesses);
      s.dist[bucket] = (s.dist[bucket] || 0) + 1;
      if (play === 'daily') s.lastDay = today();
    } else {
      s.streak = 0;
    }
    save();
  }

  // ---------- rendering ----------
  const input = $('#guess-input');
  const sugg = $('#suggestions');
  const board = $('#board');
  let activeIdx = -1;
  let matches = [];

  function render() {
    const g = currentGame();
    const target = BY_NAME.get(g.target);

    document.querySelectorAll('#mode-tabs button').forEach(b => b.setAttribute('aria-selected', String(b.dataset.mode === mode)));
    document.querySelectorAll('#play-tabs button').forEach(b => b.setAttribute('aria-selected', String(b.dataset.play === play)));
    document.querySelectorAll('#pool-tabs button').forEach(b => b.setAttribute('aria-selected', String(b.dataset.pool === pool)));

    const label = play === 'daily' ? `Daily #${puzzleNo()} · ${POOLS[pool].label}` : `Endless · ${POOLS[pool].label}`;
    const n = poolChars().length;
    $('#intro-text').textContent = mode === 'classic'
      ? `${label}: guess ${play === 'daily' ? "today's" : 'the hidden'} character from ${n} possible answers. All ${CHARS.length} characters can be guessed.`
      : mode === 'riddle' ? `${label}: who does this riddle describe? (${n} possible answers)`
      : mode === 'quote' ? `${label}: who said it? Each wrong guess reveals another line. (${n} possible answers)`
      : `${label}: whose portrait is this? Each wrong guess zooms out. (${n} possible answers)`;

    // Portrait
    const pb = $('#portrait-box');
    pb.hidden = mode !== 'portrait';
    if (mode === 'portrait') {
      const zooms = [4.2, 3.2, 2.5, 1.9, 1.45, 1.15, 1];
      const z = g.done ? 1 : zooms[Math.min(g.guesses.length, zooms.length - 1)];
      const rand = mulberry32(hashStr(target.id + ':focus'));
      const fx = 25 + rand() * 50, fy = 15 + rand() * 45;  // keep the focus on the upper, face-ish area
      const img = $('#portrait-img');
      if (img.getAttribute('src') !== target.img) img.src = target.img;
      img.style.transformOrigin = `${fx}% ${fy}%`;
      img.style.transform = `scale(${z})`;
      img.classList.toggle('mono', !g.done && g.guesses.length < 3);
      $('#portrait-cap').textContent = g.done ? target.name
        : g.guesses.length < 3 ? `Colour returns in ${3 - g.guesses.length} guess${3 - g.guesses.length === 1 ? '' : 'es'}` : `Zoom ${z.toFixed(1)}×`;
    }

    // Quote lines: the least telling line first, then more lines, then two hints.
    const qb = $('#quote-box');
    qb.hidden = mode !== 'quote';
    qb.replaceChildren();
    if (mode === 'quote') {
      const steps = quoteSteps(target);
      const shown = g.done ? steps.length : Math.min(steps.length, g.guesses.length + 1);
      steps.forEach((st, i) => {
        if (i >= shown) {
          qb.append(el('div', { class: 'riddle-line locked', text: `${st.kind === 'quote' ? 'Another line' : 'A hint'}: revealed after ${i} wrong guess${i === 1 ? '' : 'es'}` }));
        } else if (st.kind === 'quote') {
          qb.append(el('blockquote', { class: 'quote-card' + (i === 0 ? ' first' : '') }, el('p', { text: st.text })));
        } else {
          qb.append(el('div', { class: 'hint' }, st.label + ': ', el('b', { text: st.text })));
        }
      });
    }

    // Riddle clues
    const rb = $('#riddle-box');
    rb.hidden = mode !== 'riddle';
    rb.replaceChildren();
    if (mode === 'riddle') {
      const clues = target.riddle || [];
      const shown = g.done ? clues.length : Math.min(clues.length, g.guesses.length + 1);
      clues.forEach((clue, i) => {
        rb.append(i < shown
          ? el('div', { class: 'riddle-line' }, el('span', { class: 'n', text: `Clue ${i + 1}` }), clue)
          : el('div', { class: 'riddle-line locked', text: `Clue ${i + 1}: revealed after ${i} wrong guess${i === 1 ? '' : 'es'}` }));
      });
    }

    // Hints (classic)
    const hb = $('#hint-box');
    hb.replaceChildren();
    if (mode === 'classic') {
      const n = g.guesses.length;
      const r = target.riddle || [];
      hb.append(n >= 5 || g.done
        ? el('div', { class: 'hint' }, 'Riddle: ', el('b', { text: r[1] || '' }))
        : el('div', { class: 'hint', text: `Riddle hint in ${5 - n} guess${5 - n === 1 ? '' : 'es'}` }));
      hb.append(n >= 8 || g.done
        ? el('div', { class: 'hint' }, 'Lore: ', el('b', { text: target.clue || r[3] || '' }))
        : el('div', { class: 'hint', text: `Lore hint in ${8 - n} guess${8 - n === 1 ? '' : 'es'}` }));
    } else if (mode !== 'quote' && g.guesses.length >= 4) {
      hb.append(el('div', { class: 'hint' }, 'Extra hint: ', el('b', { text: `${target.gender} ${target.race}${target.class === 'None' ? '' : ' ' + target.class}, first met in ${fmt('first', target)}` })));
      if (g.guesses.length >= 6 && target.clue) hb.append(el('div', { class: 'hint' }, 'Lore: ', el('b', { text: target.clue })));
    }

    // Input state
    input.disabled = g.done;
    $('#guess-btn').disabled = g.done;
    $('#give-up').hidden = g.done;
    input.placeholder = g.done ? 'Round over' : 'Type a character name…';
    $('#guess-counter').textContent = g.guesses.length ? `${g.guesses.length} guess${g.guesses.length === 1 ? '' : 'es'}` : '';

    renderBoard(g, target);
    renderResult(g, target);
    $('#legend').hidden = mode !== 'classic';
  }

  function renderBoard(g, target, animateFirst = false) {
    board.replaceChildren();
    if (mode !== 'classic') {
      board.className = 'chips';
      board.style.cssText = '';
      [...g.guesses].reverse().forEach(name => {
        const ok = isMatch(name, g.target);
        board.append(el('span', { class: 'chip ' + (ok ? 'correct' : 'wrong') }, avatar(BY_NAME.get(name), 'sm'), (ok ? '✓ ' : '✗ ') + name));
      });
      return;
    }
    board.className = 'board';
    board.style.cssText = '';
    if (!g.guesses.length) return;
    // Each guess is a .row: a flat grid row on wide screens, a card with labelled tiles on narrow ones.
    const head = el('div', { class: 'row head', 'aria-hidden': 'true' }, el('div', { class: 'h', text: 'Character' }));
    COLUMNS.forEach(c => head.append(el('div', { class: 'h', text: c.label })));
    board.append(head);
    [...g.guesses].reverse().forEach((name, rowIdx) => {
      const c = BY_NAME.get(name);
      if (!c) return;
      const row = el('div', { class: 'row' }, el('div', { class: 'cell name' }, avatar(c), el('span', { text: c.name })));
      COLUMNS.forEach((col, i) => {
        const res = compare(col.key, c, target);
        const cell = el('div', { class: `cell ${res}`, title: `${col.label}: ${fmt(col.key, c)}` },
          el('span', { class: 'lbl', text: col.label }), el('span', { class: 'val', text: fmt(col.key, c) }));
        if (col.key === 'first' && res === 'wrong') {  // which way to look
          cell.append(el('span', { class: 'dir', text: target.first > c.first ? '▲ later' : '▼ earlier' }));
        }
        cell.style.animationDelay = rowIdx === 0 && animateFirst ? `${i * 90}ms` : '0ms';
        if (rowIdx !== 0 || !animateFirst) cell.style.animation = 'none';
        row.append(cell);
      });
      board.append(row);
    });
  }

  function renderResult(g, target) {
    const box = $('#result');
    if (!g.done) { box.hidden = true; return; }
    box.hidden = false;
    box.classList.toggle('won', g.won);
    box.classList.toggle('lost', !g.won);
    box.replaceChildren(
      el('div', { class: 'roll', 'aria-hidden': 'true', text: g.won ? '20' : '1' }),
      el('h2', { text: g.won ? 'Natural 20!' : 'Critical Fail' }),
      avatar(target, 'lg'),
      el('div', { class: 'who', text: target.name }),
      el('div', { class: 'facts', text: [target.title, target.race, target.class !== 'None' && target.class, fmt('factions', target) !== 'None' && fmt('factions', target), fmt('acts', target)].filter(Boolean).join(' · ') }),
      el('a', { class: 'wiki', href: 'https://bg3.wiki/wiki/' + encodeURIComponent(target.id.replace(/ /g, '_')), target: '_blank', rel: 'noopener', text: 'Read about them on bg3.wiki ↗' }),
      el('p', { text: g.won ? `Found in ${g.guesses.length} guess${g.guesses.length === 1 ? '' : 'es'}.` : 'Better luck next round.' }),
    );
    const actions = el('div', { class: 'actions' });
    actions.append(el('button', { class: 'primary', text: 'Share result', onclick: () => share(g, target) }));
    if (play === 'endless') actions.append(el('button', { class: 'ghost', text: 'Next character', onclick: newEndless }));
    else actions.append(el('button', { class: 'ghost', text: 'Play endless', onclick: () => setPlay('endless') }));
    actions.append(el('button', { class: 'ghost', text: 'Stats', onclick: openStats }));
    box.append(actions);
    if (play === 'daily') {
      const cd = el('div', { class: 'countdown' });
      box.append(cd);
      const tick = () => {
        const ms = (today() + 1) * 86400000 - Date.now();
        if (ms <= 0) { render(); return; }
        const h = Math.floor(ms / 3.6e6), m = Math.floor(ms / 6e4) % 60, s = Math.floor(ms / 1e3) % 60;
        cd.textContent = `Next daily in ${h}h ${String(m).padStart(2, '0')}m ${String(s).padStart(2, '0')}s`;
        if (cd.isConnected) setTimeout(tick, 1000);
      };
      tick();
    }
  }

  // ---------- guessing ----------
  function submitGuess(name) {
    const g = currentGame();
    if (g.done) return;
    const c = BY_NAME.get(name);
    if (!c) { shake(); toast('Pick a character from the list'); return; }
    if (g.guesses.includes(name)) { shake(); toast('Already guessed'); return; }
    g.guesses.push(name);
    if (isMatch(name, g.target)) {
      g.done = true; g.won = true;
      recordResult(true, g.guesses.length);
    }
    save();
    input.value = '';
    closeSuggestions();
    render();
    if (mode === 'classic') renderBoard(g, BY_NAME.get(g.target), true);
    if (!g.done) input.focus();
  }

  const giveUpDlg = $('#dlg-giveup');
  const die = $('.brand .d20').cloneNode(true);
  die.querySelector('text').textContent = '1';
  $('#dlg-giveup .die').append(die);

  function askGiveUp() {
    if (currentGame().done) return;
    giveUpDlg.returnValue = '';
    giveUpDlg.showModal();
  }
  giveUpDlg.addEventListener('close', () => { if (giveUpDlg.returnValue === 'reveal') giveUp(); });
  giveUpDlg.addEventListener('click', e => { // a click outside the frame cancels
    if (e.target !== giveUpDlg) return;
    const r = giveUpDlg.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) giveUpDlg.close();
  });

  function giveUp() {
    const g = currentGame();
    if (g.done) return;
    g.done = true; g.won = false;
    recordResult(false, g.guesses.length);
    save();
    render();
  }

  function newEndless() {
    const prev = store.games[gameKey()];
    store.games[gameKey()] = { target: randomTarget(prev && prev.target), guesses: [], done: false, won: false };
    save();
    render();
    input.focus();
  }

  // ---------- autocomplete ----------
  function search(q) {
    const g = currentGame();
    const nq = norm(q);
    if (!nq) return [];
    const scored = [];
    for (const c of CHARS) {
      if (g.guesses.includes(c.name)) continue;
      const names = [c.name, ...(c.aliases || [])];
      let best = Infinity, hit = null;
      for (const n of names) {
        const nn = norm(n);
        let score = Infinity;
        if (nn.startsWith(nq)) score = 0;
        else if (nn.split(' ').some(w => w.startsWith(nq))) score = 1;
        else if (nn.includes(nq)) score = 2;
        if (score < best) { best = score; hit = n; }
      }
      if (best < Infinity) scored.push({ c, best, hit });
    }
    const star = c => (c.role === 'Origin' || c.role === 'Companion') ? 0 : 1;
    scored.sort((a, b) => a.best - b.best || a.c.tier - b.c.tier || star(a.c) - star(b.c) || a.c.name.localeCompare(b.c.name));
    return scored.slice(0, 12);
  }

  function highlight(text, q) {
    const i = norm(text).indexOf(norm(q));
    // norm() keeps string length for typical names; fall back to plain text otherwise.
    if (i < 0 || norm(text).length !== text.length) return document.createTextNode(text);
    const frag = document.createDocumentFragment();
    frag.append(text.slice(0, i), el('mark', { text: text.slice(i, i + q.trim().length) }), text.slice(i + q.trim().length));
    return frag;
  }

  function openSuggestions() {
    matches = search(input.value);
    sugg.replaceChildren();
    if (!matches.length) { closeSuggestions(); return; }
    activeIdx = 0;
    matches.forEach((m, i) => {
      const label = el('span', { class: 'sname' }, avatar(m.c, 'sm'), el('span', {}, highlight(m.c.name, input.value)));
      if (m.hit !== m.c.name) label.append(el('span', { class: 'meta', text: ` (${m.hit})` }));
      const li = el('li', { role: 'option', id: 'opt-' + i, 'aria-selected': String(i === 0) },
        label, el('span', { class: 'meta', text: `${m.c.race} · ${m.c.class === 'None' ? m.c.role : m.c.class}` }));
      li.addEventListener('mousedown', e => { e.preventDefault(); submitGuess(m.c.name); });
      sugg.append(li);
    });
    sugg.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    input.setAttribute('aria-activedescendant', 'opt-0');
  }
  function closeSuggestions() {
    sugg.hidden = true; matches = []; activeIdx = -1;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  }
  function moveActive(d) {
    if (!matches.length) return;
    activeIdx = (activeIdx + d + matches.length) % matches.length;
    [...sugg.children].forEach((li, i) => li.setAttribute('aria-selected', String(i === activeIdx)));
    sugg.children[activeIdx].scrollIntoView({ block: 'nearest' });
    input.setAttribute('aria-activedescendant', 'opt-' + activeIdx);
  }
  function pickCurrent() {
    if (matches.length && activeIdx >= 0) return submitGuess(matches[activeIdx].c.name);
    const exact = CHARS.find(c => [c.name, ...(c.aliases || [])].some(n => norm(n) === norm(input.value)));
    submitGuess(exact ? exact.name : '');
  }

  input.addEventListener('input', openSuggestions);
  input.addEventListener('focus', () => { if (input.value) openSuggestions(); });
  input.addEventListener('blur', () => setTimeout(closeSuggestions, 100));
  input.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') { e.preventDefault(); moveActive(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); moveActive(-1); }
    else if (e.key === 'Enter') { e.preventDefault(); pickCurrent(); }
    else if (e.key === 'Escape') closeSuggestions();
  });
  $('#guess-btn').addEventListener('click', pickCurrent);
  $('#give-up').addEventListener('click', askGiveUp);

  // ---------- share / toast ----------
  function quoteSteps(c) {
    const steps = (c.quotes || []).slice(0, 3).map(text => ({ kind: 'quote', text }));
    const cls = c.class === 'None' ? '' : ' ' + c.class.toLowerCase();
    const who = `${c.gender === 'Other' ? '' : c.gender.toLowerCase() + ' '}${c.race.toLowerCase()}${cls}`;
    steps.push({ kind: 'hint', label: 'Who', text: /^[aeiou]/.test(who) ? `An ${who}` : `A ${who}` });
    steps.push({ kind: 'hint', label: 'Where', text: `${fmt('regions', c)}, first met in ${fmt('first', c)}` });
    return steps;
  }

  function share(g, target) {
    const head = play === 'daily' ? `Riddle Me, Tav #${puzzleNo()} (${mode}, ${POOLS[pool].label})` : `Riddle Me, Tav: endless ${mode} (${POOLS[pool].label})`;
    let body;
    if (mode === 'classic') {
      const sym = { correct: '🟩', partial: '🟨', wrong: '⬛' };
      body = g.guesses.map(n => COLUMNS.map(col => sym[compare(col.key, BY_NAME.get(n), target)]).join('')).join('\n');
    } else if (mode === 'portrait') {
      body = g.won ? '🖼️' + g.guesses.map(n => isMatch(n, g.target) ? '🟩' : '⬛').join('') : '💀 Stumped';
    } else if (mode === 'quote') {
      const steps = quoteSteps(target), at = Math.min(g.guesses.length, steps.length);
      body = g.won ? `💬 ${at <= steps.filter(x => x.kind === 'quote').length ? `Named on line ${at}` : 'Named after the hints'}` + ' ' + g.guesses.map(n => isMatch(n, g.target) ? '🟩' : '⬛').join('') : '💀 Stumped';
    } else {
      const clue = Math.min(g.guesses.length, (target.riddle || []).length);
      body = g.won ? `🧩 Solved on clue ${clue}/${(target.riddle || []).length}` : '💀 Stumped';
    }
    const text = `${head}\n${g.won ? g.guesses.length + ' guess' + (g.guesses.length === 1 ? '' : 'es') : 'X'}\n${body}\n${location.href.split('#')[0]}`;
    const done = () => toast('Copied to clipboard');
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, () => fallbackCopy(text));
    else fallbackCopy(text);
  }
  function fallbackCopy(text) {
    const ta = el('textarea', { style: 'position:fixed;opacity:0' });
    ta.value = text; document.body.append(ta); ta.select();
    try { document.execCommand('copy'); toast('Copied to clipboard'); } catch (_) { prompt('Copy your result:', text); }
    ta.remove();
  }
  let toastTimer;
  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg; t.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 1800);
  }
  function shake() { input.classList.remove('shake'); void input.offsetWidth; input.classList.add('shake'); }

  // ---------- dialogs ----------
  function openStats() {
    const body = $('#stats-body');
    body.replaceChildren();
    for (const [k, label] of [['classic:daily', 'Classic · Daily'], ['riddle:daily', 'Riddle · Daily'], ['quote:daily', 'Quote · Daily'], ['portrait:daily', 'Portrait · Daily'], ['classic:endless', 'Classic · Endless'], ['riddle:endless', 'Riddle · Endless'], ['quote:endless', 'Quote · Endless'], ['portrait:endless', 'Portrait · Endless']]) {
      const s = store.stats[k] || { played: 0, won: 0, streak: 0, best: 0, dist: {} };
      const sec = el('div', { class: 'stats-mode' }, el('h3', { text: label }));
      const grid = el('div', { class: 'stats-grid' });
      [[s.played, 'Played'], [s.played ? Math.round(100 * s.won / s.played) + '%' : '0%', 'Win rate'], [s.streak, 'Streak'], [s.best, 'Best streak']]
        .forEach(([v, l]) => grid.append(el('div', {}, el('div', { class: 'v', text: String(v) }), el('div', { class: 'l', text: l }))));
      sec.append(grid);
      const buckets = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11+'];
      const max = Math.max(1, ...buckets.map(b => s.dist[b] || 0));
      if (s.won) {
        const dist = el('div', { class: 'dist' });
        buckets.forEach(b => {
          const v = s.dist[b] || 0;
          if (!v && Number(b) > 6) return;
          const bar = el('div', { class: 'dist-bar' + (v === max ? ' hot' : ''), text: String(v) });
          bar.style.width = Math.max(8, (v / max) * 100) + '%';
          dist.append(el('div', { class: 'dist-row' }, el('span', { text: b }), el('div', {}, bar)));
        });
        sec.append(dist);
      }
      body.append(sec);
    }
    $('#dlg-stats').showModal();
  }

  function renderBrowse() {
    const q = norm($('#browse-filter').value);
    const list = $('#browse-list');
    list.replaceChildren();
    const tierSel = $('#browse-tier').value;
    const shown = CHARS.filter(c => (tierSel === 'all' || String(c.tier) === tierSel) &&
      (!q || norm([c.name, ...(c.aliases || []), c.race, c.class, c.role, ...c.factions, ...c.regions].join(' ')).includes(q)));
    const frag = document.createDocumentFragment();
    shown.slice(0, 400).forEach(c => frag.append(el('div', { class: 'bchar' }, avatar(c), el('div', {},
      el('div', { class: 'bn', text: c.name }),
      el('div', { class: 'bm', text: `${c.gender} · ${c.race} · ${c.class === 'None' ? c.type : c.class}` }),
      el('div', { class: 'bm', text: `${c.role} · ${fmt('regions', c)} · ${fmt('acts', c)}` })))));
    list.append(frag);
    if (shown.length > 400) list.append(el('div', { class: 'bm', text: `…and ${shown.length - 400} more. Narrow the filter to see them.` }));
    $('#browse-count').textContent = `(${shown.length} of ${CHARS.length})`;
  }
  $('#browse-filter').addEventListener('input', renderBrowse);
  $('#browse-tier').addEventListener('change', renderBrowse);
  $('#btn-browse').addEventListener('click', () => { renderBrowse(); $('#dlg-browse').showModal(); });
  $('#btn-stats').addEventListener('click', openStats);
  $('#btn-help').addEventListener('click', () => $('#dlg-help').showModal());

  // ---------- mode switching ----------
  function setMode(m) { mode = m; store.prefs.mode = m; save(); closeSuggestions(); input.value = ''; render(); }
  function setPlay(p) { play = p; store.prefs.play = p; save(); closeSuggestions(); input.value = ''; render(); }
  function setPool(p) { pool = p; store.prefs.pool = p; save(); closeSuggestions(); input.value = ''; render(); }
  document.querySelectorAll('#pool-tabs button').forEach(b => b.addEventListener('click', () => setPool(b.dataset.pool)));
  document.querySelectorAll('#mode-tabs button').forEach(b => b.addEventListener('click', () => setMode(b.dataset.mode)));
  document.querySelectorAll('#play-tabs button').forEach(b => b.addEventListener('click', () => setPlay(b.dataset.play)));

  // ---------- boot ----------
  $('#count-label').textContent = `all ${CHARS.length} of them`;
  if (!CHARS.length) {
    $('#intro-text').textContent = 'Character data failed to load.';
    return;
  }
  if (!store.prefs.seenHelp) { store.prefs.seenHelp = true; save(); setTimeout(() => $('#dlg-help').showModal(), 300); }
  render();
})();
