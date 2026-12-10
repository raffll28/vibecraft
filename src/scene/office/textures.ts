/**
 * Canvas textures drawn at runtime: no image files to download.
 */

import * as THREE from 'three'

const FONT = 'system-ui, -apple-system, "Segoe UI", sans-serif'
const MONO = 'ui-monospace, "JetBrains Mono", Consolas, monospace'

function canvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  return [c, c.getContext('2d')!]
}

const hex = (color: number) => `#${color.toString(16).padStart(6, '0')}`

/** Seeded random (mulberry32), so the floor looks the same on every load */
function seeded(seed: number): () => number {
  return () => {
    seed |= 0
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Wooden planks, repeated over the floor */
export function woodFloorTexture(repeatX: number, repeatY: number): THREE.CanvasTexture {
  const [c, ctx] = canvas(512, 512)
  const rand = seeded(7)
  const plankH = 64
  for (let row = 0; row < 512 / plankH; row++) {
    let x = -rand() * 200
    while (x < 512) {
      const len = 180 + rand() * 160
      const shade = 0.9 + rand() * 0.16
      const r = Math.round(0xc4 * shade), g = Math.round(0x98 * shade), b = Math.round(0x68 * shade)
      ctx.fillStyle = `rgb(${r},${g},${b})`
      ctx.fillRect(x, row * plankH, len, plankH)
      // Grain
      ctx.strokeStyle = `rgba(90,55,30,${0.06 + rand() * 0.06})`
      ctx.lineWidth = 1
      for (let i = 0; i < 4; i++) {
        const y = row * plankH + 8 + rand() * (plankH - 16)
        ctx.beginPath()
        ctx.moveTo(x, y)
        ctx.bezierCurveTo(x + len / 3, y + rand() * 6 - 3, x + (2 * len) / 3, y + rand() * 6 - 3, x + len, y)
        ctx.stroke()
      }
      // Seams
      ctx.fillStyle = 'rgba(70,45,25,0.35)'
      ctx.fillRect(x, row * plankH, 2, plankH)
      x += len
    }
    ctx.fillStyle = 'rgba(70,45,25,0.3)'
    ctx.fillRect(0, row * plankH, 512, 2)
  }
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping
  tex.repeat.set(repeatX, repeatY)
  tex.anisotropy = 4
  return tex
}

/** Soft round shadow under a character (cheaper than a real shadow) */
let blobTexture: THREE.CanvasTexture | null = null
export function blobShadowTexture(): THREE.CanvasTexture {
  if (blobTexture) return blobTexture
  const [c, ctx] = canvas(64, 64)
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32)
  g.addColorStop(0, 'rgba(0,0,0,0.45)')
  g.addColorStop(0.6, 'rgba(0,0,0,0.2)')
  g.addColorStop(1, 'rgba(0,0,0,0)')
  ctx.fillStyle = g
  ctx.fillRect(0, 0, 64, 64)
  blobTexture = new THREE.CanvasTexture(c)
  return blobTexture
}

/** A wall sign / TV with a line of text */
export function signTexture(title: string, subtitle: string, accent: number): THREE.CanvasTexture {
  const [c, ctx] = canvas(512, 256)
  ctx.fillStyle = '#12161a'
  ctx.fillRect(0, 0, 512, 256)
  ctx.fillStyle = hex(accent)
  ctx.font = `700 68px ${MONO}`
  ctx.textBaseline = 'middle'
  ctx.fillText(`> ${title}`, 36, 110)
  ctx.fillStyle = 'rgba(255,255,255,0.6)'
  ctx.font = `400 26px ${MONO}`
  ctx.fillText(subtitle, 40, 180)
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

export interface ScreenContent {
  /** Session name, or null for a free desk */
  name: string | null
  /** Traffic light color */
  status: number
  /** Status word (FREE / BUSY / NEEDS YOU) */
  statusText: string
  /** What Claude is doing ("Edit main.ts") */
  activity: string
}

/** Draw a monitor's screen: name, status bar, current activity */
export function drawScreen(ctx: CanvasRenderingContext2D, w: number, h: number, s: ScreenContent): void {
  ctx.fillStyle = '#0d1114'
  ctx.fillRect(0, 0, w, h)
  if (!s.name) {
    // Free desk: screensaver
    ctx.fillStyle = 'rgba(255,255,255,0.12)'
    ctx.font = `600 26px ${MONO}`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText('zzz', w / 2, h / 2)
    ctx.textAlign = 'left'
    return
  }
  const status = hex(s.status)
  // Status bar on top
  ctx.fillStyle = status
  ctx.fillRect(0, 0, w, 30)
  ctx.fillStyle = '#0d1114'
  ctx.font = `700 20px ${MONO}`
  ctx.textBaseline = 'middle'
  ctx.fillText(s.statusText, 12, 16)
  // Name
  ctx.fillStyle = '#ffffff'
  ctx.font = `700 26px ${FONT}`
  ctx.fillText(fit(ctx, s.name, w - 24), 12, 62)
  // Activity, like a terminal line
  ctx.fillStyle = status
  ctx.font = `500 20px ${MONO}`
  ctx.fillText(fit(ctx, `> ${s.activity}`, w - 24), 12, 100)
}

/** Truncate text with an ellipsis to fit maxWidth */
function fit(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text
  let t = text
  while (t.length > 1 && ctx.measureText(t + '…').width > maxWidth) t = t.slice(0, -1)
  return t + '…'
}

/** Draw a floating name tag: pill with a status light and the name */
/** Draws the pill centered on the canvas; returns its width as a fraction of the canvas */
export function drawNameTag(ctx: CanvasRenderingContext2D, w: number, h: number, name: string, status: number, accent: number): number {
  ctx.clearRect(0, 0, w, h)
  ctx.font = `600 30px ${FONT}`
  const text = fit(ctx, name, w - 110)
  const textW = ctx.measureText(text).width
  const pillW = textW + 92
  const x = (w - pillW) / 2
  const y = 8
  const ph = h - 16
  // Pill
  ctx.fillStyle = 'rgba(18,20,22,0.88)'
  roundRect(ctx, x, y, pillW, ph, ph / 2)
  ctx.fill()
  ctx.strokeStyle = hex(accent)
  ctx.lineWidth = 3
  ctx.stroke()
  // Status light
  const cx = x + 30
  const cy = h / 2
  ctx.fillStyle = hex(status)
  ctx.shadowColor = hex(status)
  ctx.shadowBlur = 10
  ctx.beginPath()
  ctx.arc(cx, cy, 10, 0, Math.PI * 2)
  ctx.fill()
  ctx.shadowBlur = 0
  // Name
  ctx.fillStyle = '#ffffff'
  ctx.textBaseline = 'middle'
  ctx.fillText(text, x + 52, cy + 1)
  return pillW / w
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
}

/** A "!" speech bubble for sessions that need the user */
let alertTexture: THREE.CanvasTexture | null = null
export function alertBubbleTexture(): THREE.CanvasTexture {
  if (alertTexture) return alertTexture
  const [c, ctx] = canvas(128, 128)
  ctx.fillStyle = '#ef4444'
  ctx.beginPath()
  ctx.arc(64, 56, 46, 0, Math.PI * 2)
  ctx.moveTo(48, 96)
  ctx.lineTo(64, 124)
  ctx.lineTo(78, 96)
  ctx.fill()
  ctx.fillStyle = '#ffffff'
  ctx.font = `900 70px ${FONT}`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText('!', 64, 60)
  alertTexture = new THREE.CanvasTexture(c)
  alertTexture.colorSpace = THREE.SRGBColorSpace
  return alertTexture
}
