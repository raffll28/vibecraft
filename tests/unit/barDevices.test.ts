/**
 * Devices on the network: validation of GET /devices, who is in the bar,
 * name tags, and who sits where.
 */

import { strict as assert } from 'node:assert'
import { describe, it } from 'node:test'
import {
  assignPlaces, barGuests, type Device, deviceColor, deviceLabel, macSeed, OFFLINE_COLOR, OFFLINE_LINGER_MS,
  parseDevices, SELF_COLOR,
} from '../../src/scene/bar/devices.ts'
import { BAR_PLACES, SEAT_ORDER } from '../../src/scene/bar/layout.ts'

const device = (over: Partial<Device>): Device => ({
  mac: 'aa:bb:cc:00:00:01',
  ip: '192.168.0.40',
  vendor: null,
  name: null,
  nickname: null,
  kind: 'unknown',
  role: null,
  online: true,
  lastSeen: 1000,
  privateMac: false,
  ...over,
})

describe('GET /devices', () => {
  it('keeps well-formed devices and fills defaults', () => {
    const snap = parseDevices({
      interface: 'enp6s0',
      network: '192.168.0.0/24',
      scan: true,
      scanning: false,
      scannedAt: 5,
      devices: [
        { mac: '90:58:51:ad:0a:01', ip: '192.168.0.1', vendor: 'Vantiva', kind: 'router', role: 'router', online: true, lastSeen: 9 },
        { mac: 'x', ip: '192.168.0.2', kind: 'toaster', role: 'boss', lastSeen: 3 },
        { mac: 'no-ip', lastSeen: 3 },
        null,
      ],
    })
    assert.ok(snap)
    assert.equal(snap.network, '192.168.0.0/24')
    assert.equal(snap.devices.length, 2)
    assert.equal(snap.devices[0].role, 'router')
    assert.equal(snap.devices[1].kind, 'unknown')
    assert.equal(snap.devices[1].role, null)
    assert.equal(snap.devices[1].online, false)
  })

  it('rejects anything else', () => {
    assert.equal(parseDevices(null), null)
    assert.equal(parseDevices({ ports: [] }), null)
    assert.equal(parseDevices('devices'), null)
  })
})

describe('the bar', () => {
  it('shows who is online, and who left a short while ago', () => {
    const now = 10 * OFFLINE_LINGER_MS
    const guests = barGuests([
      device({ mac: 'on' }),
      device({ mac: 'just-left', online: false, lastSeen: now - OFFLINE_LINGER_MS + 1 }),
      device({ mac: 'long-gone', online: false, lastSeen: now - OFFLINE_LINGER_MS }),
    ], now)
    assert.deepEqual(guests.map(g => g.mac), ['on', 'just-left'])
  })

  it('names devices: nickname, DNS name, then manufacturer or kind and address', () => {
    assert.equal(deviceLabel(device({ nickname: 'Living room TV', name: 'lgtv' })), 'Living room TV')
    assert.equal(deviceLabel(device({ name: 'Galaxy-S21', vendor: 'Samsung' })), 'Galaxy-S21')
    assert.equal(deviceLabel(device({ vendor: 'Samsung', ip: '192.168.0.12' })), 'Samsung .12')
    assert.equal(deviceLabel(device({ kind: 'phone', ip: '192.168.0.11' })), 'Phone .11')
    assert.equal(deviceLabel(device({ role: 'router', vendor: 'Vantiva' })), 'Router · Vantiva')
    assert.equal(deviceLabel(device({ role: 'self' })), 'This computer')
    assert.equal(deviceLabel(device({ role: 'self', name: 'pc-System-Product-Name' })), 'This computer')
    assert.equal(deviceLabel(device({ role: 'self', nickname: 'Desktop' })), 'Desktop')
  })

  it('colors this computer gold and devices that left gray', () => {
    assert.equal(deviceColor(device({ role: 'self' })), SELF_COLOR)
    assert.equal(deviceColor(device({ role: 'self', online: false })), OFFLINE_COLOR)
    assert.notEqual(deviceColor(device({ kind: 'phone' })), deviceColor(device({ kind: 'tv' })))
  })

  it('seats the router behind the counter, this computer in the VIP armchair, the rest in seat order', () => {
    const guests = [
      device({ mac: 'self', role: 'self' }),
      device({ mac: 'router', role: 'router' }),
      device({ mac: 'phone' }),
    ]
    const seats = assignPlaces(guests, BAR_PLACES, new Map())
    const kind = (mac: string) => BAR_PLACES[seats.get(mac)!].kind
    assert.equal(kind('self'), 'vip')
    assert.equal(kind('router'), 'bartender')
    assert.equal(kind('phone'), 'stool')
    // Taking places in SEAT_ORDER, stools and tables alternate
    const order = SEAT_ORDER.map(i => BAR_PLACES[i])
    const four = assignPlaces([1, 2, 3, 4].map(i => device({ mac: `g${i}` })), order, new Map())
    assert.deepEqual([...four.values()].map(i => BAR_PLACES[i].kind), ['stool', 'table', 'stool', 'table'])
  })

  it('seat order covers every stool and chair once', () => {
    const seats = BAR_PLACES.filter(p => p.kind === 'stool' || p.kind === 'table').map(p => p.index)
    assert.deepEqual([...SEAT_ORDER].sort((a, b) => a - b), seats)
  })

  it('keeps people where they sit, and frees the places of those who left', () => {
    const a = device({ mac: 'a' })
    const b = device({ mac: 'b' })
    const first = assignPlaces([a, b], BAR_PLACES, new Map())
    // a leaves, c arrives: b stays put, c takes a's stool (the first free one)
    const c = device({ mac: 'c' })
    const second = assignPlaces([b, c], BAR_PLACES, first)
    assert.equal(second.get('b'), first.get('b'))
    assert.equal(second.get('c'), first.get('a'))
    assert.ok(!second.has('a'))
  })

  it('leaves out guests past the last place', () => {
    const many = Array.from({ length: BAR_PLACES.length + 3 }, (_, i) => device({ mac: `m${i}` }))
    const seats = assignPlaces(many, BAR_PLACES, new Map())
    // Everyone but the bartender's and VIP's places (kept for the router and this computer)
    assert.equal(seats.size, BAR_PLACES.length - 2)
    assert.equal(new Set(seats.values()).size, seats.size)
  })

  it('gives each device the same look every time', () => {
    assert.equal(macSeed('aa:bb'), macSeed('aa:bb'))
    assert.notEqual(macSeed('aa:bb'), macSeed('aa:bc'))
  })
})
