/** Mask utilities: bilinear upsampling, connected components and a guided filter for edge-aware matting. */

export function upsampleBilinear(src: Float32Array, sw: number, sh: number, dw: number, dh: number): Float32Array {
  const out = new Float32Array(dw * dh)
  const xs = sw / dw
  const ys = sh / dh
  for (let y = 0; y < dh; y++) {
    const fy = Math.max(0, Math.min(sh - 1, (y + 0.5) * ys - 0.5))
    const y0 = Math.floor(fy)
    const y1 = Math.min(sh - 1, y0 + 1)
    const ty = fy - y0
    for (let x = 0; x < dw; x++) {
      const fx = Math.max(0, Math.min(sw - 1, (x + 0.5) * xs - 0.5))
      const x0 = Math.floor(fx)
      const x1 = Math.min(sw - 1, x0 + 1)
      const tx = fx - x0
      const a = src[y0 * sw + x0] * (1 - tx) + src[y0 * sw + x1] * tx
      const b = src[y1 * sw + x0] * (1 - tx) + src[y1 * sw + x1] * tx
      out[y * dw + x] = a * (1 - ty) + b * ty
    }
  }
  return out
}

/**
 * Zeroes every connected region (above `thr`) except the one containing `seed`,
 * or the largest region if there is no seed / the seed misses.
 */
export function keepComponent(mask: Float32Array, w: number, h: number, thr: number, seed: { x: number; y: number } | null) {
  const labels = new Int32Array(w * h)
  const sizes: number[] = [0]
  const stack: number[] = []
  let next = 1
  for (let i = 0; i < mask.length; i++) {
    if (labels[i] || mask[i] <= thr) continue
    const id = next++
    let size = 0
    labels[i] = id
    stack.push(i)
    while (stack.length) {
      const p = stack.pop()!
      size++
      const x = p % w
      const y = (p - x) / w
      const nb = [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, y > 0 ? p - w : -1, y < h - 1 ? p + w : -1]
      for (const q of nb) {
        if (q >= 0 && !labels[q] && mask[q] > thr) {
          labels[q] = id
          stack.push(q)
        }
      }
    }
    sizes.push(size)
  }
  if (next <= 2) return
  let keep = 0
  if (seed) {
    const sx = Math.max(0, Math.min(w - 1, Math.round(seed.x)))
    const sy = Math.max(0, Math.min(h - 1, Math.round(seed.y)))
    // Search a small neighbourhood in case the seed lands on a hole (e.g. glasses).
    for (let r = 0; r < 6 && !keep; r++) {
      for (let dy = -r; dy <= r && !keep; dy++) {
        for (let dx = -r; dx <= r && !keep; dx++) {
          const x = sx + dx
          const y = sy + dy
          if (x >= 0 && y >= 0 && x < w && y < h) keep = labels[y * w + x]
        }
      }
    }
  }
  if (!keep) {
    let max = 0
    for (let i = 1; i < sizes.length; i++) if (sizes[i] > max) ((max = sizes[i]), (keep = i))
  }
  // Keep soft edges around the kept region: only zero pixels whose strong core belongs elsewhere,
  // plus weak pixels far from the kept region (handled by dilating the keep mask).
  const keepMask = new Uint8Array(w * h)
  for (let i = 0; i < labels.length; i++) if (labels[i] === keep) keepMask[i] = 1
  const dil = dilate(keepMask, w, h, 3)
  for (let i = 0; i < mask.length; i++) if (!dil[i]) mask[i] = 0
}

function dilate(m: Uint8Array, w: number, h: number, r: number): Uint8Array {
  const tmp = new Uint8Array(w * h)
  const out = new Uint8Array(w * h)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let v = 0
      for (let k = -r; k <= r && !v; k++) {
        const xx = x + k
        if (xx >= 0 && xx < w && m[y * w + xx]) v = 1
      }
      tmp[y * w + x] = v
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let v = 0
      for (let k = -r; k <= r && !v; k++) {
        const yy = y + k
        if (yy >= 0 && yy < h && tmp[yy * w + x]) v = 1
      }
      out[y * w + x] = v
    }
  }
  return out
}

/** Mean filter with a (2r+1)^2 window via a summed-area table. */
function boxMean(src: Float32Array, w: number, h: number, r: number): Float32Array {
  const sat = new Float64Array((w + 1) * (h + 1))
  for (let y = 0; y < h; y++) {
    let row = 0
    for (let x = 0; x < w; x++) {
      row += src[y * w + x]
      sat[(y + 1) * (w + 1) + x + 1] = sat[y * (w + 1) + x + 1] + row
    }
  }
  const out = new Float32Array(w * h)
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r)
    const y1 = Math.min(h, y + r + 1)
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r)
      const x1 = Math.min(w, x + r + 1)
      const s = sat[y1 * (w + 1) + x1] - sat[y0 * (w + 1) + x1] - sat[y1 * (w + 1) + x0] + sat[y0 * (w + 1) + x0]
      out[y * w + x] = s / ((x1 - x0) * (y1 - y0))
    }
  }
  return out
}

/** He et al. guided filter (grayscale guide): snaps a coarse mask to image edges such as hair. */
export function guidedFilter(I: Float32Array, p: Float32Array, w: number, h: number, r: number, eps: number): Float32Array {
  const n = w * h
  const Ip = new Float32Array(n)
  const II = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    Ip[i] = I[i] * p[i]
    II[i] = I[i] * I[i]
  }
  const mI = boxMean(I, w, h, r)
  const mp = boxMean(p, w, h, r)
  const mIp = boxMean(Ip, w, h, r)
  const mII = boxMean(II, w, h, r)
  const a = new Float32Array(n)
  const b = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const cov = mIp[i] - mI[i] * mp[i]
    const v = mII[i] - mI[i] * mI[i]
    a[i] = cov / (v + eps)
    b[i] = mp[i] - a[i] * mI[i]
  }
  const ma = boxMean(a, w, h, r)
  const mb = boxMean(b, w, h, r)
  const q = new Float32Array(n)
  for (let i = 0; i < n; i++) q[i] = ma[i] * I[i] + mb[i]
  return q
}
