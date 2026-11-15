// Computer opponent. Each tick it reads the match and drives its four rods through the
// same setOffsets/setRot calls a human player's inputs use.
//
// How it plays:
//  - It "sees" the ball a fraction of a second late (reaction time) and aims with some error.
//  - Every rod slides to line a man up with where the ball will cross it.
//  - Rods the ball is about to be shot past slide out of the way (so it doesn't block itself).
//  - When a slow ball sits or rolls in front of a man, it tilts back and snaps upright to shoot.
(function (root) {
  'use strict';
  const C = typeof module !== 'undefined' && module.exports ? require('./shared.js') : root.FOOS;
  const { H } = C;
  const R = C.BALL_R;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const STRIKE_SPEED = 10;  // quarter turns / s, about a human's held-arrow swing
  const WIND_SLOW = 2.5;    // below SWING_MIN, so it can't hit anything

  const LEVELS = {
    easy:   { label: 'EASY',   delay: 0.30, speed: 0.45, aim: 34, shootChance: 0.45, maxShotSpeed: 260 },
    normal: { label: 'NORMAL', delay: 0.16, speed: 0.70, aim: 16, shootChance: 0.85, maxShotSpeed: 360 },
    hard:   { label: 'HARD',   delay: 0.07, speed: 0.95, aim: 6,  shootChance: 1.0,  maxShotSpeed: 480 },
  };

  // Where y ends up after bouncing between the side walls.
  function reflectY(y) {
    const lo = R, span = H - 2 * R;
    let t = (y - lo) % (2 * span);
    if (t < 0) t += 2 * span;
    return lo + (t <= span ? t : 2 * span - t);
  }

  class Bot {
    // rods: which of the side's rods this bot plays ([goalie, defense, midfield, attack]
    // indices); a 2v2 bot only plays its role's two rods.
    constructor(side, level, rods) {
      this.side = side;
      this.levelKey = LEVELS[level] ? level : 'normal';
      this.p = LEVELS[this.levelKey];
      this.label = this.p.label;
      this.fwd = side === 0 ? 1 : -1;      // world x-direction the bot attacks
      this.rods = C.OWN[side];             // world rod index for each of [goalie, defense, midfield, attack]
      this.mine = rods || [0, 1, 2, 3];
      this.reset();
    }

    reset() {
      this.off = [0, 0, 0, 0];
      this.state = [0, 1, 2, 3].map(() => ({ mode: 'idle', t: 0, cool: 0 }));
      this.hist = [];
      this.err = [0, 0, 0, 0];
      this.errT = 0;
      this.synced = false;
    }

    tick(g, dt) {
      if (g.phase === 'over') return;
      if (!this.synced) {
        // pick up wherever the rods are (matters when a bot takes over mid-match)
        this.off = this.rods.map((ri) => g.rods[ri].off);
        this.synced = true;
      }
      const b = g.ball;
      this.hist.push({ x: b.x, y: b.y, vx: b.vx, vy: b.vy });
      const lag = Math.max(0, Math.round(this.p.delay / dt));
      if (this.hist.length > lag + 1) this.hist.splice(0, this.hist.length - lag - 1);
      const seen = this.hist[0];

      this.errT -= dt;
      if (this.errT <= 0) {
        this.errT = 0.35 + Math.random() * 0.4;
        this.err = this.err.map(() => (Math.random() * 2 - 1) * this.p.aim);
      }

      const playing = g.phase === 'play';
      const maxStep = C.SLIDE_MAX * this.p.speed * dt;
      const speed = Math.hypot(seen.vx, seen.vy);
      const ownShot = playing && seen.vx * this.fwd > 350; // ball flying toward the opponent's goal

      for (const k of this.mine) {
        const def = C.RODS[this.rods[k]];
        const along = (seen.x - def.x) * this.fwd; // + means the ball is in front of this rod

        // Predict where the ball crosses this rod.
        let ty = seen.y;
        const dx = def.x - seen.x;
        if (playing && Math.abs(seen.vx) > 60 && Math.sign(dx) === Math.sign(seen.vx)) {
          ty = reflectY(seen.y + seen.vy * (dx / seen.vx));
        }
        ty += this.err[k];

        const dodge = ownShot && along < -15 && def.n > 1;
        const want = dodge ? this.gapFor(def, ty, this.off[k]) : this.manFor(def, ty, this.off[k]);
        this.off[k] += clamp(want - this.off[k], -maxStep, maxStep);

        this.shoot(g, k, def, seen, along, speed, playing, dt);
      }
      g.setOffsets(this.side, this.off.slice(), this.mine);
    }

    // Offset that puts the cheapest-to-reach man on line y.
    manFor(def, y, cur) {
      let best = null;
      for (const m of def.men) {
        const want = clamp(y - H / 2 - m, -def.travel, def.travel);
        const miss = Math.abs(H / 2 + m + want - y);
        const cost = miss * 4 + Math.abs(want - cur);
        if (!best || cost < best.cost) best = { want, cost };
      }
      return best.want;
    }

    // Offset that leaves line y clear of every man (to let its own shot through).
    gapFor(def, y, cur) {
      const clearance = C.MAN_HY + R + 4;
      let best = null;
      for (const m of def.men) {
        for (const s of [def.spacing / 2, -def.spacing / 2, clearance + 4, -(clearance + 4)]) {
          const want = clamp(y - H / 2 - m + s, -def.travel, def.travel);
          const clear = def.men.every((m2) => Math.abs(H / 2 + m2 + want - y) >= clearance);
          if (!clear) continue;
          const cost = Math.abs(want - cur);
          if (!best || cost < best.cost) best = { want, cost };
        }
      }
      return best ? best.want : cur;
    }

    shoot(g, k, def, seen, along, speed, playing, dt) {
      const st = this.state[k];
      st.cool -= dt;
      st.t += dt;
      if (!playing) {
        if (st.mode !== 'idle') { g.setRot(this.side, k, 0, WIND_SLOW); st.mode = 'idle'; }
        return;
      }
      const aligned = def.men.some((m) => Math.abs(seen.y - (H / 2 + m + this.off[k])) < C.MAN_HY + R);
      const approaching = -seen.vx * this.fwd > 30; // rolling back toward this rod from the front

      if (st.mode === 'idle') {
        // A forward strike reaches a little behind the rod too, so a ball resting
        // against the back of a man is still shootable.
        const close = along > -C.KICK_BACK + 4 && (along < 45 || (approaching && along < 110));
        if (st.cool <= 0 && aligned && close && speed < this.p.maxShotSpeed) {
          st.cool = 0.35;
          if (Math.random() < this.p.shootChance) {
            st.mode = 'wind';
            st.t = 0;
            // Wind up. A ball resting behind the man would get swept backward by a fast
            // back-swing, so in that case lift the feet slowly over it.
            g.setRot(this.side, k, -1, along > 8 ? STRIKE_SPEED : WIND_SLOW);
          }
        }
      } else if (st.mode === 'wind') {
        const inZone = along > -C.KICK_BACK + 6 && along < C.KICK_FRONT - 4;
        const wound = g.rods[this.rods[k]].ang <= -0.55;
        if ((inZone && wound) || st.t > 0.9) {
          g.setRot(this.side, k, 0, STRIKE_SPEED); // swing through: strike
          st.mode = 'idle';
          st.cool = 0.3;
        }
      }
    }
  }

  Bot.LEVELS = LEVELS;
  if (typeof module !== 'undefined' && module.exports) module.exports = Bot;
  else root.FoosBot = Bot;
})(typeof self !== 'undefined' ? self : this);
