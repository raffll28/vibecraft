/**
 * Devices on the local network, as GET /devices returns them, and how the
 * bar shows them: who is in, their name tag, shirt color, and where they
 * sit. Pure (no DOM), so it can be unit tested.
 */

import type { PlaceKind, PlacePreference } from './layout.ts'

export type DeviceKind =
  | 'router' | 'computer' | 'phone' | 'tv' | 'printer' | 'console' | 'speaker' | 'network' | 'gadget' | 'unknown'

/** A device on the network (see rust/vibecraft-server/src/devices.rs) */
export interface Device {
  mac: string
  ip: string
  /** Manufacturer from the MAC (unknown for private MACs) */
  vendor: string | null
  /** From the network's DNS */
  name: string | null
  /** From ~/.vibecraft/devices-names.json */
  nickname: string | null
  kind: DeviceKind
  role: 'router' | 'self' | null
  online: boolean
  /** Last time it was seen online (ms since the epoch) */
  lastSeen: number
  /** A random MAC (phones, tablets) */
  privateMac: boolean
}

export interface DevicesSnapshot {
  interface: string | null
  network: string | null
  /** Probing the network (else only the devices that talked to this computer lately show) */
  scan: boolean
  scanning: boolean
  scannedAt: number | null
  devices: Device[]
}

const KINDS: readonly DeviceKind[] = [
  'router', 'computer', 'phone', 'tv', 'printer', 'console', 'speaker', 'network', 'gadget', 'unknown',
]

const str = (v: unknown): string | null => typeof v === 'string' && v.length > 0 ? v : null

/** Validate GET /devices (null when it isn't a devices response) */
export function parseDevices(data: unknown): DevicesSnapshot | null {
  if (typeof data !== 'object' || data === null) return null
  const d = data as Record<string, unknown>
  if (!Array.isArray(d.devices)) return null
  const devices: Device[] = []
  for (const raw of d.devices) {
    if (typeof raw !== 'object' || raw === null) continue
    const r = raw as Record<string, unknown>
    const mac = str(r.mac)
    const ip = str(r.ip)
    if (!mac || !ip || typeof r.lastSeen !== 'number') continue
    devices.push({
      mac,
      ip,
      vendor: str(r.vendor),
      name: str(r.name),
      nickname: str(r.nickname),
      kind: KINDS.includes(r.kind as DeviceKind) ? r.kind as DeviceKind : 'unknown',
      role: r.role === 'router' || r.role === 'self' ? r.role : null,
      online: r.online === true,
      lastSeen: r.lastSeen,
      privateMac: r.privateMac === true,
    })
  }
  return {
    interface: str(d.interface),
    network: str(d.network),
    scan: d.scan === true,
    scanning: d.scanning === true,
    scannedAt: typeof d.scannedAt === 'number' ? d.scannedAt : null,
    devices,
  }
}

/** A device that left stays (gray) this long after it was last seen, then walks out */
export const OFFLINE_LINGER_MS = 5 * 60 * 1000

/** In the bar now: online, or left a short while ago (shown gray) */
export function barGuests(devices: readonly Device[], now: number): Device[] {
  return devices.filter(d => d.online || now - d.lastSeen < OFFLINE_LINGER_MS)
}

const KIND_LABEL: Record<DeviceKind, string> = {
  router: 'Router',
  computer: 'Computer',
  phone: 'Phone',
  tv: 'TV',
  printer: 'Printer',
  console: 'Console',
  speaker: 'Speaker',
  network: 'Network',
  gadget: 'Gadget',
  unknown: 'Device',
}

/** Name tag: nickname, else the DNS name, else manufacturer (or kind) and the address's end */
export function deviceLabel(d: Device): string {
  if (d.nickname) return d.nickname
  if (d.role === 'self') return 'This computer'
  if (d.name) return d.name
  if (d.role === 'router') return d.vendor ? `Router · ${d.vendor}` : 'Router'
  const end = d.ip.split('.').pop()
  return `${d.vendor ?? KIND_LABEL[d.kind]} .${end}`
}

/** Shirt colors by kind; this computer in gold, the router (bartender) in white */
const KIND_COLOR: Record<DeviceKind, number> = {
  router: 0xf4f1ea,
  computer: 0x60a5fa,
  phone: 0xe879f9,
  tv: 0xf59e0b,
  printer: 0x94a3b8,
  console: 0xef4444,
  speaker: 0xa78bfa,
  network: 0x22d3ee,
  gadget: 0x34d399,
  unknown: 0xd6c7b0,
}
export const SELF_COLOR = 0xfacc15
/** A device that left, before it walks out */
export const OFFLINE_COLOR = 0x7c7f84

export function deviceColor(d: Device): number {
  if (!d.online) return OFFLINE_COLOR
  return d.role === 'self' ? SELF_COLOR : KIND_COLOR[d.kind]
}

/** Name tag light: green online, gray gone */
export const ONLINE_LIGHT = 0x22c55e
export const OFFLINE_LIGHT = 0x8b939c

/** Where a device would rather be: the router behind the counter, this computer in the VIP armchair */
export function preferredPlaces(d: Device): PlacePreference[] {
  if (d.role === 'router') return ['bartender', 'standing']
  if (d.role === 'self') return ['vip', 'seat', 'standing']
  return ['seat', 'standing']
}

const fits = (want: PlacePreference, kind: PlaceKind) =>
  want === 'seat' ? kind === 'stool' || kind === 'table' : want === kind

/** A stable number from the MAC (skin, hair and pants of its person) */
export function macSeed(mac: string): number {
  let h = 2166136261
  for (let i = 0; i < mac.length; i++) {
    h ^= mac.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

/**
 * Seats for `guests` (in order), keeping the ones already taken
 * (`current`: MAC → place index). `places` are tried in the order given
 * (the bar passes them in SEAT_ORDER). Returns MAC → place index; guests
 * left without a place aren't in it.
 */
export function assignPlaces(
  guests: readonly Device[],
  places: readonly { index: number; kind: PlaceKind }[],
  current: ReadonlyMap<string, number>,
): Map<string, number> {
  const out = new Map<string, number>()
  const taken = new Set<number>()
  const here = new Set(guests.map(g => g.mac))
  // Keep who is seated where they are
  for (const [mac, index] of current) {
    if (here.has(mac)) {
      out.set(mac, index)
      taken.add(index)
    }
  }
  for (const g of guests) {
    if (out.has(g.mac)) continue
    for (const kind of preferredPlaces(g)) {
      const place = places.find(p => fits(kind, p.kind) && !taken.has(p.index))
      if (place) {
        out.set(g.mac, place.index)
        taken.add(place.index)
        break
      }
    }
  }
  return out
}
