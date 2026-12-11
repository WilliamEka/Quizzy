/* QuizBlitz client — one page for both host and player */
(() => {
  const socket = io();
  const app = document.getElementById('app');
  const SHAPE_PATHS = [
    'M12 3 L22 21 L2 21 Z',                                   // triangle
    'M12 2 L22 12 L12 22 L2 12 Z',                            // diamond
    'M12 3 A9 9 0 1 1 11.99 3 Z',                             // circle
    'M4 4 H20 V20 H4 Z',                                      // square
    'M12 2 L14.9 8.6 L22 9.3 L16.6 14 L18.2 21 L12 17.3 L5.8 21 L7.4 14 L2 9.3 L9.1 8.6 Z', // star
    'M12 2 L21 7 V17 L12 22 L3 17 V7 Z',                      // hexagon
  ];
  function shapeEl(i) {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('class', 'shape');
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('d', SHAPE_PATHS[i]); path.setAttribute('fill', '#fff');
    svg.append(path); return svg;
  }

  let state = null;          // last server state
  let mode = null;           // 'host' | 'player' | null
  let localScreen = 'home';  // screens before a game exists: home | join | host-setup
  let lastKey = '';          // for enter animations
  let endAt = 0, qTime = 0;  // timer
  let timerRAF = null;
  let pendingAnswer = null;  // choice the player just tapped

  // ---------- storage helpers ----------
  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
    del(k) { try { localStorage.removeItem(k); } catch {} },
  };

  // ---------- DOM helper (all text via textContent — never innerHTML with user data) ----------
  function h(tag, attrs = {}, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === false || v == null) continue;
      if (k === 'class') el.className = v;
      else if (k === 'style') el.style.cssText = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'value') el.value = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) {
      if (kid == null || kid === false) continue;
      el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    }
    return el;
  }

  function toast(msg, ms = 2600) {
    const t = document.getElementById('toast');
    t.textContent = msg; t.hidden = false;
    clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), ms);
  }

  function emit(ev, data) {
    return new Promise(res => socket.emit(ev, data, r => res(r || {})));
  }

  function mount(screen, key) {
    if (key !== lastKey) { screen.classList.add('enter'); lastKey = key; }
    app.replaceChildren(screen);
  }

  // ---------- connection / resume ----------
  socket.on('connect', async () => {
    const hs = store.get('qb_host');
    if (hs && (mode === 'host' || !mode)) {
      const r = await emit('host:resume', hs);
      if (r.ok) { mode = 'host'; return; }
      store.del('qb_host');
    }
    const ps = store.get('qb_player');
    const urlCode = new URLSearchParams(location.search).get('code');
    if (ps && (mode === 'player' || !mode) && (!urlCode || urlCode === ps.code)) {
      const r = await emit('player:join', ps);
      if (r.ok) { mode = 'player'; return; }
      store.del('qb_player');
    }
    if (!mode) render();
  });
  socket.on('disconnect', () => { if (mode) toast('Connection lost — reconnecting…', 4000); });

  socket.on('state', s => {
    const prevPhase = state && state.phase + state.qIndex;
    state = s; mode = s.role;
    if (s.phase + s.qIndex !== prevPhase) pendingAnswer = null;
    if (s.remainingMs != null) { endAt = performance.now() + s.remainingMs; qTime = s.question.time; }
    render();
  });
  socket.on('kicked', () => { store.del('qb_player'); resetLocal('You were removed from the game.'); });
  socket.on('closed', () => { store.del('qb_player'); resetLocal('The host closed the game.'); });

  function resetLocal(msg) {
    state = null; mode = null; localScreen = 'home'; lastKey = '';
    history.replaceState(null, '', location.pathname);
    render(); if (msg) toast(msg, 4000);
  }

  // ---------- timer ----------
  function startTimerLoop() {
    cancelAnimationFrame(timerRAF);
    const tick = () => {
      const left = Math.max(0, endAt - performance.now());
      const secs = Math.ceil(left / 1000);
      document.querySelectorAll('[data-timer]').forEach(el => {
        el.textContent = secs;
        el.classList.toggle('low', secs <= 5);
      });
      document.querySelectorAll('[data-tbar]').forEach(el => {
        el.style.width = (qTime ? (left / (qTime * 1000)) * 100 : 0) + '%';
      });
      if (left > 0 && state && state.phase === 'question') timerRAF = requestAnimationFrame(tick);
    };
    tick();
  }

  // ---------- render root ----------
  function render() {
    cancelAnimationFrame(timerRAF);
    if (!state) {
      if (localScreen === 'join') return mount(joinScreen(), 'join');
      if (localScreen === 'host-setup') return mount(hostSetupScreen(), 'host-setup');
      return mount(homeScreen(), 'home');
    }
    const key = mode + state.phase + state.qIndex;
    const screen = mode === 'host' ? hostScreen(state) : playerScreen(state);
    mount(screen, key);
    if (state.phase === 'question') startTimerLoop();
  }

  // ---------- pre-game screens ----------
  function homeScreen() {
    const urlCode = new URLSearchParams(location.search).get('code');
    if (urlCode) { localScreen = 'join'; return joinScreen(); }
    return h('div', { class: 'screen' },
      h('h1', { class: 'logo' }, 'Quiz', h('span', {}, 'Blitz')),
      h('p', { class: 'sub' }, 'Live quizzes. Room code. Fastest right answer wins.'),
      h('div', { class: 'choices' },
        h('button', { class: 'choice-tile o1', onclick: () => { localScreen = 'join'; render(); } },
          '🎮 Join a game', h('small', {}, 'Enter a room code and nickname')),
        h('button', { class: 'choice-tile o0', onclick: () => { localScreen = 'host-setup'; render(); } },
          '🎤 Host a game', h('small', {}, 'Pick a quiz and run it on a big screen')),
      ),
    );
  }

  function joinScreen() {
    const urlCode = new URLSearchParams(location.search).get('code') || '';
    const code = h('input', { class: 'field', inputmode: 'numeric', maxlength: 6, placeholder: 'Room code', value: urlCode, autocomplete: 'off' });
    const name = h('input', { class: 'field', maxlength: 20, placeholder: 'Nickname', autocomplete: 'off' });
    const err = h('p', { class: 'err' });
    const btn = h('button', { class: 'btn', type: 'submit' }, 'Enter');
    const form = h('form', { class: 'card', onsubmit: async e => {
      e.preventDefault(); err.textContent = ''; btn.disabled = true;
      const r = await emit('player:join', { code: code.value.trim(), name: name.value });
      btn.disabled = false;
      if (r.error) { err.textContent = r.error; return; }
      store.del('qb_host');
      store.set('qb_player', { code: code.value.trim(), pid: r.pid });
    } }, code, name, btn, err);
    setTimeout(() => (urlCode ? name : code).focus(), 50);
    return h('div', { class: 'screen' },
      h('h1', { class: 'logo' }, 'Quiz', h('span', {}, 'Blitz')),
      form,
      h('button', { class: 'btn ghost small', onclick: () => { history.replaceState(null, '', location.pathname); localScreen = 'home'; render(); } }, '← Back'),
    );
  }

  function hostSetupScreen() {
    const sel = h('select', { class: 'field' }, h('option', { value: '' }, 'Loading quizzes…'));
    const ta = h('textarea', { class: 'field', spellcheck: 'false', placeholder: 'Paste quiz JSON here, pick one from the library, or upload a .json file' });
    const time = h('input', { class: 'field', type: 'number', min: 5, max: 600, placeholder: 'Keep quiz timing' });
    const file = h('input', { type: 'file', accept: '.json,application/json', style: 'display:none' });
    const err = h('p', { class: 'err' });
    const btn = h('button', { class: 'btn primary' }, 'Create game');

    fetch('/api/quizzes').then(r => r.json()).then(list => {
      sel.replaceChildren(h('option', { value: '' }, list.length ? '— Choose from library —' : 'No quizzes in /quizzes yet'),
        ...list.map(q => h('option', { value: q.id, disabled: q.invalid }, `${q.title} (${q.count} questions)`)));
    }).catch(() => sel.replaceChildren(h('option', { value: '' }, 'Could not load library')));

    sel.addEventListener('change', async () => {
      if (!sel.value) return;
      const r = await fetch('/api/quizzes/' + encodeURIComponent(sel.value));
      ta.value = JSON.stringify(await r.json(), null, 2);
    });
    file.addEventListener('change', async () => {
      const f = file.files[0]; if (!f) return;
      ta.value = await f.text(); sel.value = '';
    });

    btn.onclick = async () => {
      err.textContent = '';
      let quiz;
      try { quiz = JSON.parse(ta.value); } catch (e) { err.textContent = 'That isn\'t valid JSON: ' + e.message; return; }
      const t = parseInt(time.value, 10);
      if (t) {
        quiz = Array.isArray(quiz) ? { questions: quiz } : { ...quiz };
        quiz.timeLimit = t;
        quiz.questions = quiz.questions.map(q => { const c = { ...q }; delete c.time; delete c.timeLimit; return c; });
      }
      btn.disabled = true;
      const r = await emit('host:create', { quiz });
      btn.disabled = false;
      if (r.error) { err.textContent = r.error; return; }
      store.del('qb_player');
      store.set('qb_host', { code: r.code, hostToken: r.hostToken });
    };

    return h('div', { class: 'screen' },
      h('h1', { class: 'logo' }, 'Host a ', h('span', {}, 'game')),
      h('div', { class: 'card wide' },
        h('label', {}, 'Quiz library'), sel,
        h('label', {}, 'Quiz JSON'), ta,
        h('div', { class: 'row' },
          h('button', { class: 'btn ghost small', style: 'background:#eee;color:#333', onclick: () => file.click() }, '📂 Upload .json'),
          h('div', {}, h('label', {}, 'Seconds per question (optional override)'), time)),
        h('p', { class: 'hint' }, 'Format: ', h('code', {}, '{"title":"…","timeLimit":20,"questions":[{"question":"…","options":["A","B","C","D"],"answer":0,"time":15}]}'),
          ' — answer is the 0-based index (or the option text); per-question "time" is optional.'),
        btn, err, file),
      h('button', { class: 'btn ghost small', onclick: () => { localScreen = 'home'; render(); } }, '← Back'),
    );
  }

  // ---------- shared bits ----------
  function optionTile(text, i, extraClass = '', right = null) {
    return h('div', { class: `opt o${i} ${extraClass}` },
      shapeEl(i), h('span', { class: 'label' }, text), right);
  }

  function boardRows(rows, meId) {
    return h('div', { class: 'board' }, rows.map((r, i) => {
      let mv = '';
      let cls = '';
      if (r.prevRank != null && r.prevRank !== r.rank) {
        mv = r.prevRank > r.rank ? `▲${r.prevRank - r.rank}` : `▼${r.rank - r.prevRank}`;
        cls = r.prevRank > r.rank ? 'up' : 'down';
      }
      return h('div', { class: `brow ${r.rank === 1 ? 'first' : ''} ${r.pid === meId ? 'me' : ''}`, style: `animation-delay:${Math.min(i, 12) * 0.06}s` },
        h('span', { class: 'rk' }, '#' + r.rank),
        h('span', { class: 'nm' }, r.name),
        r.gain ? h('span', { class: 'gn' }, '+' + r.gain) : null,
        h('span', { class: `mv ${cls}` }, mv),
        h('span', {}, r.score.toLocaleString()));
    }));
  }

  function podium(rows) {
    const [a, b, c] = rows;
    const pod = (r, n, medal) => r ? h('div', { class: `pod p${n}` },
      h('div', { class: 'nm' }, r.name),
      h('div', { class: 'blk' }, h('span', { class: 'medal' }, medal), r.score.toLocaleString())) : h('div', { class: 'pod' });
    return h('div', { class: 'podium' }, pod(b, 2, '🥈'), pod(a, 1, '🥇'), pod(c, 3, '🥉'));
  }

  // ---------- HOST ----------
  function hostScreen(s) {
    const act = (ev, data) => async () => { const r = await emit(ev, data); if (r.error) toast(r.error); };
    const top = h('div', { class: 'bar' },
      h('span', {}, s.title),
      h('span', { class: 'pill' }, 'Code ' + s.code),
      s.phase !== 'lobby' && s.phase !== 'final' ? h('span', {}, `Question ${s.qIndex + 1} / ${s.total}`) : h('span', {}, `${s.players.length} players`));

    if (s.phase === 'lobby') {
      const joinUrl = location.origin + '/?code=' + s.code;
      return h('div', { class: 'screen top' }, top,
        h('div', { class: 'pin-box' },
          h('div', { class: 'lbl' }, 'Join at ' + location.host + ' with room code:'),
          h('div', { class: 'pin' }, s.code),
          h('div', { class: 'url' }, joinUrl)),
        h('div', { class: 'footer-actions' },
          h('button', { class: 'btn ghost small', onclick: () => navigator.clipboard?.writeText(joinUrl).then(() => toast('Join link copied')) }, '🔗 Copy join link'),
          h('button', { class: 'btn accent', disabled: s.players.length === 0, onclick: act('host:next') }, `Start (${s.total} questions) ▶`)),
        h('div', { class: 'count' }, s.players.length ? `${s.players.length} player${s.players.length > 1 ? 's' : ''} in the lobby` : 'Waiting for players…'),
        h('div', { class: 'players' }, s.players.map(p =>
          h('div', { class: `chip host ${p.connected ? '' : 'off'}`, title: 'Click to remove', onclick: () => { if (confirmKick(p.name)) act('host:kick', { pid: p.pid })(); } }, p.name))),
        h('button', { class: 'btn ghost small', onclick: closeGame }, 'Cancel game'));
    }

    if (s.phase === 'question') {
      const q = s.question;
      return h('div', { class: 'screen top' }, top,
        h('div', { class: 'qtext' }, q.text),
        h('div', { class: 'tbar' }, h('div', { 'data-tbar': '' })),
        h('div', { class: 'qmid' },
          h('div', { class: 'timer', 'data-timer': '' }, Math.ceil(s.remainingMs / 1000)),
          h('button', { class: 'btn ghost small', onclick: act('host:skip') }, 'End question ⏭'),
          h('div', { class: 'answered' }, h('b', {}, s.answeredCount), 'Answers')),
        h('div', { class: 'opts' }, q.options.map((o, i) => optionTile(o, i))));
    }

    if (s.phase === 'reveal') {
      const q = s.question;
      const max = Math.max(1, ...s.counts);
      const isLast = s.qIndex + 1 >= s.total;
      return h('div', { class: 'screen top' }, top,
        h('div', { class: 'qtext' }, q.text),
        h('div', { class: 'bars' }, s.counts.map((c, i) =>
          h('div', { class: 'col' },
            h('div', { class: `fill o${i}`, style: `height:${(c / max) * 85 + 5}%; opacity:${q.correct.includes(i) ? 1 : .35}` },
              q.correct.includes(i) ? '✔' : ''),
            h('div', { class: 'row', style: 'gap:6px;justify-content:center' }, shapeEl(i), String(c))))),
        h('div', { class: 'opts' }, q.options.map((o, i) => optionTile(o, i, q.correct.includes(i) ? 'right' : 'dim', q.correct.includes(i) ? h('span', { class: 'num' }, '✔') : null))),
        h('div', { class: 'footer-actions' },
          h('button', { class: 'btn accent', onclick: act('host:scoreboard') }, isLast ? 'Final results 🏆' : 'Scoreboard ▶')));
    }

    if (s.phase === 'scoreboard') {
      return h('div', { class: 'screen top' }, top,
        h('h1', { class: 'title' }, 'Scoreboard'),
        boardRows(s.scoreboard),
        h('div', { class: 'footer-actions' },
          h('button', { class: 'btn ghost small', onclick: () => { if (confirm('End the game now and show final results?')) act('host:end')(); } }, 'End game'),
          h('button', { class: 'btn accent', onclick: act('host:next') }, `Next question (${s.qIndex + 2}/${s.total}) ▶`)));
    }

    if (s.phase === 'final') {
      return h('div', { class: 'screen top' }, top,
        h('h1', { class: 'title' }, '🏆 Final results'),
        podium(s.scoreboard),
        boardRows(s.scoreboard),
        h('div', { class: 'footer-actions' },
          h('button', { class: 'btn accent', onclick: closeGame }, 'New game')));
    }
    return h('div', { class: 'screen' }, 'Unknown state');
  }

  function confirmKick(name) { return confirm(`Remove ${name} from the game?`); }

  async function closeGame() {
    if (state && state.phase !== 'final' && !confirm('Close this game for everyone?')) return;
    await emit('host:close');
    store.del('qb_host');
    resetLocal();
  }

  // ---------- PLAYER ----------
  function playerScreen(s) {
    const me = s.me;
    const meBar = h('div', { class: 'me-bar' }, h('span', {}, me.name), h('span', { class: 'sc' }, me.score.toLocaleString()));

    if (s.phase === 'lobby') {
      return h('div', { class: 'screen' },
        h('h1', { class: 'title' }, "You're in!"),
        h('p', { class: 'sub' }, 'See your nickname on the host screen?'),
        h('div', { class: 'chip', style: 'font-size:26px' }, me.name),
        h('div', { class: 'spinner' }),
        h('p', { class: 'sub' }, `${me.playerCount} player${me.playerCount > 1 ? 's' : ''} waiting · ${s.title}`),
        h('button', { class: 'btn ghost small', onclick: leave }, 'Leave'));
    }

    if (s.phase === 'question') {
      const q = s.question;
      if (s.answered || pendingAnswer !== null) {
        return h('div', { class: 'screen', style: 'padding:0' }, meBar,
          h('div', { class: 'screen' },
            h('div', { class: 'spinner' }),
            h('div', { class: 'waiting' }, 'Answer locked in!'),
            h('p', { class: 'sub' }, 'Waiting for the others…'),
            h('div', { class: 'timer', 'data-timer': '' }, Math.ceil(s.remainingMs / 1000))));
      }
      return h('div', { class: 'screen', style: 'padding:0' }, meBar,
        h('div', { class: 'screen' },
          h('div', { class: 'row', style: 'width:min(800px,100%);justify-content:space-between' },
            h('span', { style: 'flex:none;font-weight:800' }, `Q${s.qIndex + 1}/${s.total}`),
            h('div', { class: 'timer', 'data-timer': '', style: 'flex:none;width:64px;height:64px;font-size:26px;border-width:4px' }, Math.ceil(s.remainingMs / 1000))),
          h('p', { class: 'pq' }, q.text),
          h('div', { class: 'popts' }, q.options.map((o, i) =>
            h('button', { class: `opt o${i}`, onclick: () => answer(i) },
              shapeEl(i), h('span', {}, o))))));
    }

    if (s.phase === 'reveal') {
      const r = s.result;
      const kind = !r.answered ? 'none' : r.correct ? 'good' : 'bad';
      const correctText = s.question.correct.map(i => s.question.options[i]).join(' / ');
      return h('div', { class: 'screen', style: 'padding:0' }, meBar,
        h('div', { class: `result ${kind}` },
          h('div', { class: 'mark' }, kind === 'good' ? '✔' : kind === 'bad' ? '✖' : '⏰'),
          h('p', { class: 'big' }, kind === 'good' ? 'Correct!' : kind === 'bad' ? 'Incorrect' : "Time's up"),
          kind === 'good' ? h('div', { class: 'gain' }, '+' + r.gain) : null,
          kind !== 'good' ? h('p', { class: 'sub', style: 'color:#fff' }, 'Answer: ' + correctText) : null,
          h('p', { class: 'sub', style: 'color:#fff' }, `You're #${me.rank} of ${me.playerCount}`)));
    }

    if (s.phase === 'scoreboard') {
      const moved = me.prevRank && me.prevRank !== me.rank
        ? (me.prevRank > me.rank ? `▲ up ${me.prevRank - me.rank}` : `▼ down ${me.rank - me.prevRank}`) : '';
      return h('div', { class: 'screen', style: 'padding:0' }, meBar,
        h('div', { class: 'screen' },
          h('h1', { class: 'title' }, `You're #${me.rank}`),
          moved ? h('p', { class: 'sub' }, moved) : null,
          boardRows(s.scoreboard, me.pid),
          h('p', { class: 'sub' }, 'Waiting for the host to continue…')));
    }

    if (s.phase === 'final') {
      const medal = me.rank === 1 ? '🥇' : me.rank === 2 ? '🥈' : me.rank === 3 ? '🥉' : '🎉';
      return h('div', { class: 'screen top' }, meBar,
        h('h1', { class: 'title' }, `${medal} You finished #${me.rank} of ${me.playerCount}`),
        podium(s.scoreboard),
        boardRows(s.scoreboard, me.pid),
        h('button', { class: 'btn accent', onclick: leave }, 'Play again'));
    }
    return h('div', { class: 'screen' }, 'Unknown state');
  }

  async function answer(i) {
    if (pendingAnswer !== null) return;
    pendingAnswer = i;
    render();
    const r = await emit('player:answer', { choice: i });
    if (r.error) { pendingAnswer = null; toast(r.error); render(); }
  }

  function leave() {
    store.del('qb_player');
    socket.disconnect(); socket.connect();
    resetLocal();
  }

  render();
})();
