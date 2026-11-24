// Peer-to-peer rooms over WebRTC (PeerJS). No game server: the room creator's browser
// runs the match and streams it to everyone else.
//
// Modes:
//   '1v1'  two players
//   '2v2'  2-4 players pick a team and a role; empty spots are played by bots
//   'bot'  offline match against the computer
//
// To the client:   created, lobby, start, s (state), paused, over, rematch, toast, oppLeft, error
// From the client: off, rot, spin, pause, rematch, slot, begin, leave
(function () {
  'use strict';
  const Game = window.FoosGame;
  const Bot = window.FoosBot;
  const PREFIX = 'retro-foosball-v1-';
  const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I/L
  const TICK = 1 / 60;
  const HEARTBEAT_MS = 1000;
  const TIMEOUT_MS = 7000;
  const JOIN_TIMEOUT_MS = 15000;
  const CONN_OPTS = { reliable: true, serialization: 'json' };
  const DEBUG = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);

  const ALL_RODS = [0, 1, 2, 3];                          // [goalie, defense, midfield, attack]
  const ROLE_RODS = { defense: [0, 1], offense: [2, 3] };
  const SLOTS = [                                         // 2v2 spots, in lobby order
    { team: 0, role: 'defense' }, { team: 0, role: 'offense' },
    { team: 1, role: 'defense' }, { team: 1, role: 'offense' },
  ];
  const TEAM_BOT_LEVEL = 'normal';
  const NEUTRAL = -1;                                     // 2v2 lobby spot that isn't on a team
  const F = window.FOOS;
  const clampWin = (w) => Math.min(F.WIN_MAX, Math.max(F.WIN_MIN, Math.round(Number(w)) || F.WIN_SCORE));

  function newCode() {
    let c = '';
    for (let i = 0; i < 5; i++) c += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
    return c;
  }

  function create(onMsg) {
    let gen = 0;          // bumped on every create/join/leave; stale callbacks check it
    let role = null;      // 'host' | 'guest' | null
    let peer = null;
    let room = null;      // host only
    let loop = null, hb = null, joinTimer = null;
    let hostConn = null, started = false, lastRecv = 0; // guest only

    function teardown(flushMs = 0) {
      clearInterval(loop); clearInterval(hb); clearTimeout(joinTimer);
      loop = hb = joinTimer = null;
      const conns = [];
      if (room) for (const p of room.players) if (p.conn) conns.push(p.conn);
      if (hostConn) conns.push(hostConn);
      const pr = peer;
      peer = room = hostConn = role = null;
      started = false;
      setTimeout(() => {
        for (const c of conns) { try { c.close(); } catch { /* ignore */ } }
        try { if (pr) pr.destroy(); } catch { /* ignore */ }
      }, flushMs);
    }

    function endWith(msg) { gen++; teardown(); onMsg(msg); }
    function fail(msg) { endWith({ t: 'error', msg }); }
    function rawSend(c, m) { if (c && c.open) { try { c.send(m); } catch { /* ignore */ } } }

    // =================================================================
    // Host
    // =================================================================
    function newRoom(code, mode, win) {
      return {
        code, mode, win: clampWin(win),
        players: [{ id: 0, local: true, ready: true, conn: null, slot: null, side: 0, rods: ALL_RODS, role: null }],
        nextId: 1,
        game: null, paused: false, overSent: false, votes: new Set(), bots: [], botLevel: 'normal',
      };
    }

    const ready = () => room.players.filter((p) => p.ready);
    function sendTo(p, m) { if (p.local) onMsg(m); else rawSend(p.conn, m); }
    function sendAll(m) { for (const p of ready()) sendTo(p, m); }
    function freeSlot() { return SLOTS.findIndex((_, i) => !room.players.some((p) => p.slot === i)); }

    function host(mode, win, attempt = 0) {
      gen++;
      teardown();
      const myGen = gen;
      role = 'host';
      const code = newCode();
      const p = new window.Peer(PREFIX + code);
      peer = p;

      p.on('open', () => {
        if (myGen !== gen) return;
        room = newRoom(code, mode, win);
        if (mode === '2v2') { room.players[0].slot = 0; sendLobby(); }
        else onMsg({ t: 'created', code, win: room.win });
        startHeartbeat(myGen);
      });

      p.on('connection', (c) => {
        const reject = (msg) => c.on('open', () => { rawSend(c, { t: 'error', msg }); setTimeout(() => c.close(), 400); });
        if (myGen !== gen || !room) { reject('ROOM NOT FOUND'); return; }
        if (room.mode === '1v1' && (room.players.length >= 2 || room.game)) { reject('ROOM IS FULL'); return; }
        if (room.mode === '2v2' && room.game) { reject('GAME ALREADY STARTED'); return; }
        if (room.mode === '2v2' && room.players.length >= 4) { reject('ROOM IS FULL'); return; }

        // reserve the spot now so two quick joiners can't both take it
        const pl = { id: room.nextId++, local: false, ready: false, conn: c, lastRecv: Date.now(), slot: null, side: 1, rods: ALL_RODS, role: null };
        if (room.mode === '2v2') pl.slot = freeSlot();
        room.players.push(pl);
        const mine = () => myGen === gen && room && room.players.includes(pl);

        c.on('open', () => {
          if (!mine()) return;
          pl.ready = true;
          pl.lastRecv = Date.now();
          if (room.mode === '1v1') startMatch(); else sendLobby();
        });
        c.on('data', (m) => { if (!mine()) return; pl.lastRecv = Date.now(); handle(pl, m); });
        c.on('close', () => { if (mine()) playerLeft(pl); });
        c.on('error', () => { if (mine()) playerLeft(pl); });
      });

      p.on('disconnected', () => {
        // Lost the matchmaking server. Matches keep working; a room still waiting tries to reconnect.
        if (myGen === gen && room && !room.game) { try { p.reconnect(); } catch { /* ignore */ } }
      });

      p.on('error', (err) => {
        if (myGen !== gen) return;
        if (err && err.type === 'unavailable-id' && attempt < 5) { host(mode, win, attempt + 1); return; }
        if (!room) fail('COULD NOT REACH MATCHMAKER');
      });
    }

    function sendLobby() {
      const slots = SLOTS.map((_, i) => { const p = ready().find((q) => q.slot === i); return p ? p.id : null; });
      const bench = ready().filter((q) => q.slot === NEUTRAL).map((q) => q.id);
      const count = ready().length;
      for (const p of ready()) sendTo(p, { t: 'lobby', code: room.code, win: room.win, you: p.id, host: p.local, slots, bench, count });
    }

    function startMatch() {
      room.game = new Game(room.win);
      room.paused = false;
      room.overSent = false;
      room.votes.clear();
      room.bots = [];
      const players = ready();
      if (room.mode === '2v2') {
        SLOTS.forEach((s, i) => {
          const p = players.find((q) => q.slot === i);
          if (p) { p.side = s.team; p.rods = ROLE_RODS[s.role]; p.role = s.role; }
          else room.bots.push(new Bot(s.team, TEAM_BOT_LEVEL, ROLE_RODS[s.role]));
        });
      } else {
        players.forEach((p, i) => { p.side = i; p.rods = ALL_RODS; p.role = null; });
        if (room.mode === 'bot') room.bots.push(new Bot(1, room.botLevel));
      }
      for (const p of players) {
        sendTo(p, {
          t: 'start', mode: room.mode, code: room.code, win: room.win, side: p.side, rods: p.rods, role: p.role,
          bot: room.mode === 'bot' ? room.bots[0].label : undefined,
        });
      }
      if (!loop) startLoop();
    }

    function startLoop() {
      let last = performance.now();
      let acc = 0;
      loop = setInterval(() => {
        if (!room || !room.game) return;
        const now = performance.now();
        if (room.paused) { last = now; return; }
        acc = Math.min(acc + (now - last) / 1000, 0.25);
        last = now;
        let steps = 0;
        while (acc >= TICK) {
          acc -= TICK;
          steps++;
          if (room.overSent) continue;
          for (const b of room.bots) b.tick(room.game, TICK);
          room.game.update(TICK);
        }
        if (!steps || room.overSent) return;
        sendAll(room.game.snapshot());
        if (room.game.phase === 'over') {
          room.overSent = true;
          room.votes.clear();
          sendAll({ t: 'over', w: room.game.winner, sc: room.game.score.slice() });
        }
      }, 1000 / 60);
    }

    // Anyone in the match can pause it, and anyone can resume it. While it's paused the loop
    // stops stepping, so the match is frozen for everybody; `by` is who asked.
    function setPause(on, by) {
      if (!room.game || room.game.phase === 'over' || room.paused === on) return;
      room.paused = on;
      for (const q of ready()) sendTo(q, { t: 'paused', on, by: by ? by.id : -1, mine: q === by });
    }

    // Every human must vote; the computer always wants another game.
    function maybeRematch() {
      const humans = ready();
      if (room.mode === 'bot' || humans.every((p) => room.votes.has(p.id))) { startMatch(); return; }
      for (const p of humans) {
        sendTo(p, {
          t: 'rematch',
          mine: room.votes.has(p.id),
          others: humans.filter((q) => q !== p && room.votes.has(q.id)).length,
          need: humans.length - 1,
        });
      }
    }

    function handle(p, m) {
      if (!m || typeof m.t !== 'string' || !room) return;
      const g = room.game;
      switch (m.t) {
        case 'off':
          if (!g) return;
          g.setOffsets(p.side, m.v, p.rods);
          if (m.a) g.setAngles(p.side, m.a, p.rods);
          break;
        case 'pause': setPause(!!m.on, p); break;
        case 'rot': if (g && p.rods.includes(Number(m.i))) g.setRot(p.side, m.i, m.tgt); break;
        case 'spin': if (g && !room.paused && p.rods.includes(Number(m.i))) g.spin(p.side, m.i, m.d, m.to); break;
        case 'rematch':
          if (!g || g.phase !== 'over') return;
          room.votes.add(p.id);
          maybeRematch();
          break;
        case 'slot': {
          // a team spot (if it's open) or the neutral spot (always open)
          const i = Number(m.i);
          if (room.mode !== '2v2' || g) return;
          if (i !== NEUTRAL && (!SLOTS[i] || room.players.some((q) => q.slot === i))) return;
          p.slot = i;
          sendLobby();
          break;
        }
        case 'begin': {
          // needs 2+ people and nobody left standing in the neutral spot
          const people = ready();
          if (p.local && room.mode === '2v2' && !g && people.length >= 2 && people.every((q) => q.slot >= 0)) startMatch();
          break;
        }
        case 'leave':
          if (!p.local) playerLeft(p);
          break;
      }
    }

    function playerLeft(p) {
      if (!room || p.local || !room.players.includes(p)) return;
      room.players = room.players.filter((q) => q !== p);
      try { p.conn.close(); } catch { /* ignore */ }
      if (!p.ready) { if (room.mode === '2v2') sendLobby(); return; }
      if (room.mode === '1v1') { endWith({ t: 'oppLeft' }); return; }
      if (!room.game) { sendLobby(); return; }
      // 2v2 mid-match: a bot takes over that player's rods (and a paused match carries on)
      setPause(false, null);
      room.bots.push(new Bot(p.side, TEAM_BOT_LEVEL, p.rods));
      sendAll({ t: 'toast', msg: `P${p.id + 1} LEFT - A BOT TOOK OVER` });
      if (room.game.phase === 'over') maybeRematch();
    }

    // =================================================================
    // Heartbeat (both roles): catches tabs that vanish without saying goodbye
    // =================================================================
    function startHeartbeat(myGen) {
      lastRecv = Date.now();
      clearInterval(hb);
      hb = setInterval(() => {
        if (myGen !== gen) return;
        const now = Date.now();
        if (role === 'guest') {
          rawSend(hostConn, { t: 'hb' });
          if (now - lastRecv > TIMEOUT_MS) endWith({ t: 'oppLeft', host: true });
        } else if (room) {
          for (const p of room.players.slice()) {
            if (p.local || !p.ready) continue;
            rawSend(p.conn, { t: 'hb' });
            if (now - p.lastRecv > TIMEOUT_MS) playerLeft(p);
          }
        }
      }, HEARTBEAT_MS);
    }

    // =================================================================
    // Guest
    // =================================================================
    function join(code) {
      gen++;
      teardown();
      const myGen = gen;
      role = 'guest';
      const p = new window.Peer();
      peer = p;
      joinTimer = setTimeout(() => { if (myGen === gen && !started) fail('COULD NOT CONNECT'); }, JOIN_TIMEOUT_MS);

      p.on('open', () => {
        if (myGen !== gen) return;
        const c = p.connect(PREFIX + code, CONN_OPTS);
        hostConn = c;
        c.on('open', () => { if (myGen === gen) startHeartbeat(myGen); });
        c.on('data', (m) => {
          if (myGen !== gen || c !== hostConn || !m) return;
          lastRecv = Date.now();
          if (m.t === 'hb') return;
          if (m.t === 'leave') { endWith({ t: 'oppLeft', host: true }); return; }
          if (m.t === 'error') { fail(m.msg); return; }
          if (m.t === 'start' || m.t === 'lobby') { started = true; clearTimeout(joinTimer); }
          onMsg(m);
        });
        c.on('close', () => {
          if (myGen !== gen || c !== hostConn) return;
          if (started) endWith({ t: 'oppLeft', host: true }); else fail('ROOM NOT FOUND');
        });
      });

      p.on('error', (err) => {
        if (myGen !== gen) return;
        if (err && err.type === 'peer-unavailable') fail('ROOM NOT FOUND');
        else if (!started) fail('COULD NOT CONNECT');
        // once in a room, matchmaking-server hiccups don't matter; the heartbeat catches real drops
      });
    }

    // =================================================================
    // Offline vs computer: hosting with a bot in the guest's seat
    // =================================================================
    function vsBot(level, win) {
      gen++;
      teardown();
      role = 'host';
      room = newRoom('CPU', 'bot', win);
      room.botLevel = level;
      startMatch();
    }

    // =================================================================
    // Public API
    // =================================================================
    return {
      create: (mode, win) => host(mode === '2v2' ? '2v2' : '1v1', win),
      join: (code) => join(code),
      bot: (level, win) => vsBot(level, win),
      send(m) {
        if (role === 'host' && room) handle(room.players[0], m);
        else if (role === 'guest') rawSend(hostConn, m);
      },
      leave() {
        if (!role) return;
        if (role === 'guest') rawSend(hostConn, { t: 'leave' });
        else if (room) for (const p of room.players) if (!p.local) rawSend(p.conn, { t: 'leave' });
        gen++;
        teardown(300); // give the goodbye a moment to go out
      },
      debug: DEBUG ? (m) => { if (role === 'host' && room && room.game) room.game.debug(m); } : undefined,
    };
  }

  window.FoosNet = { create };
})();
