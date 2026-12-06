import { useEffect, useRef, useState } from 'react'
import { downscaleImage } from '../lib/vision'

const LOUPE = 96 // loupe size in CSS px
const ZOOM_PX = 11 // source pixels across the loupe

function toHex(r: number, g: number, b: number): string {
  return '#' + [r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')
}

interface EyeDropperCtor {
  new (): { open(): Promise<{ sRGBHex: string }> }
}

/**
 * Upload a reference photo (e.g. a team kit shot) and click on it to pick colours.
 * Hovering shows a magnifier and the colour under the cursor.
 */
export function ColorPhotoPicker({
  photo,
  onPhoto,
  onPick,
}: {
  photo: Blob | null
  onPhoto: (b: Blob | null) => void
  onPick: (hex: string) => void
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const loupeRef = useRef<HTMLCanvasElement>(null)
  const [hover, setHover] = useState<{ x: number; y: number; hex: string } | null>(null)
  const [err, setErr] = useState('')
  const eyeDropper = (window as unknown as { EyeDropper?: EyeDropperCtor }).EyeDropper

  // Draw the photo at full working resolution; CSS scales it to fit.
  useEffect(() => {
    const c = canvasRef.current
    if (!c || !photo) return
    let cancelled = false
    createImageBitmap(photo)
      .then((bmp) => {
        if (cancelled) return bmp.close()
        c.width = bmp.width
        c.height = bmp.height
        c.getContext('2d', { willReadFrequently: true })!.drawImage(bmp, 0, 0)
        bmp.close()
      })
      .catch(() => setErr('Could not open that image.'))
    return () => {
      cancelled = true
    }
  }, [photo])

  /** Source pixel under a pointer event, or null if outside the image. */
  const at = (e: React.PointerEvent) => {
    const c = canvasRef.current!
    const r = c.getBoundingClientRect()
    const x = Math.floor(((e.clientX - r.left) / r.width) * c.width)
    const y = Math.floor(((e.clientY - r.top) / r.height) * c.height)
    if (x < 0 || y < 0 || x >= c.width || y >= c.height) return null
    return { x, y, cssX: e.clientX - r.left, cssY: e.clientY - r.top }
  }

  /** Average of a 3×3 block, which smooths out JPEG noise without blurring edges much. */
  const sample = (x: number, y: number): string => {
    const c = canvasRef.current!
    const x0 = Math.max(0, x - 1)
    const y0 = Math.max(0, y - 1)
    const w = Math.min(3, c.width - x0)
    const h = Math.min(3, c.height - y0)
    const d = c.getContext('2d', { willReadFrequently: true })!.getImageData(x0, y0, w, h).data
    let r = 0
    let g = 0
    let b = 0
    const n = d.length / 4
    for (let i = 0; i < d.length; i += 4) {
      r += d[i]
      g += d[i + 1]
      b += d[i + 2]
    }
    return toHex(r / n, g / n, b / n)
  }

  const drawLoupe = (x: number, y: number) => {
    const l = loupeRef.current
    const c = canvasRef.current
    if (!l || !c) return
    const ctx = l.getContext('2d')!
    l.width = LOUPE * 2
    l.height = LOUPE * 2
    ctx.imageSmoothingEnabled = false
    const half = Math.floor(ZOOM_PX / 2)
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, l.width, l.height)
    ctx.drawImage(c, x - half, y - half, ZOOM_PX, ZOOM_PX, 0, 0, l.width, l.height)
    const cell = l.width / ZOOM_PX
    ctx.strokeStyle = '#fff'
    ctx.lineWidth = 3
    ctx.strokeRect(half * cell, half * cell, cell, cell)
    ctx.strokeStyle = '#000'
    ctx.lineWidth = 1.5
    ctx.strokeRect(half * cell, half * cell, cell, cell)
  }

  const upload = async (f: File) => {
    setErr('')
    try {
      const { blob } = await downscaleImage(f, 1600)
      onPhoto(blob)
    } catch {
      setErr('That file is not an image this browser can open.')
    }
  }

  const pickFromScreen = async () => {
    if (!eyeDropper) return
    try {
      const r = await new eyeDropper().open()
      onPick(r.sRGBHex.toLowerCase())
    } catch {
      /* cancelled or not allowed here */
    }
  }

  return (
    <div className="color-photo">
      <div className="inline">
        <label className="btn small">
          {photo ? 'Use a different photo' : 'Upload a photo'}
          <input
            type="file"
            accept="image/*"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0]
              e.target.value = ''
              if (f) upload(f)
            }}
          />
        </label>
        {photo && (
          <button className="link-btn small" onClick={() => onPhoto(null)}>
            Remove photo
          </button>
        )}
        {eyeDropper && (
          <button className="btn small" onClick={pickFromScreen} title="Pick a colour from anywhere on your screen">
            Pick from screen
          </button>
        )}
      </div>
      {err && <p className="error small">{err}</p>}
      {photo ? (
        <>
          <p className="muted small">Click anywhere on the photo to add that colour to your accent colours.</p>
          <div className="color-photo-stage">
            <canvas
              ref={canvasRef}
              className="color-photo-canvas"
              onPointerMove={(e) => {
                const p = at(e)
                if (!p) return setHover(null)
                drawLoupe(p.x, p.y)
                setHover({ x: p.cssX, y: p.cssY, hex: sample(p.x, p.y) })
              }}
              onPointerLeave={() => setHover(null)}
              onClick={(e) => {
                const p = at(e as unknown as React.PointerEvent)
                if (p) onPick(sample(p.x, p.y))
              }}
            />
            <div className="loupe" style={{ display: hover ? 'block' : 'none', left: (hover?.x ?? 0) + 18, top: (hover?.y ?? 0) - LOUPE - 18 }}>
              <canvas ref={loupeRef} style={{ width: LOUPE, height: LOUPE }} />
              <div className="loupe-hex">
                <span className="dot" style={{ background: hover?.hex }} /> {hover?.hex}
              </div>
            </div>
          </div>
        </>
      ) : (
        <p className="muted small">Upload a photo — a team kit shot, the club’s pitch or stands — and click it to pick colours.</p>
      )}
    </div>
  )
}
