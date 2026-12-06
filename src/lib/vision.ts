import { FaceDetector, FilesetResolver, ImageSegmenter } from '@mediapipe/tasks-vision'
import type { Box, PhotoAnalysis } from '../types'
import { guidedFilter, keepComponent, upsampleBilinear } from './matte'
import { isArtifact } from './platform'
import { CUTOUT_MODEL, MATTE_SIZE, buildCutout, cleanMatte, predictMatte } from './cutout'

// WASM is served by the app (copied from node_modules on install); models come from Google's CORS-enabled CDN.
const WASM_BASE = new URL(`${import.meta.env.BASE_URL}mediapipe`, window.location.href).toString()
const FACE_MODEL =
  'https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite'
const SEG_MODEL =
  'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_multiclass_256x256/float32/latest/selfie_multiclass_256x256.tflite'

/** Long side of the working image used for matting. Cards print at ~400px so this is plenty. */
const WORK_SIZE = 1280

interface Models {
  face: FaceDetector
  seg: ImageSegmenter
}

let modelsPromise: Promise<Models> | null = null

/**
 * Inside a claude.ai Artifact other hosts are unreachable, so the models ship with the page
 * (the 16 MB segmenter is split in two to stay under the per-file limit).
 */
async function localModel(parts: string[]): Promise<Uint8Array> {
  const bufs = await Promise.all(
    parts.map(async (p) => {
      const r = await fetch(new URL(`${import.meta.env.BASE_URL}models/${p}`, window.location.href))
      if (!r.ok) throw new Error(`Missing model file ${p}`)
      return new Uint8Array(await r.arrayBuffer())
    }),
  )
  const out = new Uint8Array(bufs.reduce((a, b) => a + b.length, 0))
  let o = 0
  for (const b of bufs) {
    out.set(b, o)
    o += b.length
  }
  return out
}

async function createModels(delegate: 'GPU' | 'CPU'): Promise<Models> {
  const fileset = await FilesetResolver.forVisionTasks(WASM_BASE)
  const faceAsset = isArtifact ? { modelAssetBuffer: await localModel(['face-model.wasm']) } : { modelAssetPath: FACE_MODEL }
  const segAsset = isArtifact ? { modelAssetBuffer: await localModel(['seg-model.1.wasm', 'seg-model.2.wasm']) } : { modelAssetPath: SEG_MODEL }
  const [face, seg] = await Promise.all([
    FaceDetector.createFromOptions(fileset, {
      baseOptions: { ...faceAsset, delegate },
      runningMode: 'IMAGE',
      minDetectionConfidence: 0.4,
    }),
    ImageSegmenter.createFromOptions(fileset, {
      baseOptions: { ...segAsset, delegate },
      runningMode: 'IMAGE',
      outputConfidenceMasks: true,
      outputCategoryMask: false,
    }),
  ])
  return { face, seg }
}

export function loadModels(): Promise<Models> {
  if (!modelsPromise) {
    modelsPromise = createModels('GPU').catch(() => createModels('CPU'))
    modelsPromise.catch(() => {
      modelsPromise = null
    })
  }
  return modelsPromise
}

interface FaceHit {
  box: Box
  eyes: { x: number; y: number } | null
  roll: number
  score: number
}

function detectFaces(face: FaceDetector, src: HTMLCanvasElement, offsetX = 0, offsetY = 0, scale = 1): FaceHit[] {
  const res = face.detect(src)
  return res.detections
    .filter((d) => d.boundingBox)
    .map((d) => {
      const b = d.boundingBox!
      const kp = d.keypoints
      // Keypoints 0 and 1 are the two eyes (normalised to the detector input).
      let eyes: FaceHit['eyes'] = null
      let roll = 0
      if (kp && kp.length >= 2) {
        const ax = (kp[0].x * src.width) / scale
        const ay = (kp[0].y * src.height) / scale
        const bx = (kp[1].x * src.width) / scale
        const by = (kp[1].y * src.height) / scale
        eyes = { x: offsetX + (ax + bx) / 2, y: offsetY + (ay + by) / 2 }
        // Angle of the line from the eye on the image's left to the one on its right.
        const [lx, ly, rx, ry] = ax <= bx ? [ax, ay, bx, by] : [bx, by, ax, ay]
        roll = Math.atan2(ry - ly, rx - lx)
        // Large angles are more likely a detection error or a deliberate pose than a tilted camera.
        if (Math.abs(roll) > (30 * Math.PI) / 180) roll = 0
      }
      return {
        box: {
          x: offsetX + b.originX / scale,
          y: offsetY + b.originY / scale,
          w: b.width / scale,
          h: b.height / scale,
        },
        eyes,
        roll,
        score: d.categories?.[0]?.score ?? 0,
      }
    })
}

function pickBest(hits: FaceHit[]): FaceHit | null {
  if (!hits.length) return null
  // Prefer large, confident faces (the subject), not people in the background.
  return hits.reduce((best, h) => (h.box.w * h.box.h * (0.5 + h.score) > best.box.w * best.box.h * (0.5 + best.score) ? h : best))
}

function canvasOf(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  return c
}

function bboxOf(mask: Float32Array, w: number, h: number, thr: number): Box | null {
  let x0 = w,
    y0 = h,
    x1 = -1,
    y1 = -1
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (mask[y * w + x] > thr) {
        if (x < x0) x0 = x
        if (x > x1) x1 = x
        if (y < y0) y0 = y
        if (y > y1) y1 = y
      }
    }
  }
  if (x1 < 0) return null
  return { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 }
}

function scaleBox(b: Box | null, s: number): Box | null {
  return b ? { x: b.x * s, y: b.y * s, w: b.w * s, h: b.h * s } : null
}

export async function decodeImage(blob: Blob): Promise<ImageBitmap> {
  return createImageBitmap(blob, { imageOrientation: 'from-image' } as ImageBitmapOptions)
}

/**
 * Finds the subject's face and builds a refined person matte.
 * Multiclass selfie segmenter classes: 0 background, 1 hair, 2 body skin, 3 face skin, 4 clothes, 5 accessories.
 */
export async function analyzePhoto(blob: Blob): Promise<{ analysis: PhotoAnalysis; width: number; height: number }> {
  const { face, seg } = await loadModels()
  const bmp = await decodeImage(blob)
  const W = bmp.width
  const H = bmp.height
  const s = Math.min(1, WORK_SIZE / Math.max(W, H))
  const ww = Math.round(W * s)
  const wh = Math.round(H * s)
  const work = canvasOf(ww, wh)
  const wctx = work.getContext('2d', { willReadFrequently: true })!
  wctx.drawImage(bmp, 0, 0, ww, wh)
  bmp.close()

  // --- Segmentation -------------------------------------------------------
  let bgConf: Float32Array | null = null
  let faceSkin: Float32Array | null = null
  let mw = 0,
    mh = 0
  seg.segment(work, (result) => {
    const masks = result.confidenceMasks
    if (masks && masks.length) {
      mw = masks[0].width
      mh = masks[0].height
      bgConf = new Float32Array(masks[0].getAsFloat32Array())
      if (masks[3]) faceSkin = new Float32Array(masks[3].getAsFloat32Array())
    }
  })
  let person: Float32Array | null = null
  if (bgConf) {
    const bg = bgConf as Float32Array
    person = new Float32Array(bg.length)
    for (let i = 0; i < bg.length; i++) person[i] = 1 - bg[i]
  }

  // --- Face detection ------------------------------------------------------
  let best = pickBest(detectFaces(face, work))
  let faceSource: PhotoAnalysis['faceSource'] = best ? 'detector' : 'none'

  // Short-range detector misses small faces in full-body shots: retry on a crop around the head.
  const personBoxWork = person ? scaleBox(bboxOf(person, mw, mh, 0.5), ww / mw) : null
  if (!best && personBoxWork) {
    const side = Math.min(personBoxWork.w, personBoxWork.h) * 0.9
    const cx = personBoxWork.x + personBoxWork.w / 2
    const x0 = Math.max(0, cx - side / 2)
    const y0 = Math.max(0, personBoxWork.y - side * 0.1)
    const sz = Math.min(side, ww - x0, wh - y0)
    if (sz > 16) {
      // Detect on the original-resolution region for more pixels on the face.
      const full = await decodeImage(blob)
      const k = 512 / sz
      const crop = canvasOf(512, 512)
      crop.getContext('2d')!.drawImage(full, x0 / s, y0 / s, sz / s, sz / s, 0, 0, 512, 512)
      full.close()
      const hits = detectFaces(face, crop, x0, y0, k)
      best = pickBest(hits)
      if (best) faceSource = 'detector'
    }
  }

  let faceBoxWork: Box | null = best?.box ?? null
  const eyesWork = best?.eyes ?? null
  const roll = best?.eyes ? best.roll : 0

  // Fall back to the face-skin segmentation class.
  if (!faceBoxWork && faceSkin) {
    const fb = scaleBox(bboxOf(faceSkin, mw, mh, 0.5), ww / mw)
    if (fb && fb.w > 4 && fb.h > 4) {
      faceBoxWork = fb
      faceSource = 'segmentation'
    }
  }
  // Last resort: estimate from the top of the person silhouette.
  if (!faceBoxWork && personBoxWork) {
    const fw = personBoxWork.w * 0.28
    faceBoxWork = {
      x: personBoxWork.x + personBoxWork.w / 2 - fw / 2,
      y: personBoxWork.y + fw * 0.35,
      w: fw,
      h: fw * 1.15,
    }
    faceSource = 'estimate'
  }

  // --- Background removal ----------------------------------------------------
  let matte: Blob | null = null
  let matteKind: PhotoAnalysis['matteKind']
  let personBox: Box | null = null
  const seed = faceBoxWork ? { x: faceBoxWork.x + faceBoxWork.w / 2, y: faceBoxWork.y + faceBoxWork.h / 2 } : null

  // Preferred: the dedicated matting model, with edge colour decontamination.
  let alpha: Float32Array | null = null
  try {
    const raw = await predictMatte(work)
    alpha = upsampleBilinear(raw, MATTE_SIZE, MATTE_SIZE, ww, wh)
  } catch (e) {
    console.warn('Cut-out model unavailable, using the basic matte', e)
  }
  if (alpha) {
    cleanMatte(alpha)
    // Keep the player (and whatever they hold) but drop other people or objects not touching them.
    keepComponent(alpha, ww, wh, 0.1, seed)
    const cut = buildCutout(wctx.getImageData(0, 0, ww, wh), alpha)
    const mc = canvasOf(ww, wh)
    mc.getContext('2d')!.putImageData(cut, 0, 0)
    matte = await new Promise<Blob | null>((res) => mc.toBlob(res, 'image/png'))
    matteKind = 'cutout'
    personBox = bboxOf(alpha, ww, wh, 0.5)
  } else if (person) {
    // Fallback: refine the coarse selfie-segmenter mask with a guided filter.
    const pseed = seed ? { x: (seed.x * mw) / ww, y: (seed.y * mh) / wh } : null
    keepComponent(person, mw, mh, 0.5, pseed)
    const up = upsampleBilinear(person, mw, mh, ww, wh)
    const img = wctx.getImageData(0, 0, ww, wh)
    const gray = new Float32Array(ww * wh)
    for (let i = 0, j = 0; i < gray.length; i++, j += 4) {
      gray[i] = (0.299 * img.data[j] + 0.587 * img.data[j + 1] + 0.114 * img.data[j + 2]) / 255
    }
    const r = Math.max(4, Math.round(Math.max(ww, wh) / 160))
    const refined = guidedFilter(gray, up, ww, wh, r, 1e-3)
    const out = new ImageData(ww, wh)
    for (let i = 0, j = 0; i < refined.length; i++, j += 4) {
      // Gentle contrast curve: crisp edges while keeping soft hair transitions.
      let a = (refined[i] - 0.3) / 0.45
      a = a < 0 ? 0 : a > 1 ? 1 : a
      a = a * a * (3 - 2 * a)
      out.data[j] = 255
      out.data[j + 1] = 255
      out.data[j + 2] = 255
      out.data[j + 3] = Math.round(a * 255)
    }
    const mc = canvasOf(ww, wh)
    mc.getContext('2d')!.putImageData(out, 0, 0)
    matte = await new Promise<Blob | null>((res) => mc.toBlob(res, 'image/png'))
    matteKind = 'alpha'
    personBox = bboxOf(refined, ww, wh, 0.5)
  }

  const inv = 1 / s
  return {
    width: W,
    height: H,
    analysis: {
      face: scaleBox(faceBoxWork, inv),
      eyes: eyesWork ? { x: eyesWork.x * inv, y: eyesWork.y * inv } : null,
      roll,
      person: scaleBox(personBox, inv),
      faceSource,
      matte,
      matteKind,
      matteModel: matteKind === 'cutout' ? CUTOUT_MODEL : 'selfie',
    },
  }
}

/** Re-encodes an image as a JPEG no larger than `maxSide` (keeps small images untouched). */
export async function downscaleImage(file: Blob, maxSide: number): Promise<{ blob: Blob; width: number; height: number }> {
  const bmp = await decodeImage(file)
  const k = Math.min(1, maxSide / Math.max(bmp.width, bmp.height))
  if (k === 1 && (file.type === 'image/jpeg' || file.type === 'image/png') && file.size < 6_000_000) {
    const r = { blob: file, width: bmp.width, height: bmp.height }
    bmp.close()
    return r
  }
  const c = document.createElement('canvas')
  c.width = Math.round(bmp.width * k)
  c.height = Math.round(bmp.height * k)
  const ctx = c.getContext('2d')!
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(bmp, 0, 0, c.width, c.height)
  bmp.close()
  const blob = await new Promise<Blob | null>((res) => c.toBlob(res, 'image/jpeg', 0.92))
  if (!blob) throw new Error('Could not read image')
  return { blob, width: c.width, height: c.height }
}
