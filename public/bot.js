// Computer opponent. It plays by a player's rules: it has its hands on ONE rod at a time.
// Only that rod slides or swings (through the same setOffsets/setRot calls a human player's
// inputs use); the others stay exactly where it left them, and moving its hands to another
// rod takes a moment.
//
// How it plays:
//  - It "sees" the ball a fraction of a second late (reaction time) and aims with some error.
//  - It goes to the rod that matters most right now: the first of its rods an incoming ball
//    will reach (if it can still get a man there), the rod a loose ball is rolling to, or
//    else its nearest rod between the ball and its own goal.
//  - That rod slides to line a man up with where the ball will cross it, or out of the way
//    when the bot's own shot is coming through from behind.
//  - When a slow ball sits or rolls in front of a man, it tilts back and snaps upright to shoot.
//  - Between points it uses the pause to re-centre its goalie and defense, one after the other.
(function (root) {
  'use strict';
  const C = typeof module !== 'undefined' && module.exports ? require('./shared.js') : root.FOOS;
  const { W, H } = C;
  const R = C.BALL_R;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const STRIKE_SPEED = 10;  // quarter turns / s, about a human's held-arrow swing
  const WIND_SLOW = 2.5;    // below SWING_MIN, so it can't hit anything

  // switchDelay: seconds it takes to move its hands to a different rod.
  const LEVELS = {
    easy:   { label: 'EASY',   delay: 0.30, speed: 0.45, aim: 34, shootChance: 0.45, maxShotSpeed: 260, switchDelay: 0.45 },
    normal: { label: 'NORMAL', delay: 0.16, speed: 0.70, aim: 16, shootChance: 0.85, maxShotSpeed: 360, switchDelay: 0.28 },
    hard:   { label: 'HARD',   delay: 0.07, speed: 0.95, aim: 6,  shootChance: 1.0,  maxShotSpeed: 480, switchDelay: 0.15 },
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
      this.mine = (rods || [0, 1, 2, 3]).slice().sort((a, b) => a - b); // goalie-most first
      this.reset();
    }

    reset() {
      this.off = [0, 0, 0, 0];
      this.state = [0, 1, 2, 3].map(() => ({ mode: 'idle', t: 0, cool: 0 }));
      this.hist = [];
      this.err = [0, 0, 0, 0];
      this.errT = 0;
      this.synced = false;
      // The one rod it is holding. Starts where a player does: midfield (or a defender's front rod).
      this.active = this.mine.includes(2) ? 2 : this.mine[this.mine.length - 1];
      this.switchT = -1; // counts down to its next change of rod (< 0: staying put)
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
      const speed = Math.hypot(seen.vx, seen.vy);
      const ownShot = playing && seen.vx * this.fwd > 350; // ball flying toward the opponent's goal
      for (const st of this.state) { st.cool -= dt; st.t += dt; }

      this.changeRod(g, seen, playing, dt);

      // Everything below happens on the one rod it's holding.
      const k = this.active;
      const def = C.RODS[this.rods[k]];
      const along = (seen.x - def.x) * this.fwd; // + means the ball is in front of this rod
      let want = 0;                              // between points: straighten the rod up
      if (g.phase !== 'goal') {
        const ty = this.crossY(def, seen, playing) + this.err[k];
        const dodge = ownShot && along < -15 && def.n > 1;
        want = dodge ? this.gapFor(def, ty, this.off[k]) : this.manFor(def, ty, this.off[k]);
      }
      const maxStep = this.slideSpeed() * dt;
      this.off[k] += clamp(want - this.off[k], -maxStep, maxStep);
      this.shoot(g, k, def, seen, along, speed, playing);
      g.setOffsets(this.side, this.off.slice(), [k]);
    }

    slideSpeed() { return C.SLIDE_MAX * this.p.speed; }

    // Where the ball will cross rod `def` (its current height if it isn't heading there).
    crossY(def, seen, playing) {
      const dx = def.x - seen.x;
      if (playing && Math.abs(seen.vx) > 60 && Math.sign(dx) === Math.sign(seen.vx)) {
        return reflectY(seen.y + seen.vy * (dx / seen.vx));
      }
      return seen.y;
    }

    // Move its hands to the rod it wants, after a beat, and never in the middle of a swing
    // (that would leave the rod tilted and not blocking).
    changeRod(g, seen, playing, dt) {
      const want = this.wantRod(g, seen, playing);
      if (want === this.active) { this.switchT = -1; return; }
      if (this.switchT < 0) this.switchT = this.p.switchDelay;
      this.switchT -= dt;
      const rod = g.rods[this.rods[this.active]];
      const busy = this.state[this.active].mode !== 'idle' || Math.abs(rod.ang - rod.tgt) > 0.02;
      if (this.switchT > 0 || busy) return;
      this.active = want;
      this.switchT = -1;
    }

    // The rod a player would grab right now.
    wantRod(g, seen, playing) {
      const mine = this.mine;
      const xOf = (k) => C.RODS[this.rods[k]].x;

      if (g.phase === 'goal') {
        for (const k of mine) if (k < 2 && Math.abs(this.off[k]) > 8) return k;
        return this.active;
      }

      const v = playing ? -seen.vx * this.fwd : 0; // ball speed toward its own goal
      if (v > 150) {
        // Incoming: the first rod the ball will reach that it can still get a man onto.
        for (let i = mine.length - 1; i >= 0; i--) {
          const k = mine[i];
          const d = (seen.x - xOf(k)) * this.fwd;
          if (d < 12) continue; // the ball is already past this rod
          const def = C.RODS[this.rods[k]];
          const slide = Math.abs(this.manFor(def, this.crossY(def, seen, playing), this.off[k]) - this.off[k]);
          const need = (k === this.active ? 0 : this.p.switchDelay) + (0.6 * slide) / this.slideSpeed();
          if (d / v > need) return k;
        }
        // Too quick for any of them: stay if this rod is still in the way, else fall back.
        if ((seen.x - xOf(this.active)) * this.fwd >= 12) return this.active;
        return (seen.x - xOf(mine[0])) * this.fwd > 0 ? mine[0] : this.active;
      }

      // Loose or outgoing ball: go by where it will be in a moment.
      const px = clamp(seen.x + (playing ? seen.vx * 0.3 : 0), 0, W);
      const holding = this.rods[this.active];
      let near = 0, nd = Infinity;
      for (let ri = 0; ri < 8; ri++) {
        const d = Math.abs(C.RODS[ri].x - px) - (ri === holding ? 25 : 0); // a little stickiness
        if (d < nd) { nd = d; near = ri; }
      }
      const k = this.rods.indexOf(near);
      if (mine.includes(k)) return k; // it's coming to one of its own rods
      // Someone else's rod has it: cover with its nearest rod between the ball and its own goal.
      let pick = mine[0];
      for (const m of mine) if ((px - xOf(m)) * this.fwd > 0) pick = m;
      return pick;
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

    shoot(g, k, def, seen, along, speed, playing) {
      const st = this.state[k];
      // A rod found tilted (one a player who left was holding, say) gets stood back up,
      // slowly enough that the feet pass over the ball.
      const tilted = g.rods[this.rods[k]].tgt !== 0;
      if (!playing) {
        if (st.mode !== 'idle' || tilted) { g.setRot(this.side, k, 0, WIND_SLOW); st.mode = 'idle'; }
        return;
      }
      if (st.mode === 'idle' && tilted) g.setRot(this.side, k, 0, WIND_SLOW);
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
