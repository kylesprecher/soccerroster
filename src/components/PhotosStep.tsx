import { useRef, useState } from 'react'
import { DEFAULT_ADJUST, type BackgroundMode, type CropAdjust, type Framing, type PhotoAsset, type PhotoSettings, type Project } from '../types'
import { FRAMING } from '../lib/portrait'
import { ColorInput, Field, Modal, Portrait, Segmented, Swatches, cropWarning } from './common'

export function PhotoSettingsPanel({
  settings,
  setSettings,
  palette,
}: {
  settings: PhotoSettings
  setSettings: (p: Partial<PhotoSettings>) => void
  palette: string[]
}) {
  return (
    <div className="card-box settings-panel">
      <div className="grid2">
        <Field label="Framing" hint="Every face is scaled to the same size and eye line.">
          <Segmented<Framing>
            value={settings.framing}
            onChange={(framing) => setSettings({ framing })}
            options={(Object.keys(FRAMING) as Framing[]).map((k) => ({ value: k, label: FRAMING[k].label }))}
          />
        </Field>
        <Field label="Photo background">
          <Segmented<BackgroundMode>
            value={settings.background}
            onChange={(background) => setSettings({ background })}
            options={[
              { value: 'original', label: 'Keep original' },
              { value: 'white', label: 'White' },
              { value: 'logo', label: 'Logo colour' },
              { value: 'custom', label: 'Custom hex' },
            ]}
          />
        </Field>
      </div>
      {settings.background === 'logo' && (
        <div className="inline">
          {palette.length ? (
            <Swatches colors={palette} value={settings.logoColor} onPick={(logoColor) => setSettings({ logoColor })} />
          ) : (
            <span className="muted small">Add a club logo on the Team step to pick its colours.</span>
          )}
        </div>
      )}
      {settings.background === 'custom' && (
        <div className="inline">
          <ColorInput value={settings.customColor} onChange={(customColor) => setSettings({ customColor })} />
        </div>
      )}
      {settings.background !== 'original' && settings.background !== 'white' && (
        <label className="check">
          <input type="checkbox" checked={settings.gradient} onChange={(e) => setSettings({ gradient: e.target.checked })} />
          Studio-style gradient
        </label>
      )}
    </div>
  )
}

export function CropEditor({
  photo,
  settings,
  aspect,
  onChange,
  onClose,
}: {
  photo: PhotoAsset
  settings: PhotoSettings
  aspect: number
  onChange: (a: CropAdjust) => void
  onClose: () => void
}) {
  const a = photo.adjust
  const drag = useRef<{ x: number; y: number; a: CropAdjust } | null>(null)
  const W = 280
  const warn = cropWarning(photo, settings, a, aspect)
  return (
    <Modal title={`Adjust crop — ${photo.name}`} onClose={onClose}>
      <div className="crop-editor">
        <div
          className="crop-stage"
          onPointerDown={(e) => {
            ;(e.target as HTMLElement).setPointerCapture(e.pointerId)
            drag.current = { x: e.clientX, y: e.clientY, a }
          }}
          onPointerMove={(e) => {
            const d = drag.current
            if (!d) return
            const H = W / aspect
            onChange({ ...d.a, dx: d.a.dx - (e.clientX - d.x) / W, dy: d.a.dy + (e.clientY - d.y) / H })
          }}
          onPointerUp={() => (drag.current = null)}
        >
          <Portrait photo={photo} settings={settings} adjust={a} width={W} aspect={aspect} />
          <div className="guide-lines" style={{ top: `${(FRAMING[settings.framing].eyeY + a.dy) * 100}%` }} />
          <div className="guide-center" aria-hidden />
        </div>
        <div className="crop-controls">
          <p className="muted small">Drag the photo to reposition. The dashed lines mark the eye line and the centre of the frame.</p>
          <Field label={`Zoom ${a.zoom.toFixed(2)}×`}>
            <input type="range" min={0.6} max={2} step={0.01} value={a.zoom} onChange={(e) => onChange({ ...a, zoom: +e.target.value })} />
          </Field>
          <Field label="Horizontal">
            <input type="range" min={-0.4} max={0.4} step={0.005} value={-a.dx} onChange={(e) => onChange({ ...a, dx: -e.target.value })} />
          </Field>
          <Field label="Vertical">
            <input type="range" min={-0.3} max={0.3} step={0.005} value={a.dy} onChange={(e) => onChange({ ...a, dy: +e.target.value })} />
          </Field>
          <Field label={`Rotate ${(a.rotate ?? 0) > 0 ? '+' : ''}${(a.rotate ?? 0).toFixed(1)}°`} hint="Eyes are levelled automatically; use this only to fine-tune.">
            <input type="range" min={-15} max={15} step={0.1} value={a.rotate ?? 0} onChange={(e) => onChange({ ...a, rotate: +e.target.value })} />
          </Field>
          {warn && <p className="warn small">⚠ {warn}</p>}
          <div className="inline">
            <button className="btn" onClick={() => onChange({ ...DEFAULT_ADJUST })}>
              Reset to automatic
            </button>
            <button className="btn primary" onClick={onClose}>
              Done
            </button>
          </div>
          <details className="small">
            <summary>Detection details</summary>
            <p className="muted">
              Face located by: <b>{photo.analysis?.faceSource ?? 'n/a'}</b>
              <br />
              Background removal: <b>{!photo.analysis?.matte ? 'unavailable' : photo.analysis.matteKind === 'cutout' ? 'AI cut-out' : 'basic'}</b>
              <br />
              Automatic levelling: <b>{(((photo.analysis?.roll ?? 0) * 180) / Math.PI).toFixed(1)}°</b>
            </p>
          </details>
        </div>
      </div>
    </Modal>
  )
}

export function PhotosStep({
  project,
  photos,
  addFiles,
  removePhoto,
  setAdjust,
  retry,
  setSettings,
  palette,
  modelError,
}: {
  project: Project
  photos: PhotoAsset[]
  addFiles: (files: File[]) => void
  removePhoto: (id: string) => void
  setAdjust: (id: string, a: CropAdjust) => void
  retry: (id: string) => void
  setSettings: (p: Partial<PhotoSettings>) => void
  palette: string[]
  modelError: string
}) {
  const [over, setOver] = useState(false)
  const [editing, setEditing] = useState<string | null>(null)
  const aspect = project.layout.photoAspect
  const assigned = new Map<string, string>()
  for (const p of project.players) if (p.photoId) assigned.set(p.photoId, `${p.firstName} ${p.lastName}`.trim() || `#${p.number}`)
  for (const s of project.staff) if (s.photoId) assigned.set(s.photoId, `${s.firstName} ${s.lastName}`.trim() || 'Staff')
  const editPhoto = photos.find((p) => p.id === editing)
  const processing = photos.filter((p) => p.status === 'pending' || p.status === 'processing').length

  return (
    <div className="step">
      <h2>Photos</h2>
      <p className="lead">
        Upload a photo of every player and staff member. Each one is analysed in your browser: the face is located so all crops match, and the
        player is cut out so you can replace the background.
      </p>
      <PhotoSettingsPanel settings={project.photoSettings} setSettings={setSettings} palette={palette} />

      <div
        className={'dropzone' + (over ? ' over' : '')}
        onDragOver={(e) => {
          e.preventDefault()
          setOver(true)
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault()
          setOver(false)
          addFiles([...e.dataTransfer.files].filter((f) => f.type.startsWith('image/')))
        }}
      >
        <p>
          <strong>Drop photos here</strong> or{' '}
          <label className="btn small primary">
            choose files
            <input
              type="file"
              accept="image/*"
              multiple
              hidden
              onChange={(e) => {
                addFiles([...(e.target.files ?? [])])
                e.target.value = ''
              }}
            />
          </label>
        </p>
        <p className="muted small">Tip: name files like “10_Jane_Smith.jpg” and the roster can be matched automatically.</p>
      </div>
      {modelError && <p className="error">Photo analysis unavailable: {modelError}. Photos will use a centred crop.</p>}
      {processing > 0 && <p className="muted">Analysing {processing} photo{processing > 1 ? 's' : ''}… (the first one downloads the vision models, about 60 MB)</p>}

      <div className="photo-grid">
        {photos.map((p) => {
          const warn = cropWarning(p, project.photoSettings, p.adjust, aspect)
          return (
            <div key={p.id} className="photo-card">
              <div className="photo-thumb">
                <Portrait photo={p} settings={project.photoSettings} adjust={p.adjust} width={132} aspect={aspect} />
                {(p.status === 'pending' || p.status === 'processing') && <div className="overlay">Analysing…</div>}
              </div>
              <div className="photo-meta">
                <span className="name" title={p.name}>
                  {p.name}
                </span>
                {assigned.get(p.id) ? <span className="tag ok">{assigned.get(p.id)}</span> : <span className="tag">Unassigned</span>}
                {p.status === 'error' && (
                  <span className="error small">
                    {p.error} <button className="link-btn" onClick={() => retry(p.id)}>Retry</button>
                  </span>
                )}
                {warn && <span className="warn small">⚠ {warn}</span>}
              </div>
              <div className="photo-actions">
                <button className="btn tiny" onClick={() => setEditing(p.id)} disabled={p.status !== 'done' && p.status !== 'error'}>
                  Adjust
                </button>
                <button className="btn tiny danger" onClick={() => removePhoto(p.id)}>
                  Remove
                </button>
              </div>
            </div>
          )
        })}
      </div>
      {editPhoto && (
        <CropEditor
          photo={editPhoto}
          settings={project.photoSettings}
          aspect={aspect}
          onChange={(a) => setAdjust(editPhoto.id, a)}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  )
}
