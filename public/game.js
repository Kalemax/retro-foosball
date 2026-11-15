// Authoritative foosball simulation for one match.
// Runs in the room creator's browser (and in Node for tests).
(function (root) {
'use strict';
const C = typeof module !== 'undefined' && module.exports ? require('./shared.js') : root.FOOS;

const { W, H } = C;
const R = C.BALL_R;
const SUBSTEPS = 4;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

class Game {
  constructor(winScore) {
    const w = Math.round(Number(winScore)) || C.WIN_SCORE;
    this.winScore = clamp(w, C.WIN_MIN, C.WIN_MAX);
    this.score = [0, 0];
    this.events = [];
    this.rods = C.RODS.map(() => ({ off: 0, prevOff: 0, vy: 0, ang: 0, tgt: 0, rotSpeed: C.ROT_SPEED, angVel: 0, cool: 0 }));
    this.ball = { x: W / 2, y: H / 2, vx: 0, vy: 0 };
    this.winner = -1;
    this.still = 0;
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

  // Turn rod k toward angle tgt (-1 back .. 0 upright .. 1 forward) at `speed`
  // quarter turns per second. Used by bots. Hits come from the swing itself (see swingHit).
  setRot(side, k, tgt, speed) {
    k = Number(k);
    if (!(k >= 0 && k < 4)) return;
    const rod = this.rods[C.OWN[side][k]];
    rod.tgt = clamp(Number(tgt) || 0, -1, 1);
    rod.rotSpeed = clamp(Number(speed) || C.ROT_SPEED, 0.5, C.FOLLOW_SPEED);
  }

  // Players send their rods' angles continuously; only the rods listed in `rods` apply.
  // The host follows them quickly but smoothly, so network bursts don't look like swings.
  setAngles(side, arr, rods = [0, 1, 2, 3]) {
    if (!Array.isArray(arr) || arr.length !== 4) return;
    C.OWN[side].forEach((ri, k) => {
      if (!rods.includes(k)) return;
      const v = Number(arr[k]);
      if (!Number.isFinite(v)) return;
      this.rods[ri].tgt = clamp(v, -1, 1);
      this.rods[ri].rotSpeed = C.FOLLOW_SPEED;
    });
  }

  // ---- serving --------------------------------------------------------------
  placeServe() {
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
    this.events.push({ k: 'goal', s: side });
    this.nextServe = 1 - side;
    this.phase = 'goal';
    this.timer = 2;
    if (this.score[side] >= this.winScore) this.winner = side;
    for (const r of this.rods) r.cool = 0;
  }

  // ---- simulation -------------------------------------------------------------
  update(dt) {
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

  rotStep(dt) {
    for (const rod of this.rods) {
      const st = rod.rotSpeed * dt;
      const d = rod.tgt - rod.ang;
      const prev = rod.ang;
      rod.ang = Math.abs(d) <= st ? rod.tgt : rod.ang + Math.sign(d) * st;
      rod.angVel = (rod.ang - prev) / dt; // quarter turns / s, + = swinging forward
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
      if (rod.cool > 0) rod.cool -= dt;
      else this.swingHit(i);
      if (Math.abs(rod.ang) < C.BLOCK_ANGLE && Math.abs(b.x - def.x) < C.MAN_HX + R + 2) {
        for (const m of def.men) this.collideMan(def.x, H / 2 + m + rod.off, rod);
      }
    }

    this.walls();

    const s2 = Math.hypot(b.vx, b.vy);
    if (s2 > C.MAX_SPEED) { b.vx *= C.MAX_SPEED / s2; b.vy *= C.MAX_SPEED / s2; }
  }

  // A swinging foot hits the ball when it's down at ball height, moving fast enough,
  // and passing within HIT_REACH of the ball. Faster swings hit harder.
  swingHit(i) {
    const rod = this.rods[i];
    const w = rod.angVel;
    if (Math.abs(w) < C.SWING_MIN || Math.abs(rod.ang) > C.FOOT_LOW) return;
    const def = C.RODS[i];
    const fwd = def.owner === 0 ? 1 : -1;
    const dir = Math.sign(w);                       // +1 swinging forward, -1 back
    const b = this.ball;
    const along = (b.x - def.x) * fwd;              // ball position in front of the rod
    const footX = Math.sin((rod.ang * Math.PI) / 2) * C.LEG;
    const gap = (along - footX) * dir;              // + means the ball is ahead of the foot
    if (gap < -C.HIT_BEHIND || gap > C.HIT_REACH) return;
    for (const m of def.men) {
      const my = H / 2 + m + rod.off;
      if (Math.abs(b.y - my) >= C.MAN_HY + R + 3) continue;
      const footSpeed = Math.abs(w) * (Math.PI / 2) * C.LEG * Math.cos((rod.ang * Math.PI) / 2);
      const pw = Math.min(C.SWING_POWER_MAX, C.SWING_POWER_BASE + footSpeed * C.SWING_POWER_MULT) * (0.95 + Math.random() * 0.1);
      const offc = (b.y - my) / (C.MAN_HY + R);
      b.vx = dir * fwd * pw;
      b.vy = offc * C.KICK_ANGLE + rod.vy * 0.55;
      b.x = def.x + fwd * (footX + dir * (R + 6));  // ball leaves from just ahead of the toe
      rod.cool = 0.18;
      this.still = 0;
      this.events.push({ k: 'kick', x: Math.round(b.x), y: Math.round(b.y) });
      return;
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
      b.vx -= (1 + C.MAN_E) * vn * nx;
      b.vy -= (1 + C.MAN_E) * vn * ny;
      if (vn < -200) this.events.push({ k: 'block' });
    }
  }

  walls() {
    const b = this.ball;
    const E = C.WALL_E;
    if (b.y < R) { b.y = R; if (b.vy < 0) { if (b.vy < -150) this.events.push({ k: 'wall' }); b.vy = -b.vy * E; } }
    else if (b.y > H - R) { b.y = H - R; if (b.vy > 0) { if (b.vy > 150) this.events.push({ k: 'wall' }); b.vy = -b.vy * E; } }

    const inMouth = Math.abs(b.y - H / 2) < C.GOAL_HALF - R * 0.6;
    const lim = C.GOAL_HALF - R;
    if (b.x < R) {
      if (inMouth) {
        if (b.x < 0) b.y = clamp(b.y, H / 2 - lim, H / 2 + lim);
        if (b.x < -R * 1.2) this.goal(1);
      } else {
        b.x = R;
        if (b.vx < 0) { if (b.vx < -150) this.events.push({ k: 'wall' }); b.vx = -b.vx * E; }
      }
    } else if (b.x > W - R) {
      if (inMouth) {
        if (b.x > W) b.y = clamp(b.y, H / 2 - lim, H / 2 + lim);
        if (b.x > W + R * 1.2) this.goal(0);
      } else {
        b.x = W - R;
        if (b.vx > 0) { if (b.vx > 150) this.events.push({ k: 'wall' }); b.vx = -b.vx * E; }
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
