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
In 2v2 everyone controls one rod at a time: Left/Right kick, Up/Down slide, and A/D or the
number keys switch between your two rods (1/2 for Defense, 3/4 for Offense).

**Play it:** https://retro-foosball.vercel.app

## Controls

One rod at a time (it starts on your midfield).

| Action | Keys |
|---|---|
| Kick left / right | `←` / `→` |
| 360 spin: a harder kick left / right | tap `←` / `→` twice quickly |
| Slide rod up / down | `↑` / `↓` |
| Move to the rod on your left / right | `A` / `D` |
| Jump straight to a rod | `1` goalie, `2` defense, `3` midfield, `4` attack |
| Pause / resume | `P` or `Esc`, or the PAUSE button in the top-right corner |

The number for each rod is shown on a key cap under it, and the rod you're holding is lit up.
In 2v2 the keys are the same, limited to your role's two rods.

**Pausing** freezes the match for everyone in it, and anyone in the match can resume it. The
pause screen says who paused.

`M` mutes the sound.

**Kicking:** each press kicks that way. The men's feet flick out and go straight back to
upright (they never stay turned), and a ball within a man's reach is hit left or right.
Right (`→`) shoots toward the other goal; left knocks the ball back toward your
own end. Time it as the ball reaches your man. A kick also catches a ball that rolls in during
the next tenth of a second. Each rod can kick again after 0.2 s. Outside of a spin your men are
always upright, so they always block.

**360 spin:** press the same kick key twice within about a quarter of a second. The first press
kicks as usual; the second whips the rod all the way round that way and kicks about 30% harder
than a normal kick (right twice = a power shot at their goal, left twice = a hard clearance
back). If the first press already sent the ball on its way, the spin tops that shot up to spin
power, as long as the ball hasn't touched anything yet. The price: the spin takes a quarter of
a second, the men don't block while they're turned over, and that rod can't kick again until
0.2 s after the spin ends.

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
