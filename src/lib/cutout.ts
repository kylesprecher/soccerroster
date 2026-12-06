// AI person cut-out: runs the matting model in a background worker (falling back to the main
// thread where workers aren't allowed), then cleans the matte and removes background colour
// spill from the edges so hair looks natural on any new background.
import CutoutWorker from './cutoutWorker?worker&inline'
import { MATTE_SIZE, runMatte, type MatteConfig } from './cutoutCore'
import { isArtifact } from './platform'

/** Stored on each analysis so photos cut out by older versions get re-processed. */
export const CUTOUT_MODEL = 'ormbg-2'
export { MATTE_SIZE }

const abs = (p: string) => new URL(`${import.meta.env.BASE_URL}${p}`, window.location.href).toString()
// Pinned revision of the official ONNX export (int8-quantised, 44 MB).
const HF_MODEL =
  'https://huggingface.co/onnx-community/ormbg-ONNX/resolve/034e2d884afbab897e10e78fc5bb566b29533fd6/onnx/model_quantized.onnx'
/** Inside a claude.ai Artifact the model ships with the page, split under the 15 MB file limit. */
export const ARTIFACT_MODEL_PARTS = 3

function config(): MatteConfig {
  return {
    wasmUrl: abs('ort/ort-wasm-simd-threaded.wasm'),
    modelParts: isArtifact
      ? Array.from({ length: ARTIFACT_MODEL_PARTS }, (_, i) => abs(`models/matte-model.${i + 1}.wasm`))
      : [HF_MODEL],
  }
}

type Job = { resolve: (a: Float32Array) => void; reject: (e: Error) => void; rgba: Uint8ClampedArray }
let worker: Worker | null = null
let workerBroken = false
let nextId = 1
const jobs = new Map<number, Job>()

function onMainThread(job: Job) {
  runMatte(config(), job.rgba).then(job.resolve, job.reject)
}

function getWorker(): Worker | null {
  if (workerBroken) return null
  if (worker) return worker
  try {
    worker = new CutoutWorker()
  } catch {
    workerBroken = true
    return null
  }
  worker.onmessage = (e: MessageEvent<{ id: number; alpha?: Float32Array; error?: string }>) => {
    const job = jobs.get(e.data.id)
    if (!job) return
    jobs.delete(e.data.id)
    if (e.data.alpha) job.resolve(e.data.alpha)
    else job.reject(new Error(e.data.error ?? 'Cut-out failed'))
  }
  // A worker the page isn't allowed to start reports an error event: redo its jobs here instead.
  worker.onerror = (ev) => {
    ev.preventDefault()
    workerBroken = true
    worker?.terminate()
    worker = null
    const pending = [...jobs.values()]
    jobs.clear()
    pending.forEach(onMainThread)
  }
  return worker
}

/** Predicts the subject's alpha matte for `src`, returned at MATTE_SIZE² resolution. */
export function predictMatte(src: CanvasImageSource): Promise<Float32Array> {
  const c = document.createElement('canvas')
  c.width = MATTE_SIZE
  c.height = MATTE_SIZE
  const ctx = c.getContext('2d', { willReadFrequently: true })!
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(src, 0, 0, MATTE_SIZE, MATTE_SIZE)
  const rgba = ctx.getImageData(0, 0, MATTE_SIZE, MATTE_SIZE).data
  return new Promise((resolve, reject) => {
    const w = getWorker()
    if (!w) return onMainThread({ resolve, reject, rgba })
    const id = nextId++
    // Keep a copy in case the worker fails to start and the job has to run here instead.
    jobs.set(id, { resolve, reject, rgba: rgba.slice() })
    w.postMessage({ id, cfg: config(), rgba }, [rgba.buffer])
  })
}

export { buildCutout, cleanMatte } from './cutoutFx'
