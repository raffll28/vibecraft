//! `GET /devices`: the devices on this computer's local network, for the bar
//! (the floor below the office). Read from Linux's /proc, no tools or crates:
//!
//! - /proc/net/route: the default route's interface (the home network;
//!   container bridges like docker0 are ignored), its gateway (the router)
//!   and the network around it
//! - /proc/net/arp: the devices this computer has talked to recently, with
//!   their MAC address (flag 0x2: resolved)
//!
//! Only devices that talked to this computer lately are in the ARP table, so
//! a scan (at most every 5 minutes, only while someone asks for `/devices`)
//! sends an empty UDP datagram to every address of the network (port 9,
//! discard): the kernel resolves each address's MAC (ARP) to send it, no
//! root or ping needed. Only on private networks no larger than /24. Nothing
//! else is probed: no ports, no services.
//!
//! Who each device is: the manufacturer from the IEEE's OUI list
//! (`oui.txt`, if installed), the name from a reverse DNS lookup (the router
//! usually knows its DHCP clients' names), and a guess of its kind from the
//! manufacturer.
//!
//! `~/.vibecraft/devices-names.json` is the user's register of devices, by
//! MAC: `{"aa:bb:cc:dd:ee:ff": {"name": "Living room TV", "kind": "tv",
//! "ip": "192.168.0.12", ...}}` (`name` and `kind` are shown in the bar, the
//! rest is free notes). A device whose MAC is in it is the same device: only
//! its `ip` is updated. One that isn't gets an entry (`name: null`) with what
//! is known about it (`register()`). A name given as a plain string is
//! turned into an entry. The file is never rewritten while it isn't valid
//! JSON.
//!
//! Devices seen are remembered (`devices.json` next to the events file): one
//! that leaves stays listed with `online: false` and when it was last seen,
//! and is forgotten after `FORGET_AFTER_MS`.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::ffi::CStr;
use std::fs;
use std::io::{BufRead, BufReader};
use std::net::{Ipv4Addr, UdpSocket};
use std::os::raw::{c_char, c_int};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::thread;
use std::time::Duration;

use serde_json::{Value, json};

/// Scans at most this often
pub const SCAN_EVERY_MS: u64 = 5 * 60_000;
/// After probing, how long the kernel gets to resolve the addresses
const SCAN_SETTLE: Duration = Duration::from_millis(1500);
/// Gone this long, a device is forgotten
pub const FORGET_AFTER_MS: u64 = 7 * 24 * 60 * 60 * 1000;
/// The largest network scanned (/24: 254 addresses)
const MIN_SCAN_PREFIX: u8 = 24;

const OUI_FILES: [&str; 3] = [
    "/usr/share/ieee-data/oui.txt",
    "/usr/share/hwdata/oui.txt",
    "/usr/share/misc/oui.txt",
];

pub type Mac = [u8; 6];

pub fn format_mac(mac: &Mac) -> String {
    mac.iter()
        .map(|b| format!("{b:02x}"))
        .collect::<Vec<_>>()
        .join(":")
}

/// `aa:bb:cc:dd:ee:ff` or `AA-BB-CC-DD-EE-FF`
pub fn parse_mac(text: &str) -> Option<Mac> {
    let parts: Vec<&str> = text.trim().split([':', '-']).collect();
    if parts.len() != 6 {
        return None;
    }
    let mut mac = [0u8; 6];
    for (byte, part) in mac.iter_mut().zip(parts) {
        if part.len() != 2 {
            return None;
        }
        *byte = u8::from_str_radix(part, 16).ok()?;
    }
    Some(mac)
}

/// Locally administered (random) MAC: phones and tablets use one per network
/// for privacy, so the manufacturer can't be known
pub fn is_private_mac(mac: &Mac) -> bool {
    mac[0] & 0x02 != 0
}

// ============================================================================
// The network: /proc/net/route
// ============================================================================

#[derive(Debug, PartialEq, Clone)]
pub struct Network {
    pub interface: String,
    pub gateway: Ipv4Addr,
    /// The network around the gateway, if the routes say it
    pub subnet: Option<(Ipv4Addr, u8)>,
}

/// /proc's addresses: one little-endian 32-bit hex word
fn parse_hex_ip(hex: &str) -> Option<Ipv4Addr> {
    Some(Ipv4Addr::from(
        u32::from_str_radix(hex, 16).ok()?.swap_bytes(),
    ))
}

/// The default route (lowest metric) and the network of its interface
pub fn parse_route(text: &str) -> Option<Network> {
    // Iface Destination Gateway Flags RefCnt Use Metric Mask ...
    let routes: Vec<(&str, Ipv4Addr, Ipv4Addr, u16, u32, Ipv4Addr)> = text
        .lines()
        .skip(1)
        .filter_map(|line| {
            let f: Vec<&str> = line.split_whitespace().collect();
            if f.len() < 8 {
                return None;
            }
            Some((
                f[0],
                parse_hex_ip(f[1])?,
                parse_hex_ip(f[2])?,
                u16::from_str_radix(f[3], 16).ok()?,
                f[6].parse().ok()?,
                parse_hex_ip(f[7])?,
            ))
        })
        .collect();
    const UP_GATEWAY: u16 = 0x1 | 0x2;
    let (interface, _, gateway, _, _, _) = routes
        .iter()
        .filter(|r| r.1.is_unspecified() && r.5.is_unspecified() && r.3 & UP_GATEWAY == UP_GATEWAY)
        .min_by_key(|r| r.4)?;
    let subnet = routes
        .iter()
        .filter(|r| r.0 == *interface && r.2.is_unspecified() && !r.1.is_unspecified())
        .map(|r| (r.1, u32::from(r.5).count_ones() as u8))
        .find(|&(net, prefix)| in_subnet(*gateway, net, prefix));
    Some(Network {
        interface: interface.to_string(),
        gateway: *gateway,
        subnet,
    })
}

fn mask(prefix: u8) -> u32 {
    if prefix == 0 {
        0
    } else {
        u32::MAX << (32 - u32::from(prefix.min(32)))
    }
}

pub fn in_subnet(ip: Ipv4Addr, net: Ipv4Addr, prefix: u8) -> bool {
    u32::from(ip) & mask(prefix) == u32::from(net) & mask(prefix)
}

/// Worth scanning: a private network of at most 254 addresses
pub fn scannable(net: Ipv4Addr, prefix: u8) -> bool {
    net.is_private() && (MIN_SCAN_PREFIX..=30).contains(&prefix)
}

/// Every host address of the network but `own`
pub fn scan_targets(net: Ipv4Addr, prefix: u8, own: Ipv4Addr) -> Vec<Ipv4Addr> {
    let base = u32::from(net) & mask(prefix);
    let size = 1u32 << (32 - u32::from(prefix));
    (1..size - 1)
        .map(|i| Ipv4Addr::from(base + i))
        .filter(|&ip| ip != own)
        .collect()
}

/// This computer's address towards the gateway: a UDP socket "connected" to
/// it (nothing is sent) gets the right source address
fn own_ip(gateway: Ipv4Addr) -> Option<Ipv4Addr> {
    let socket = UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect((gateway, 9)).ok()?;
    match socket.local_addr().ok()?.ip() {
        std::net::IpAddr::V4(ip) if !ip.is_unspecified() => Some(ip),
        _ => None,
    }
}

fn own_mac(interface: &str) -> Option<Mac> {
    // An interface name can't climb out of /sys/class/net
    if interface.contains('/') || interface.starts_with('.') {
        return None;
    }
    parse_mac(&fs::read_to_string(format!("/sys/class/net/{interface}/address")).ok()?)
}

// ============================================================================
// Who is there: /proc/net/arp
// ============================================================================

/// Resolved entries of `interface` in /proc/net/arp: (IP, MAC)
pub fn parse_arp(text: &str, interface: &str) -> Vec<(Ipv4Addr, Mac)> {
    const COMPLETE: u32 = 0x2;
    text.lines()
        .skip(1)
        .filter_map(|line| {
            // IP HWtype Flags HWaddress Mask Device
            let f: Vec<&str> = line.split_whitespace().collect();
            if f.len() < 6 || f[5] != interface {
                return None;
            }
            let flags = u32::from_str_radix(f[2].trim_start_matches("0x"), 16).ok()?;
            let mac = parse_mac(f[3])?;
            (flags & COMPLETE != 0 && mac != [0; 6]).then_some((f[0].parse().ok()?, mac))
        })
        .collect()
}

/// Make the kernel resolve every address: one empty datagram each
fn probe(targets: &[Ipv4Addr]) {
    let Ok(socket) = UdpSocket::bind("0.0.0.0:0") else {
        return;
    };
    for ip in targets {
        let _ = socket.send_to(&[], (*ip, 9));
    }
}

// ============================================================================
// Who each one is: manufacturer, name, kind
// ============================================================================

/// `90-58-51   (hex)\t\tManufacturer` lines of oui.txt
pub fn parse_oui_line(line: &str) -> Option<([u8; 3], &str)> {
    let (prefix, vendor) = line.split_once("(hex)")?;
    let parts: Vec<&str> = prefix.trim().split('-').collect();
    if parts.len() != 3 {
        return None;
    }
    let mut bytes = [0u8; 3];
    for (b, p) in bytes.iter_mut().zip(parts) {
        *b = u8::from_str_radix(p, 16).ok()?;
    }
    let vendor = vendor.trim();
    (!vendor.is_empty()).then_some((bytes, vendor))
}

/// Manufacturers of `prefixes`, read from the first oui.txt installed
/// (streamed: only new devices need it)
fn lookup_vendors(prefixes: &HashSet<[u8; 3]>) -> HashMap<[u8; 3], String> {
    let mut found = HashMap::new();
    if prefixes.is_empty() {
        return found;
    }
    let Some(file) = OUI_FILES.iter().find_map(|f| fs::File::open(f).ok()) else {
        return found;
    };
    for line in BufReader::new(file).lines() {
        let Ok(line) = line else { break };
        if let Some((prefix, vendor)) = parse_oui_line(&line)
            && prefixes.contains(&prefix)
        {
            found.insert(prefix, short_vendor(vendor));
            if found.len() == prefixes.len() {
                break;
            }
        }
    }
    found
}

/// "TP-LINK TECHNOLOGIES CO.,LTD." → "TP-Link", "Apple, Inc." → "Apple"
pub fn short_vendor(vendor: &str) -> String {
    const STOP: [&str; 16] = [
        "technologies",
        "computer",
        "usa",
        "technology",
        "electronics",
        "communications",
        "corporation",
        "corp",
        "co",
        "inc",
        "ltd",
        "llc",
        "gmbh",
        "limited",
        "international",
        "industrial",
    ];
    let mut words = Vec::new();
    for word in vendor.split([' ', ',', '.']).filter(|w| !w.is_empty()) {
        if STOP.contains(&word.to_ascii_lowercase().as_str()) {
            break;
        }
        words.push(word);
        if words.len() == 2 {
            break;
        }
    }
    let name = if words.is_empty() {
        vec![vendor.trim()]
    } else {
        words
    }
    .join(" ");
    // SHOUTING → Title case; mixed case (iRobot, LG, HP) kept
    let letters: Vec<char> = name.chars().filter(|c| c.is_alphabetic()).collect();
    if letters.len() > 3 && letters.iter().all(|c| c.is_uppercase()) {
        let mut out = String::new();
        let mut start = true;
        for c in name.chars() {
            if start {
                out.extend(c.to_uppercase());
            } else {
                out.extend(c.to_lowercase());
            }
            start = !c.is_alphanumeric();
        }
        out
    } else {
        name
    }
}

/// A guess of what a device is, for its look in the bar
pub fn guess_kind(vendor: Option<&str>, private_mac: bool, role: Option<&str>) -> &'static str {
    match role {
        Some("router") => return "router",
        Some("self") => return "computer",
        _ => {}
    }
    if private_mac {
        return "phone";
    }
    let v = vendor.unwrap_or("").to_ascii_lowercase();
    let has = |words: &[&str]| words.iter().any(|w| v.contains(w));
    if v == "lg"
        || has(&[
            "roku",
            "chromecast",
            "tcl",
            "hisense",
            "vizio",
            "philips",
            "sony",
        ])
    {
        "tv"
    } else if has(&[
        "epson", "brother", "canon", "hp inc", "hewlett", "lexmark", "kyocera", "xerox",
    ]) {
        "printer"
    } else if has(&["nintendo", "microsoft", "valve"]) {
        "console"
    } else if has(&["sonos", "bose", "amazon", "google"]) {
        "speaker"
    } else if has(&[
        "apple", "samsung", "xiaomi", "motorola", "oneplus", "oppo", "vivo", "huawei", "realme",
        "nokia", "zte",
    ]) {
        "phone"
    } else if has(&[
        "tp-link",
        "intelbras",
        "ubiquiti",
        "netgear",
        "d-link",
        "mikrotik",
        "arris",
        "zyxel",
        "mercusys",
        "tenda",
        "askey",
        "sagemcom",
        "technicolor",
    ]) {
        "network"
    } else if has(&["raspberry", "espressif", "tuya", "shelly", "sonoff"]) {
        "gadget"
    } else if has(&[
        "intel",
        "dell",
        "lenovo",
        "hp",
        "asus",
        "acer",
        "micro-star",
        "gigabyte",
        "realtek",
    ]) {
        "computer"
    } else {
        "unknown"
    }
}

#[repr(C)]
struct SockaddrIn {
    family: u16,
    port: u16,
    addr: [u8; 4],
    zero: [u8; 8],
}

unsafe extern "C" {
    fn getnameinfo(
        sa: *const SockaddrIn,
        salen: u32,
        host: *mut c_char,
        hostlen: u32,
        serv: *mut c_char,
        servlen: u32,
        flags: c_int,
    ) -> c_int;
}

/// The name the network's DNS (usually the router) gives `ip`, first label only
fn reverse_dns(ip: Ipv4Addr) -> Option<String> {
    const AF_INET: u16 = 2;
    const NI_NAMEREQD: c_int = 8;
    let sa = SockaddrIn {
        family: AF_INET,
        port: 0,
        addr: ip.octets(),
        zero: [0; 8],
    };
    let mut host = [0 as c_char; 1025];
    // SAFETY: sa and host are valid for the lengths given; no service asked
    let rc = unsafe {
        getnameinfo(
            &sa,
            std::mem::size_of::<SockaddrIn>() as u32,
            host.as_mut_ptr(),
            host.len() as u32,
            std::ptr::null_mut(),
            0,
            NI_NAMEREQD,
        )
    };
    if rc != 0 {
        return None;
    }
    // SAFETY: getnameinfo NUL-terminates host on success
    let name = unsafe { CStr::from_ptr(host.as_ptr()) }.to_string_lossy();
    clean_hostname(&name)
}

/// "Galaxy-S21.lan" → "Galaxy-S21"; nothing for names that are only an address
pub fn clean_hostname(name: &str) -> Option<String> {
    let label = name.trim().trim_end_matches('.').split('.').next()?.trim();
    let is_address =
        label.parse::<Ipv4Addr>().is_ok() || label.chars().all(|c| c.is_ascii_digit() || c == '-');
    // systemd-resolved's made-up names (_gateway, _outbound)
    let synthetic = label.starts_with('_') || label == "localhost";
    (!label.is_empty() && !is_address && !synthetic && label.len() <= 63).then(|| label.to_string())
}

// ============================================================================
// Memory: devices.json
// ============================================================================

/// A device seen before
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Known {
    pub ip: String,
    pub vendor: Option<String>,
    pub name: Option<String>,
    /// The address `name` was looked up for (looked up again when it changes)
    pub name_ip: Option<String>,
    /// Last time it was seen online (ms since the epoch)
    pub last_seen_ms: u64,
    /// Online at the last look
    pub online: bool,
}

/// Remember the devices `seen` now (MAC → IP). Returns whether `known`
/// changed in a way worth saving (a device appeared, moved, left, came back,
/// or was forgotten).
pub fn observe(known: &mut BTreeMap<String, Known>, seen: &[(Ipv4Addr, Mac)], now_ms: u64) -> bool {
    let mut changed = false;
    let mut here = HashSet::new();
    for (ip, mac) in seen {
        let key = format_mac(mac);
        let ip = ip.to_string();
        let entry = known.entry(key.clone()).or_default();
        if !entry.online || entry.ip != ip {
            changed = true;
        }
        entry.ip = ip;
        entry.online = true;
        entry.last_seen_ms = now_ms;
        here.insert(key);
    }
    for (mac, k) in known.iter_mut() {
        if k.online && !here.contains(mac) {
            k.online = false;
            changed = true;
        }
    }
    let before = known.len();
    known.retain(|mac, k| {
        here.contains(mac) || now_ms.saturating_sub(k.last_seen_ms) < FORGET_AFTER_MS
    });
    changed | (known.len() != before)
}

fn load_known(path: &Path) -> BTreeMap<String, Known> {
    let Ok(text) = fs::read_to_string(path) else {
        return BTreeMap::new();
    };
    let Ok(Value::Object(devices)) =
        serde_json::from_str::<Value>(&text).map(|v| v["devices"].clone())
    else {
        return BTreeMap::new();
    };
    let text = |v: &Value| v.as_str().map(str::to_string);
    devices
        .iter()
        .filter_map(|(mac, d)| {
            Some((
                format_mac(&parse_mac(mac)?),
                Known {
                    ip: d["ip"].as_str()?.to_string(),
                    vendor: text(&d["vendor"]),
                    name: text(&d["name"]).and_then(|n| clean_hostname(&n)),
                    name_ip: text(&d["nameIp"]),
                    last_seen_ms: d["lastSeen"].as_u64()?,
                    online: d["online"].as_bool().unwrap_or(false),
                },
            ))
        })
        .collect()
}

fn save_known(path: &Path, known: &BTreeMap<String, Known>) {
    let devices: serde_json::Map<String, Value> = known
        .iter()
        .map(|(mac, k)| {
            (
                mac.clone(),
                json!({
                    "ip": k.ip, "vendor": k.vendor, "name": k.name, "nameIp": k.name_ip,
                    "lastSeen": k.last_seen_ms, "online": k.online,
                }),
            )
        })
        .collect();
    if let Some(dir) = path.parent() {
        let _ = fs::create_dir_all(dir);
    }
    // Written whole to a temp file, then renamed: never left half-written
    let tmp = path.with_extension("json.tmp");
    if fs::write(&tmp, json!({ "devices": devices }).to_string()).is_ok() {
        let _ = fs::rename(&tmp, path);
    }
}

/// The kinds of device the bar knows (`guess_kind()`, a register's `kind`)
const KINDS: [&str; 10] = [
    "router", "computer", "phone", "tv", "printer", "console", "speaker", "network", "gadget",
    "unknown",
];

/// What the user's register says about a device
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Nickname {
    pub name: Option<String>,
    pub kind: Option<&'static str>,
}

/// The user's register (devices-names.json), by MAC: `{"name": ..., "kind": ...}`
/// entries, or just a name
pub fn parse_nicknames(text: &str) -> HashMap<String, Nickname> {
    let Ok(Value::Object(names)) = serde_json::from_str::<Value>(text) else {
        return HashMap::new();
    };
    names
        .iter()
        .filter_map(|(mac, entry)| {
            let mac = format_mac(&parse_mac(mac)?);
            let (name, kind) = match entry {
                Value::String(name) => (Some(name.as_str()), None),
                Value::Object(e) => (
                    e.get("name").and_then(Value::as_str),
                    e.get("kind").and_then(Value::as_str),
                ),
                _ => return None,
            };
            let name = name
                .map(str::trim)
                .filter(|n| !n.is_empty())
                .map(|n| n.chars().take(40).collect());
            let kind = kind.and_then(|k| KINDS.iter().copied().find(|&known| known == k));
            Some((mac, Nickname { name, kind }))
        })
        .collect()
}

/// Bring the register up to date with the devices online in `known`: a MAC
/// already in it only gets its new address (and the manufacturer and DNS
/// name if they were missing); a new one gets an entry. What the user wrote
/// is kept. Returns whether it changed.
pub fn register(
    names: &mut serde_json::Map<String, Value>,
    known: &BTreeMap<String, Known>,
    now_ms: u64,
) -> bool {
    // The file's own spelling of each MAC
    let keys: HashMap<String, String> = names
        .keys()
        .filter_map(|k| Some((format_mac(&parse_mac(k)?), k.clone())))
        .collect();
    let mut changed = false;
    for (mac, k) in known.iter().filter(|(_, k)| k.online) {
        let key = keys.get(mac).cloned().unwrap_or_else(|| mac.clone());
        let entry = names.entry(key).or_insert(Value::Null);
        match entry {
            Value::Object(_) => {}
            // Just a name: becomes an entry
            Value::String(name) => {
                *entry = json!({ "name": name.clone() });
                changed = true;
            }
            // New (or not an entry): registered
            _ => {
                *entry = json!({ "name": null, "firstSeen": now_ms });
                changed = true;
            }
        }
        let Value::Object(e) = entry else {
            unreachable!()
        };
        for (field, value, always) in [
            ("ip", Some(&k.ip), true),
            ("vendor", k.vendor.as_ref(), false),
            ("hostname", k.name.as_ref(), false),
        ] {
            let Some(value) = value else { continue };
            let current = e.get(field).filter(|v| !v.is_null());
            if (always || current.is_none()) && current.and_then(Value::as_str) != Some(value) {
                e.insert(field.into(), json!(value));
                changed = true;
            }
        }
    }
    changed
}

/// Read the register, update it (`register()`) and write it back if it
/// changed; left alone when it isn't valid JSON
fn update_register(path: &Path, known: &BTreeMap<String, Known>, now_ms: u64) {
    let mut names = match fs::read_to_string(path) {
        Ok(text) => match serde_json::from_str::<Value>(&text) {
            Ok(Value::Object(names)) => names,
            _ => return,
        },
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => serde_json::Map::new(),
        Err(_) => return,
    };
    if !register(&mut names, known, now_ms) {
        return;
    }
    let Ok(text) = serde_json::to_string_pretty(&Value::Object(names)) else {
        return;
    };
    let tmp = path.with_extension("json.tmp");
    if fs::write(&tmp, text + "\n").is_ok() {
        let _ = fs::rename(&tmp, path);
    }
}

// ============================================================================
// GET /devices
// ============================================================================

pub struct Paths {
    /// Remembered devices (devices.json)
    pub memory: PathBuf,
    /// The user's nicknames (devices-names.json)
    pub nicknames: PathBuf,
}

#[derive(Default)]
struct DevicesState {
    known: Option<BTreeMap<String, Known>>,
    /// When the last scan started (ms since the epoch), 0 = never
    scan_started_ms: u64,
    scanned_at_ms: Option<u64>,
    scanning: bool,
}

static STATE: Mutex<Option<DevicesState>> = Mutex::new(None);

fn with_state<T>(
    memory: &Path,
    f: impl FnOnce(&mut DevicesState, &mut BTreeMap<String, Known>) -> T,
) -> T {
    let mut guard = STATE.lock().unwrap_or_else(|e| e.into_inner());
    let state = guard.get_or_insert_with(DevicesState::default);
    let mut known = state.known.take().unwrap_or_else(|| load_known(memory));
    let out = f(state, &mut known);
    state.known = Some(known);
    out
}

/// This computer and the devices in the ARP table now
fn look(net: &Network, own: Option<(Ipv4Addr, Mac)>) -> Vec<(Ipv4Addr, Mac)> {
    let mut seen = fs::read_to_string("/proc/net/arp")
        .map(|t| parse_arp(&t, &net.interface))
        .unwrap_or_default();
    if let Some(own) = own {
        seen.retain(|(_, mac)| *mac != own.1);
        seen.push(own);
    }
    seen
}

/// The devices on the network, as `{ interface, network, devices: [...] }`.
/// Starts a scan in the background when the last one is older than
/// `SCAN_EVERY_MS` (`scan`: probe the network and look names up; off, only
/// the ARP table is read).
pub fn list(paths: &Paths, scan: bool, now_ms: u64) -> Value {
    let net = fs::read_to_string("/proc/net/route")
        .ok()
        .and_then(|t| parse_route(&t));
    let own = net
        .as_ref()
        .and_then(|n| Some((own_ip(n.gateway)?, own_mac(&n.interface)?)));
    let seen = net.as_ref().map(|n| look(n, own)).unwrap_or_default();

    let (devices, scanned_at, scanning) = with_state(&paths.memory, |state, known| {
        if observe(known, &seen, now_ms) {
            save_known(&paths.memory, known);
        }
        if let Some(net) = &net
            && !state.scanning
            && now_ms.saturating_sub(state.scan_started_ms) >= SCAN_EVERY_MS
        {
            state.scanning = true;
            state.scan_started_ms = now_ms;
            let (net, memory) = (net.clone(), paths.memory.clone());
            thread::spawn(move || run_scan(&net, own, scan, &memory));
        }
        update_register(&paths.nicknames, known, now_ms);
        (known.clone(), state.scanned_at_ms, state.scanning)
    });

    let nicknames = fs::read_to_string(&paths.nicknames)
        .map(|t| parse_nicknames(&t))
        .unwrap_or_default();
    let mut list: Vec<Value> = devices
        .iter()
        .map(|(mac, k)| {
            let parsed = parse_mac(mac).unwrap_or_default();
            let role = if own.is_some_and(|(_, m)| m == parsed) {
                Some("self")
            } else if k.online && net.as_ref().is_some_and(|n| k.ip == n.gateway.to_string()) {
                Some("router")
            } else {
                None
            };
            let private = is_private_mac(&parsed);
            let nickname = nicknames.get(mac).cloned().unwrap_or_default();
            let kind = nickname
                .kind
                .filter(|_| role.is_none())
                .unwrap_or_else(|| guess_kind(k.vendor.as_deref(), private, role));
            json!({
                "mac": mac,
                "ip": k.ip,
                "vendor": k.vendor,
                "name": k.name,
                "nickname": nickname.name,
                "kind": kind,
                "role": role,
                "online": k.online,
                "lastSeen": k.last_seen_ms,
                "privateMac": private,
            })
        })
        .collect();
    // This computer, the router, then by address
    let rank = |d: &Value| match d["role"].as_str() {
        Some("self") => 0,
        Some("router") => 1,
        _ => 2,
    };
    let ip = |d: &Value| {
        d["ip"]
            .as_str()
            .and_then(|i| i.parse::<Ipv4Addr>().ok())
            .map(u32::from)
    };
    list.sort_by_key(|d| (rank(d), ip(d)));

    json!({
        "interface": net.as_ref().map(|n| n.interface.clone()),
        "network": net.as_ref().and_then(|n| n.subnet).map(|(ip, p)| format!("{ip}/{p}")),
        "gateway": net.as_ref().map(|n| n.gateway.to_string()),
        "scan": scan && net.as_ref().and_then(|n| n.subnet).is_some_and(|(ip, p)| scannable(ip, p)),
        "scanning": scanning,
        "scannedAt": scanned_at,
        "devices": list,
    })
}

/// Probe the network, read who answered, then fill in manufacturers and names
fn run_scan(net: &Network, own: Option<(Ipv4Addr, Mac)>, scan: bool, memory: &Path) {
    if scan
        && let (Some((subnet, prefix)), Some((own_ip, _))) = (net.subnet, own)
        && scannable(subnet, prefix)
    {
        probe(&scan_targets(subnet, prefix, own_ip));
        thread::sleep(SCAN_SETTLE);
    }
    let seen = look(net, own);
    let now = crate::routes::now_ms();

    // What's missing, found without holding the lock
    let (need_vendor, need_name) = with_state(memory, |_, known| {
        observe(known, &seen, now);
        let vendor: HashSet<[u8; 3]> = known
            .iter()
            .filter(|(_, k)| k.vendor.is_none())
            .filter_map(|(mac, _)| parse_mac(mac))
            .filter(|m| !is_private_mac(m))
            .map(|m| [m[0], m[1], m[2]])
            .collect();
        let names: Vec<(String, Ipv4Addr)> = known
            .iter()
            .filter(|(_, k)| k.online && k.name_ip.as_deref() != Some(&k.ip))
            .filter_map(|(mac, k)| Some((mac.clone(), k.ip.parse().ok()?)))
            .collect();
        (vendor, names)
    });
    let vendors = lookup_vendors(&need_vendor);
    let names: Vec<(String, String, Option<String>)> = if scan {
        let lookups: Vec<_> = need_name
            .into_iter()
            .map(|(mac, ip)| thread::spawn(move || (mac, ip.to_string(), reverse_dns(ip))))
            .collect();
        lookups.into_iter().filter_map(|t| t.join().ok()).collect()
    } else {
        Vec::new()
    };

    with_state(memory, |state, known| {
        for (mac, k) in known.iter_mut() {
            if k.vendor.is_none()
                && let Some(v) = parse_mac(mac).and_then(|m| vendors.get(&[m[0], m[1], m[2]]))
            {
                k.vendor = Some(v.clone());
            }
        }
        for (mac, ip, name) in names {
            if let Some(k) = known.get_mut(&mac) {
                k.name = name.or(k.name.take());
                k.name_ip = Some(ip);
            }
        }
        save_known(memory, known);
        state.scanning = false;
        state.scanned_at_ms = Some(crate::routes::now_ms());
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    const ROUTE: &str =
        "Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT
enp6s0\t00000000\t0100A8C0\t0003\t0\t0\t100\t00000000\t0\t0\t0
docker0\t000011AC\t00000000\t0001\t0\t0\t0\t0000FFFF\t0\t0\t0
enp6s0\t0000A8C0\t00000000\t0001\t0\t0\t100\t00FFFFFF\t0\t0\t0
wlan0\t00000000\t0101A8C0\t0003\t0\t0\t600\t00000000\t0\t0\t0
";

    const ARP: &str =
        "IP address       HW type     Flags       HW address            Mask     Device
192.168.0.1      0x1         0x2         90:58:51:ad:0a:01     *        enp6s0
192.168.0.23     0x1         0x0         00:00:00:00:00:00     *        enp6s0
192.168.0.40     0x1         0x2         1e:af:4a:7a:41:f6     *        enp6s0
172.17.0.2       0x1         0x2         02:42:ac:11:00:02     *        docker0
";

    fn mac(s: &str) -> Mac {
        parse_mac(s).unwrap()
    }

    #[test]
    fn finds_the_default_route_and_its_network() {
        let net = parse_route(ROUTE).unwrap();
        assert_eq!(net.interface, "enp6s0");
        assert_eq!(net.gateway, Ipv4Addr::new(192, 168, 0, 1));
        assert_eq!(net.subnet, Some((Ipv4Addr::new(192, 168, 0, 0), 24)));
        assert_eq!(parse_route("header\n"), None);
    }

    #[test]
    fn reads_resolved_entries_of_one_interface() {
        assert_eq!(
            parse_arp(ARP, "enp6s0"),
            [
                (Ipv4Addr::new(192, 168, 0, 1), mac("90:58:51:ad:0a:01")),
                (Ipv4Addr::new(192, 168, 0, 40), mac("1e:af:4a:7a:41:f6")),
            ]
        );
    }

    #[test]
    fn scans_small_private_networks_only() {
        let net = Ipv4Addr::new(192, 168, 0, 0);
        assert!(scannable(net, 24));
        assert!(!scannable(net, 16));
        assert!(!scannable(Ipv4Addr::new(8, 8, 8, 0), 24));
        let targets = scan_targets(net, 24, Ipv4Addr::new(192, 168, 0, 17));
        assert_eq!(targets.len(), 253);
        assert_eq!(targets[0], Ipv4Addr::new(192, 168, 0, 1));
        assert_eq!(*targets.last().unwrap(), Ipv4Addr::new(192, 168, 0, 254));
        assert!(!targets.contains(&Ipv4Addr::new(192, 168, 0, 17)));
        assert!(in_subnet(
            Ipv4Addr::new(10, 1, 2, 3),
            Ipv4Addr::new(10, 0, 0, 0),
            8
        ));
    }

    #[test]
    fn macs() {
        assert_eq!(format_mac(&mac("1C-AF-4A-7A-41-F6")), "1c:af:4a:7a:41:f6");
        assert_eq!(parse_mac("1c:af:4a"), None);
        assert_eq!(parse_mac("1c:af:4a:7a:41:zz"), None);
        assert!(is_private_mac(&mac("1e:af:4a:7a:41:f6")));
        assert!(!is_private_mac(&mac("1c:af:4a:7a:41:f6")));
    }

    #[test]
    fn manufacturers_from_oui_txt() {
        assert_eq!(
            parse_oui_line("90-58-51   (hex)\t\tTechnicolor CH USA Inc."),
            Some(([0x90, 0x58, 0x51], "Technicolor CH USA Inc."))
        );
        assert_eq!(parse_oui_line("905851     (base 16)\t\tTechnicolor"), None);
        assert_eq!(parse_oui_line(""), None);
        assert_eq!(short_vendor("TP-LINK TECHNOLOGIES CO.,LTD."), "Tp-Link");
        assert_eq!(short_vendor("Apple, Inc."), "Apple");
        assert_eq!(short_vendor("Samsung Electronics Co.,Ltd"), "Samsung");
        assert_eq!(short_vendor("Intelbras"), "Intelbras");
        assert_eq!(short_vendor("ASUSTek COMPUTER INC."), "ASUSTek");
        assert_eq!(short_vendor("Vantiva USA LLC"), "Vantiva");
        assert_eq!(short_vendor("Raspberry Pi Trading Ltd"), "Raspberry Pi");
        assert_eq!(short_vendor("LG Electronics (Mobile Communications)"), "LG");
    }

    #[test]
    fn guesses_kinds() {
        assert_eq!(guess_kind(Some("Apple"), false, Some("router")), "router");
        assert_eq!(guess_kind(None, false, Some("self")), "computer");
        assert_eq!(guess_kind(None, true, None), "phone");
        assert_eq!(guess_kind(Some("Apple"), false, None), "phone");
        assert_eq!(guess_kind(Some("Epson"), false, None), "printer");
        assert_eq!(guess_kind(Some("Roku"), false, None), "tv");
        assert_eq!(guess_kind(Some("Tp-Link"), false, None), "network");
        assert_eq!(guess_kind(Some("Nintendo"), false, None), "console");
        assert_eq!(guess_kind(Some("Dell"), false, None), "computer");
        assert_eq!(guess_kind(None, false, None), "unknown");
    }

    #[test]
    fn hostnames() {
        assert_eq!(clean_hostname("Galaxy-S21.lan."), Some("Galaxy-S21".into()));
        assert_eq!(clean_hostname("192.168.0.40"), None);
        assert_eq!(clean_hostname("192-168-0-40"), None);
        assert_eq!(clean_hostname(""), None);
        assert_eq!(clean_hostname("_gateway"), None);
    }

    #[test]
    fn nicknames() {
        let names = parse_nicknames(
            r#"{"1C-AF-4A-7A-41-F6": " Phone ", "bad": "x", "90:58:51:ad:0a:01": 3,
                "80:60:b7:ae:0d:9a": {"name": "PS5", "kind": "console", "model": "x"},
                "b0:7b:25:a9:4d:cb": {"name": null, "kind": "spaceship"}}"#,
        );
        assert_eq!(names.len(), 3);
        assert_eq!(names["1c:af:4a:7a:41:f6"].name.as_deref(), Some("Phone"));
        let ps5 = &names["80:60:b7:ae:0d:9a"];
        assert_eq!(
            (ps5.name.as_deref(), ps5.kind),
            (Some("PS5"), Some("console"))
        );
        assert_eq!(names["b0:7b:25:a9:4d:cb"], Nickname::default());
        assert!(parse_nicknames("not json").is_empty());
    }

    #[test]
    fn the_register_keeps_a_device_by_its_mac() {
        let tv = mac("1c:af:4a:7a:41:f6");
        let mut known = BTreeMap::new();
        observe(&mut known, &[(Ipv4Addr::new(192, 168, 0, 12), tv)], 1000);
        let mut names = serde_json::from_str::<Value>(
            r#"{"1C:AF:4A:7A:41:F6": {"name": "TV", "model": "Q60", "ip": "192.168.0.9"}, "aa:bb:cc:dd:ee:ff": "Old"}"#,
        )
        .unwrap()
        .as_object()
        .unwrap()
        .clone();

        // Known MAC (spelled differently): same device, only the address moves
        assert!(register(&mut names, &known, 1000));
        assert_eq!(names.len(), 2);
        assert_eq!(
            names["1C:AF:4A:7A:41:F6"],
            json!({"name": "TV", "model": "Q60", "ip": "192.168.0.12"})
        );
        assert_eq!(names["aa:bb:cc:dd:ee:ff"], json!("Old"));
        assert!(!register(&mut names, &known, 2000));

        // A new device: registered once, with what's known
        let phone = mac("da:c1:5b:06:4e:bd");
        observe(
            &mut known,
            &[
                (Ipv4Addr::new(192, 168, 0, 12), tv),
                (Ipv4Addr::new(192, 168, 0, 14), phone),
            ],
            3000,
        );
        known.get_mut("da:c1:5b:06:4e:bd").unwrap().name = Some("android-1".into());
        assert!(register(&mut names, &known, 3000));
        assert_eq!(
            names["da:c1:5b:06:4e:bd"],
            json!({"name": null, "firstSeen": 3000, "ip": "192.168.0.14", "hostname": "android-1"})
        );
        assert!(!register(&mut names, &known, 4000));

        // A plain name becomes an entry when its device shows up
        observe(
            &mut known,
            &[(Ipv4Addr::new(192, 168, 0, 30), mac("aa:bb:cc:dd:ee:ff"))],
            5000,
        );
        assert!(register(&mut names, &known, 5000));
        assert_eq!(
            names["aa:bb:cc:dd:ee:ff"],
            json!({"name": "Old", "ip": "192.168.0.30"})
        );
    }

    #[test]
    fn devices_come_leave_and_are_forgotten() {
        let phone = (Ipv4Addr::new(192, 168, 0, 40), mac("1e:af:4a:7a:41:f6"));
        let mut known = BTreeMap::new();
        assert!(observe(&mut known, &[phone], 1000));
        // Same look again: nothing to save
        assert!(!observe(&mut known, &[phone], 2000));
        assert_eq!(known["1e:af:4a:7a:41:f6"].last_seen_ms, 2000);

        // Gone: offline, remembered with when it was last seen
        assert!(observe(&mut known, &[], 3000));
        let k = &known["1e:af:4a:7a:41:f6"];
        assert!(!k.online && k.last_seen_ms == 2000);
        assert!(!observe(&mut known, &[], 4000));

        // Back with another address
        let moved = (Ipv4Addr::new(192, 168, 0, 41), phone.1);
        assert!(observe(&mut known, &[moved], 5000));
        assert_eq!(known["1e:af:4a:7a:41:f6"].ip, "192.168.0.41");

        // Gone for a week: forgotten
        observe(&mut known, &[], 6000);
        assert!(!observe(&mut known, &[], 5000 + FORGET_AFTER_MS - 1));
        assert!(observe(&mut known, &[], 5000 + FORGET_AFTER_MS));
        assert!(known.is_empty());
    }

    #[test]
    fn remembered_devices_survive_a_restart() {
        let dir = std::env::temp_dir().join(format!("vibecraft-devices-{}", std::process::id()));
        let path = dir.join("devices.json");
        let mut known = BTreeMap::new();
        observe(
            &mut known,
            &[(Ipv4Addr::new(192, 168, 0, 1), mac("90:58:51:ad:0a:01"))],
            1000,
        );
        known.get_mut("90:58:51:ad:0a:01").unwrap().vendor = Some("Technicolor".into());
        save_known(&path, &known);
        assert_eq!(load_known(&path), known);
        let _ = fs::remove_dir_all(dir);
    }
}
