import { useEffect, useMemo, useRef, useState } from 'react'
import type { PhotoAsset, Player, Project } from '../types'
import { renderCardPreview } from '../lib/pdf'
import { sortPlayers } from '../lib/layouts'

const SAMPLE: Player = {
  id: 'sample',
  firstName: 'Jane',
  lastName: 'Smith',
  number: '10',
  positions: ['MID', 'ATT'],
  photoId: null,
  grade: '10',
  gradYear: '2028',
  birthYear: '2010',
  gpa: '3.9',
}

/**
 * One player card drawn by the same code that draws the PDF, at the size it will print for this
 * roster. Redraws whenever a layout, colour, field or photo setting changes.
 */
export function CardPreview({ project, photos }: { project: Project; photos: PhotoAsset[] }) {
  const boxRef = useRef<HTMLDivElement>(null)
  const [canvas, setCanvas] = useState<HTMLCanvasElement | null>(null)
  const [size, setSize] = useState<{ w: number; h: number } | null>(null)
  const [err, setErr] = useState('')
  const [width, setWidth] = useState(240)

  const done = useMemo(() => new Set(photos.filter((p) => p.status === 'done').map((p) => p.id)), [photos])
  const player = useMemo(() => {
    const sorted = sortPlayers(project.players, project.layout.sortOrder)
    const p = sorted.find((x) => x.photoId && done.has(x.photoId)) ?? sorted[0]
    if (p) return p
    const firstPhoto = photos.find((x) => x.status === 'done')
    return { ...SAMPLE, photoId: firstPhoto?.id ?? null }
  }, [project.players, project.layout.sortOrder, photos, done])
  const isSample = player.id === 'sample'
  const rosterSize = project.players.length || 16

  useEffect(() => {
    const el = boxRef.current
    if (!el) return
    const ro = new ResizeObserver(() => setWidth(Math.max(160, Math.min(300, el.clientWidth))))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // Only the latest request wins; a short delay keeps colour dragging smooth.
  const token = useRef(0)
  useEffect(() => {
    const my = ++token.current
    const t = setTimeout(() => {
      renderCardPreview(project, photos, player, rosterSize, width)
        .then((r) => {
          if (my !== token.current) return
          setErr('')
          setCanvas(r.canvas)
          setSize({ w: r.cardWpt, h: r.cardHpt })
        })
        .catch((e) => my === token.current && setErr((e as Error).message || 'Preview failed'))
    }, 120)
    return () => clearTimeout(t)
  }, [project, photos, player, rosterSize, width])

  const holder = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const h = holder.current
    if (!h || !canvas) return
    canvas.style.width = '100%'
    canvas.style.height = 'auto'
    h.replaceChildren(canvas)
  }, [canvas])

  return (
    <div className="card-preview card-box" ref={boxRef}>
      <h3>Player card preview</h3>
      <div className="card-preview-canvas" ref={holder} aria-label="Preview of one player card">
        {!canvas && !err && <p className="muted small">Drawing…</p>}
      </div>
      {err && <p className="error small">{err}</p>}
      <p className="muted small">
        {isSample ? 'Sample player' : `${player.firstName} ${player.lastName}`.trim() || 'First player'}
        {size && ` · prints ${(size.w / 72).toFixed(2)}″ × ${(size.h / 72).toFixed(2)}″ for ${rosterSize} players`}
      </p>
    </div>
  )
}
