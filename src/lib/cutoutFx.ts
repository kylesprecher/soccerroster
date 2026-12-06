// Pure pixel operations for the cut-out (no DOM or model dependencies).

// Foreground colour estimation ("blur fusion", Forte & Pitié 2021): recovers each edge pixel's
// true subject colour, so wisps of hair don't keep a halo of the old background.

/** Separable box blur with edge-normalised averaging. */
function boxBlur(src: Float32Array, w: number, h: number, r: number): Float32Array {
  const tmp = new Float32Array(w * h)
  const out = new Float32Array(w * h)
  for (let y = 0; y < h; y++) {
    const row = y * w
    let sum = 0
    let cnt = 0
    for (let x = 0; x <= Math.min(r, w - 1); x++) ((sum += src[row + x]), cnt++)
    for (let x = 0; x < w; x++) {
      tmp[row + x] = sum / cnt
      const add = x + r + 1
      const rem = x - r
      if (add < w) ((sum += src[row + add]), cnt++)
      if (rem >= 0) ((sum -= src[row + rem]), cnt--)
    }
  }
  for (let x = 0; x < w; x++) {
    let sum = 0
    let cnt = 0
    for (let y = 0; y <= Math.min(r, h - 1); y++) ((sum += tmp[y * w + x]), cnt++)
    for (let y = 0; y < h; y++) {
      out[y * w + x] = sum / cnt
      const add = y + r + 1
      const rem = y - r
      if (add < h) ((sum += tmp[add * w + x]), cnt++)
      if (rem >= 0) ((sum -= tmp[rem * w + x]), cnt--)
    }
  }
  return out
}

function fusionPass(I: Float32Array[], F: Float32Array[], B: Float32Array[], a: Float32Array, w: number, h: number, r: number) {
  const n = w * h
  const ba = boxBlur(a, w, h, r)
  const outF: Float32Array[] = []
  const outB: Float32Array[] = []
  const fa = new Float32Array(n)
  const b1a = new Float32Array(n)
  for (let c = 0; c < 3; c++) {
    for (let i = 0; i < n; i++) {
      fa[i] = F[c][i] * a[i]
      b1a[i] = B[c][i] * (1 - a[i])
    }
    const bFA = boxBlur(fa, w, h, r)
    const bB1A = boxBlur(b1a, w, h, r)
    const f = new Float32Array(n)
    const b = new Float32Array(n)
    for (let i = 0; i < n; i++) {
      const bf = bFA[i] / (ba[i] + 1e-5)
      const bb = bB1A[i] / (1 - ba[i] + 1e-5)
      const v = bf + a[i] * (I[c][i] - a[i] * bf - (1 - a[i]) * bb)
      f[i] = v < 0 ? 0 : v > 1 ? 1 : v
      b[i] = bb
    }
    outF.push(f)
    outB.push(b)
  }
  return { F: outF, B: outB }
}

/** Returns straight-alpha RGBA pixels: estimated subject colour + the matte. */
export function buildCutout(img: ImageData, alpha: Float32Array): ImageData {
  const { width: w, height: h, data } = img
  const n = w * h
  const I = [0, 1, 2].map((c) => {
    const ch = new Float32Array(n)
    for (let i = 0; i < n; i++) ch[i] = data[i * 4 + c] / 255
    return ch
  })
  const r1 = Math.max(12, Math.round((90 * Math.max(w, h)) / 1024))
  const p1 = fusionPass(I, I, I, alpha, w, h, r1)
  const p2 = fusionPass(I, p1.F, p1.B, alpha, w, h, 6)
  const out = new ImageData(w, h)
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    const a = alpha[i]
    // Where the subject is solid, keep the original pixel exactly.
    const k = a > 0.985 ? 1 : 0
    out.data[j] = Math.round(255 * (k ? I[0][i] : p2.F[0][i]))
    out.data[j + 1] = Math.round(255 * (k ? I[1][i] : p2.F[1][i]))
    out.data[j + 2] = Math.round(255 * (k ? I[2][i] : p2.F[2][i]))
    out.data[j + 3] = Math.round(255 * a)
  }
  return out
}

/**
 * Tightens the model's soft edge band (it is predicted at 1024² and upscaled): removes faint haze,
 * makes near-solid pixels solid and keeps a short, natural transition for hair.
 */
export function cleanMatte(a: Float32Array) {
  const lo = 0.18
  const hi = 0.88
  for (let i = 0; i < a.length; i++) {
    const v = (a[i] - lo) / (hi - lo)
    a[i] = v <= 0 ? 0 : v >= 1 ? 1 : v
  }
}
