// Authoritative foosball simulation for one match.
// Runs in the room creator's browser (and in Node for tests).
(function (root) {
'use strict';
const C = typeof module !== 'undefined' && module.exports ? require('./shared.js') : root.FOOS;

const { W, H } = C;
const R = C.BALL_R;
const SUBSTEPS = 4;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
// Rod angles are in quarter turns and a full turn (4) is the same pose: fold into [-2, 2).
const fold = (a) => a - 4 * Math.floor((a + 2) / 4);

class Game {
  constructor(winScore) {
    const w = Math.round(Number(winScore)) || C.WIN_SCORE;
    this.winScore = clamp(w, C.WIN_MIN, C.WIN_MAX);
    this.score = [0, 0];
    this.events = [];
    this.rods = C.RODS.map(() => ({ off: 0, prevOff: 0, vy: 0, ang: 0, kick: null, kickCool: 0, flick: 0, flickDir: 0, spin: 0, spinDir: 0, spinCool: 0 }));
    this.ball = { x: W / 2, y: H / 2, vx: 0, vy: 0 };
    this.winner = -1;
    this.still = 0;
    this.clock = 0;         // seconds of simulation so far
    this.lastKick = null;   // the latest normal kick that landed, until the ball touches anything else
    this.nextServe = Math.random() < 0.5 ? 0 : 1;
    this.phase = 'countdown';
    this.timer = 3;
    this.placeServe();
  }

  // ---- input from players -------------------------------------------------
  // arr holds all four of a side's rod offsets; only the rods listed in `rods`
  // (indices into [goalie, defense, midfield, attack]) are applied.
  setOffsets(side, arr, rods = [0, 1, 2, 3]) {
    if (!Array.isArray(arr) || arr.length !== 4) return;
    C.OWN[side].forEach((ri, k) => {
      if (!rods.includes(k)) return;
      const v = Number(arr[k]);
      if (!Number.isFinite(v)) return;
      const t = C.RODS[ri].travel;
      this.rods[ri].off = clamp(v, -t, t);
    });
  }

  // An instant kick on rod k: dir +1 = toward the opponent's goal, -1 = back toward your own.
  // The feet flick out and straight back to upright; a ball within a man's reach during the
  // short KICK_WINDOW gets hit that way. The men never stay turned.
  kick(side, k, dir) {
    k = Number(k);
    dir = Math.sign(Number(dir));
    if (!(k >= 0 && k < 4) || !dir) return;
    const rod = this.rods[C.OWN[side][k]];
    if (rod.kickCool > 0) return;
    rod.kick = { dir, t: C.KICK_WINDOW, done: false };
    rod.kickCool = C.KICK_COOLDOWN;
    rod.flick = C.FLICK_TIME;
    rod.flickDir = dir;
  }

  // 360 spin on rod k (a double-tap of the kick key): the rod whips all the way round, dir
  // +1 = forward / -1 = backward, and kicks that way at SPIN_POWER instead of KICK_POWER.
  // It can connect whenever the feet are down: as the spin starts, or as they come back
  // round at the end. In between the men are off the table, so the ball rolls under them.
  // The first tap has just kicked, so a spin skips that kick's cooldown; afterwards the rod
  // can't kick again until the spin is over and SPIN_COOLDOWN has passed.
  spin(side, k, dir) {
    k = Number(k);
    dir = Math.sign(Number(dir));
    if (!Number.isInteger(k) || k < 0 || k > 3 || !dir) return;
    const rod = this.rods[C.OWN[side][k]];
    if (rod.spin > 0 || rod.spinCool > 0) return;
    const turn = 4 - rod.ang * dir;             // carry on from wherever the first tap's flick is
    const time = turn / C.SPIN_SPEED;
    rod.spin = turn;
    rod.spinDir = dir;
    rod.flick = 0;
    rod.kick = { dir, t: time + 0.02, done: false, power: C.SPIN_POWER, spin: true };
    rod.kickCool = rod.spinCool = time + C.SPIN_COOLDOWN;

    // If the first tap already kicked the ball away, the spin is that kick's follow-through:
    // the shot is brought up to spin power (as long as the ball has touched nothing since).
    const lk = this.lastKick;
    this.lastKick = null;
    if (this.phase === 'play' && lk && lk.rod === rod && lk.dir === dir
      && this.clock - lk.t <= C.DOUBLE_TAP_MS / 1000 + 0.05) {
      const b = this.ball;
      b.vx = Math.sign(b.vx) * C.SPIN_POWER * (0.95 + Math.random() * 0.1);
      rod.kick.done = true;
      this.events.push({ k: 'kick', x: Math.round(b.x), y: Math.round(b.y), s: 1 });
    }
  }

  // ---- serving --------------------------------------------------------------
  placeServe() {
    this.lastKick = null;
    this.serveFromTop = Math.random() < 0.5;
    Object.assign(this.ball, { x: W / 2, y: this.serveFromTop ? R + 2 : H - R - 2, vx: 0, vy: 0 });
  }

  serve() {
    const b = this.ball;
    b.vy = (this.serveFromTop ? 1 : -1) * (380 + Math.random() * 80);
    // drift toward the midfield rod of the team being served to
    b.vx = (this.nextServe === 0 ? -1 : 1) * (60 + Math.random() * 50);
    this.still = 0;
    this.events.push({ k: 'serve' });
  }

  goal(side) {
    this.score[side]++;
    this.lastKick = null;
    this.events.push({ k: 'goal', s: side });
    this.nextServe = 1 - side;
    this.phase = 'goal';
    this.timer = 2;
    if (this.score[side] >= this.winScore) this.winner = side;
    for (const r of this.rods) r.kick = null;
  }

  // ---- simulation -------------------------------------------------------------
  update(dt) {
    this.clock += dt;
    for (const rod of this.rods) {
      const v = (rod.off - rod.prevOff) / dt;
      rod.vy = rod.vy * 0.4 + v * 0.6;
      rod.prevOff = rod.off;
    }

    switch (this.phase) {
      case 'countdown':
      case 'ready':
        this.rotStep(dt);
        this.timer -= dt;
        if (this.timer <= 0) { this.phase = 'play'; this.serve(); }
        break;

      case 'goal': {
        this.rotStep(dt);
        const b = this.ball; // let the ball roll into the net
        b.x = clamp(b.x + b.vx * dt, -28, W + 28);
        b.vx *= 0.88; b.vy *= 0.8;
        this.timer -= dt;
        if (this.timer <= 0) {
          if (this.winner >= 0) { this.phase = 'over'; this.events.push({ k: 'over', w: this.winner }); }
          else { this.phase = 'ready'; this.timer = 1.2; this.placeServe(); }
        }
        break;
      }

      case 'play': {
        const h = dt / SUBSTEPS;
        for (let s = 0; s < SUBSTEPS && this.phase === 'play'; s++) {
          this.rotStep(h);
          this.step(h);
        }
        if (this.phase === 'play') {
          const b = this.ball;
          if (Math.hypot(b.vx, b.vy) < 10) this.still += dt; else this.still = 0;
          if (this.still > C.DEAD_TIME) {
            this.events.push({ k: 'dead' });
            this.nextServe = Math.random() < 0.5 ? 0 : 1;
            this.phase = 'ready';
            this.timer = 1.2;
            this.still = 0;
            this.placeServe();
          }
        }
        break;
      }

      default:
        this.rotStep(dt);
    }
  }

  // Animates kick flicks (the feet swing out and back, so the angle is only ever briefly off
  // zero) and spins (one full turn, ending upright).
  rotStep(dt) {
    for (const rod of this.rods) {
      if (rod.kickCool > 0) rod.kickCool -= dt;
      if (rod.spinCool > 0) rod.spinCool -= dt;
      if (rod.spin > 0) {
        const st = Math.min(rod.spin, C.SPIN_SPEED * dt);
        rod.spin -= st;
        if (rod.spin > 1e-6) rod.ang += rod.spinDir * st;
        else { rod.spin = 0; rod.ang = 0; }
      } else if (rod.flick > 0) {
        rod.flick = Math.max(0, rod.flick - dt);
        rod.ang = rod.flickDir * C.FLICK_ANGLE * Math.sin(Math.PI * (1 - rod.flick / C.FLICK_TIME));
      } else {
        rod.ang = 0;
      }
    }
  }

  step(dt) {
    const b = this.ball;

    // Slow balls roll toward the nearest rod so they don't die between rods.
    if (Math.hypot(b.vx, b.vy) < 110) {
      let best = Infinity;
      for (const r of C.RODS) { const d = r.x - b.x; if (Math.abs(d) < Math.abs(best)) best = d; }
      if (Math.abs(best) > 20) b.vx += Math.sign(best) * C.SLOPE * dt;
    }

    const f = Math.exp(-C.FRICTION * dt);
    b.vx *= f; b.vy *= f;
    const sp = Math.hypot(b.vx, b.vy);
    if (sp > 0) {
      const ns = Math.max(0, sp - C.ROLL_DECEL * dt);
      b.vx *= ns / sp; b.vy *= ns / sp;
    }

    b.x += b.vx * dt;
    b.y += b.vy * dt;

    for (let i = 0; i < 8; i++) {
      const rod = this.rods[i];
      const def = C.RODS[i];
      const down = Math.abs(fold(rod.ang)) < C.BLOCK_ANGLE; // feet on the table (not mid-spin)
      if (rod.kick) {
        rod.kick.t -= dt;
        if (rod.kick.t <= 0) rod.kick = null;
        else if (!rod.kick.done && down) this.tryKick(i);
      }
      if (down && Math.abs(b.x - def.x) < C.MAN_HX + R + 2) {
        for (const m of def.men) this.collideMan(def.x, H / 2 + m + rod.off, rod);
      }
    }

    this.walls();

    const s2 = Math.hypot(b.vx, b.vy);
    if (s2 > C.MAX_SPEED) { b.vx *= C.MAX_SPEED / s2; b.vy *= C.MAX_SPEED / s2; }
  }

  tryKick(i) {
    const rod = this.rods[i];
    const def = C.RODS[i];
    const kd = rod.kick.dir;
    const fwd = def.owner === 0 ? 1 : -1;
    const wdir = kd * fwd; // world x-direction of the strike
    const b = this.ball;
    for (const m of def.men) {
      const my = H / 2 + m + rod.off;
      const along = (b.x - def.x) * wdir;
      if (along > -C.KICK_BACK && along < C.KICK_FRONT && Math.abs(b.y - my) < C.MAN_HY + R + 3) {
        const pw = (rod.kick.power || C.KICK_POWER) * (0.94 + Math.random() * 0.12);
        const offc = (b.y - my) / (C.MAN_HY + R);
        b.vx = wdir * pw;
        b.vy = offc * C.KICK_ANGLE + rod.vy * 0.55;
        if (along < C.MAN_HX + R) b.x = def.x + wdir * (C.MAN_HX + R + 1);
        rod.kick.done = true;
        this.still = 0;
        this.lastKick = rod.kick.spin ? null : { rod, dir: kd, t: this.clock };
        this.events.push({ k: 'kick', x: Math.round(b.x), y: Math.round(b.y), s: rod.kick.spin ? 1 : 0 });
        return;
      }
    }
  }

  collideMan(cx, cy, rod) {
    const b = this.ball;
    const hx = C.MAN_HX, hy = C.MAN_HY;
    const px = clamp(b.x, cx - hx, cx + hx);
    const py = clamp(b.y, cy - hy, cy + hy);
    const dx = b.x - px, dy = b.y - py;
    const d2 = dx * dx + dy * dy;
    if (d2 >= R * R) return;
    let nx, ny;
    if (d2 < 1e-9) {
      // ball center is inside the man: push out along the shallowest axis
      const ox = hx + R - Math.abs(b.x - cx);
      const oy = hy + R - Math.abs(b.y - cy);
      if (ox < oy) { nx = Math.sign(b.x - cx) || 1; ny = 0; b.x = cx + nx * (hx + R); }
      else { nx = 0; ny = Math.sign(b.y - cy) || 1; b.y = cy + ny * (hy + R); }
    } else {
      const d = Math.sqrt(d2);
      nx = dx / d; ny = dy / d;
      b.x = px + nx * R; b.y = py + ny * R;
    }
    const rvx = b.vx, rvy = b.vy - rod.vy; // the man moves with the rod
    const vn = rvx * nx + rvy * ny;
    if (vn < 0) {
      this.lastKick = null;
      b.vx -= (1 + C.MAN_E) * vn * nx;
      b.vy -= (1 + C.MAN_E) * vn * ny;
      if (vn < -200) this.events.push({ k: 'block' });
    }
  }

  walls() {
    const b = this.ball;
    const E = C.WALL_E;
    if (b.y < R) { b.y = R; if (b.vy < 0) { if (b.vy < -150) this.events.push({ k: 'wall' }); b.vy = -b.vy * E; this.lastKick = null; } }
    else if (b.y > H - R) { b.y = H - R; if (b.vy > 0) { if (b.vy > 150) this.events.push({ k: 'wall' }); b.vy = -b.vy * E; this.lastKick = null; } }

    const inMouth = Math.abs(b.y - H / 2) < C.GOAL_HALF - R * 0.6;
    const lim = C.GOAL_HALF - R;
    if (b.x < R) {
      if (inMouth) {
        if (b.x < 0) b.y = clamp(b.y, H / 2 - lim, H / 2 + lim);
        if (b.x < -R * 1.2) this.goal(1);
      } else {
        b.x = R;
        if (b.vx < 0) { if (b.vx < -150) this.events.push({ k: 'wall' }); b.vx = -b.vx * E; this.lastKick = null; }
      }
    } else if (b.x > W - R) {
      if (inMouth) {
        if (b.x > W) b.y = clamp(b.y, H / 2 - lim, H / 2 + lim);
        if (b.x > W + R * 1.2) this.goal(0);
      } else {
        b.x = W - R;
        if (b.vx > 0) { if (b.vx > 150) this.events.push({ k: 'wall' }); b.vx = -b.vx * E; this.lastKick = null; }
      }
    }
  }

  snapshot() {
    const b = this.ball;
    const r1 = (v) => Math.round(v * 10) / 10;
    return {
      t: 's',
      b: [r1(b.x), r1(b.y), Math.round(b.vx), Math.round(b.vy)],
      o: this.rods.map((r) => r1(r.off)),
      a: this.rods.map((r) => Math.round(r.ang * 100) / 100),
      sc: this.score,
      ph: this.phase,
      tm: Math.round(this.timer * 100) / 100,
      ev: this.events.splice(0),
    };
  }

  // Test hook (only exposed when the page is served from localhost)
  debug(m) {
    if (Array.isArray(m.score)) this.score = [Number(m.score[0]) | 0, Number(m.score[1]) | 0];
    if (Array.isArray(m.ball)) {
      const [x, y, vx = 0, vy = 0] = m.ball.map(Number);
      Object.assign(this.ball, { x, y, vx, vy });
      this.phase = 'play';
      this.still = 0;
    }
  }
}

if (typeof module !== 'undefined' && module.exports) module.exports = Game;
else root.FoosGame = Game;
})(typeof self !== 'undefined' ? self : this);
