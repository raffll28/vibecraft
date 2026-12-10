# Vibecraft - Technical Documentation

Notes for AI assistants working on this codebase.

## Project Purpose

Vibecraft is a 3D status monitor for the Claude Code sessions a user runs in
their terminals, drawn as a small office. Each session is a person (named
after its working directory) who comes in through the door and gets a desk:
they type there while Claude works, relax in the lounge when it's free, and
wave with a red "!" when it needs the user. A traffic light on their name tag
and monitor shows the same: free, busy, or needs the user.

It only watches. Sessions are never created or driven from the browser.

Upstairs (the arrows bottom-left) is the server floor: a rack per TCP port
open on the computer, from `GET /ports`. Downstairs is the bar: a person per
device on the local network, from `GET /devices`.

## Architecture

```
Claude Code → vibecraft-hook (Rust) → ~/.vibecraft/data/events.jsonl
                     │                         │ (inotify)
                     └── POST /event ──→ vibecraft-server (Rust) ──WebSocket──→ browser (Three.js)
```

1. **Claude Code** runs `~/.vibecraft/hooks/vibecraft-hook` for every hook event
   (PreToolUse, PostToolUse, Stop, SubagentStop, SessionStart, SessionEnd,
   UserPromptSubmit, Notification, PreCompact), registered by
   `vibecraft-server setup` (in every Claude Code config dir: `$CLAUDE_CONFIG_DIR`,
   `~/.claude`, `~/.claude-*`).
2. **The hook** turns the hook JSON into a vibecraft event, appends it to
   `events.jsonl`, and POSTs it to the server.
3. **The server** dedupes events (they arrive through both paths), adds tool
   durations, keeps the last 1000 in memory, and broadcasts them over WebSocket.
4. **The browser** brings a person into the office per session and animates them.

Deno is only a development tool (type check, bundle, frontend tests). Running
needs just the two Rust binaries and `dist/`. There is no Node.js or npm.

## Repository Layout

| Path | What |
|---|---|
| `rust/vibecraft-hook` | The Claude Code hook (single binary, serde_json only) |
| `rust/vibecraft-server` | HTTP + WebSocket server, events file watcher, `setup`/`uninstall` |
| `rust/vibecraft-core` | Event log (dedupe, durations, history) and origin/path validation |
| `rust/vibecraft-testkit` | Test/benchmark helpers: temp HOME, server and hook runners, HTTP and WebSocket clients |
| `src/` | Frontend (TypeScript + Three.js), bundled by `deno bundle` into `dist/` |
| `shared/` | Types and defaults used by the frontend |
| `tests/unit/` | Frontend unit tests (`deno test`) |
| `deno.json` | Tasks, the `three` import (npm:, cached by Deno), compiler options |
| `vibecraft.sh` | Launcher: starts the server in the background once, opens the page, adds a `.desktop` entry; `stop` turns it off |

## Rust Side

All three crates depend only on `serde_json` (the server also uses its
`preserve_order` feature, so `setup` rewrites `~/.claude/settings.json`
without reordering keys). HTTP/1.1, the WebSocket protocol (SHA-1 handshake,
framing) and inotify (direct libc FFI) are hand-written in
`vibecraft-server`; keep it that way rather than adding crates.

**Server** (`vibecraft-server/src`):
- `main.rs`: startup (loads events, compacts the file past 10 MB), the events
  file watcher, the connection loop (refuses a `Host` other than
  localhost/127.0.0.1: DNS rebinding), the WebSocket client lifecycle, and
  `stop()` after `POST /shutdown` (close code 4000 to every page, then exit).
- `routes.rs`: `POST /event`, `GET /health`, `POST /shutdown` (the page's
  power button), `GET /ports`, static files from `dist/`. Requests carrying a non-localhost
  `Origin` get 403 (CSRF; the hook sends no Origin). No CORS: the only browser
  client is the page this server serves, and the WebSocket only accepts
  localhost origins (`validation::is_origin_allowed`).
- `ports.rs`: `GET /ports` → `{ports: [{port, addresses, exposed, pid,
  process, active, lastSeen?}]}`: LISTEN sockets of /proc/net/tcp{,6},
  merged per port, the process found through /proc/<pid>/fd socket links
  (null for other users' processes). `exposed` = bound to anything but
  loopback. Ports seen open are remembered (`remember()`, kept in
  `data/ports.json` next to the events file, written only on changes): a
  closed one is listed with `active: false` (the gray "disabled" status).
  Ephemeral-range ports aren't remembered; 7 days off and it's forgotten.
- `devices.rs`: `GET /devices` → `{interface, network, gateway, scan,
  scanning, scannedAt, devices: [{mac, ip, vendor, name, nickname, kind,
  role, online, lastSeen, privateMac}]}`. The default route's interface
  (`/proc/net/route`; docker bridges ignored), this computer (own IP via a
  connected UDP socket, MAC from /sys), and `/proc/net/arp`. A background
  scan at most every `SCAN_EVERY_MS` (only when `/devices` is asked):
  an empty UDP datagram to port 9 of every address of a private /24-or-smaller
  network makes the kernel ARP them; then manufacturers (`oui.txt`, streamed,
  only for new MACs), reverse DNS (`getnameinfo` FFI) and a save. Remembered
  in `data/devices.json` (`observe()`; 7 days gone → forgotten); `guess_kind()` by manufacturer.
  `~/.vibecraft/devices-names.json` is the user's register by MAC
  (`{name, kind, ip, ...notes}`; `parse_nicknames()`): a MAC already in it
  is the same device and only gets its new `ip`, a new one is added with
  `name: null` (`register()`, on every `/devices`; never rewritten while
  it isn't valid JSON). Its `name` and `kind` override the guesses.
  `VIBECRAFT_DEVICE_SCAN=0` (the testkit sets it) only reads the ARP table.
- `state.rs`: config from env vars, shared state behind a mutex, broadcast.
  Each WebSocket client has a writer thread fed by a bounded queue
  (`CLIENT_QUEUE_FRAMES`); a client that falls behind is disconnected.
- `setup.rs`: installs the hook binary and registers it for all events.

On connect a client gets `connected`, then `history` (events from the last
30 minutes, at most 50). Afterwards: `event`.
The server ignores anything clients send.

**Hook** (`vibecraft-hook/src`): `event.rs` maps hook input to events that
carry only what the frontend uses: session, cwd, account, tool, a summary of
the tool input (short fields truncated to 300 characters, line counts
instead of contents, todo count), success, and the notification type.
`account` is the name of the session's Claude Code config directory, from
`CLAUDE_CONFIG_DIR` (which Claude Code passes to hooks): `~/.claude-work` →
`work`; omitted for the default `~/.claude` (`account_from_config_dir`). The
testkit removes `CLAUDE_CONFIG_DIR` from the hook's environment, so tests run
inside a Claude Code session stay deterministic. Prompts,
responses, tool output and file contents are never recorded; unknown hook
events are skipped. `notify.rs` is a bounded synchronous POST. If the
frontend needs another field, add it to `summarize_input()` /
`ToolInputSummary` (`shared/types.ts`) together.

## Frontend

### Session status (traffic light)

`src/events/zoneStatus.ts` is the single rule for a session's status, with
unit tests in `tests/unit/zoneStatus.test.ts`:

| Status | Light | Events | Person |
|---|---|---|---|
| `idle` | green | `stop`, `session_start`, notification `idle_prompt` | goes to the lounge after `LOUNGE_DELAY_MS` |
| `working` | yellow | prompt, tool use, `subagent_stop`, `pre_compact` | at the desk, thinking or typing |
| `attention` | red | notification `permission_prompt`/`elicitation_dialog`, `AskUserQuestion` tool | at the desk, waving, red `!` bubble |

`events/handlers/zoneHandlers.ts` applies it through
`OfficeSession.setStatus()`, which moves the person and redraws their name
tag and monitor (`STATUS_LIGHT`).

### Sessions (`src/main.ts`, `entities/OfficeSession.ts`)

- `getOrCreateSession()` creates an `OfficeSession` on a session's first
  recent event (older than `DEFAULTS.SESSION_MAX_AGE_MS` is ignored), named
  by `sessionNameFor()`: the directory name, or `name (2)`, `name (3)`...
  while other live sessions use it. Shirt color by the event's `account`
  (`entities/accounts.ts`): `work` blue, `pessoal` green, others take
  `OTHER_COLORS` in turn; a session first seen without an account (events
  from before the hook reported it) is recolored by the first event that has
  one (`recolor()`). It claims a desk for the session's
  lifetime (`OfficeScene.claimDesk`); with all 12 taken, the person stays
  where they are.
- The history sent on connect is replayed with `EventContext.instant`:
  people are placed without walking, and notifications/reactions are skipped.
- `session_end` (or right-click → Dismiss) makes the person (and subagents)
  walk out the door (`leave()`); a dismissed session comes back with its next
  event.
- Subagents (`Task`/`Agent` tool, by `toolUseId`): smaller people in the
  session's color who take a free desk (or a lounge spot) until the tool's
  `post_tool_use`.
- `Walker.go()` only starts routes from places: a new destination chosen
  mid-walk is taken once the current walk ends.

### EventBus

Events are dispatched to focused handler modules (registered in this order):

```
handleEvent(event) → eventBus.emit(type, event, context)
  ├─ zoneHandlers.ts         → status: desk / lounge / waving
  ├─ characterHandlers.ts    → thinking or typing, and the monitor's text
  ├─ subagentHandlers.ts     → subagents in and out
  ├─ notificationHandlers.ts → floating text above the person
  └─ animationHandlers.ts    → reactions (jump on commit/tests passing, head shake on failures)
```

`EventContext` gives handlers `scene` (`OfficeScene`), `session`
(`OfficeSession`) and `instant`. To add a handler, create
`src/events/handlers/myHandlers.ts` with a `registerMyHandlers()` that calls
`eventBus.on(type, (event, ctx) => ...)`, and call it from
`handlers/index.ts`. New event types go in `EventTypeMap` (`EventBus.ts`).

### Office layout (`src/scene/office/layout.ts`)

Pure data and math, unit tested in `tests/unit/layout.test.ts`. The room is
24×18 m (x right, z towards the camera); back wall with the door at
z = -9, left wall at x = -12, front and right open. Two desk pods of 2×3
(`DESKS`), lounge spots (`LOUNGE_SPOTS`: sofa, armchair, beanbags, coffee
machine), and `DOOR_PATH`. Every place has a `path` from the hub (0, 0) along
walkways that furniture keeps clear of (spine x = 0, lanes z = -6.4 / 0 /
6.4, lounge lanes); `route(fromPath, toPath)` joins two of them, drops the
shared part and straightens collinear points. Moving furniture means
checking the walkways still clear it.

### Characters (`entities/Worker.ts`)

A stylized person: head and torso in one merged mesh, a mesh per limb, one
shared vertex-colored material, a blob shadow, a name tag and a `!` bubble
(sprites with `sizeAttenuation: false`, constant size on screen). Drawn at
`BASE_SCALE` (oversized next to furniture, so they read from afar); seat
heights are in world units. `walk(points, arrival)`, `place()`,
`setActivity('idle' | 'thinking' | 'typing' | 'attention')`,
`react('celebrate' | 'shake')`, `vanish()`. Poses ease towards their targets
every frame.

### Scene (`scene/OfficeScene.ts`, `scene/office/`)

- `room.ts` builds the room with `Builder.ts`, which merges every static part
  per finish (`matte`, `satin`, `metal`, `fabric`, `glow`, `glass`) into one
  mesh with vertex colors: the whole room is a handful of draw calls. Only
  the door leaf and the 12 monitor screens (canvas textures, redrawn only
  when their content changes: `setScreen`) are separate.
- `textures.ts`: canvas textures (wood floor, screens, name tags, sign, blob
  shadow). No image files.
- Look: warm `PALETTE`, ACES tone mapping, `RoomEnvironment` prefiltered
  once with PMREM, warm sun through the left windows plus hemisphere and a
  cool fill.
- Fixed on purpose, so every frame costs the same (the user's decision: no
  camera controls, no variable frame rate):
  - The camera never moves. `fitCamera()` frames the current floor's room
    (centered, `VIEW_MARGIN` of the screen) along `VIEW_DIRECTION`
    (`scene/view.ts`), again only on resize or a floor change.
    There are no orbit/zoom/focus/follow controls; the only mouse action is
    right-click → Dismiss.
  - A steady 60 fps on any display: `FramePacer` (`scene/framePacer.ts`, unit
    tested in `tests/unit/framePacer.test.ts`) skips early refreshes on
    120/144 Hz displays and advances the simulation in fixed 1/60 s steps
    (`step()`), so animations run at the same speed everywhere.
- Performance: the sun's shadow map is rendered ONCE
  (`shadowMap.autoUpdate = false`): furniture never moves and people use blob
  shadows. Re-render it (`shadowMap.needsUpdate = true`) if static furniture
  ever changes. No antialiasing, pixel ratio ≤ 1.5. About 33 draw calls with
  one session, ~8 more per person.
- `ZoneNotifications.ts`: floating text per session (`showForTool()`); it
  keeps the registered position vector, so it follows the person.
- Floors (`scene/floors.ts`: `FLOORS` bottom to top with their number,
  `START_FLOOR` = the office; `tests/unit/floors.test.ts`): the bar
  (`bar/BarFloor.ts`), the office group (room, people, their notifications)
  and `servers/ServerFloor.ts`, the same place and camera, only one visible.
  `OfficeScene` holds a `Floor` per entry (group, corners to frame, update,
  onShow); switching re-renders the shadow map once, behind a 180 ms fade.
  `setupFloors()` in `main.ts` polls each floor's feed only while it's shown
  (`/ports` every 5 s, `/devices` every 10 s, sooner while a scan runs).
  Office people keep living while another floor is shown; the bar freezes
  and settles everyone without walking when shown again (`onShow`).
- Bar floor: `bar/layout.ts` (pure, `tests/unit/barLayout.test.ts`: places
  inside the room, routes clear of `furniture()`): bartender, VIP armchair,
  6 stools, 4 tables × 2 chairs, 6 standing spots, all with a `path` from the
  hub, joined by the office's `route()`. `SEAT_ORDER` alternates stools and
  tables so name tags don't pile up. `bar/devices.ts` (pure,
  `tests/unit/barDevices.test.ts`): `/devices` validation, `barGuests()`
  (online only: one that leaves walks out), `deviceLabel()` (name and
  address end, `Living room TV .12`; the router just its name, this
  computer `host.<end>`),
  colors, `assignPlaces()` (router → bartender, this computer → VIP, people
  keep their seat). Name tags that overlap on screen are stacked every frame
  (`entities/tagStack.ts`, `tests/unit/tagStack.test.ts`): the person nearest
  the camera keeps theirs, the ones behind lift above it on a stem
  (`Worker.tagBox()` / `setTagLift()`). `bar/room.ts` builds it with the Builder; the chalkboard
  by the door is a canvas redrawn only when its text changes.
- Server floor: smaller room (`SERVER_ROOM`) so it frames closer; 18 racks
  (6 per row, spaced wide for big screens on tall stands), filled front row
  first, ports in use before the ones that are off (`rackOrder`). Status
  per screen (`portStatus`): green local, orange exposed, gray off. The wall
  panel is at the right end of the back wall, clear of the screens. Their screens face the camera exactly (lookAt of
  `VIEW_DIRECTION`, top edge level) and are ONE mesh over ONE canvas atlas,
  redrawn only when the ports change; LEDs are one InstancedMesh blinking
  only on that floor. Labels and `/ports` validation: `servers/ports.ts`
  (`tests/unit/ports.test.ts`).

## Commands

| Command | |
|---|---|
| `deno task build` | Frontend (`dist/`) and Rust release binaries |
| `./vibecraft.sh` / `./vibecraft.sh stop` | Start the server in the background and open the page / stop it (log: `~/.vibecraft/server.log`) |
| `deno task check` | Type check the frontend and its tests |
| `deno task test` | Frontend build (type check), `cargo test`, then the frontend unit tests |
| `deno task test:rust` / `test:unit` | One side |
| `deno task dev` | Rebuild `dist/` on every change; the server on :4003 serves it (reload the page) |
| `deno task bench` | Hook latency, server startup/throughput/fan-out/memory |

Relative imports carry their `.ts` extension (Deno resolves files exactly).
`deno.lock` pins `three` and `@types/three`.

`cargo test` (in `rust/`) runs the unit tests, the JSON fixtures
(`vibecraft-core/tests/fixtures/`) and the contract tests
(`vibecraft-hook/tests/contract.rs`, `vibecraft-server/tests/{events,http}.rs`).
The contract tests run the binaries as black boxes in a temp `HOME`, so they
never touch `~/.vibecraft`: the hook gets its input on a socket stdin, like
Claude Code gives it, and the server is driven over HTTP and WebSocket
(`vibecraft-testkit`). The benchmarks are the `hook_bench` and `server_bench`
examples.

## Data

`~/.vibecraft/data/events.jsonl` (hook). The browser stores nothing. See
[docs/STORAGE.md](docs/STORAGE.md).
