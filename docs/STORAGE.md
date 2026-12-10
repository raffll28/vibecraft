# Storage

Where Vibecraft keeps data.

## Server files (`~/.vibecraft/`)

| Path | Data | Written by |
|---|---|---|
| `hooks/vibecraft-hook` | The hook binary Claude Code runs | `vibecraft-server setup` |
| `data/events.jsonl` | Event log, one JSON event per line (append-only) | the hook |
| `data/ports.json` | Ports seen open (number, program, network or local, last seen), so the server floor can show the ones that are off | the server |
| `data/devices.json` | Devices seen on the local network (MAC, address, manufacturer, network name, last seen), so the bar can show the ones that left | the server |
| `devices-names.json` | Your register of devices, by MAC: `name` and `kind` shown in the bar, plus any notes | you; the server adds new devices and updates their `ip` |

`events.jsonl` grows with every tool call. At startup the server loads the
newest `VIBECRAFT_MAX_EVENTS` (1000) events and, once the file passes 10 MB,
rewrites it keeping only those.

Each event holds the session, its directory, the tool, a short summary of the
tool input (file name, first 300 characters of a command, line counts) and
whether it succeeded. Prompts, replies, tool output and file contents are
not recorded.

`ports.json` is rewritten only when a port appears, closes, reopens or
changes program. Ports in the kernel's ephemeral range (32768–60999 by
default: random ports a program gets for a while) aren't kept, and a port
off for 7 days is forgotten.

`devices.json` is rewritten when a device appears, changes address, leaves
or comes back, and after each network scan; a device gone for 7 days is
forgotten.

The browser stores nothing.
