// Peer-to-peer rooms over WebRTC (PeerJS). No game server needed:
// the room creator's browser runs the match and streams it to the guest.
// It speaks the same small message protocol the client already understands:
//   to client:   created, start, s (state), over, rematch, oppLeft, error
//   from client: off, rot, rematch
(function () {
  'use strict';
  const Game = window.FoosGame;
  const PREFIX = 'retro-foosball-v1-';
  const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I/L
  const TICK = 1 / 60;
  const HEARTBEAT_MS = 1000;
  const TIMEOUT_MS = 7000;
  const JOIN_TIMEOUT_MS = 15000;
  const CONN_OPTS = { reliable: true, serialization: 'json' };
  const DEBUG = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);

  function newCode() {
    let c = '';
    for (let i = 0; i < 5; i++) c += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
    return c;
  }

  function create(onMsg) {
    let gen = 0;          // bumped on every create/join/leave; stale callbacks check it
    let role = null;      // 'host' | 'guest' | null
    let peer = null, conn = null;
    let room = null;      // host only: { code, game, rematch, overSent }
    let loop = null, hb = null, joinTimer = null;
    let lastRecv = 0;
    let started = false;

    function teardown(flushMs = 0) {
      clearInterval(loop); clearInterval(hb); clearTimeout(joinTimer);
      loop = hb = joinTimer = null;
      const c = conn, p = peer;
      conn = peer = room = role = null;
      started = false;
      setTimeout(() => {
        try { if (c) c.close(); } catch { /* ignore */ }
        try { if (p) p.destroy(); } catch { /* ignore */ }
      }, flushMs);
    }

    function oppLeft() {
      if (!role) return;
      gen++;
      teardown();
      onMsg({ t: 'oppLeft' });
    }

    function fail(msg) {
      gen++;
      teardown();
      onMsg({ t: 'error', msg });
    }

    function sendPeer(m) {
      if (conn && conn.open) { try { conn.send(m); } catch { /* ignore */ } }
    }

    function startHeartbeat(myGen) {
      lastRecv = Date.now();
      clearInterval(hb);
      hb = setInterval(() => {
        if (myGen !== gen) return;
        sendPeer({ t: 'hb' });
        if (Date.now() - lastRecv > TIMEOUT_MS) oppLeft();
      }, HEARTBEAT_MS);
    }

    // ---------------- host ----------------
    function host(attempt = 0) {
      gen++;
      teardown();
      const myGen = gen;
      role = 'host';
      const code = newCode();
      const p = new window.Peer(PREFIX + code);
      peer = p;

      p.on('open', () => {
        if (myGen !== gen) return;
        room = { code, game: null, rematch: [false, false], overSent: false };
        onMsg({ t: 'created', code });
      });

      p.on('connection', (c) => {
        if (myGen !== gen || conn) {
          // someone is already playing here
          c.on('open', () => { try { c.send({ t: 'error', msg: 'ROOM IS FULL' }); } catch { /* ignore */ } setTimeout(() => c.close(), 400); });
          return;
        }
        conn = c;
        c.on('open', () => {
          if (myGen !== gen) return;
          startHeartbeat(myGen);
          startMatch();
        });
        c.on('data', (m) => {
          if (myGen !== gen || c !== conn) return;
          lastRecv = Date.now();
          handle(1, m);
        });
        c.on('close', () => { if (myGen === gen && c === conn) oppLeft(); });
        c.on('error', () => { if (myGen === gen && c === conn) oppLeft(); });
      });

      p.on('disconnected', () => {
        // Lost the matchmaking server. An existing match keeps working; a waiting room tries to reconnect.
        if (myGen === gen && !conn) { try { p.reconnect(); } catch { /* ignore */ } }
      });

      p.on('error', (err) => {
        if (myGen !== gen) return;
        if (err && err.type === 'unavailable-id' && attempt < 5) { host(attempt + 1); return; }
        if (!room) fail('COULD NOT REACH MATCHMAKER');
      });
    }

    function startMatch() {
      room.game = new Game();
      room.rematch = [false, false];
      room.overSent = false;
      if (room.bot) room.bot.reset();
      started = true;
      sendPeer({ t: 'start', side: 1, code: room.code });
      onMsg({ t: 'start', side: 0, code: room.code, bot: room.bot ? room.bot.label : undefined });
      if (!loop) startLoop();
    }

    function startLoop() {
      let last = performance.now();
      let acc = 0;
      loop = setInterval(() => {
        if (!room || !room.game) return;
        const now = performance.now();
        acc = Math.min(acc + (now - last) / 1000, 0.25);
        last = now;
        let steps = 0;
        while (acc >= TICK) {
          acc -= TICK;
          steps++;
          if (room.overSent) continue;
          if (room.bot) room.bot.tick(room.game, TICK);
          room.game.update(TICK);
        }
        if (!steps || room.overSent) return;
        const s = room.game.snapshot();
        sendPeer(s);
        onMsg(s);
        if (room.game.phase === 'over') {
          room.overSent = true;
          room.rematch = [false, false];
          const o = { t: 'over', w: room.game.winner, sc: room.game.score.slice() };
          sendPeer(o);
          onMsg(o);
        }
      }, 1000 / 60);
    }

    // input from either player (side 0 = host, local; side 1 = guest, over the wire)
    function handle(side, m) {
      if (!m || typeof m.t !== 'string' || !room) return;
      const g = room.game;
      switch (m.t) {
        case 'off': if (g) g.setOffsets(side, m.v); break;
        case 'rot': if (g) g.setRot(side, m.i, m.tgt, !!m.q); break;
        case 'rematch': {
          if (!g || g.phase !== 'over') return;
          room.rematch[side] = true;
          if (room.bot) room.rematch[1] = true; // the computer is always up for another
          const r = { t: 'rematch', v: room.rematch.slice() };
          sendPeer(r);
          onMsg(r);
          if (room.rematch[0] && room.rematch[1]) startMatch();
          break;
        }
        case 'leave': if (side === 1) oppLeft(); break;
      }
    }

    // ---------------- guest ----------------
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
        conn = c;
        c.on('open', () => { if (myGen === gen) startHeartbeat(myGen); });
        c.on('data', (m) => {
          if (myGen !== gen || c !== conn || !m) return;
          lastRecv = Date.now();
          if (m.t === 'hb') return;
          if (m.t === 'leave') { oppLeft(); return; }
          if (m.t === 'error') { fail(m.msg); return; }
          if (m.t === 'start') { started = true; clearTimeout(joinTimer); }
          onMsg(m);
        });
        c.on('close', () => {
          if (myGen !== gen || c !== conn) return;
          if (started) oppLeft(); else fail('ROOM NOT FOUND');
        });
      });

      p.on('error', (err) => {
        if (myGen !== gen) return;
        if (err && err.type === 'peer-unavailable') fail('ROOM NOT FOUND');
        else if (!started) fail('COULD NOT CONNECT');
        // once playing, matchmaking-server hiccups don't matter; the heartbeat catches real drops
      });
    }

    // ---------------- vs computer ----------------
    // Runs exactly like hosting, with the bot standing in for the guest.
    function vsBot(level) {
      gen++;
      teardown();
      role = 'host';
      room = { code: 'CPU', game: null, rematch: [false, false], overSent: false, bot: new window.FoosBot(1, level) };
      startMatch();
    }

    // ---------------- public API ----------------
    return {
      create: () => host(),
      join: (code) => join(code),
      bot: (level) => vsBot(level),
      send(m) {
        if (role === 'host') handle(0, m);
        else if (role === 'guest') sendPeer(m);
      },
      leave() {
        if (!role) return;
        sendPeer({ t: 'leave' });
        gen++;
        teardown(300); // give the goodbye a moment to go out
      },
      debug: DEBUG ? (m) => { if (role === 'host' && room && room.game) room.game.debug(m); } : undefined,
    };
  }

  window.FoosNet = { create };
})();
