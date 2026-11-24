# Retro Foosball

Retro pixel-art 1v1 online foosball. One player creates a room and shares the 5-letter
code (or invite link), and the other joins. No accounts needed.

**Points to win:** first to 5 by default. Use the PLAY FIRST TO picker on the menu (3 to 10)
before creating a room or starting a computer game. Whoever creates the room sets it.

You can also play the computer (Easy, Normal or Hard) from the menu. Bot matches run
entirely in your browser, with no connection needed. The computer plays by your rules: it
holds one rod at a time, its other rods stay where it left them, and moving its hands to
another rod takes it a moment (longer on Easy, shorter on Hard).

**2v2:** create a 2v2 room and share the code. Up to 4 people join, and each clicks an open
spot to pick a team (Blue/Red) and a role (Defense = goalie + defense rods, Offense =
midfield + attack rods). The host can start once at least 2 people are in; any open spots
are played by Normal bots. There's also a NEUTRAL spot that isn't on either team: step into it
to free up your spot (handy when teammates want to swap roles and the other team is full).
The match can't start while anyone is standing in the neutral spot.
If someone drops out mid-game, a bot takes over their rods.
In 2v2 everyone controls one rod at a time: Left/Right swing, Up/Down slide, and A/D or the
number keys switch between your two rods (1/2 for Defense, 3/4 for Offense).

**Play it:** https://retro-foosball.vercel.app

## Controls

One rod at a time (it starts on your midfield). You can swing with the arrows or the mouse,
whichever you like, at any time.

| Action | Keys / mouse |
|---|---|
| Swing the rod back / forward | hold `←` / `→`, or hold left click and drag the mouse left / right |
| 360 spin, backward / forward | double-tap `←` / `→` |
| Slide rod up / down | `↑` / `↓` |
| Move to the rod on your left / right | `A` / `D` |
| Jump straight to a rod | `1` goalie, `2` defense, `3` midfield, `4` attack |
| Pause / resume | `P` or `Esc`, or the PAUSE button in the top-right corner |

The number for each rod is shown on a key cap under it, and the rod you're holding is lit up.
In 2v2 the keys are the same, limited to your role's two rods.

**Pausing** freezes the match for everyone in it, and anyone in the match can resume it. The
pause screen says who paused.

`M` mutes the sound.

**Swinging:** the rod turns smoothly anywhere between all the way back (feet toward your goal)
and all the way forward; it stays wherever you leave it. Holding an arrow swings quickly; with
the mouse, the faster you drag, the faster it swings.

**Shooting:** swing the foot through the ball. A hit counts when the foot is down at ball height,
moving, and passes within a few pixels of the ball. Faster swings hit harder, and the ball goes
the way the foot is moving (so a back-swing knocks it backward). Very slow swings lift over the
ball without touching it. While the men are tilted far back or forward the ball rolls under them,
so they don't block.

**360 spin:** tap `→` twice quickly (within about a quarter of a second) and the rod whips
all the way round forward, ending where it started; `←` twice spins it backward. Because the
foot goes over the top and comes down from behind, a forward spin reaches a ball sitting
*behind* your man and drives it forward, which a normal swing can't do (swinging back at it
just knocks it toward your own goal). A spin also hits about 25% harder than the hardest normal
swing. If the first tap already kicked a ball that was in front of you, the spin counts as that
kick's follow-through and brings the shot up to spin power. While it spins the men aren't
blocking, so don't spin when you need to defend.

**Sliding** eases in: a quick tap nudges the rod, and holding the key speeds it up.

You always see your own goal on the left. If the ball sits still for 5 seconds, it's re-served.

## How online play works

There's no game server. The two browsers connect directly to each other (WebRTC, via
[PeerJS](https://peerjs.com)):

- The room creator's browser runs the match and streams it to the guest at 60 fps.
- The room code is used to find each other through PeerJS's free public matchmaking
  server (`0.peerjs.com`). After that, game traffic goes player-to-player.
- If a player closes the tab or drops, the other is told within a few seconds.

Trade-offs: the room creator has zero lag while the guest has their normal ping, and a few
very strict networks (some school and office networks) can block the direct connection.

## Run it locally

```bash
npm start
```

Then open http://localhost:3000. This is just a static file server. You can test a match
with two browser windows. On localhost only, the host's page also exposes
`window.__foosDebug({ score: [9, 0], ball: [970, 280, 900, 0] })` for testing the end of a game.

## Deploy updates to Vercel

The site is the static `public/` folder (see `vercel.json`). The project is already linked
(`.vercel/`), so after changing anything run:

```bash
npx vercel@latest deploy --prod
```

## Files

- `public/client.js`: canvas renderer (640×416 scaled up with nearest-neighbour), input, menus and sound.
- `public/net.js`: peer-to-peer rooms (create/join, state streaming, rematch votes, disconnect detection).
- `public/bot.js`: the computer opponent (one rod at a time; reaction delay, rod-switch delay, aim error and shot choice per difficulty).
- `public/game.js`: the match simulation: ball, rods, blocking, kicks, spins, goals, serves, dead balls.
- `public/shared.js`: table geometry and tuning constants (kick power, slide speed, …).
- `public/vendor/peerjs.min.js`: PeerJS 1.5.4 (MIT), bundled so the site doesn't depend on a CDN.
- `server.js`: local dev server only.
