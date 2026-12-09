/**
 * Open ports, as GET /ports returns them, and how the server floor labels
 * them. Pure (no DOM), so it can be unit tested.
 */

/**
 * A TCP port of this computer (see rust/vibecraft-server/src/ports.rs):
 * listening now (`active`), or seen open before and off right now
 */
export interface OpenPort {
  port: number
  /** Addresses it's bound to (127.0.0.1, ::, 0.0.0.0...) */
  addresses: string[]
  /** Reachable from the network (bound to something other than loopback) */
  exposed: boolean
  pid: number | null
  /** Process name, or null when it belongs to another user (root services) */
  process: string | null
  /** Listening now; false: configured (seen open before) but off */
  active: boolean
  /** When an inactive port was last seen open (ms since the epoch) */
  lastSeen: number | null
}

/** The screen's status: green, orange or gray */
export type PortStatus = 'local' | 'exposed' | 'off'

export function portStatus(p: OpenPort): PortStatus {
  if (!p.active) return 'off'
  return p.exposed ? 'exposed' : 'local'
}

/** Racks fill in this order: ports in use first, then the ones that are off; by number in each */
export function rackOrder(ports: readonly OpenPort[]): OpenPort[] {
  return [...ports].sort((a, b) => Number(b.active) - Number(a.active) || a.port - b.port)
}

/** Well-known services, for ports whose process we can't see */
const SERVICES: Record<number, string> = {
  21: 'FTP',
  22: 'SSH',
  25: 'SMTP',
  53: 'DNS',
  80: 'HTTP',
  111: 'RPC',
  139: 'Samba',
  443: 'HTTPS',
  445: 'Samba',
  631: 'Printing (CUPS)',
  1883: 'MQTT',
  3000: 'Dev server',
  3306: 'MySQL',
  4003: 'Vibecraft',
  5037: 'Android (adb)',
  5173: 'Vite',
  5432: 'PostgreSQL',
  5900: 'VNC',
  6379: 'Redis',
  6463: 'Discord',
  8000: 'HTTP (dev)',
  8080: 'HTTP (alt)',
  8888: 'Jupyter',
  9000: 'HTTP (dev)',
  9222: 'Chrome DevTools',
  11434: 'Ollama',
  27017: 'MongoDB',
  27018: 'MongoDB',
}

export function serviceName(port: number): string | null {
  return Object.hasOwn(SERVICES, port) ? SERVICES[port] : null
}

/** Main line for a port's screen: the process, else the known service */
export function portTitle(p: OpenPort): string {
  return p.process || serviceName(p.port) || 'unknown'
}

/**
 * Second line: where it listens, or since when it's off (the time today,
 * else the date). `now` and `locale` for tests.
 */
export function portDetail(p: OpenPort, now = Date.now(), locale?: string): string {
  if (!p.active) {
    if (p.lastSeen === null) return 'off'
    const seen = new Date(p.lastSeen)
    const sameDay = seen.toDateString() === new Date(now).toDateString()
    const when = sameDay
      ? seen.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })
      : seen.toLocaleDateString(locale, { day: '2-digit', month: '2-digit' })
    return `off since ${when}`
  }
  return p.exposed ? 'network' : 'local only'
}

/** Validate GET /ports' answer (it's data from outside the page) */
export function parsePorts(json: unknown): OpenPort[] | null {
  const list = (json as { ports?: unknown })?.ports
  if (!Array.isArray(list)) return null
  const ports: OpenPort[] = []
  for (const item of list) {
    if (typeof item !== 'object' || item === null) continue
    const p = item as Partial<OpenPort>
    if (typeof p.port !== 'number' || !Number.isInteger(p.port)) continue
    ports.push({
      port: p.port,
      addresses: Array.isArray(p.addresses) ? p.addresses.filter((a): a is string => typeof a === 'string') : [],
      exposed: p.exposed === true,
      pid: typeof p.pid === 'number' ? p.pid : null,
      process: typeof p.process === 'string' && p.process ? p.process : null,
      // Older servers don't say: everything they list is listening
      active: p.active !== false,
      lastSeen: typeof p.lastSeen === 'number' ? p.lastSeen : null,
    })
  }
  return ports
}
