/**
 * Server floor: labels for open ports, and validation of GET /ports.
 */

import { strict as assert } from 'node:assert'
import { describe, it } from 'node:test'
import {
  type OpenPort,
  parsePorts,
  portDetail,
  portStatus,
  portTitle,
  rackOrder,
  serviceName,
} from '../../src/scene/servers/ports.ts'

const port = (p: Partial<OpenPort>): OpenPort => ({
  port: 1,
  addresses: ['127.0.0.1'],
  exposed: false,
  pid: null,
  process: null,
  active: true,
  lastSeen: null,
  ...p,
})

describe('port labels', () => {
  it('names the process, else the known service, else unknown', () => {
    assert.equal(portTitle(port({ port: 6463, process: 'Discord' })), 'Discord')
    assert.equal(portTitle(port({ port: 27017 })), 'MongoDB')
    assert.equal(portTitle(port({ port: 49999 })), 'unknown')
  })

  it('tells local from exposed from off', () => {
    assert.equal(portDetail(port({ port: 11434 })), 'local only')
    assert.equal(portDetail(port({ port: 445, exposed: true })), 'network')
    assert.equal(portStatus(port({})), 'local')
    assert.equal(portStatus(port({ exposed: true })), 'exposed')
    assert.equal(portStatus(port({ exposed: true, active: false })), 'off')
  })

  it('says since when an inactive port is off: the time today, else the date', () => {
    const seen = new Date(2026, 11, 9, 14, 32).getTime()
    const off = port({ active: false, lastSeen: seen })
    assert.equal(portDetail(off, new Date(2026, 11, 9, 18, 0).getTime(), 'pt-BR'), 'off since 14:32')
    assert.equal(portDetail(off, new Date(2026, 11, 11, 9, 0).getTime(), 'pt-BR'), 'off since 09/12')
    assert.equal(portDetail(port({ active: false })), 'off')
  })

  it('fills racks with ports in use first', () => {
    const order = rackOrder([port({ port: 80, active: false }), port({ port: 9000 }), port({ port: 22 })])
    assert.deepEqual(order.map(p => p.port), [22, 9000, 80])
  })

  it('knows only its own ports (no prototype keys)', () => {
    assert.equal(serviceName(22), 'SSH')
    assert.equal(serviceName(12345), null)
  })
})

describe('parsePorts', () => {
  it('keeps valid entries and normalizes fields', () => {
    const ports = parsePorts({
      ports: [
        { port: 4003, addresses: ['127.0.0.1'], exposed: false, pid: 42, process: 'vibecraft-serve' },
        { port: 445, addresses: ['0.0.0.0', 7], exposed: true, pid: null, process: null },
        { port: '80' },
        { port: 1.5 },
        null,
      ],
    })
    assert.deepEqual(ports, [
      { port: 4003, addresses: ['127.0.0.1'], exposed: false, pid: 42, process: 'vibecraft-serve', active: true, lastSeen: null },
      { port: 445, addresses: ['0.0.0.0'], exposed: true, pid: null, process: null, active: true, lastSeen: null },
    ])
    const [off] = parsePorts({ ports: [{ port: 5432, active: false, lastSeen: 1000, process: 'postgres' }] })!
    assert.equal(off.active, false)
    assert.equal(off.lastSeen, 1000)
  })

  it('rejects answers that are not a port list', () => {
    assert.equal(parsePorts(null), null)
    assert.equal(parsePorts({ error: 'x' }), null)
    assert.equal(parsePorts([1, 2]), null)
  })
})
