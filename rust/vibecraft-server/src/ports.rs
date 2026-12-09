//! `GET /ports`: the TCP ports open (listening) on this computer, for the
//! server floor. Read from Linux's /proc, no tools or crates:
//!
//! - /proc/net/tcp and /proc/net/tcp6 list the sockets; state 0A is LISTEN
//! - each socket's inode leads to its process through /proc/<pid>/fd links
//!   (`socket:[inode]`); processes of other users can't be read, so their
//!   ports have no process name
//!
//! A port bound to a loopback address is reachable only from this computer;
//! bound to any other address (0.0.0.0, ::, a LAN IP) it's reachable from the
//! network: `exposed`.
//!
//! Ports seen open are remembered (`ports.json` next to the events file):
//! one that stops listening stays in the list with `active: false`, a
//! configured service that is off right now. Ports in the kernel's ephemeral
//! range (random ports programs get for a while) aren't remembered, and a
//! port off for `FORGET_AFTER_MS` is forgotten.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::path::Path;
use std::sync::Mutex;

use serde_json::{Value, json};

/// A listening socket from /proc/net/tcp{,6}
#[derive(Debug, PartialEq)]
pub struct Socket {
    pub address: IpAddr,
    pub port: u16,
    pub inode: u64,
}

/// TCP state LISTEN in /proc/net/tcp
const LISTEN: &str = "0A";

/// Decode /proc's hex address: IPv4 is one little-endian 32-bit word, IPv6
/// four of them
fn parse_address(hex: &str) -> Option<IpAddr> {
    let words = (0..hex.len() / 8)
        .map(|i| u32::from_str_radix(hex.get(i * 8..i * 8 + 8)?, 16).ok())
        .collect::<Option<Vec<u32>>>()?;
    match words.as_slice() {
        [a] => Some(IpAddr::V4(Ipv4Addr::from(a.swap_bytes()))),
        [a, b, c, d] => {
            let mut bytes = [0u8; 16];
            for (i, w) in [a, b, c, d].iter().enumerate() {
                bytes[i * 4..i * 4 + 4].copy_from_slice(&w.to_le_bytes());
            }
            Some(IpAddr::V6(Ipv6Addr::from(bytes)))
        }
        _ => None,
    }
}

/// Listening sockets in the text of /proc/net/tcp or /proc/net/tcp6
pub fn parse_proc_net(text: &str) -> Vec<Socket> {
    text.lines()
        .skip(1) // header
        .filter_map(|line| {
            let fields: Vec<&str> = line.split_whitespace().collect();
            // sl local rem st tx:rx tr:when retrnsmt uid timeout inode
            if fields.len() < 10 || fields[3] != LISTEN {
                return None;
            }
            let (addr, port) = fields[1].split_once(':')?;
            Some(Socket {
                address: parse_address(addr)?,
                port: u16::from_str_radix(port, 16).ok()?,
                inode: fields[9].parse().ok()?,
            })
        })
        .collect()
}

/// Reachable only from this computer
fn is_loopback(address: &IpAddr) -> bool {
    match address {
        IpAddr::V4(a) => a.is_loopback(),
        IpAddr::V6(a) => a.is_loopback() || a.to_ipv4_mapped().is_some_and(|v4| v4.is_loopback()),
    }
}

/// Process (pid, name) owning each of `inodes`, from /proc/<pid>/fd links
fn processes_for(inodes: &HashSet<u64>) -> HashMap<u64, (u32, String)> {
    let mut found = HashMap::new();
    let Ok(procs) = fs::read_dir("/proc") else {
        return found;
    };
    for entry in procs.flatten() {
        if found.len() == inodes.len() {
            break;
        }
        let Some(pid) = entry
            .file_name()
            .to_str()
            .and_then(|s| s.parse::<u32>().ok())
        else {
            continue;
        };
        // Other users' processes: permission denied, skipped
        let Ok(fds) = fs::read_dir(entry.path().join("fd")) else {
            continue;
        };
        for fd in fds.flatten() {
            let Ok(target) = fs::read_link(fd.path()) else {
                continue;
            };
            let inode = target
                .to_str()
                .and_then(|t| t.strip_prefix("socket:["))
                .and_then(|t| t.strip_suffix(']'))
                .and_then(|t| t.parse::<u64>().ok());
            if let Some(inode) = inode.filter(|i| inodes.contains(i)) {
                let name = fs::read_to_string(entry.path().join("comm"))
                    .map(|c| c.trim().to_string())
                    .unwrap_or_default();
                found.entry(inode).or_insert((pid, name));
            }
        }
    }
    found
}

/// One entry per port (IPv4 and IPv6 sockets on the same port merged),
/// sorted by port
pub fn summarize(sockets: &[Socket], processes: &HashMap<u64, (u32, String)>) -> Vec<Value> {
    let mut by_port: BTreeMap<u16, Vec<&Socket>> = BTreeMap::new();
    for socket in sockets {
        by_port.entry(socket.port).or_default().push(socket);
    }
    by_port
        .into_iter()
        .map(|(port, sockets)| {
            let mut addresses: Vec<String> =
                sockets.iter().map(|s| s.address.to_string()).collect();
            addresses.sort();
            addresses.dedup();
            let exposed = sockets.iter().any(|s| !is_loopback(&s.address));
            let process = sockets.iter().find_map(|s| processes.get(&s.inode));
            json!({
                "port": port,
                "addresses": addresses,
                "exposed": exposed,
                "pid": process.map(|(pid, _)| *pid),
                "process": process.map(|(_, name)| name.clone()),
                "active": true,
            })
        })
        .collect()
}

/// A port seen open before
#[derive(Debug, Clone, PartialEq)]
pub struct Remembered {
    pub process: Option<String>,
    pub exposed: bool,
    /// Last time it was seen open (ms since the epoch)
    pub last_seen_ms: u64,
    /// Open at the last scan
    pub open: bool,
}

/// Off this long, a remembered port is forgotten
pub const FORGET_AFTER_MS: u64 = 7 * 24 * 60 * 60 * 1000;

/// Linux's default ephemeral port range, when /proc doesn't say
const EPHEMERAL_DEFAULT: (u16, u16) = (32768, 60999);

fn ephemeral_range() -> (u16, u16) {
    fs::read_to_string("/proc/sys/net/ipv4/ip_local_port_range")
        .ok()
        .and_then(|t| {
            let mut it = t.split_whitespace().map(|n| n.parse::<u16>().ok());
            Some((it.next()??, it.next()??))
        })
        .unwrap_or(EPHEMERAL_DEFAULT)
}

/// Add the remembered ports that are off to `open` (entries from
/// `summarize`), and remember the open ones. Returns every port, sorted, and
/// whether `known` changed in a way worth saving (a port appeared, closed,
/// reopened, changed program, or was forgotten).
pub fn remember(
    open: Vec<Value>,
    known: &mut BTreeMap<u16, Remembered>,
    now_ms: u64,
    ephemeral: (u16, u16),
) -> (Vec<Value>, bool) {
    let mut changed = false;
    let mut open_ports = HashSet::new();
    for entry in &open {
        let Some(port) = entry["port"].as_u64().and_then(|p| u16::try_from(p).ok()) else {
            continue;
        };
        open_ports.insert(port);
        if (ephemeral.0..=ephemeral.1).contains(&port) {
            continue;
        }
        let now = Remembered {
            process: entry["process"].as_str().map(str::to_string),
            exposed: entry["exposed"].as_bool().unwrap_or(false),
            last_seen_ms: now_ms,
            open: true,
        };
        match known.get(&port) {
            Some(before)
                if before.open
                    && before.process == now.process
                    && before.exposed == now.exposed => {}
            _ => changed = true,
        }
        known.insert(port, now);
    }
    let before = known.len();
    known.retain(|port, r| {
        open_ports.contains(port) || now_ms.saturating_sub(r.last_seen_ms) < FORGET_AFTER_MS
    });
    changed |= known.len() != before;

    let mut all = open;
    for (port, r) in known.iter_mut() {
        if open_ports.contains(port) {
            continue;
        }
        if r.open {
            r.open = false;
            changed = true;
        }
        all.push(json!({
            "port": port,
            "addresses": [],
            "exposed": r.exposed,
            "pid": null,
            "process": r.process,
            "active": false,
            "lastSeen": r.last_seen_ms,
        }));
    }
    all.sort_by_key(|p| p["port"].as_u64());
    (all, changed)
}

fn load_known(path: &Path) -> BTreeMap<u16, Remembered> {
    let Ok(text) = fs::read_to_string(path) else {
        return BTreeMap::new();
    };
    let Ok(Value::Object(ports)) = serde_json::from_str::<Value>(&text).map(|v| v["ports"].clone())
    else {
        return BTreeMap::new();
    };
    ports
        .iter()
        .filter_map(|(port, r)| {
            Some((
                port.parse().ok()?,
                Remembered {
                    process: r["process"].as_str().map(str::to_string),
                    exposed: r["exposed"].as_bool().unwrap_or(false),
                    last_seen_ms: r["lastSeen"].as_u64()?,
                    open: r["open"].as_bool().unwrap_or(false),
                },
            ))
        })
        .collect()
}

fn save_known(path: &Path, known: &BTreeMap<u16, Remembered>) {
    let ports: serde_json::Map<String, Value> = known
        .iter()
        .map(|(port, r)| {
            (
                port.to_string(),
                json!({ "process": r.process, "exposed": r.exposed, "lastSeen": r.last_seen_ms, "open": r.open }),
            )
        })
        .collect();
    if let Some(dir) = path.parent() {
        let _ = fs::create_dir_all(dir);
    }
    // Written whole to a temp file, then renamed: never left half-written
    let tmp = path.with_extension("json.tmp");
    if fs::write(&tmp, json!({ "ports": ports }).to_string()).is_ok() {
        let _ = fs::rename(&tmp, path);
    }
}

/// Remembered ports, loaded from `ports.json` on the first scan
static KNOWN: Mutex<Option<BTreeMap<u16, Remembered>>> = Mutex::new(None);

/// The ports open on this computer and the remembered ones that are off, as
/// `{ "ports": [...] }`. `memory`: where remembered ports are kept.
pub fn list(memory: &Path, now_ms: u64) -> Value {
    let open = scan();
    let mut guard = KNOWN.lock().unwrap_or_else(|e| e.into_inner());
    let known = guard.get_or_insert_with(|| load_known(memory));
    let (all, changed) = remember(open, known, now_ms, ephemeral_range());
    if changed {
        save_known(memory, known);
    }
    json!({ "ports": all })
}

/// The ports open right now
fn scan() -> Vec<Value> {
    let mut sockets = Vec::new();
    for file in ["/proc/net/tcp", "/proc/net/tcp6"] {
        if let Ok(text) = fs::read_to_string(file) {
            sockets.extend(parse_proc_net(&text));
        }
    }
    let inodes: HashSet<u64> = sockets
        .iter()
        .map(|s| s.inode)
        .filter(|&i| i != 0)
        .collect();
    let processes = processes_for(&inodes);
    summarize(&sockets, &processes)
}

#[cfg(test)]
mod tests {
    use super::*;

    const TCP: &str = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   0: 0100007F:0FA3 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 2037947 1 0000000000000000 100 0 0 10 0
   1: 00000000:01BD 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 49213 1 0000000000000000 100 0 0 10 0
   2: 0100007F:0FA3 0100007F:A1B2 01 00000000:00000000 00:00000000 00000000  1000        0 2040000 1 0000000000000000 20 4 30 10 -1
";

    const TCP6: &str = "  sl  local_address                         remote_address                        st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   0: 00000000000000000000000001000000:0FA3 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 2037950 1 0000000000000000 100 0 0 10 0
   1: 00000000000000000000000000000000:0016 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 31337 1 0000000000000000 100 0 0 10 0
";

    #[test]
    fn parses_listening_sockets_only() {
        let sockets = parse_proc_net(TCP);
        assert_eq!(
            sockets,
            [
                Socket {
                    address: "127.0.0.1".parse().unwrap(),
                    port: 4003,
                    inode: 2037947
                },
                Socket {
                    address: "0.0.0.0".parse().unwrap(),
                    port: 445,
                    inode: 49213
                },
            ]
        );
        let sockets6 = parse_proc_net(TCP6);
        assert_eq!(sockets6[0].address, "::1".parse::<IpAddr>().unwrap());
        assert_eq!(sockets6[0].port, 4003);
        assert_eq!(sockets6[1].address, "::".parse::<IpAddr>().unwrap());
        assert_eq!(sockets6[1].port, 22);
    }

    #[test]
    fn ignores_malformed_lines() {
        assert!(parse_proc_net("header\n0: zz:qq 0 0A a b c d e f\n\n   short line\n").is_empty());
    }

    #[test]
    fn merges_ports_and_marks_exposed_ones() {
        let mut sockets = parse_proc_net(TCP);
        sockets.extend(parse_proc_net(TCP6));
        let processes = HashMap::from([(2037947, (42, "vibecraft-serve".to_string()))]);
        let ports = summarize(&sockets, &processes);
        let summary: Vec<(u64, bool, Option<&str>)> = ports
            .iter()
            .map(|p| {
                (
                    p["port"].as_u64().unwrap(),
                    p["exposed"].as_bool().unwrap(),
                    p["process"].as_str(),
                )
            })
            .collect();
        assert_eq!(
            summary,
            [
                (22, true, None),
                (445, true, None),
                (4003, false, Some("vibecraft-serve"))
            ]
        );
        assert_eq!(ports[2]["addresses"], json!(["127.0.0.1", "::1"]));
        assert_eq!(ports[2]["pid"], 42);
    }

    fn open_port(port: u16, process: &str) -> Value {
        json!({ "port": port, "addresses": ["127.0.0.1"], "exposed": false, "pid": 1, "process": process, "active": true })
    }

    const EPHEMERAL: (u16, u16) = (32768, 60999);

    #[test]
    fn a_port_that_closes_stays_as_inactive() {
        let mut known = BTreeMap::new();
        let (all, changed) = remember(
            vec![open_port(5432, "postgres"), open_port(40000, "temp")],
            &mut known,
            1000,
            EPHEMERAL,
        );
        assert!(changed);
        assert_eq!(all.len(), 2);
        // Ephemeral ports aren't remembered
        assert_eq!(known.keys().collect::<Vec<_>>(), [&5432]);

        // Same scan again: nothing to save
        let (_, changed) = remember(
            vec![open_port(5432, "postgres")],
            &mut known,
            2000,
            EPHEMERAL,
        );
        assert!(!changed);

        // Closed: listed as inactive, with its program and when it was last seen
        let (all, changed) = remember(vec![], &mut known, 3000, EPHEMERAL);
        assert!(changed);
        assert_eq!(
            all,
            [json!({
                "port": 5432, "addresses": [], "exposed": false, "pid": null,
                "process": "postgres", "active": false, "lastSeen": 2000,
            })]
        );
        let (_, changed) = remember(vec![], &mut known, 4000, EPHEMERAL);
        assert!(!changed);

        // Back on: active again
        let (all, changed) = remember(
            vec![open_port(5432, "postgres")],
            &mut known,
            5000,
            EPHEMERAL,
        );
        assert!(changed);
        assert_eq!(all[0]["active"], true);
    }

    #[test]
    fn a_port_off_for_a_week_is_forgotten() {
        let mut known = BTreeMap::new();
        remember(vec![open_port(8080, "java")], &mut known, 0, EPHEMERAL);
        let (all, _) = remember(vec![], &mut known, FORGET_AFTER_MS - 1, EPHEMERAL);
        assert_eq!(all.len(), 1);
        let (all, changed) = remember(vec![], &mut known, FORGET_AFTER_MS, EPHEMERAL);
        assert!(all.is_empty() && changed && known.is_empty());
    }

    #[test]
    fn remembered_ports_survive_a_restart() {
        let dir = std::env::temp_dir().join(format!("vibecraft-ports-{}", std::process::id()));
        let path = dir.join("ports.json");
        let mut known = BTreeMap::new();
        remember(
            vec![open_port(5432, "postgres")],
            &mut known,
            1000,
            EPHEMERAL,
        );
        save_known(&path, &known);
        assert_eq!(load_known(&path), known);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn ipv4_mapped_loopback_is_local() {
        assert!(is_loopback(&"::ffff:127.0.0.1".parse().unwrap()));
        assert!(!is_loopback(&"192.168.0.10".parse().unwrap()));
    }
}
