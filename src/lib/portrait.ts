import type { Box, CropAdjust, Framing, PhotoAsset, PhotoSettings, PhotoShape } from '../types'
import { decodeImage } from './vision'
import { mix } from './colors'

/**
 * Framing targets, expressed relative to the output frame. Every photo is scaled so that the
 * face occupies the same fraction of the frame height, with the eyes on the same line.
 */
export const FRAMING: Record<Framing, { label: string; faceH: number; eyeY: number }> = {
  headshot: { label: 'Tight headshot', faceH: 0.4, eyeY: 0.42 },
  shoulders: { label: 'Head & shoulders', faceH: 0.3, eyeY: 0.38 },
  chest: { label: 'Chest up', faceH: 0.22, eyeY: 0.32 },
}

export interface CropResult {
  /**
   * Crop rectangle in the *levelled* frame: source pixels after rotating the photo by -angle
   * around `pivot`. With angle 0 this is plain source pixels (it may extend outside the image).
   */
  rect: Box
  /** Rotation (radians) of the source's eye line; the photo is drawn rotated by -angle. */
  angle: number
  /** Point the photo rotates around (the eye midpoint), in source pixels. */
  pivot: { x: number; y: number }
  /** True if the automatic crop had to zoom in to stay within the photo. */
  fitted: boolean
  /** True if the crop extends past the photo edges (padding visible in "original" background mode). */
  overflow: boolean
}

export function computeCrop(photo: PhotoAsset, aspect: number, framing: Framing, adjust: CropAdjust, replaceBg: boolean): CropResult {
  const W = photo.width
  const H = photo.height
  const a = photo.analysis
  const target = FRAMING[framing]
  let faceH: number, cx: number, eyeY: number
  if (a?.face) {
    faceH = a.face.h
    cx = a.face.x + a.face.w / 2
    eyeY = a.eyes ? a.eyes.y : a.face.y + a.face.h * 0.42
    // Blend horizontal centre between eye midpoint and box centre for stability.
    if (a.eyes) cx = (cx + a.eyes.x) / 2
  } else {
    // No analysis: centred crop of the upper part of the picture.
    faceH = Math.min(W / aspect, H) * target.faceH
    cx = W / 2
    eyeY = H * 0.3
  }
  // Level the eyes: rotate around the eye midpoint (which therefore stays put).
  const angle = (a?.roll ?? 0) - ((adjust.rotate ?? 0) * Math.PI) / 180
  const pivot = { x: a?.eyes?.x ?? cx, y: eyeY }
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  // Levelled-frame point -> source point.
  const toSource = (x: number, y: number) => ({
    x: pivot.x + cos * (x - pivot.x) - sin * (y - pivot.y),
    y: pivot.y + sin * (x - pivot.x) + cos * (y - pivot.y),
  })
  const frameTopOffset = target.eyeY + adjust.dy
  const rectFor = (frameH: number): Box => {
    const w = frameH * aspect
    return { x: cx - w / 2 - adjust.dx * w, y: eyeY - frameTopOffset * frameH, w, h: frameH }
  }
  const corners = (r: Box) => [toSource(r.x, r.y), toSource(r.x + r.w, r.y), toSource(r.x, r.y + r.h), toSource(r.x + r.w, r.y + r.h)]

  // If the subject is cut off by the bottom of the photo, don't let the frame extend below it —
  // otherwise the torso would end in a hard line in the middle of the card.
  const bottomCut = a?.person ? a.person.y + a.person.h >= H - 2 : true

  /** Returns the rect for this size (shifted sideways if needed), or null if it can't fit. */
  const place = (frameH: number): Box | null => {
    const r = rectFor(frameH)
    if (bottomCut) {
      const [, , bl, br] = corners(r)
      if (Math.max(bl.y, br.y) > H + 1) return null
    }
    if (replaceBg) return r
    // Keep the whole frame on the photo. Allow a horizontal shift t (in the levelled frame,
    // which moves source points by t·(cos, sin)); vertical position stays on the eye line.
    let lo = -Infinity
    let hi = Infinity
    const bound = (v: number, d: number, min: number, max: number) => {
      // need min <= v + t·d <= max
      if (Math.abs(d) < 1e-9) {
        if (v < min - 1 || v > max + 1) lo = Infinity
        return
      }
      const t1 = (min - v) / d
      const t2 = (max - v) / d
      lo = Math.max(lo, Math.min(t1, t2))
      hi = Math.min(hi, Math.max(t1, t2))
    }
    for (const c of corners(r)) {
      bound(c.x, cos, 0, W)
      bound(c.y, sin, 0, H)
    }
    // Cap the shift so the face stays near the centre: beyond that, zooming in is the better fix
    // (a slightly tilted frame could otherwise "fit" by sliding far sideways).
    const maxShift = r.w * 0.2
    lo = Math.max(lo, -maxShift)
    hi = Math.min(hi, maxShift)
    if (lo > hi + 1e-6) return null
    const t = Math.min(hi, Math.max(lo, 0))
    return { ...r, x: r.x + t }
  }

  const want = faceH / target.faceH / adjust.zoom
  let rect = place(want)
  let fitted = false
  if (!rect) {
    // Zoom in just enough to fit (binary search on frame height).
    let lo = want * 0.02
    let hi = want
    for (let i = 0; i < 30; i++) {
      const mid = (lo + hi) / 2
      if (place(mid)) lo = mid
      else hi = mid
    }
    rect = place(lo) ?? rectFor(lo)
    fitted = true
  }
  const overflow = corners(rect).some((c) => c.x < -1 || c.y < -1 || c.x > W + 1 || c.y > H + 1)
  return { rect, angle, pivot, fitted, overflow }
}

/** Sets a canvas transform that draws source pixels so that `rect` (levelled frame) fills w×h. */
function applyCropTransform(ctx: CanvasRenderingContext2D, crop: CropResult, w: number) {
  const k = w / crop.rect.w
  const { rect, angle, pivot } = crop
  ctx.setTransform(k, 0, 0, k, -rect.x * k, -rect.y * k)
  ctx.translate(pivot.x, pivot.y)
  ctx.rotate(-angle)
  ctx.translate(-pivot.x, -pivot.y)
}

// ---- Decoded-image cache --------------------------------------------------------

const bitmapCache = new Map<Blob, Promise<ImageBitmap>>()

export function getBitmap(blob: Blob): Promise<ImageBitmap> {
  let p = bitmapCache.get(blob)
  if (!p) {
    p = decodeImage(blob)
    bitmapCache.set(blob, p)
  }
  return p
}

export function backgroundColor(settings: PhotoSettings): string | null {
  switch (settings.background) {
    case 'original':
      return null
    case 'white':
      return '#ffffff'
    case 'logo':
      return settings.logoColor
    case 'custom':
      return settings.customColor
  }
}

export interface RenderOptions {
  width: number
  height: number
  settings: PhotoSettings
  adjust: CropAdjust
  shape?: PhotoShape
  /** Colour painted outside a rounded/circular shape (the card background). */
  outerColor?: string
  cornerRadius?: number
}

/** Appends the shape outline to the current path (call beginPath first if needed). */
export function shapePath(ctx: CanvasRenderingContext2D, w: number, h: number, shape: PhotoShape, radius: number) {
  if (shape === 'circle') {
    const r = Math.min(w, h) / 2
    ctx.moveTo(w / 2 + r, h / 2)
    ctx.arc(w / 2, h / 2, r, 0, Math.PI * 2)
  } else if (shape === 'rounded') {
    ctx.roundRect(0, 0, w, h, radius)
  } else {
    ctx.rect(0, 0, w, h)
  }
}

/** Renders a player's photo with the uniform crop and chosen background into a canvas. */
export async function renderPortrait(photo: PhotoAsset | null, opts: RenderOptions): Promise<HTMLCanvasElement> {
  const { width: w, height: h, settings, adjust } = opts
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')!
  const bg = backgroundColor(settings) ?? '#e9ecef'

  const paintBg = () => {
    if (settings.gradient && settings.background !== 'original') {
      const g = ctx.createRadialGradient(w * 0.5, h * 0.35, 0, w * 0.5, h * 0.45, Math.max(w, h) * 0.85)
      g.addColorStop(0, mix(bg, '#ffffff', 0.28))
      g.addColorStop(1, mix(bg, '#000000', 0.22))
      ctx.fillStyle = g
    } else {
      ctx.fillStyle = bg
    }
    ctx.fillRect(0, 0, w, h)
  }

  if (!photo) {
    paintBg()
    // Silhouette placeholder.
    ctx.fillStyle = 'rgba(0,0,0,0.18)'
    ctx.beginPath()
    ctx.arc(w / 2, h * 0.4, w * 0.18, 0, Math.PI * 2)
    ctx.fill()
    ctx.beginPath()
    ctx.ellipse(w / 2, h * 1.02, w * 0.42, h * 0.38, 0, 0, Math.PI * 2)
    ctx.fill()
  } else {
    const replace = settings.background !== 'original' && !!photo.analysis?.matte
    const crop = computeCrop(photo, w / h, settings.framing, adjust, replace)
    const img = await getBitmap(photo.blob)
    paintBg()
    ctx.imageSmoothingQuality = 'high'
    if (replace && photo.analysis!.matteKind === 'cutout') {
      applyCropTransform(ctx, crop, w)
      ctx.drawImage(await getBitmap(photo.analysis!.matte!), 0, 0, photo.width, photo.height)
      ctx.setTransform(1, 0, 0, 1, 0, 0)
    } else if (replace) {
      const layer = document.createElement('canvas')
      layer.width = w
      layer.height = h
      const lctx = layer.getContext('2d')!
      lctx.imageSmoothingQuality = 'high'
      applyCropTransform(lctx, crop, w)
      lctx.drawImage(img, 0, 0, photo.width, photo.height)
      lctx.globalCompositeOperation = 'destination-in'
      const matte = await getBitmap(photo.analysis!.matte!)
      lctx.drawImage(matte, 0, 0, photo.width, photo.height)
      ctx.drawImage(layer, 0, 0)
    } else {
      applyCropTransform(ctx, crop, w)
      ctx.drawImage(img, 0, 0, photo.width, photo.height)
      ctx.setTransform(1, 0, 0, 1, 0, 0)
    }
  }

  const shape = opts.shape ?? 'square'
  if (shape !== 'square' && opts.outerColor) {
    // Paint everything outside the shape in the card colour (keeps output a compact JPEG).
    ctx.save()
    ctx.beginPath()
    ctx.rect(0, 0, w, h)
    shapePath(ctx, w, h, shape, opts.cornerRadius ?? w * 0.08)
    ctx.fillStyle = opts.outerColor
    ctx.fill('evenodd')
    ctx.restore()
  }
  return canvas
}

export async function canvasToJpeg(canvas: HTMLCanvasElement, quality = 0.9): Promise<Uint8Array> {
  const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/jpeg', quality))
  if (!blob) throw new Error('Could not encode image')
  return new Uint8Array(await blob.arrayBuffer())
}
