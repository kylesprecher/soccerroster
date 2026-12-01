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
  /** Crop rectangle in source pixels (may extend outside the image). */
  rect: Box
  /** True if the automatic crop had to zoom in to avoid a floating cut-off body. */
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
  let frameH = faceH / target.faceH / adjust.zoom
  let fitted = false

  // If the subject is cut off by the bottom of the photo, don't let the frame extend below it —
  // otherwise the torso would end in a hard line in the middle of the card.
  const bottomCut = a?.person ? a.person.y + a.person.h >= H - 2 : true
  const frameTopOffset = target.eyeY + adjust.dy
  if (bottomCut) {
    const maxFrameH = (H - eyeY) / (1 - frameTopOffset)
    if (frameH > maxFrameH && maxFrameH > 0) {
      frameH = maxFrameH
      fitted = true
    }
  }
  // Without background replacement, also keep the frame inside the photo horizontally / at the top.
  if (!replaceBg) {
    const maxByW = W / aspect
    const maxByTop = eyeY / frameTopOffset
    const lim = Math.min(maxByW, maxByTop, H)
    if (frameH > lim) {
      frameH = lim
      fitted = true
    }
  }
  const frameW = frameH * aspect
  let x = cx - frameW / 2 - adjust.dx * frameW
  let y = eyeY - frameTopOffset * frameH
  if (!replaceBg) {
    x = Math.max(0, Math.min(W - frameW, x))
    y = Math.max(0, Math.min(H - frameH, y))
  }
  const overflow = x < -1 || y < -1 || x + frameW > W + 1 || y + frameH > H + 1
  return { rect: { x, y, w: frameW, h: frameH }, fitted, overflow }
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
    const { rect } = computeCrop(photo, w / h, settings.framing, adjust, replace)
    const img = await getBitmap(photo.blob)
    const k = w / rect.w
    paintBg()
    ctx.imageSmoothingQuality = 'high'
    if (replace) {
      const layer = document.createElement('canvas')
      layer.width = w
      layer.height = h
      const lctx = layer.getContext('2d')!
      lctx.imageSmoothingQuality = 'high'
      lctx.setTransform(k, 0, 0, k, -rect.x * k, -rect.y * k)
      lctx.drawImage(img, 0, 0, photo.width, photo.height)
      lctx.globalCompositeOperation = 'destination-in'
      const matte = await getBitmap(photo.analysis!.matte!)
      lctx.drawImage(matte, 0, 0, photo.width, photo.height)
      ctx.drawImage(layer, 0, 0)
    } else {
      ctx.setTransform(k, 0, 0, k, -rect.x * k, -rect.y * k)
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
