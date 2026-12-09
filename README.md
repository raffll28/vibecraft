# Vibecraft

![The Vibecraft office: a Claude Code session at its desk](public/monitor.png)

A 3D status monitor for the Claude Code sessions running in your terminals.

It's a small office: each session is a person, named after its directory, who
comes in through the door and gets a desk of their own. A light on their name
tag (and their monitor) tells you at a glance what each session needs:

| Light | Meaning | Where they are |
|---|---|---|
| 🟢 Green | Free: Claude finished, or is waiting for your next prompt | Relaxing in the lounge |
| 🟡 Yellow | Busy: processing a prompt or running tools | At their desk, typing; the monitor shows the tool and file |
| 🔴 Red | Needs you: a permission prompt, a dialog, or a question from Claude | At their desk, waving, with a red `!` above them |

Shirts tell Claude Code accounts apart: if you run accounts with their own
config directories (`alias claude-work='CLAUDE_CONFIG_DIR=~/.claude-work
claude'`), `work` sessions wear blue and `pessoal` sessions green
(`src/entities/accounts.ts`); other accounts get other colors.

Subagents are smaller colleagues who come in, work at a free desk while their
task runs, and leave. A commit or passing tests earn a little jump, a failure
a head shake. Several sessions in the same directory are told apart as `name`,
`name (2)`, `name (3)`... People walk out when their session ends.

Everything stays on your machine: a Claude Code hook records events, a local
server streams them to the page, and nothing is sent anywhere else. Events
hold only what the picture needs (tool names, file names, short commands):
never your prompts, Claude's replies, tool output or file contents.

## Requirements

- Linux (macOS should work but is untested)
- [Rust](https://rustup.rs) to build the hook and the server
- [Deno](https://deno.com) to build the frontend (no Node.js or npm)

## Setup

```bash
deno task build                                 # frontend (dist/) + Rust binaries
rust/target/release/vibecraft-server setup      # install the hook into every Claude Code config
./vibecraft.sh                                  # start the server and open the monitor
```

Use Claude Code in your terminals as usual. Sessions already running pick up
the hook after a restart.

Several Claude Code accounts are supported: `setup` registers the hook in
`$CLAUDE_CONFIG_DIR`, `~/.claude` and every `~/.claude-*` config directory
(for example `alias claude-work='CLAUDE_CONFIG_DIR=~/.claude-work claude'`).
Run it again after creating a new one.

`vibecraft-server uninstall` removes the hook (your data in `~/.vibecraft/data` is kept).

## Starting and stopping

`./vibecraft.sh` starts the server in the background (once: running it again
just opens the page) and opens http://localhost:4003. Its first run adds
**Vibecraft** to your applications menu, so afterwards you can start it with a
click or pin it to the dock. The server keeps running when the terminal is
closed; its log is `~/.vibecraft/server.log`.

To turn it off, use the ⏻ button next to the connection light, or
`./vibecraft.sh stop`. Open pages show "Vibecraft is off" and reconnect by
themselves when it starts again. Nothing is lost meanwhile: the hook keeps
recording to `~/.vibecraft/data/events.jsonl`, and the page shows the last 30
minutes when the server is back.

To run it in the foreground instead: `rust/target/release/vibecraft-server`.

## Using it

The view is fixed: the whole office, framed to fit the window, at a steady
60 fps. Right-click a person to
dismiss their session; it comes back with its next event.

The arrows in the bottom-left corner go up to the **server floor**: a rack
for each TCP port open (listening) on your computer, its screen showing the
port, the program and where it listens: green when only this computer can
reach it, orange when it's open to the network, gray when it's configured
but off right now (it was open before and stopped; the screen says since
when). A wall panel counts them. The list comes from Linux's `/proc`
(`GET /ports`), every 5 seconds while you're on that floor; the ports seen
open are remembered in `~/.vibecraft/data/ports.json` (random temporary
ports aren't, and one off for 7 days is forgotten). Programs of other users (root services) show the
usual service name for their port instead of the program.

Down from the office is the **bar**: each device on your home network
(phones, laptops, the TV, a Raspberry Pi...) is a person. The router tends
the bar, this computer sits in the VIP armchair, everyone else takes a stool
or a table. A device that joins the network walks in through the door; one
that leaves goes gray for a few minutes and then walks out. A chalkboard by
the door counts them. Name tags show, in this order, your nickname for the
device, its name on the network, or its manufacturer and the end of its
address. Nicknames go in `~/.vibecraft/devices-names.json`, by MAC address:

```json
{ "1c:af:4a:7a:41:f6": "Living room TV" }
```

The list comes from Linux's `/proc` (`GET /devices`, every 10 seconds while
you're on that floor): the network of the default route (Docker's bridges are
ignored) and the ARP table. Only devices that talked to this computer lately
are in that table, so at most every 5 minutes, and only while the bar is open,
the server sends an empty UDP packet to each address of the network (a
private /24 or smaller) for the kernel to find who answers. No ports or
services are probed. `VIBECRAFT_DEVICE_SCAN=0` turns that off (and the name
lookups with it). Devices seen are remembered in
`~/.vibecraft/data/devices.json`; one gone for 7 days is forgotten.

## Configuration

Environment variables of `vibecraft-server`, all optional:

| Variable | Default | |
|---|---|---|
| `VIBECRAFT_PORT` | 4003 | HTTP and WebSocket port |
| `VIBECRAFT_HOST` | 127.0.0.1 | Bind address (keep it local, see Security) |
| `VIBECRAFT_EVENTS_FILE` | `~/.vibecraft/data/events.jsonl` | Event log written by the hook |
| `VIBECRAFT_MAX_EVENTS` | 1000 | Events kept in memory |
| `VIBECRAFT_DIST_DIR` | `dist/` next to the repo | Built frontend |
| `VIBECRAFT_DEVICE_SCAN` | 1 | `0`: the bar only reads the ARP table (no network scan, no name lookups) |

## Security

The monitor is only for your own machine:

- The server listens on 127.0.0.1, so other devices on your network can't reach it.
- Requests must address it as `localhost` or `127.0.0.1` (the `Host` header),
  which stops DNS rebinding: a website pointing its own domain at 127.0.0.1.
- Requests that a browser marks as coming from another site (`Origin`) are
  refused, so a page you visit can't post fake events or turn the server off.
  The WebSocket only accepts the page the server itself serves.
- `GET /ports` (the server floor) lists the ports open on your computer and
  their programs' names, and `GET /devices` (the bar) the devices on your
  network; the checks above keep them to the page itself.

## Development

```bash
deno task dev     # rebuild dist/ on every change (reload the page served on :4003)
deno task test    # type check, Rust tests (unit + contract), frontend unit tests
deno task bench   # hook latency and server throughput
```

See [CLAUDE.md](CLAUDE.md) for the architecture and
[docs/RUST_MIGRATION.md](docs/RUST_MIGRATION.md) for how this fork got here.

## Credits

Fork of [vibecraft](https://github.com/nearcyan/vibecraft) by nearcyan.

## License

MIT
