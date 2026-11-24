// Shared constants used by both the server (physics) and the browser (rendering/input).
// World units: the playfield is W x H, x runs goal-to-goal, y runs along the rods.
(function (root) {
  'use strict';
  const W = 1000;
  const H = 560;

  const S = {
    W, H,
    BALL_R: 11,
    GOAL_HALF: 85,       // half-width of the goal mouth
    MAN_HX: 8,           // half-size of a foosman (along x / along the rod)
    MAN_HY: 14,
    // Rod sliding eases in: a quick tap nudges it, holding speeds it up.
    SLIDE_MIN: 140,      // starting slide speed (world units / s)
    SLIDE_MAX: 360,      // top slide speed after holding for SLIDE_RAMP seconds
    SLIDE_RAMP: 0.45,
    ROT_SPEED: 12,       // default turn speed for setRot (quarter turns / s)
    // Continuous swing. A rod's angle runs from -1 (feet swung all the way back, toward
    // your own goal) to +1 (all the way forward); 0 is upright.
    FOLLOW_SPEED: 40,    // how fast the host catches a rod up to the angle a player sent
    SWING_KEY_SPEED: 9,  // holding Left/Right turns the rod this fast (quarter turns / s)
    MOUSE_PX_PER_QUARTER: 70, // mouse drag distance (screen px) for a quarter turn
    LEG: 28,             // hip-to-toe length; the foot sits LEG*sin(angle) in front of the rod
    FOOT_LOW: 0.6,       // the foot is down at ball height while |angle| is below this
    SWING_MIN: 3,        // slower swings than this pass over the ball without hitting it
    HIT_REACH: 22,       // a swing hits a ball up to this far ahead of the foot...
    HIT_BEHIND: 8,       // ...or just behind it (so fast feet can't skip past the ball)
    SWING_POWER_BASE: 450, // shot speed = base + foot speed * mult, capped
    SWING_POWER_MULT: 1.5,
    SWING_POWER_MAX: 1450,
    // 360 spin: double-tap Left or Right and the rod whips all the way round that way. The
    // foot comes down from behind, so it reaches a ball sitting behind the man, and it
    // always hits harder than a normal swing.
    DOUBLE_TAP_MS: 280,  // two taps of the same arrow this close together start a spin
    SPIN_SPEED: 16,      // quarter turns / s (a full turn takes a quarter of a second)
    SPIN_POWER: 1800,    // shot speed of a spin hit
    WIN_SCORE: 5,        // default points to win; rooms can pick WIN_MIN..WIN_MAX
    WIN_MIN: 3,
    WIN_MAX: 10,
    KICK_POWER: 1100,
    KICK_ANGLE: 420,     // sideways speed added when the ball is struck off-center
    KICK_BACK: 30,       // how far behind / in front of the rod a swing can reach
    KICK_FRONT: 36,
    MAX_SPEED: 1900,     // above SPIN_POWER, so spin shots keep their extra pace
    FRICTION: 0.32,
    ROLL_DECEL: 22,
    SLOPE: 110,          // table "dish" that rolls a slow ball back toward the nearest rod
    WALL_E: 0.8,
    MAN_E: 0.35,
    BLOCK_ANGLE: 0.45,   // men only block the ball while (roughly) upright
    DEAD_TIME: 5,
  };

  // Rods in order along x. owner 0 = host (defends x = 0), owner 1 = guest (defends x = W).
  const layout = [
    [0, 'goalie', 1], [0, 'defense', 2], [1, 'attack', 3], [0, 'mid', 5],
    [1, 'mid', 5], [0, 'attack', 3], [1, 'defense', 2], [1, 'goalie', 1],
  ];
  const SPACING = { 1: 0, 2: 240, 3: 170, 5: 100 };

  S.RODS = layout.map(([owner, role, n], i) => {
    const spacing = SPACING[n];
    const span = spacing * (n - 1);
    // every rod's outermost men can reach the side walls (the goalie too, for corner balls)
    const travel = H / 2 - span / 2 - S.MAN_HY;
    const men = [];
    for (let k = 0; k < n; k++) men.push(-span / 2 + k * spacing);
    return { x: (W * (i + 0.5)) / 8, owner, role, n, spacing, travel, men };
  });

  // Each side's rods in "hand" order: [goalie, defense, midfield, attack]
  S.OWN = [[0, 1, 3, 5], [7, 6, 4, 2]];

  if (typeof module !== 'undefined' && module.exports) module.exports = S;
  else root.FOOS = S;
})(typeof self !== 'undefined' ? self : this);
