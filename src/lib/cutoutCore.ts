// Runs the ormbg person-matting model (Apache-2.0, https://huggingface.co/schirrmacher/ormbg)
// with ONNX Runtime Web. Shared by the background worker and the main-thread fallback.
import * as ort from 'onnxruntime-web/wasm'

/** The model's fixed input size (the photo is stretched to a square, as it was trained). */
export const MATTE_SIZE = 1024

export interface MatteConfig {
  /** Absolute URL of ONNX Runtime's WebAssembly binary. */
  wasmUrl: string
  /** Absolute URLs of the model file, possibly split into parts that are concatenated. */
  modelParts: string[]
}

let session: Promise<ort.InferenceSession> | null = null

async function fetchModel(parts: string[]): Promise<Uint8Array> {
  const bufs = await Promise.all(
    parts.map(async (u) => {
      const r = await fetch(u)
      if (!r.ok) throw new Error(`Could not download the cut-out model (HTTP ${r.status})`)
      return new Uint8Array(await r.arrayBuffer())
    }),
  )
  const out = new Uint8Array(bufs.reduce((n, b) => n + b.length, 0))
  let o = 0
  for (const b of bufs) {
    out.set(b, o)
    o += b.length
  }
  return out
}

function loadSession(cfg: MatteConfig): Promise<ort.InferenceSession> {
  if (!session) {
    ort.env.wasm.wasmPaths = { wasm: cfg.wasmUrl }
    ort.env.wasm.proxy = false
    // Threads need a cross-origin-isolated page; otherwise run single-threaded.
    ort.env.wasm.numThreads = globalThis.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1
    session = fetchModel(cfg.modelParts).then((bytes) =>
      ort.InferenceSession.create(bytes, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' }),
    )
    session.catch(() => (session = null))
  }
  return session
}

/** Takes MATTE_SIZE² RGBA pixels and returns the MATTE_SIZE² alpha matte (0..1). */
export async function runMatte(cfg: MatteConfig, rgba: Uint8ClampedArray): Promise<Float32Array> {
  const s = await loadSession(cfg)
  const n = MATTE_SIZE * MATTE_SIZE
  const x = new Float32Array(3 * n)
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    x[i] = rgba[j] / 255
    x[n + i] = rgba[j + 1] / 255
    x[2 * n + i] = rgba[j + 2] / 255
  }
  const out = await s.run({ [s.inputNames[0]]: new ort.Tensor('float32', x, [1, 3, MATTE_SIZE, MATTE_SIZE]) })
  const t = out[s.outputNames[0]]
  const alpha = new Float32Array(t.data as Float32Array)
  t.dispose()
  return alpha
}
