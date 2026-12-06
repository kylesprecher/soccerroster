import { useState } from 'react'
import type { LayoutSpec, PhotoAsset, Project } from '../types'
import { LAYOUT_PRESETS } from '../lib/layouts'
import { normalizeHex } from '../lib/colors'
import { ColorInput, Field, Segmented, Swatches } from './common'
import { inspire, type InspireResult } from '../lib/platform'
import { ColorPhotoPicker } from './ColorPhotoPicker'
import { CardPreview } from './CardPreview'
import { LinksEditor } from './LinksEditor'

type InspireResponse = InspireResult

const ALLOWED: Partial<Record<keyof LayoutSpec, readonly unknown[]>> = {
  fontStyle: ['condensed', 'sans', 'display'],
  pageTone: ['light', 'tint', 'dark'],
  photoShape: ['square', 'rounded', 'circle'],
  numberStyle: ['overlay', 'badge', 'inline'],
  cardStyle: ['band', 'plain', 'bordered', 'filled'],
  nameStyle: ['stacked', 'stackedFirst', 'single'],
  coverStyle: ['solid', 'split', 'light', 'white'],
  upperCaseNames: [true, false],
  headerBand: [true, false],
}

/** Keeps only valid layout values from an AI / heuristic suggestion. */
function sanitizeLayout(spec: Record<string, unknown>): Partial<LayoutSpec> {
  const out: Record<string, unknown> = {}
  for (const [k, allowed] of Object.entries(ALLOWED)) if (allowed!.includes(spec[k])) out[k] = spec[k]
  if (typeof spec.photoAspect === 'number' && Number.isFinite(spec.photoAspect)) out.photoAspect = spec.photoAspect
  return out as Partial<LayoutSpec>
}

export function StyleStep({
  project,
  setLayout,
  setProject,
  palette,
  photos,
}: {
  project: Project
  photos: PhotoAsset[]
  setLayout: (p: Partial<LayoutSpec>) => void
  setProject: (fn: (p: Project) => Project) => void
  palette: string[]
}) {
  const l = project.layout
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<InspireResponse | null>(null)
  const [err, setErr] = useState('')
  const urls = project.inspirationUrls

  const setUrls = (u: string[]) => setProject((p) => ({ ...p, inspirationUrls: u }))

  const analyze = async () => {
    const list = urls.map((u) => u.trim()).filter(Boolean)
    if (!list.length) return
    setBusy(true)
    setErr('')
    setResult(null)
    try {
      const r = await inspire(list, project.inspirationNotes)
      const { accentHex, summary: _s, ...spec } = r.layout as Partial<LayoutSpec> & { accentHex?: string; summary?: string }
      void _s
      const patch = sanitizeLayout(spec)
      if (patch.photoAspect) patch.photoAspect = Math.min(1, Math.max(0.7, patch.photoAspect))
      // Keep the club's own colours; only borrow the inspiration accent when no logo palette exists.
      const acc = accentHex ? normalizeHex(accentHex) : null
      if (acc && !palette.length) patch.accent = acc
      setLayout(patch)
      setResult(r)
    } catch (e) {
      const err = e as { message?: string; code?: string }
      setErr(err.code === 'not_granted' ? 'Claude access was not allowed for this page.' : err.message || err.code || 'Something went wrong')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="step">
      <h2>Layout & style</h2>
      <div className="style-layout">
        <aside className="style-preview">
          <CardPreview project={project} photos={photos} />
        </aside>
        <div className="style-controls">

          <div className="card-box">
            <h3>Inspiration</h3>
            <p className="muted small">
              Paste links to professional roster pages you like (e.g. a pro or college team’s roster). The app reads each page’s typography, photo
              treatment, number style and colours and applies a matching layout.
            </p>
            {urls.map((u, i) => (
              <div className="inline" key={i}>
                <input
                  type="url"
                  value={u}
                  placeholder="https://www.example.com/team/roster"
                  onChange={(e) => setUrls(urls.map((x, j) => (j === i ? e.target.value : x)))}
                />
                {urls.length > 1 && (
                  <button className="icon-btn" aria-label="Remove link" onClick={() => setUrls(urls.filter((_, j) => j !== i))}>
                    ✕
                  </button>
                )}
              </div>
            ))}
            <div className="inline">
              {urls.length < 5 && (
                <button className="btn small" onClick={() => setUrls([...urls, ''])}>
                  + Another link
                </button>
              )}
            </div>
            <Field label="Notes (optional)">
              <input
                value={project.inspirationNotes}
                onChange={(e) => setProject((p) => ({ ...p, inspirationNotes: e.target.value }))}
                placeholder="e.g. I like the big numbers on the first link"
              />
            </Field>
            <button className="btn primary" onClick={analyze} disabled={busy || !urls.some((u) => u.trim())}>
              {busy ? 'Analysing pages…' : 'Generate layout from links'}
            </button>
            {err && <p className="error">{err}</p>}
            {result && (
              <div className="info">
                <p>
                  <b>{result.usedAI ? 'AI layout analysis' : 'Quick style analysis'}:</b> {result.layout.summary}
                </p>
                <ul className="small">
                  {result.sources.map((s) => (
                    <li key={s.url}>
                      {s.ok ? '✓' : '✕'} {s.title || s.url} {s.error && <span className="error">({s.error})</span>}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          <div className="card-box">
            <h3>Presets</h3>
            <div className="preset-grid">
              {Object.entries(LAYOUT_PRESETS).map(([k, p]) => (
                <button key={k} className="preset" onClick={() => setLayout(p.spec)}>
                  <b>{p.label}</b>
                  <span className="muted small">{p.description}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="card-box">
            <h3>Colours</h3>
            <div className="grid3">
              <Field label="Main colour">
                <ColorInput value={l.primary} onChange={(primary) => setLayout({ primary })} />
                <Swatches colors={palette} value={l.primary} onPick={(primary) => setLayout({ primary })} />
              </Field>
              <Field label="Accent colour">
                <ColorInput value={l.accent} onChange={(accent) => setLayout({ accent })} />
                <Swatches colors={[...new Set([...palette, ...(project.customColors ?? [])])]} value={l.accent} onPick={(accent) => setLayout({ accent })} />
              </Field>
              <Field label="Page tone">
                <Segmented
                  value={l.pageTone}
                  onChange={(pageTone) => setLayout({ pageTone })}
                  options={[
                    { value: 'light', label: 'White' },
                    { value: 'tint', label: 'Tinted' },
                    { value: 'dark', label: 'Dark' },
                  ]}
                />
              </Field>
            </div>
            <div className="color-from-photo">
              <h4>Pick colours from a photo</h4>
              <ColorPhotoPicker
                photo={project.colorPhoto ?? null}
                onPhoto={(colorPhoto) => setProject((p) => ({ ...p, colorPhoto }))}
                onPick={(hex) => {
                  setProject((p) => {
                    const prev = p.customColors ?? []
                    const customColors = prev.includes(hex) ? prev : [...prev, hex].slice(-12)
                    return { ...p, customColors, layout: { ...p.layout, accent: hex } }
                  })
                }}
              />
              {(project.customColors ?? []).length > 0 && (
                <div className="saved-colors">
                  <span className="muted small">Your picked colours (also offered under Accent colour):</span>
                  <div className="swatches">
                    {project.customColors.map((c) => (
                      <span key={c} className="saved-color">
                        <button
                          type="button"
                          className={'swatch' + (l.accent.toLowerCase() === c ? ' active' : '')}
                          style={{ background: c }}
                          title={`${c} — use as accent`}
                          onClick={() => setLayout({ accent: c })}
                        />
                        <button
                          type="button"
                          className="saved-color-x"
                          aria-label={`Remove ${c}`}
                          title="Remove"
                          onClick={() => setProject((p) => ({ ...p, customColors: p.customColors.filter((x) => x !== c) }))}
                        >
                          ✕
                        </button>
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="card-box">
            <h3>Details</h3>
            <div className="grid3">
              <Field label="Typeface">
                <Segmented
                  value={l.fontStyle}
                  onChange={(fontStyle) => setLayout({ fontStyle })}
                  options={[
                    { value: 'condensed', label: 'Athletic condensed' },
                    { value: 'display', label: 'Display caps' },
                    { value: 'sans', label: 'Clean sans' },
                  ]}
                />
              </Field>
              <Field label="Photo shape">
                <Segmented
                  value={l.photoShape}
                  onChange={(photoShape) => setLayout({ photoShape, ...(photoShape === 'circle' ? { photoAspect: 1 } : {}) })}
                  options={[
                    { value: 'square', label: 'Square corners' },
                    { value: 'rounded', label: 'Rounded' },
                    { value: 'circle', label: 'Circle' },
                  ]}
                />
              </Field>
              <Field label="Photo proportion">
                <Segmented
                  value={String(l.photoAspect)}
                  onChange={(v) => setLayout({ photoAspect: +v })}
                  options={[
                    { value: '0.75', label: '3:4' },
                    { value: '0.8', label: '4:5' },
                    { value: '1', label: '1:1' },
                  ]}
                />
              </Field>
              <Field label="Jersey number">
                <Segmented
                  value={l.numberStyle}
                  onChange={(numberStyle) => setLayout({ numberStyle })}
                  options={[
                    { value: 'overlay', label: 'Large over photo' },
                    { value: 'badge', label: 'Badge' },
                    { value: 'inline', label: 'Next to name' },
                  ]}
                />
              </Field>
              <Field label="Name card">
                <Segmented
                  value={l.cardStyle}
                  onChange={(cardStyle) => setLayout({ cardStyle })}
                  options={[
                    { value: 'band', label: 'Colour band' },
                    { value: 'plain', label: 'Plain' },
                    { value: 'bordered', label: 'Bordered' },
                    { value: 'filled', label: 'Filled' },
                  ]}
                />
              </Field>
              <Field label="Names">
                <Segmented
                  value={l.nameStyle}
                  onChange={(nameStyle) => setLayout({ nameStyle })}
                  options={[
                    { value: 'stacked', label: 'Big last name' },
                    { value: 'stackedFirst', label: 'Big first name' },
                    { value: 'single', label: 'One line' },
                  ]}
                />
              </Field>
              <Field label="Order players by">
                <Segmented
                  value={l.sortOrder}
                  onChange={(sortOrder) => setLayout({ sortOrder })}
                  options={[
                    { value: 'number', label: 'Number' },
                    { value: 'position', label: 'Position' },
                    { value: 'lastName', label: 'Last name' },
                    { value: 'entry', label: 'As entered' },
                  ]}
                />
              </Field>
              <Field label="Front cover">
                <Segmented
                  value={l.coverStyle}
                  onChange={(coverStyle) => setLayout({ coverStyle })}
                  options={[
                    { value: 'solid', label: 'Solid colour' },
                    { value: 'split', label: 'Split' },
                    { value: 'light', label: 'Light' },
                    { value: 'white', label: 'White, main-colour text' },
                  ]}
                />
              </Field>
              <div className="field">
                <label className="check">
                  <input type="checkbox" checked={l.upperCaseNames} onChange={(e) => setLayout({ upperCaseNames: e.target.checked })} /> Uppercase names
                </label>
                <label className="check">
                  <input type="checkbox" checked={l.headerBand} onChange={(e) => setLayout({ headerBand: e.target.checked })} /> Colour header strips
                </label>
                <label className="check">
                  <input type="checkbox" checked={l.foldMarks} onChange={(e) => setLayout({ foldMarks: e.target.checked })} /> Fold marks
                </label>
              </div>
            </div>
          </div>

          <LinksEditor project={project} setProject={setProject} />
        </div>
      </div>
    </div>
  )
}
