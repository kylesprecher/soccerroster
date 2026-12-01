import { isValidElement, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import type { CropAdjust, PhotoAsset, PhotoSettings, PhotoShape } from '../types'
import { computeCrop, renderPortrait } from '../lib/portrait'
import { normalizeHex } from '../lib/colors'

export function uid(): string {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4)
}

/** Live preview of a uniformly-cropped portrait. */
export function Portrait({
  photo,
  settings,
  adjust,
  width,
  aspect = 0.8,
  shape = 'square',
  className,
}: {
  photo: PhotoAsset | null
  settings: PhotoSettings
  adjust: CropAdjust
  width: number
  aspect?: number
  shape?: PhotoShape
  className?: string
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  const height = Math.round(width / aspect)
  useEffect(() => {
    let cancelled = false
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    renderPortrait(photo?.status === 'done' || photo?.status === 'error' ? photo : null, {
      width: Math.round(width * dpr),
      height: Math.round(height * dpr),
      settings,
      adjust,
    })
      .then((c) => {
        if (cancelled || !ref.current) return
        const el = ref.current
        el.width = c.width
        el.height = c.height
        el.getContext('2d')!.drawImage(c, 0, 0)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [photo, photo?.status, settings, adjust, width, height])
  const radius = shape === 'circle' ? '50%' : shape === 'rounded' ? '8px' : '2px'
  return <canvas ref={ref} className={className} style={{ width, height, borderRadius: radius, display: 'block' }} />
}

export function cropWarning(photo: PhotoAsset | null, settings: PhotoSettings, adjust: CropAdjust, aspect: number): string | null {
  if (!photo || photo.status !== 'done') return null
  const a = photo.analysis
  if (a?.faceSource === 'none') return 'No face found — adjust manually'
  if (a?.faceSource === 'estimate') return 'Face estimated — check the crop'
  const replace = settings.background !== 'original' && !!a?.matte
  const r = computeCrop(photo, aspect, settings.framing, adjust, replace)
  if (r.fitted) return 'Zoomed in to fit the photo'
  return null
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  // Only wrap a single native form control in <label>; composite controls get a labelled group instead.
  const native = isValidElement(children) && typeof children.type === 'string' && ['input', 'textarea', 'select'].includes(children.type)
  const id = useId()
  if (native) {
    return (
      <label className="field">
        <span className="field-label">{label}</span>
        {children}
        {hint && <span className="field-hint">{hint}</span>}
      </label>
    )
  }
  return (
    <div className="field" role="group" aria-labelledby={id}>
      <span className="field-label" id={id}>
        {label}
      </span>
      {children}
      {hint && <span className="field-hint">{hint}</span>}
    </div>
  )
}

export function ColorInput({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [draft, setDraft] = useState(value)
  useEffect(() => setDraft(value), [value])
  return (
    <span className="color-input">
      <input type="color" value={normalizeHex(value) ?? '#000000'} onChange={(e) => onChange(e.target.value)} />
      <input
        type="text"
        value={draft}
        spellCheck={false}
        onChange={(e) => {
          setDraft(e.target.value)
          const h = normalizeHex(e.target.value)
          if (h) onChange(h)
        }}
        onBlur={() => setDraft(value)}
        placeholder="#1d3557"
      />
    </span>
  )
}

export function Swatches({ colors, value, onPick }: { colors: string[]; value?: string; onPick: (c: string) => void }) {
  if (!colors.length) return null
  return (
    <div className="swatches">
      {colors.map((c) => (
        <button
          key={c}
          type="button"
          className={'swatch' + (value?.toLowerCase() === c ? ' active' : '')}
          style={{ background: c }}
          title={c}
          onClick={() => onPick(c)}
        />
      ))}
    </div>
  )
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T
  options: { value: T; label: string }[]
  onChange: (v: T) => void
}) {
  return (
    <div className="segmented" role="radiogroup">
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={value === o.value} className={value === o.value ? 'on' : ''} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  )
}

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={'modal' + (wide ? ' wide' : '')} role="dialog" aria-label={title}>
        <div className="modal-head">
          <h3>{title}</h3>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  )
}

/** Picks an image from disk or a URL (fetched through the server proxy to avoid CORS). */
export async function fetchImageFromUrl(url: string): Promise<Blob> {
  const tryBlob = async (res: Response) => {
    if (!res.ok) {
      let msg = `HTTP ${res.status}`
      try {
        msg = (await res.json()).error ?? msg
      } catch {
        /* not json */
      }
      throw new Error(msg)
    }
    const b = await res.blob()
    if (!b.type.startsWith('image/')) throw new Error('That link is not an image')
    return b
  }
  try {
    return await tryBlob(await fetch(`/api/proxy-image?url=${encodeURIComponent(url)}`))
  } catch (e) {
    // Static hosting without the API server: try the URL directly.
    try {
      return await tryBlob(await fetch(url, { mode: 'cors' }))
    } catch {
      throw e
    }
  }
}

/** Rasterises SVGs (which createImageBitmap can't always handle) to PNG. */
export async function normalizeImageBlob(blob: Blob): Promise<Blob> {
  if (blob.type !== 'image/svg+xml') return blob
  const url = URL.createObjectURL(blob)
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    const w = img.naturalWidth || 1000
    const h = img.naturalHeight || 1000
    const k = 1200 / Math.max(w, h)
    const c = document.createElement('canvas')
    c.width = Math.round(w * k)
    c.height = Math.round(h * k)
    c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height)
    return await new Promise<Blob>((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('SVG conversion failed'))), 'image/png'))
  } finally {
    URL.revokeObjectURL(url)
  }
}
