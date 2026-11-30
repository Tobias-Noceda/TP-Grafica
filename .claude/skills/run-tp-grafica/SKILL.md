---
name: run-tp-grafica
description: Run, test, drive and screenshot Astillero orbital (app.html main scene and piezas.html part viewer) in headless Chrome. Use when asked to run the app, take a screenshot, check a visual change (lights, textures, shadows, parts, cameras, menu), click the Tweakpane menu, generate/complete the assembly, or look for console errors.
---

# Run Astillero orbital

Vite serves both pages and `.claude/skills/run-tp-grafica/driver.mjs` drives them in headless Chrome. It reads one
command per line from stdin and writes screenshots to `.claude/skills/run-tp-grafica/out/`. It uses Playwright
(`playwright-core`) with the system Chrome. All paths are relative to the repo root.

## Prerequisites

- Node (tested with v24).
- Google Chrome at `/usr/bin/google-chrome`. Set `CHROME=/path/to/chrome` to use another binary.
- No apt packages are needed: headless Chrome renders WebGL with SwiftShader.

## Setup (once)

```bash
npm install                                            # app deps (three, tweakpane, vite)
npm install --prefix .claude/skills/run-tp-grafica     # driver deps (playwright-core, pngjs), kept out of the app
```

## Start the dev server

The app's own `npm run dev` uses port 10001 and tries to open a browser. Check first whether it is already up, and
reuse it if so:

```bash
curl -sf -o /dev/null http://localhost:10001/app.html && echo up \
  || (nohup npx vite --port 10001 --strictPort --open false > /dev/null 2>&1 &)
timeout 30 bash -c 'until curl -sf -o /dev/null http://localhost:10001/app.html; do sleep 1; done'
```

Stop it only if you started it: `lsof -ti:10001 -sTCP:LISTEN | xargs -r kill`. If the user has their own server on
10001, use another port (`--port 10003`) and pass `BASE_URL=http://localhost:10003` to the driver.

## Run (agent path)

```bash
node .claude/skills/run-tp-grafica/driver.mjs <<'EOF'
open app
wait 8000
shot hangar
key Digit4
wait 2500
shot pilot
key Digit1
select pieces On the floor
wait 3000
shot floor-low
select shadows Off
wait 3000
shot floor-off
diff floor-low floor-off
toggle interior lights
wait 2500
shot lights-off
errors
open piezas
wait 8000
shot viewer
toggle uv checker
wait 2500
shot viewer-uv
errors
EOF
```

This script takes about 90 s. **Look at the PNGs** with the Read tool: they show what changed.

To reach the assembled ship (flight mode):

```bash
node .claude/skills/run-tp-grafica/driver.mjs <<'EOF'
open app
wait 8000
click Generate
wait 3000
click Complete
wait 6000
status
key Digit2
wait 3000
shot flight
errors
EOF
```

#### Flight

The dev build exposes `window.__astillero` (`flight()`, `finishAssembly()`, `drive(seconds, input)`). Headless, use it
instead of waiting for the crane:

```bash
node .claude/skills/run-tp-grafica/driver.mjs <<'EOF'
open app
wait 8000
click Generate
eval window.__astillero.finishAssembly()
wait 6000
key Digit6
eval JSON.stringify(window.__astillero.drive(2.6))
wait 2500
shot flight
errors
EOF
```

`finishAssembly()` mounts everything and skips the crane parking. Wait about 6 s for the ramp to open. `drive(seconds,
input)` steps the flight and returns its state. Camera 6 shows the platform front and the ramp (camera 1 looks from
the back).

Secondary, with real key input (`down` / `up`): after `click Complete` and `wait 9000`, `down KeyW`, `wait 30000`,
`up KeyW`. SwiftShader renders about 1 fps and the sim clamps dt to 0.1 s, so headless the ship only moves a few
metres. Check the full exit and flight in a real browser.

### Commands

| Command                     | Does                                                                                                  |
| --------------------------- | ----------------------------------------------------------------------------------------------------- |
| `open app` / `open piezas`  | Loads `app.html` / `piezas.html` (or any path)                                                        |
| `wait <ms>`                 | Sleeps                                                                                                |
| `key <Name>`                | Key press, Playwright names: `Digit1`…`Digit7` cameras, `KeyC`, `KeyT` gear, `KeyO` wings, `Space`    |
| `down <Name>` / `up <Name>` | Hold / release a key (flight controls), e.g. `down KeyW` then `up KeyW`                               |
| `mouse <x> <y>`             | Moves the pointer to viewport pixels (1400x850), e.g. the flight stick                                |
| `click <title>`             | Tweakpane button: `Generate`, `Complete`, `Reset`, `Pause (SPACE)`, `Open / close (O)`, `Fire`        |
| `toggle <label>`            | Tweakpane checkbox: `interior lights`, `wireframe`, `uv checker`, `normals`, `sweep only`             |
| `select <label> <option>`   | Tweakpane list, option by visible text: `shadows Off`, `speed x4`, `pieces On the floor`, `type …`    |
| `shot <name>`               | Screenshot to `out/<name>.png` (1400×850)                                                             |
| `diff <a> <b>`              | Luminance drop from shot `a` to shot `b`. Prints max / mean / pixels > 10 and writes `out/a-vs-b.png` |
| `status`                    | Prints the Assembly → status monitor                                                                  |
| `fps [ms]`                  | Rendered frames per second                                                                            |
| `eval <js>`                 | Runs JS in the page and prints the result                                                             |
| `errors`                    | Console errors and page errors so far (favicon 404 filtered)                                          |

Environment variables: `BASE_URL` (default `http://localhost:10001`), `OUT` (screenshot dir), `CHROME`, `VIEWPORT`
(default `1400x850`).

#### Landing picture (`public/landing.jpg`)

`index.html` is a static page whose background is a screenshot of the app. To regenerate it (dev server running), use
`__astillero.frame({ position, target, fov })`, which moves camera 1:

```sh
VIEWPORT=1920x1080 OUT=/tmp/land node .claude/skills/run-tp-grafica/driver.mjs <<'EOF'
open app
wait 15000
key KeyO
wait 6000
eval document.querySelectorAll('.tp-dfwv').forEach(e => e.style.display='none'); 'ok'
eval __astillero.frame({ position: [-3.5, 2.0, -9.5], target: [7, 2.6, 9], fov: 60 })
wait 6000
shot landing
EOF
ffmpeg -loglevel error -y -i /tmp/land/landing.png -q:v 4 public/landing.jpg
```

The ship sits right of centre and the dark hangar wall on the left takes the title and buttons.

## Run (human path)

`npm run dev`, then <http://localhost:10001/app.html> and `/piezas.html` in a real browser. This is the only way to
watch the full crane assembly at speed (see Gotchas).

## Gotchas

- **SwiftShader renders at about 1 fps.** The crane clamps each step to 0.1 s (`src/app/crane.js`), so headless the
  assembly hardly moves: after 15 s at ×4 it is still at "Raising · Wing L". Use `click Complete` to get the
  assembled ship, or better `eval window.__astillero.finishAssembly()`: after `click Complete` the crane stays
  "Parking" for minutes headless and the ramp only opens when it is done. A transport (a part on the hook) can't practically be screenshotted headless.
- **Wait about 8 s after `open`.** Textures and the hangar reflection capture (`captureReflections`, run when every
  texture has loaded) only appear after that. Wait about 2.5 s after a camera key or toggle: at 1 fps, a shorter wait
  captures the previous frame.
- **Tweakpane checkboxes**: clicking the label text does nothing, and the `<input>` is hidden. The driver clicks
  `.tp-ckbv_w`, so use `toggle`.
- **Shadows**: to check a shadow change, use `diff` on the same view with `shadows` Low vs Off. In `diff floor-low
floor-off`, the planet in the opening always shows up because it rotates; ignore it.
- `main.js` keeps its state in module scope, so `eval` cannot reach the scene, crane or loadout. Drive the app through
  the menu and keys.
- Pointer lock (camera 6, first person) does not work headless.

## Troubleshooting

- `locator.click: Timeout … element is not visible` on a checkbox: you targeted the `input`. Use `toggle`, which
  clicks `.tp-ckbv_w`.
- `Port 10001 is already in use` from vite: a server is already running. Reuse it, or use another port and
  `BASE_URL`.
- `Failed to load resource: 404` in the console: `/favicon.ico`, harmless. The driver filters it.
