import { useEffect, useMemo, useState } from 'react'
import type { Project, TeamInfo } from '../types'
import { Field, Swatches, fetchImageFromUrl, normalizeImageBlob } from './common'
import { isArtifact } from '../lib/platform'

function LogoInput({
  label,
  blob,
  url,
  onChange,
}: {
  label: string
  blob: Blob | null
  url: string
  onChange: (blob: Blob | null, url: string) => void
}) {
  const [link, setLink] = useState(url)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const preview = useMemo(() => (blob ? URL.createObjectURL(blob) : ''), [blob])
  useEffect(() => () => void (preview && URL.revokeObjectURL(preview)), [preview])

  const loadLink = async () => {
    if (!link.trim()) return
    setBusy(true)
    setErr('')
    try {
      onChange(await normalizeImageBlob(await fetchImageFromUrl(link.trim())), link.trim())
    } catch (e) {
      setErr((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="logo-input">
      <div className="logo-preview">{preview ? <img src={preview} alt={label} /> : <span>No logo</span>}</div>
      <div className="logo-controls">
        <strong>{label}</strong>
        <label className="btn small">
          Upload image
          <input
            type="file"
            accept="image/*"
            hidden
            onChange={async (e) => {
              const f = e.target.files?.[0]
              if (f) onChange(await normalizeImageBlob(f), '')
              e.target.value = ''
            }}
          />
        </label>
        {!isArtifact && <div className="inline">
          <input type="url" placeholder="…or paste an image link" value={link} onChange={(e) => setLink(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && loadLink()} />
          <button className="btn small" onClick={loadLink} disabled={busy}>
            {busy ? 'Loading…' : 'Fetch'}
          </button>
        </div>}
        {err && <span className="error">{err}</span>}
        {blob && (
          <button className="link-btn" onClick={() => onChange(null, '')}>
            Remove
          </button>
        )}
      </div>
    </div>
  )
}

export function TeamStep({
  project,
  setTeam,
  palette,
  onUseColor,
}: {
  project: Project
  setTeam: (patch: Partial<TeamInfo>) => void
  palette: string[]
  onUseColor: (role: 'primary' | 'accent', c: string) => void
}) {
  const t = project.team
  return (
    <div className="step">
      <h2>Team & branding</h2>
      <p className="lead">This goes on the front cover of the trifold.</p>
      <div className="grid2">
        <Field label="Club name">
          <input value={t.clubName} onChange={(e) => setTeam({ clubName: e.target.value })} placeholder="Riverside FC" />
        </Field>
        <Field label="Team name">
          <input value={t.teamName} onChange={(e) => setTeam({ teamName: e.target.value })} placeholder="U14 Girls Elite" />
        </Field>
        <Field label="Season / subtitle" hint="Optional, e.g. “Fall 2026”">
          <input value={t.season} onChange={(e) => setTeam({ season: e.target.value })} />
        </Field>
      </div>

      <div className="grid3 logos">
        <LogoInput label="Club logo" blob={t.clubLogo} url={t.clubLogoUrl} onChange={(b, u) => setTeam({ clubLogo: b, clubLogoUrl: u })} />
        <LogoInput label="Team logo" blob={t.teamLogo ?? null} url={t.teamLogoUrl ?? ''} onChange={(b, u) => setTeam({ teamLogo: b, teamLogoUrl: u })} />
        <LogoInput label="League logo" blob={t.leagueLogo} url={t.leagueLogoUrl} onChange={(b, u) => setTeam({ leagueLogo: b, leagueLogoUrl: u })} />
      </div>

      {palette.length > 0 && (
        <div className="card-box">
          <strong>Colours from your {t.clubLogo ? "club" : "team"} logo</strong>
          <p className="muted small">Click a colour to make it the roster’s main colour, or use the buttons below to set the accent colour.</p>
          <Swatches colors={palette} value={project.layout.primary} onPick={(c) => onUseColor('primary', c)} />
          <div className="inline small-gap">
            {palette.map((c) => (
              <button key={c} className="btn tiny" onClick={() => onUseColor('accent', c)} style={{ borderColor: c }}>
                <span className="dot" style={{ background: c }} /> accent
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="card-box">
        <label className="check">
          <input type="checkbox" checked={t.eventEnabled} onChange={(e) => setTeam({ eventEnabled: e.target.checked })} />
          <strong>This roster is for an event</strong> <span className="muted">(tournament, showcase, cup…)</span>
        </label>
        {t.eventEnabled && (
          <div className="grid3">
            <Field label="Event name">
              <input value={t.eventName} onChange={(e) => setTeam({ eventName: e.target.value })} placeholder="Spring Showcase Cup" />
            </Field>
            <Field label="Location">
              <input value={t.eventLocation} onChange={(e) => setTeam({ eventLocation: e.target.value })} placeholder="Sportsplex, Austin TX" />
            </Field>
            <Field label="Date(s)">
              <input value={t.eventDate} onChange={(e) => setTeam({ eventDate: e.target.value })} placeholder="March 14–16, 2027" />
            </Field>
          </div>
        )}
      </div>
    </div>
  )
}
