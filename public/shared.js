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
    // Kicks: a key press flicks the men's feet out and straight back to upright.
    KICK_WINDOW: 0.1,    // seconds a kick can catch the ball (so it can meet a ball rolling in)
    KICK_COOLDOWN: 0.2,  // minimum time between kicks on the same rod
    FLICK_TIME: 0.14,    // length of the feet-out-and-back animation
    FLICK_ANGLE: 0.42,   // how far the feet flick out (kept low so the men still block)
    // 360 spin: press the same kick key twice quickly and the rod whips all the way round
    // that way, kicking harder than a normal kick.
    DOUBLE_TAP_MS: 280,  // two presses this close together make a spin
    SPIN_SPEED: 16,      // quarter turns / s (a full turn takes a quarter of a second)
    SPIN_POWER: 1450,    // shot speed of a spin kick (a normal kick is KICK_POWER)
    SPIN_COOLDOWN: 0.2,  // after a spin ends, how long before that rod can kick or spin again
    WIN_SCORE: 5,        // default points to win; rooms can pick WIN_MIN..WIN_MAX
    WIN_MIN: 3,
    WIN_MAX: 10,
    KICK_POWER: 1100,
    KICK_ANGLE: 420,     // sideways speed added when the ball is struck off-center
    KICK_BACK: 30,       // how far behind / in front of the rod a swing can reach
    KICK_FRONT: 36,
    MAX_SPEED: 1500,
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
