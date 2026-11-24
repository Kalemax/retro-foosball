(() => {
  'use strict';
  const F = window.FOOS;

  // Controls for 1v1 and vs-computer matches:
  //   'hands'  - two rods at once: A/D tilt, W/S slide, Q swap (left hand);
  //              J/L tilt, I/K slide, O swap (right hand)
  //   'single' - one rod at a time: arrows swing/slide, A/D or 1-4 pick the rod,
  //              double-tap Left/Right for a 360 spin
  // 2v2 always uses 'single', limited to your role's two rods.
  const ONE_V_ONE_CONTROLS = 'single'; // saahil branch: arrow keys, A/D or 1-4 pick the rod

  // ---- layout (internal pixel resolution, scaled up with nearest-neighbour) ----
  const CW = 640, CH = 416;
  const SC = 0.5;                       // world units -> pixels
  const FW = F.W * SC, FH = F.H * SC;   // 500 x 280 playfield
  const FX = 70, FY = 84;               // playfield top-left
  const CAB = 14;                       // cabinet wall thickness

  const TEAMS = [
    { name: 'BLUE', main: '#2e78e6', dark: '#173f86', light: '#8cc0ff', trim: '#f6c945', shorts: '#f2f2f2' },
    { name: 'RED', main: '#dc3a35', dark: '#7d1714', light: '#ff9a8f', trim: '#ffffff', shorts: '#f2f2f2' },
  ];
  const SKIN = ['#f1c27d', '#c68642', '#8d5524', '#e0ac69', '#ffdbac', '#a0673a'];
  const HAIR = ['#2b1a10', '#4a2b12', '#d9b24c', '#121212', '#7a3b16', '#2b1a10'];
  const INK = '#0b0d15';
  const FONT = '"Press Start 2P", monospace';

  const $ = (id) => document.getElementById(id);
  const canvas = $('game');
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = false;

  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

  // ---- state ----
  let screen = 'menu';
  let mySide = 0;
  let roomCode = '';
  let snap = null, snapTime = 0;
  let bg = null;
  const disp = { bx: F.W / 2, by: F.H / 2, off: new Array(8).fill(0), ang: new Array(8).fill(0) };
  // Your side's rods in [goalie, defense, midfield, attack] order. left/right are the two
  // held rods in the 'hands' scheme; active is the one rod in the 'single' scheme.
  // spin[k] is rod k's 360 while it plays: { dir, left (quarter turns to go), vis (angle shown) }.
  const own = { off: [0, 0, 0, 0], tgt: [0, 0, 0, 0], ang: [0, 0, 0, 0], spin: [null, null, null, null], left: 1, right: 2, active: 2 };
  const held = new Set();
  const spent = new Set();  // arrow keys whose press started a spin: no swing until released
  const tap = { code: '', t: 0, k: -1, ang: 0 }; // latest Left/Right tap, for double-tap spins
  const slideHeld = [0, 0]; // seconds each hand has been sliding (for ease-in)
  let mode = '1v1';           // '1v1' | '2v2' | 'bot'
  let myRods = [0, 1, 2, 3];  // rods you control (2v2: your role's two)
  let myRole = null;          // 2v2: 'offense' | 'defense'
  let scheme = ONE_V_ONE_CONTROLS;
  let lobbyMsg = null;        // latest 2v2 lobby state
  let winScore = F.WIN_SCORE; // points needed to win the current match
  let pickPts = F.WIN_SCORE;  // menu choice for rooms you create / bot games
  try {
    const saved = Number(localStorage.getItem('foos.pts'));
    if (saved >= F.WIN_MIN && saved <= F.WIN_MAX) pickPts = saved;
  } catch { /* storage unavailable */ }
  let lastSentOff = '', lastSendT = 0;
  // Swinging works two ways at once: hold Left/Right, or hold left click and drag sideways.
  let drag = null;      // active mouse swing { id, x }
  let paused = false;   // the match is frozen (anyone in it can pause and resume)
  let particles = [];
  let shake = 0;
  let flashMsg = null; // { text, t }
  let lastCount = -1, lastScorer = 0;
  let vsBot = null; // difficulty label when playing the computer
  let overInfo = null, overTimer = null, oppGone = '', rematchInfo = null;
  const demo = { x: 500, y: 280, vx: 300, vy: 190, t: 0 };

  // world -> screen (the guest sees the table rotated 180° so their goal is on the left)
  const sx = (wx) => FX + (mySide === 0 ? wx : F.W - wx) * SC;
  const sy = (wy) => FY + (mySide === 0 ? wy : F.H - wy) * SC;

  // =====================================================================
  // Audio (tiny chiptune bleeps)
  // =====================================================================
  let actx = null, muted = false;
  function audio() {
    if (!actx) { try { actx = new (window.AudioContext || window.webkitAudioContext)(); } catch { /* none */ } }
    if (actx && actx.state === 'suspended') actx.resume();
    return actx;
  }
  function tone(freq, dur, type = 'square', vol = 0.06, slideTo = null, delay = 0) {
    if (!actx || muted) return;
    const t = actx.currentTime + delay;
    const o = actx.createOscillator(), g = actx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(actx.destination);
    o.start(t);
    o.stop(t + dur + 0.02);
  }
  function noise(dur, vol = 0.05, delay = 0) {
    if (!actx || muted) return;
    const len = Math.floor(actx.sampleRate * dur);
    const buf = actx.createBuffer(1, len, actx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = actx.createBufferSource(), g = actx.createGain();
    src.buffer = buf;
    g.gain.value = vol;
    src.connect(g).connect(actx.destination);
    src.start(actx.currentTime + delay);
  }
  const SFX = {
    kick: () => { tone(240, 0.09, 'square', 0.1, 70); noise(0.05, 0.08); },
    wall: () => tone(880, 0.03, 'square', 0.025),
    block: () => tone(170, 0.06, 'triangle', 0.12, 110),
    tilt: () => noise(0.035, 0.02),
    swap: () => tone(660, 0.04, 'square', 0.03),
    spin: () => { tone(260, 0.2, 'sawtooth', 0.035, 1100); noise(0.16, 0.03); },
    power: () => { tone(330, 0.14, 'square', 0.12, 60); tone(990, 0.1, 'square', 0.04, 220); noise(0.09, 0.11); },
    beep: () => tone(520, 0.12, 'square', 0.05),
    go: () => tone(1040, 0.22, 'square', 0.05),
    goal: () => { [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.16, 'square', 0.06, null, i * 0.09)); noise(0.7, 0.05, 0.1); },
    win: () => [523, 659, 784, 1047, 784, 1047].forEach((f, i) => tone(f, 0.2, 'square', 0.06, null, i * 0.13)),
    lose: () => [392, 349, 311, 262].forEach((f, i) => tone(f, 0.26, 'triangle', 0.08, null, i * 0.18)),
  };

  // =====================================================================
  // Networking
  // =====================================================================
  const net = window.FoosNet.create(onMsg);
  const send = (o) => net.send(o);
  if (net.debug) { // localhost-only test hooks
    window.__foosDebug = net.debug;
    window.__foosState = () => ({ screen, mode, myRods, myRole, scheme, mySide, own, snap });
  }

  function onMsg(m) {
    switch (m.t) {
      case 'created':
        setMenuStatus('');
        roomCode = m.code;
        mySide = 0;
        buildBg();
        $('lobbyCode').textContent = m.code;
        $('lobbyPts').textContent = `FIRST TO ${m.win} POINTS`;
        show('lobby');
        break;
      case 'lobby':
        setMenuStatus('');
        roomCode = m.code;
        lobbyMsg = m;
        if (screen !== 'lobby2') { mySide = 0; buildBg(); show('lobby2'); }
        renderLobby();
        break;
      case 'start':
        startMatch(m);
        break;
      case 'toast':
        toast(m.msg);
        break;
      case 's':
        snap = m;
        snapTime = performance.now();
        if (m.ev && m.ev.length) handleEvents(m.ev);
        break;
      case 'paused':
        onPaused(m);
        break;
      case 'over':
        overInfo = { w: m.w, sc: m.sc };
        if (m.w === mySide) SFX.win(); else SFX.lose();
        clearTimeout(overTimer);
        overTimer = setTimeout(showOver, 1700);
        break;
      case 'rematch':
        rematchInfo = m;
        updateOverStatus();
        break;
      case 'oppLeft': {
        const who = m.host && mode !== '1v1' ? 'THE HOST' : 'YOUR OPPONENT';
        if (m.host && screen === 'lobby2') showNotice('THE HOST<br>CLOSED THE ROOM');
        else if (overInfo) { oppGone = `${who} LEFT THE ROOM`; updateOverStatus(); }
        else if (screen === 'game' || screen === 'pause' || screen === 'lobby') { paused = false; showNotice(`${who}<br>LEFT THE GAME`); }
        break;
      }
      case 'error':
        if (screen !== 'menu') show('menu');
        setMenuStatus(m.msg, true);
        break;
    }
  }

  function startMatch(m) {
    setMenuStatus('');
    vsBot = m.bot || null;
    mode = m.mode || '1v1';
    myRods = m.rods || [0, 1, 2, 3];
    myRole = m.role || null;
    winScore = m.win || F.WIN_SCORE;
    scheme = mode === '2v2' ? 'single' : ONE_V_ONE_CONTROLS;
    setFooter(scheme);
    flashMsg = null;
    mySide = m.side;
    roomCode = m.code;
    snap = null;
    overInfo = null;
    oppGone = '';
    rematchInfo = null;
    clearTimeout(overTimer);
    own.off = [0, 0, 0, 0];
    own.tgt = [0, 0, 0, 0];
    own.ang = [0, 0, 0, 0];
    own.spin = [null, null, null, null];
    tap.code = '';
    spent.clear();
    own.left = 1;
    own.right = 2;
    own.active = myRods.includes(2) ? 2 : myRods[myRods.length - 1];
    paused = false;
    drag = null;
    lastSentOff = '';
    disp.off.fill(0);
    disp.ang.fill(0);
    disp.bx = F.W / 2; disp.by = F.H / 2;
    particles = [];
    held.clear();
    buildBg();
    show('game');
  }

  function handleEvents(evs) {
    for (const e of evs) {
      switch (e.k) {
        case 'kick':
          if (e.s) { // a 360 spin connected: louder, bigger, and a little jolt
            SFX.power();
            burst(sx(e.x), sy(e.y), ['#ffffff', '#ffe14d', '#ff9a3c', '#fff6b0'], 26, 170);
            shake = Math.max(shake, 0.45);
          } else {
            SFX.kick();
            burst(sx(e.x), sy(e.y), ['#ffffff', '#ffe14d', '#fff6b0'], 12, 90);
          }
          break;
        case 'wall': SFX.wall(); break;
        case 'block': SFX.block(); break;
        case 'goal': {
          lastScorer = e.s;
          SFX.goal();
          shake = 1;
          const gx = sx(e.s === 0 ? F.W : 0); // the goal that was scored in
          const T = TEAMS[e.s];
          for (let i = 0; i < 5; i++) burst(gx, FY + FH / 2 + (i - 2) * 14, [T.main, T.light, T.trim, '#ffffff'], 14, 160);
          break;
        }
        case 'dead': flashMsg = { text: 'DEAD BALL', t: 1.4 }; break;
        case 'serve': SFX.go(); break;
      }
    }
  }

  // =====================================================================
  // Screens
  // =====================================================================
  function show(name) {
    screen = name;
    for (const id of ['menu', 'lobby', 'lobby2', 'over', 'notice', 'pause']) $(id).classList.toggle('hidden', id !== name);
    $('banner').classList.toggle('hidden', !(name === 'menu' || name === 'lobby' || name === 'lobby2' || name === 'notice'));
    $('btnPause').classList.toggle('hidden', name !== 'game');
    if (name === 'menu') { mySide = 0; snap = null; lobbyMsg = null; setFooter(ONE_V_ONE_CONTROLS); buildBg(); }
  }

  function showNotice(html) {
    overInfo = null;
    clearTimeout(overTimer);
    $('noticeText').innerHTML = html;
    show('notice');
  }

  function showOver() {
    if (!overInfo) return;
    const win = overInfo.w === mySide;
    const t = $('overTitle');
    t.textContent = win ? 'YOU WIN!' : 'YOU LOSE';
    t.className = 'title ' + (win ? 'win' : 'lose');
    $('overScore').textContent = `${overInfo.sc[mySide]} - ${overInfo.sc[1 - mySide]}`;
    show('over');
    updateOverStatus();
  }

  function updateOverStatus() {
    const st = $('overStatus');
    const btn = $('btnRematch');
    if (oppGone) {
      st.textContent = oppGone;
      st.style.color = '#ff6b5e';
      btn.disabled = true;
      return;
    }
    st.style.color = '';
    const r = rematchInfo;
    btn.disabled = !!(r && r.mine);
    const team = mode === '2v2';
    if (!r) st.textContent = '';
    else if (r.mine) st.textContent = team ? `WAITING FOR OTHERS (${r.others}/${r.need} READY)` : 'WAITING FOR OPPONENT...';
    else if (r.others > 0) st.textContent = team ? `${r.others}/${r.need} OTHERS WANT A REMATCH!` : 'OPPONENT WANTS A REMATCH!';
    else st.textContent = '';
  }

  // 2v2 lobby: four spots (team x role). Click an open spot to move there.
  function renderLobby() {
    const m = lobbyMsg;
    if (!m) return;
    $('lobby2Code').textContent = m.code;
    document.querySelectorAll('#lobby2 .slot:not(.neutral)').forEach((btn) => {
      const i = Number(btn.dataset.i);
      const who = m.slots[i];
      btn.classList.toggle('mine', who === m.you);
      btn.classList.toggle('taken', who !== null && who !== m.you);
      btn.classList.toggle('open', who === null);
      btn.querySelector('.who').textContent = who === null ? 'BOT' : who === m.you ? 'YOU' : `P${who + 1}`;
    });
    // neutral spot: always clickable unless you're already there
    const bench = m.bench || [];
    const nb = $('neutralSpot');
    nb.classList.toggle('mine', bench.includes(m.you));
    nb.classList.toggle('open', !bench.includes(m.you));
    nb.querySelector('.who').textContent = bench.length ? bench.map((id) => (id === m.you ? 'YOU' : `P${id + 1}`)).join(', ') : 'EMPTY';
    const start = $('btnStart2');
    start.classList.toggle('hidden', !m.host);
    start.disabled = m.count < 2 || bench.length > 0;
    $('lobby2Count').textContent = `${m.count}/4 PLAYERS - FIRST TO ${m.win} - OPEN SPOTS ARE BOTS`;
    $('lobby2Status').textContent = !m.host ? 'WAITING FOR THE HOST TO START...'
      : m.count < 2 ? 'NEED AT LEAST 2 PLAYERS TO START'
        : bench.length ? 'EVERYONE NEEDS A TEAM SPOT TO START' : 'READY WHEN YOU ARE!';
  }

  const FOOTERS = {
    hands: 'LEFT: <b>A</b>/<b>D</b> TILT · <b>W</b>/<b>S</b> SLIDE · <b>Q</b> SWAP &nbsp;|&nbsp; RIGHT: <b>J</b>/<b>L</b> TILT · <b>I</b>/<b>K</b> SLIDE · <b>O</b> SWAP &nbsp;|&nbsp; <b>M</b> MUTE',
    single: '{SWING} · <b>UP</b>/<b>DOWN</b> SLIDE · <b>A</b>/<b>D</b> OR <b>1</b>-<b>4</b> PICK ROD &nbsp;|&nbsp; <b>P</b>/<b>ESC</b> PAUSE · <b>M</b> MUTE',
  };
  const SWING_HINT = 'HOLD <b>LEFT</b>/<b>RIGHT</b> OR CLICK + DRAG TO SWING · DOUBLE-TAP <b>LEFT</b>/<b>RIGHT</b> FOR A 360 SPIN';
  function setFooter(s) {
    const el = $('footer');
    if (el.dataset.scheme === s) return;
    el.dataset.scheme = s;
    el.innerHTML = FOOTERS[s].replace('{SWING}', SWING_HINT);
    fit();
  }

  function toast(text) {
    const el = $('toast');
    el.textContent = text;
    el.classList.remove('hidden');
    clearTimeout(toast.t);
    toast.t = setTimeout(() => el.classList.add('hidden'), 1400);
  }

  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); toast('COPIED!'); return; } catch { /* fall back */ }
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { /* ignore */ }
    ta.remove();
    toast(ok ? 'COPIED!' : text);
  }

  function inviteLink() { return `${location.origin}${location.pathname}?room=${roomCode}`; }

  function setMenuStatus(text, isError) {
    const el = $('menuErr');
    el.textContent = text;
    el.style.color = isError ? '' : '#ffe14d';
  }

  function goMenu() {
    net.leave();
    overInfo = null;
    clearTimeout(overTimer);
    show('menu');
  }

  $('btnCreate').onclick = () => { audio(); setMenuStatus('CREATING ROOM...'); net.create('1v1', pickPts); };
  $('btnCreate2').onclick = () => { audio(); setMenuStatus('CREATING 2V2 ROOM...'); net.create('2v2', pickPts); };
  function setPickPts(v) {
    pickPts = clamp(v, F.WIN_MIN, F.WIN_MAX);
    $('ptsVal').textContent = pickPts;
    $('ptsDown').disabled = pickPts <= F.WIN_MIN;
    $('ptsUp').disabled = pickPts >= F.WIN_MAX;
    try { localStorage.setItem('foos.pts', String(pickPts)); } catch { /* storage unavailable */ }
  }
  $('ptsDown').onclick = () => { setPickPts(pickPts - 1); SFX.swap(); };
  $('ptsUp').onclick = () => { setPickPts(pickPts + 1); SFX.swap(); };

  // Pausing freezes the match for everyone in it; whoever is in the match can resume.
  // The host does the freezing and answers with 'paused', which is what flips the screen.
  function canPause() { return !!snap && snap.ph !== 'over' && !overInfo && (screen === 'game' || screen === 'pause'); }
  function setPaused(on) { if (canPause()) send({ t: 'pause', on }); }
  function onPaused(m) {
    if (screen !== 'game' && screen !== 'pause') return;
    paused = !!m.on;
    dropInput();
    if (!paused) { show('game'); return; }
    $('pauseBy').textContent = m.mine ? 'YOU PAUSED THE MATCH'
      : mode === '2v2' ? `P${m.by + 1} PAUSED THE MATCH` : 'YOUR OPPONENT PAUSED THE MATCH';
    show('pause');
  }
  function dropInput() {
    held.clear();
    spent.clear();
    tap.code = '';
    drag = null;
    stageEl.classList.remove('swinging');
  }
  $('btnPause').onclick = (e) => { e.currentTarget.blur(); audio(); setPaused(true); };
  $('btnResume').onclick = () => setPaused(false);
  $('btnPauseMenu').onclick = () => { paused = false; goMenu(); };
  setPickPts(pickPts);
  document.querySelectorAll('#lobby2 .slot').forEach((btn) => {
    btn.onclick = () => { if (btn.classList.contains('open')) { send({ t: 'slot', i: Number(btn.dataset.i) }); SFX.swap(); } };
  });
  $('btnStart2').onclick = () => send({ t: 'begin' });
  $('btnLeave2').onclick = goMenu;
  $('btnCopyCode2').onclick = () => copyText(roomCode);
  $('btnCopyLink2').onclick = () => copyText(inviteLink());
  function doJoin() {
    audio();
    const code = $('codeIn').value.trim().toUpperCase();
    if (code.length !== 5) { setMenuStatus('ENTER A 5-LETTER CODE', true); return; }
    setMenuStatus('CONNECTING...');
    net.join(code);
  }
  $('btnJoin').onclick = doJoin;
  document.querySelectorAll('.btn.bot').forEach((btn) => {
    btn.onclick = () => { audio(); setMenuStatus(''); net.bot(btn.dataset.level, pickPts); };
  });
  $('codeIn').addEventListener('keydown', (e) => { if (e.key === 'Enter') doJoin(); });
  $('codeIn').addEventListener('input', (e) => { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); });
  $('btnCopyCode').onclick = () => copyText(roomCode);
  $('btnCopyLink').onclick = () => copyText(inviteLink());
  $('btnCancel').onclick = goMenu;
  $('btnRematch').onclick = () => {
    send({ t: 'rematch' });
    rematchInfo = Object.assign({ others: 0, need: 1 }, rematchInfo, { mine: true });
    updateOverStatus();
  };
  $('btnMenu').onclick = goMenu;
  $('btnNoticeMenu').onclick = goMenu;

  // =====================================================================
  // Input
  // =====================================================================
  const GAME_KEYS = {
    hands: new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyI', 'KeyJ', 'KeyK', 'KeyL', 'KeyO']),
    single: new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'KeyA', 'KeyD',
      'Digit1', 'Digit2', 'Digit3', 'Digit4', 'Numpad1', 'Numpad2', 'Numpad3', 'Numpad4']),
  };
  // 1-4 jump straight to a rod, counting out from your goal: goalie, defense, midfield, attack.
  const ROD_KEYS = { Digit1: 0, Digit2: 1, Digit3: 2, Digit4: 3, Numpad1: 0, Numpad2: 1, Numpad3: 2, Numpad4: 3 };
  const ROD_NAMES = ['GOALIE', 'DEFENSE', 'MIDFIELD', 'ATTACK'];

  addEventListener('keydown', (e) => {
    if (e.target && e.target.tagName === 'INPUT') return;
    audio();
    if (e.code === 'KeyM' && !e.repeat) { muted = !muted; toast(muted ? 'SOUND OFF' : 'SOUND ON'); return; }
    if ((e.code === 'Escape' || e.code === 'KeyP') && (screen === 'game' || screen === 'pause')) {
      if (!e.repeat) setPaused(screen === 'game');
      e.preventDefault();
      return;
    }
    if (screen !== 'game' || !GAME_KEYS[scheme].has(e.code)) return;
    e.preventDefault();
    held.add(e.code);
    if (e.repeat || !snap || snap.ph === 'over') return;
    if (scheme === 'single') {
      switch (e.code) {
        case 'KeyA': moveSelection(-1); break;
        case 'KeyD': moveSelection(1); break;
        case 'ArrowLeft': tapSwing(e.code, -1); break;
        case 'ArrowRight': tapSwing(e.code, 1); break;
        default: if (e.code in ROD_KEYS) selectRod(ROD_KEYS[e.code]);
      }
      return;
    }
    switch (e.code) {
      case 'KeyA': rotate(own.left, -1); break;
      case 'KeyD': rotate(own.left, 1); break;
      case 'KeyQ': own.left = own.left === 0 ? 1 : 0; SFX.swap(); break;
      case 'KeyJ': rotate(own.right, -1); break;
      case 'KeyL': rotate(own.right, 1); break;
      case 'KeyO': own.right = own.right === 2 ? 3 : 2; SFX.swap(); break;
    }
  });
  addEventListener('keyup', (e) => { held.delete(e.code); spent.delete(e.code); });
  addEventListener('blur', () => { held.clear(); spent.clear(); });

  // Mouse swing: hold left click and drag; the sideways part of the drag turns the selected rod.
  const stageEl = $('stage');
  stageEl.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || screen !== 'game' || scheme !== 'single' || !snap || snap.ph === 'over') return;
    if (e.target.closest && e.target.closest('button')) return; // the pause button, not a swing
    audio();
    drag = { id: e.pointerId, x: e.clientX };
    try { stageEl.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    stageEl.classList.add('swinging');
    e.preventDefault();
  });
  stageEl.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x;
    drag.x = e.clientX;
    if (!dx || screen !== 'game') return;
    const k = own.active;
    if (own.spin[k]) return;
    own.ang[k] = clamp(own.ang[k] + dx / F.MOUSE_PX_PER_QUARTER, -1, 1);
  });
  const endDrag = (e) => { if (drag && e.pointerId === drag.id) { drag = null; stageEl.classList.remove('swinging'); } };
  stageEl.addEventListener('pointerup', endDrag);
  stageEl.addEventListener('pointercancel', endDrag);

  // 'single' scheme: A/D step the selected rod left/right among the rods you control,
  // and 1-4 pick one directly.
  function moveSelection(d) {
    const i = myRods.indexOf(own.active);
    selectRod(myRods[clamp(i + d, 0, myRods.length - 1)]);
  }

  function selectRod(k) {
    if (k === own.active) return;
    if (!myRods.includes(k)) { toast(`YOUR TEAMMATE HAS THE ${ROD_NAMES[k]}`); return; }
    own.active = k;
    slideHeld[0] = 0;
    SFX.swap();
  }

  // Each press of Left/Right starts a normal swing (see update). A second press of the same
  // arrow within DOUBLE_TAP_MS turns it into a 360 spin that way instead.
  function tapSwing(code, dir) {
    const k = own.active;
    const now = performance.now();
    if (own.spin[k]) { tap.code = ''; spent.add(code); return; }
    if (tap.code === code && tap.k === k && now - tap.t <= F.DOUBLE_TAP_MS) {
      tap.code = '';
      spent.add(code);
      startSpin(k, dir, tap.ang);
      return;
    }
    Object.assign(tap, { code, t: now, k, ang: own.ang[k] });
  }

  // Whip rod k all the way round and land on `end`, the angle it had before the first tap,
  // so the two taps together make exactly one full turn. The host runs the same spin
  // (Game.spin) and that one is what hits the ball; this copy is what you see.
  function startSpin(k, dir, end) {
    let turn = ((((end - own.ang[k]) * dir) % 4) + 4) % 4;
    if (turn < 2) turn += 4;
    own.spin[k] = { dir, left: turn, vis: own.ang[k] };
    own.ang[k] = end;
    send({ t: 'spin', i: k, d: dir, to: end });
    SFX.spin();
  }

  // Left on your screen always means "toward your own goal" (-1), right means "toward theirs" (+1).
  // Each tap turns the rod one notch (90 degrees): back <-> upright <-> forward. Tapping the
  // way it's already tilted does nothing. Snapping back to upright from a tilt shoots.
  function rotate(k, d) {
    const prev = own.tgt[k];
    const nt = clamp(prev + d, -1, 1);
    if (nt === prev) return;
    own.tgt[k] = nt;
    send({ t: 'rot', i: k, tgt: nt });
    SFX.tilt();
  }

  // =====================================================================
  // Update
  // =====================================================================
  function isLive() { return !!snap && (screen === 'game' || screen === 'over' || screen === 'pause'); }

  function update(dt, now) {
    if (isLive()) {
      if (screen === 'game' && snap.ph !== 'over') {
        const wsign = mySide === 0 ? 1 : -1; // screen-down in world y
        const slide = (hand, k, up, down) => {
          const d = (held.has(down) ? 1 : 0) - (held.has(up) ? 1 : 0);
          if (!d) { slideHeld[hand] = 0; return; }
          slideHeld[hand] += dt;
          const speed = F.SLIDE_MIN + (F.SLIDE_MAX - F.SLIDE_MIN) * Math.min(1, slideHeld[hand] / F.SLIDE_RAMP);
          const t = F.RODS[F.OWN[mySide][k]].travel;
          own.off[k] = clamp(own.off[k] + d * wsign * speed * dt, -t, t);
        };
        if (scheme === 'single') {
          slide(0, own.active, 'ArrowUp', 'ArrowDown');
          const swing = (code) => (held.has(code) && !spent.has(code) ? 1 : 0);
          const d = swing('ArrowRight') - swing('ArrowLeft');
          const k = own.active;
          if (d && !own.spin[k]) own.ang[k] = clamp(own.ang[k] + d * F.SWING_KEY_SPEED * dt, -1, 1);
        } else {
          slide(0, own.left, 'KeyW', 'KeyS');
          slide(1, own.right, 'KeyI', 'KeyK');
        }
        const key = own.off.map((v) => v.toFixed(1)).join(',') + '|' + own.ang.map((v) => v.toFixed(3)).join(',');
        if (key !== lastSentOff && now - lastSendT > 12) {
          lastSentOff = key;
          lastSendT = now;
          send({ t: 'off', v: own.off.map((v) => Math.round(v * 10) / 10), a: own.ang.map((v) => Math.round(v * 1000) / 1000) });
        }
      }
      if (!paused) {
        for (let k = 0; k < 4; k++) { // play out your own spins
          const sp = own.spin[k];
          if (!sp) continue;
          const st = Math.min(sp.left, F.SPIN_SPEED * dt);
          sp.vis += sp.dir * st;
          sp.left -= st;
          if (sp.left <= 1e-6) own.spin[k] = null;
        }
      }
      if (scheme === 'hands') { // two-hand scheme still turns in notches toward a target
        const st = F.ROT_SPEED * dt;
        for (let k = 0; k < 4; k++) {
          const d = own.tgt[k] - own.ang[k];
          own.ang[k] = Math.abs(d) <= st ? own.tgt[k] : own.ang[k] + Math.sign(d) * st;
        }
      }
      const a = Math.min(1, dt * 25);
      for (let ri = 0; ri < 8; ri++) {
        disp.off[ri] += (snap.o[ri] - disp.off[ri]) * a;
        // a spin lands on an equivalent angle a full turn away: always ease the short way round
        let da = snap.a[ri] - disp.ang[ri];
        da -= 4 * Math.round(da / 4);
        disp.ang[ri] = snap.a[ri] - da * (1 - Math.min(1, dt * 40));
      }
      // ball: extrapolate a hair past the last snapshot, then smooth
      const age = paused ? 0 : Math.min(0.05, (now - snapTime) / 1000);
      let tx = snap.b[0], ty = snap.b[1];
      if (snap.ph === 'play') { tx += snap.b[2] * age; ty += snap.b[3] * age; }
      if (Math.hypot(tx - disp.bx, ty - disp.by) > 120) { disp.bx = tx; disp.by = ty; }
      else { disp.bx += (tx - disp.bx) * 0.65; disp.by += (ty - disp.by) * 0.65; }

      if (snap.ph === 'countdown' || snap.ph === 'ready') {
        const c = Math.ceil(snap.tm);
        if (c !== lastCount) { lastCount = c; if (snap.ph === 'countdown') SFX.beep(); }
      } else lastCount = -1;
    } else {
      updateDemo(dt);
    }

    for (const p of particles) {
      p.x += p.vx * dt; p.y += p.vy * dt;
      p.vx *= 0.94; p.vy = p.vy * 0.94 + 60 * dt;
      p.life -= dt;
    }
    particles = particles.filter((p) => p.life > 0);
    shake = Math.max(0, shake - dt * 2.2);
    if (flashMsg) { flashMsg.t -= dt; if (flashMsg.t <= 0) flashMsg = null; }
  }

  // Attract mode behind the menu: ball bouncing around, rods drifting.
  function updateDemo(dt) {
    demo.t += dt;
    demo.x += demo.vx * dt; demo.y += demo.vy * dt;
    const r = F.BALL_R;
    if (demo.x < r || demo.x > F.W - r) { demo.vx *= -1; demo.x = clamp(demo.x, r, F.W - r); }
    if (demo.y < r || demo.y > F.H - r) { demo.vy *= -1; demo.y = clamp(demo.y, r, F.H - r); }
    disp.bx = demo.x; disp.by = demo.y;
    for (let ri = 0; ri < 8; ri++) {
      disp.off[ri] = Math.sin(demo.t * 0.8 + ri * 1.7) * F.RODS[ri].travel * 0.7;
      disp.ang[ri] = 0;
    }
  }

  function burst(x, y, colors, n, spd) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, s = spd * (0.3 + Math.random());
      particles.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: 0.4 + Math.random() * 0.5, c: colors[(Math.random() * colors.length) | 0] });
    }
  }

  // =====================================================================
  // Static background (cabinet, turf, chalk) — rebuilt when the view flips
  // =====================================================================
  function rng(seed) { return () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296); }
  function rect(g, x, y, w, h, c) { g.fillStyle = c; g.fillRect(x, y, w, h); }
  function speckle(g, x, y, w, h, rand, cols, density) {
    const n = Math.floor(w * h * density);
    for (let i = 0; i < n; i++) {
      g.fillStyle = cols[(rand() * cols.length) | 0];
      g.fillRect(x + ((rand() * w) | 0), y + ((rand() * h) | 0), 1, 1);
    }
  }
  function dashedRect(g, x0, y0, x1, y1, c, dash, gap, th) {
    g.fillStyle = c;
    for (let x = x0; x < x1; x += dash + gap) {
      const w = Math.min(dash, x1 - x);
      g.fillRect(x, y0, w, th); g.fillRect(x, y1 - th, w, th);
    }
    for (let y = y0; y < y1; y += dash + gap) {
      const h = Math.min(dash, y1 - y);
      g.fillRect(x0, y, th, h); g.fillRect(x1 - th, y, th, h);
    }
  }
  function pixCircle(g, cx, cy, r, c, th) {
    g.fillStyle = c;
    const seen = new Set();
    for (let a = 0; a < 720; a++) {
      const x = Math.round(cx + Math.cos((a * Math.PI) / 360) * r);
      const y = Math.round(cy + Math.sin((a * Math.PI) / 360) * r);
      const k = x * 10000 + y;
      if (seen.has(k)) continue;
      seen.add(k);
      g.fillRect(x, y, th, th);
    }
  }
  function pylon(g, x, y) {
    rect(g, x - 1, y - 1, 8, 7, INK);
    rect(g, x, y, 6, 5, '#f07a1a');
    rect(g, x, y, 6, 1, '#ffb057');
    rect(g, x + 4, y + 1, 2, 4, '#b4500c');
  }

  function buildBg() {
    const c = document.createElement('canvas');
    c.width = CW; c.height = CH;
    const g = c.getContext('2d');
    const rand = rng(1337);
    const left = TEAMS[mySide], right = TEAMS[1 - mySide];

    // sideline turf
    rect(g, 0, 0, CW, CH, '#2c6826');
    for (let y = 44; y < CH; y += 2) rect(g, 0, y, CW, 1, 'rgba(0,0,0,0.035)');
    speckle(g, 0, 42, CW, CH - 42, rand, ['#285f22', '#33752d', '#25581f'], 0.1);

    // HUD band
    rect(g, 0, 0, CW, 40, '#1a1f30');
    rect(g, 0, 0, CW, 1, '#2b3350');
    rect(g, 0, 40, CW, 2, '#0c0f18');

    const cx0 = FX - CAB, cy0 = FY - CAB, cx1 = FX + FW + CAB, cy1 = FY + FH + CAB;

    // sideline paint
    dashedRect(g, cx0 - 7, cy0 - 7, cx1 + 7, cy1 + 7, 'rgba(236,240,228,0.85)', 6, 4, 1);
    dashedRect(g, cx0 - 13, cy0 - 13, cx1 + 13, cy1 + 13, '#e3c82e', 8, 6, 2);
    pylon(g, cx0 - 20, cy0 - 18); pylon(g, cx1 + 14, cy0 - 18);
    pylon(g, cx0 - 20, cy1 + 13); pylon(g, cx1 + 14, cy1 + 13);
    pylon(g, CW / 2 - 3, cy0 - 18); pylon(g, CW / 2 - 3, cy1 + 13);

    // cabinet
    rect(g, cx0 - 2, cy0 - 2, cx1 - cx0 + 4, cy1 - cy0 + 4, INK);
    rect(g, cx0 + 2, cy0 + 3, cx1 - cx0, cy1 - cy0, 'rgba(0,0,0,0.35)'); // drop shadow
    rect(g, cx0, cy0, cx1 - cx0, cy1 - cy0, '#262c44');
    rect(g, cx0, cy0, cx1 - cx0, 2, '#3e4770');
    rect(g, cx0, cy0, 2, cy1 - cy0, '#353d60');
    rect(g, cx0, cy1 - 2, cx1 - cx0, 2, '#171b2b');
    rect(g, cx1 - 2, cy0, 2, cy1 - cy0, '#1c2033');
    // team stripes on the ends
    rect(g, cx0 + 4, cy0 + 4, 3, cy1 - cy0 - 8, left.main);
    rect(g, cx1 - 7, cy0 + 4, 3, cy1 - cy0 - 8, right.main);
    // bolts
    for (const [bx, by] of [[cx0 + 4, cy0 + 4], [cx1 - 6, cy0 + 4], [cx0 + 4, cy1 - 6], [cx1 - 6, cy1 - 6]]) {
      rect(g, bx, by, 2, 2, '#a3abc6'); rect(g, bx + 1, by + 1, 1, 1, '#5d6688');
    }

    // playfield stripes
    for (let i = 0; i < 10; i++) rect(g, FX + i * 50, FY, 50, FH, i % 2 ? '#3d8a2a' : '#459832');
    speckle(g, FX, FY, FW, FH, rand, ['rgba(255,255,255,0.07)', 'rgba(0,0,0,0.09)', 'rgba(0,0,0,0.05)'], 0.16);
    for (let y = FY; y < FY + FH; y += 2) rect(g, FX, y, FW, 1, 'rgba(0,0,0,0.03)');

    // chalk
    const L = 'rgba(236,242,226,0.88)';
    const cy = FY + FH / 2;
    rect(g, FX + 3, FY + 3, FW - 6, 2, L);
    rect(g, FX + 3, FY + FH - 5, FW - 6, 2, L);
    rect(g, FX + 3, FY + 3, 2, FH - 6, L);
    rect(g, FX + FW - 5, FY + 3, 2, FH - 6, L);
    rect(g, FX + FW / 2 - 1, FY + 3, 2, FH - 6, L);
    pixCircle(g, FX + FW / 2 - 1, cy - 1, 38, L, 2);
    rect(g, FX + FW / 2 - 2, cy - 2, 4, 4, L);
    for (const side of [0, 1]) {
      const edge = side === 0 ? FX + 3 : FX + FW - 5;
      const dir = side === 0 ? 1 : -1;
      // penalty box
      const pw = 66, ph = 150;
      const px = side === 0 ? edge : edge - pw + 2;
      rect(g, px, cy - ph / 2, pw, 2, L);
      rect(g, px, cy + ph / 2 - 2, pw, 2, L);
      rect(g, edge + dir * (pw - 2), cy - ph / 2, 2, ph, L);
      // goal box
      const gw = 26, gh = 104;
      const gx = side === 0 ? edge : edge - gw + 2;
      rect(g, gx, cy - gh / 2, gw, 2, L);
      rect(g, gx, cy + gh / 2 - 2, gw, 2, L);
      rect(g, edge + dir * (gw - 2), cy - gh / 2, 2, gh, L);
      // spot
      rect(g, edge + dir * 46 - 1, cy - 1, 3, 3, L);
    }
    // yard-style hash ticks
    for (let x = FX + 10; x < FX + FW - 8; x += 10) {
      if (Math.abs(x - (FX + FW / 2)) < 4) continue;
      const tall = (x - FX) % 50 === 0 ? 5 : 3;
      rect(g, x, FY + 7, 1, tall, 'rgba(236,242,226,0.6)');
      rect(g, x, FY + FH - 7 - tall, 1, tall, 'rgba(236,242,226,0.6)');
    }
    // corner markers
    for (const [mx, my] of [[FX + 1, FY + 1], [FX + FW - 4, FY + 1], [FX + 1, FY + FH - 4], [FX + FW - 4, FY + FH - 4]]) rect(g, mx, my, 3, 3, '#e0302a');

    // inner lip shadow
    rect(g, FX, FY, FW, 3, 'rgba(0,0,0,0.25)');
    rect(g, FX, FY, 3, FH, 'rgba(0,0,0,0.2)');

    // goals
    const gh = Math.round(F.GOAL_HALF * SC * 2);
    const gy0 = Math.round(cy - gh / 2);
    for (const [gx, T, isLeft] of [[cx0, left, true], [FX + FW, right, false]]) {
      rect(g, gx, gy0, CAB, gh, '#05060a');
      for (let y = gy0 + 1; y < gy0 + gh; y += 3) for (let x = gx + 1; x < gx + CAB; x += 3) rect(g, x, y, 1, 1, 'rgba(210,216,230,0.35)');
      rect(g, isLeft ? gx : gx + CAB - 2, gy0, 2, gh, T.main);
      rect(g, gx, gy0 - 2, CAB, 2, '#f4f6fa');
      rect(g, gx, gy0 + gh, CAB, 2, '#f4f6fa');
    }

    bg = c;
  }

  // =====================================================================
  // Sprites
  // =====================================================================
  const BALL_ROWS = [
    '...XXXXX...',
    '.XXWWWWWXX.',
    '.XWHHWWWWX.',
    'XWHHWWWWWGX',
    'XWHWWWWWWGX',
    'XWWWWWWWGGX',
    'XWWWWWWWGGX',
    'XGWWWWWGGGX',
    '.XGWWWGGGX.',
    '.XXGGGGGXX.',
    '...XXXXX...',
  ];
  const BALL_COL = { X: '#15171f', W: '#eceef3', H: '#ffffff', G: '#b4b9c6' };
  const ballSprite = document.createElement('canvas');
  ballSprite.width = 11; ballSprite.height = 11;
  {
    const g = ballSprite.getContext('2d');
    BALL_ROWS.forEach((row, y) => [...row].forEach((ch, x) => { if (BALL_COL[ch]) rect(g, x, y, 1, 1, BALL_COL[ch]); }));
  }
  document.querySelectorAll('.logo-ball').forEach((c) => c.getContext('2d').drawImage(ballSprite, 0, 0));

  function drawBall(x, y) {
    x = Math.round(x) - 5; y = Math.round(y) - 5;
    ctx.fillStyle = 'rgba(5,25,5,0.35)';
    ctx.fillRect(x + 3, y + 4, 11, 9);
    ctx.drawImage(ballSprite, x, y);
  }

  // a: the rod's turn in screen space, in quarter turns (-1 feet left .. +1 feet right; past
  // that the man is upside down, mid-spin, with his feet up above the rod). face: +1 looks right
  function drawMan(cx, cy, T, a, face, seed) {
    cx = Math.round(cx); cy = Math.round(cy);
    const rad = (a * Math.PI) / 2;
    const ext = Math.round(Math.sin(rad) * 14);
    const over = Math.cos(rad) < -0.02;
    const skin = SKIN[seed % SKIN.length];
    const hair = HAIR[(seed * 7 + 3) % HAIR.length];

    // shadow
    ctx.fillStyle = 'rgba(5,30,5,0.3)';
    ctx.fillRect(cx - 2, cy - 5, 8, 16);
    if (ext) ctx.fillRect(ext > 0 ? cx + 6 : cx + ext - 2, cy - 1, Math.abs(ext), 8);

    // legs: `len` pixels from x = from toward dir, shorts at the hip and boots at the toe
    const legs = (from, len, dir) => {
      const x0 = dir > 0 ? from : from - len;
      rect(ctx, x0 - 1, cy - 5, len + 2, 10, INK);
      for (const ly of [cy - 4, cy + 1]) {
        for (let i = 0; i < len; i++) {
          const f = i / len; // 0 at hip, 1 at toe
          const col = f < 0.4 ? T.shorts : f < 0.72 ? T.main : '#16161a';
          rect(ctx, dir > 0 ? x0 + i : x0 + len - 1 - i, ly, 1, 3, col);
        }
      }
    };
    // swung out sideways from under the body when tilted
    if (ext && !over) legs(cx + 4 * Math.sign(ext), Math.abs(ext), Math.sign(ext));

    // shoulders / jersey (the rod runs through them)
    rect(ctx, cx - 4, cy - 8, 8, 16, INK);
    rect(ctx, cx - 3, cy - 7, 6, 14, T.main);
    rect(ctx, cx + 1, cy - 7, 2, 14, T.dark);
    rect(ctx, cx - 3, cy - 7, 1, 14, T.light);
    rect(ctx, cx - 3, cy - 7, 6, 2, T.trim);
    rect(ctx, cx - 3, cy + 5, 6, 2, T.trim);
    // hands
    rect(ctx, cx - 2, cy - 10, 4, 3, INK);
    rect(ctx, cx - 1, cy - 9, 2, 1, skin);
    rect(ctx, cx - 2, cy + 7, 4, 3, INK);
    rect(ctx, cx - 1, cy + 8, 2, 1, skin);
    // head
    rect(ctx, cx - 3, cy - 3, 6, 6, INK);
    rect(ctx, cx - 2, cy - 2, 4, 4, hair);
    rect(ctx, face > 0 ? cx + 1 : cx - 2, cy - 2, 1, 4, skin);
    rect(ctx, face > 0 ? cx : cx - 1, cy - 1, 1, 2, skin);
    rect(ctx, cx - 1, cy - 2, 1, 1, 'rgba(255,255,255,0.35)');

    // upside down: the legs come up over the rod, on top of everything
    if (over) { const dir = Math.sign(ext) || 1; legs(cx - 2 * dir, Math.abs(ext) + 5, dir); }
  }

  function rodState(ri) {
    const def = F.RODS[ri];
    const k = F.OWN[mySide].indexOf(ri);
    if (isLive() && def.owner === mySide && myRods.includes(k)) {
      const ang = own.spin[k] ? own.spin[k].vis : own.ang[k];
      return { off: own.off[k], ang, active: screen === 'game' && activeRods().includes(k), mine: true };
    }
    return { off: disp.off[ri], ang: disp.ang[ri], active: false, mine: def.owner === mySide };
  }

  function activeRods() { return scheme === 'single' ? [own.active] : [own.left, own.right]; }

  function drawRod(ri) {
    const def = F.RODS[ri];
    const st = rodState(ri);
    const x = Math.round(sx(def.x));
    const scrOff = sy(F.H / 2 + st.off) - sy(F.H / 2);
    const vo = Math.round(scrOff * 0.22);
    const T = TEAMS[def.owner];
    let y0, y1;
    if (st.mine) { y0 = FY - CAB - 5 + vo; y1 = FY + FH + CAB + 8 + vo; }
    else { y0 = FY - CAB - 8 + vo; y1 = FY + FH + CAB + 5 + vo; }

    rect(ctx, x + 3, FY, 2, FH, 'rgba(0,0,0,0.16)'); // rod shadow on the turf
    rect(ctx, x - 1, y0, 1, y1 - y0, '#f2f4f8');
    rect(ctx, x, y0, 1, y1 - y0, '#b7bcc9');
    rect(ctx, x + 1, y0, 1, y1 - y0, '#6c7181');

    // handle
    const hy = st.mine ? y1 : y0 - 19;
    if (st.active) rect(ctx, x - 6, hy - 2, 13, 23, '#ffe14d');
    rect(ctx, x - 4, hy, 9, 19, INK);
    rect(ctx, x - 3, st.mine ? hy : hy + 3, 7, 16, '#24242b');
    for (let i = 0; i < 16; i += 3) rect(ctx, x - 3, (st.mine ? hy : hy + 3) + i, 7, 1, '#3b3b46');
    rect(ctx, x - 3, st.mine ? hy + 16 : hy, 7, 3, T.main);
    if (st.active) {
      // bouncing marker
      const bounce = Math.round(Math.sin(performance.now() / 120) * 1.5);
      const ay = (st.mine ? FY + FH + CAB - 9 : FY - CAB + 3) + bounce;
      rect(ctx, x - 3, ay, 7, 2, '#ffe14d');
      rect(ctx, x - 2, ay + (st.mine ? -2 : 2), 5, 2, '#ffe14d');
      rect(ctx, x - 1, ay + (st.mine ? -4 : 4), 3, 2, '#ffe14d');
    }
  }

  function drawMen(ri) {
    const def = F.RODS[ri];
    const st = rodState(ri);
    const face = def.owner === mySide ? 1 : -1;
    const T = TEAMS[def.owner];
    def.men.forEach((m, j) => drawMan(sx(def.x), sy(F.H / 2 + m + st.off), T, st.ang * face, face, ri * 5 + j));
  }

  // Key caps along the bottom, one under each rod you can pick: the number key that jumps to it.
  function drawRodKeys() {
    if (scheme !== 'single') return;
    const y = CH - 13;
    for (const k of myRods) {
      const x = Math.round(sx(F.RODS[F.OWN[mySide][k]].x));
      const on = k === own.active;
      rect(ctx, x - 6, y, 13, 12, INK);
      rect(ctx, x - 5, y + 1, 11, 10, on ? '#ffe14d' : '#2a3150');
      rect(ctx, x - 5, y + 9, 11, 2, on ? '#b8901a' : '#171b2b');
      text(String(k + 1), x + 1, y + 2, 8, on ? INK : '#c9cfe0', 'center', null);
    }
  }

  // =====================================================================
  // HUD & text
  // =====================================================================
  function text(str, x, y, size, color, align = 'left', outline = INK) {
    ctx.font = `${size}px ${FONT}`;
    ctx.textAlign = align;
    ctx.textBaseline = 'top';
    if (outline) {
      const o = Math.max(1, Math.round(size / 10));
      ctx.fillStyle = outline;
      for (let dx = -o; dx <= o; dx++) for (let dy = -o; dy <= o + 1; dy++) if (dx || dy) ctx.fillText(str, x + dx, y + dy);
    }
    ctx.fillStyle = color;
    ctx.fillText(str, x, y);
  }

  function chromeText(str, x, y, size, tint) {
    ctx.font = `${size}px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillStyle = INK;
    const o = 3;
    for (let dx = -o; dx <= o; dx++) for (let dy = -o; dy <= o + 2; dy++) ctx.fillText(str, x + dx, y + dy);
    const gr = ctx.createLinearGradient(0, y, 0, y + size);
    gr.addColorStop(0, '#ffffff');
    gr.addColorStop(0.5, '#ffffff');
    gr.addColorStop(0.5, tint || '#c3cad8');
    gr.addColorStop(1, tint ? tint : '#8a93a8');
    ctx.fillStyle = gr;
    ctx.fillText(str, x, y);
  }

  function scorePanel(x, T, label, score, rightSide) {
    const w = 196, y = 6, h = 28;
    rect(ctx, x - 2, y - 2, w + 4, h + 4, '#05060a');
    rect(ctx, x, y, w, h, T.dark);
    rect(ctx, x, y, w, 3, T.main);
    rect(ctx, x, y + h - 3, w, 3, 'rgba(0,0,0,0.3)');
    const bx = rightSide ? x + 4 : x + w - 46;
    rect(ctx, bx, y + 3, 42, h - 6, '#0b0d15');
    text(String(score), bx + 22, y + 7, 16, '#ffffff', 'center', null);
    const lx = rightSide ? x + w - 8 : x + 8;
    const al = rightSide ? 'right' : 'left';
    text(label, lx, y + 6, 8, '#ffe14d', al);
    text(T.name, lx, y + 17, 8, '#ffffff', al);
  }

  function drawBeads(sc) {
    const y = FY - CAB + 5;
    for (const [side, x0, dir] of [[mySide, FX + 14, 1], [1 - mySide, FX + FW - 14, -1]]) {
      const T = TEAMS[side];
      const n = sc ? sc[side] : 0;
      const wireLen = 118;
      rect(ctx, dir > 0 ? x0 : x0 - wireLen, y + 2, wireLen, 1, '#8b93ad');
      for (let i = 0; i < winScore; i++) {
        const scored = i < n;
        const pos = scored ? i * 6 : wireLen - (winScore - i) * 6;
        const bx = dir > 0 ? x0 + pos : x0 - pos - 5;
        rect(ctx, bx, y, 5, 5, INK);
        rect(ctx, bx + 1, y + 1, 3, 3, scored ? T.main : '#4a5170');
        if (scored) rect(ctx, bx + 1, y + 1, 1, 1, T.light);
      }
    }
  }

  function drawHUD() {
    const sc = snap ? snap.sc : [0, 0];
    const team = mode === '2v2';
    scorePanel(6, TEAMS[mySide], team ? 'YOUR TEAM' : 'YOU', sc[mySide], false);
    scorePanel(CW - 202, TEAMS[1 - mySide], vsBot ? 'CPU' : team ? 'THEIR TEAM' : 'OPP', sc[1 - mySide], true);
    text(`FIRST TO ${winScore}`, CW / 2, 9, 8, '#ffe14d', 'center');
    text(vsBot ? `VS CPU: ${vsBot}` : `${team ? '2V2 ' : ''}ROOM ${roomCode}`, CW / 2, 24, 8, '#8b93ad', 'center');
  }

  function overlayStrip() {
    ctx.fillStyle = 'rgba(10,13,24,0.55)';
    ctx.fillRect(FX, FY + FH / 2 - 34, FW, 68);
  }

  function drawPhaseText() {
    if (!snap) return;
    const cx = FX + FW / 2, cy = FY + FH / 2;
    if (flashMsg) {
      overlayStrip();
      chromeText(flashMsg.text, cx, cy - 12, 20);
      return;
    }
    if (snap.ph === 'countdown') {
      overlayStrip();
      chromeText(String(Math.max(1, Math.ceil(snap.tm))), cx, cy - 26, 32);
      const who = myRole ? `${TEAMS[mySide].name} ${myRole.toUpperCase()}` : TEAMS[mySide].name;
      text(`YOU ARE ${who} - DEFEND THE LEFT GOAL`, cx, cy + 16, 8, TEAMS[mySide].light, 'center');
    } else if (snap.ph === 'ready') {
      overlayStrip();
      chromeText('READY', cx, cy - 16, 24);
    } else if (snap.ph === 'goal' || snap.ph === 'over') {
      overlayStrip();
      const scorer = overInfo ? overInfo.w : lastScorer;
      chromeText('GOAL!', cx, cy - 26, 32, TEAMS[scorer].light);
      const sub = overInfo ? (overInfo.w === mySide ? 'YOU WIN THE MATCH!' : 'THEY WIN THE MATCH') : scorer === mySide ? 'YOU SCORED!' : 'THEY SCORED';
      text(sub, cx, cy + 16, 8, '#ffffff', 'center');
    }
  }


  // =====================================================================
  // Render
  // =====================================================================
  function render() {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    rect(ctx, 0, 0, CW, CH, '#0d1019');
    const ox = shake ? Math.round((Math.random() * 2 - 1) * shake * 3) : 0;
    const oy = shake ? Math.round((Math.random() * 2 - 1) * shake * 3) : 0;
    ctx.setTransform(1, 0, 0, 1, ox, oy);
    ctx.drawImage(bg, 0, 0);

    const live = isLive();
    drawBeads(live ? snap.sc : null);

    // highlight the rod(s) you're holding
    if (live && screen === 'game') {
      const pulse = 0.5 + 0.5 * Math.sin(performance.now() / 260);
      for (const k of activeRods()) {
        const x = Math.round(sx(F.RODS[F.OWN[mySide][k]].x));
        rect(ctx, x - 13, FY, 27, FH, `rgba(255,225,77,${(0.2 + 0.08 * pulse).toFixed(3)})`);
        rect(ctx, x - 14, FY, 2, FH, 'rgba(255,230,90,0.9)');
        rect(ctx, x + 13, FY, 2, FH, 'rgba(255,230,90,0.9)');
      }
    }

    drawBall(sx(disp.bx), sy(disp.by));
    for (let ri = 0; ri < 8; ri++) drawRod(ri);
    for (let ri = 0; ri < 8; ri++) drawMen(ri);
    if (live && screen === 'game') drawRodKeys();

    for (const p of particles) rect(ctx, Math.round(p.x), Math.round(p.y), 2, 2, p.c);

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (live) {
      drawHUD();
      drawPhaseText();
    }
  }

  // =====================================================================
  // Boot
  // =====================================================================
  let last = performance.now();
  function frame(now) {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    update(dt, now);
    render();
    requestAnimationFrame(frame);
  }

  function fit() {
    const footer = $('footer').offsetHeight + 8;
    let s = Math.min(innerWidth / CW, (innerHeight - footer) / CH);
    if (s >= 1) s = Math.floor(s * 4) / 4;
    $('stage').style.transform = `scale(${s})`;
    $('wrap').style.width = `${CW * s}px`;
    $('wrap').style.height = `${CH * s}px`;
  }
  addEventListener('resize', fit);

  async function boot() {
    fit();
    try { await Promise.race([document.fonts.load(`8px ${FONT}`), new Promise((r) => setTimeout(r, 2000))]); } catch { /* fallback font */ }
    buildBg();
    show('menu');
    addEventListener('pagehide', () => net.leave());

    const params = new URLSearchParams(location.search);
    const code = (params.get('room') || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5);
    if (code) {
      $('codeIn').value = code;
      history.replaceState(null, '', location.pathname);
      setMenuStatus('CONNECTING...');
      net.join(code);
    }
    requestAnimationFrame(frame);
  }
  boot();
})();
