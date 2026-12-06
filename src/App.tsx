import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { DEFAULT_ADJUST, type CropAdjust, type LayoutSpec, type PhotoAsset, type PhotoSettings, type Player, type Project, type Staff, type TeamInfo } from './types'
import { newProject } from './lib/layouts'
import { analyzePhoto } from './lib/vision'
import { extractPalette, hexToRgb } from './lib/colors'
import { getBackend, type Backend, type Loaded } from './lib/store'
import { VersionsPanel } from './components/VersionsPanel'
import { downscaleImage } from './lib/vision'
import { uid } from './components/common'
import { TeamStep } from './components/TeamStep'
import { PhotosStep } from './components/PhotosStep'
import { RosterStep } from './components/RosterStep'
import { StaffStep } from './components/StaffStep'
import { StyleStep } from './components/StyleStep'
import { PreviewStep } from './components/PreviewStep'

const STEPS = [
  { id: 'team', label: 'Team' },
  { id: 'photos', label: 'Photos' },
  { id: 'roster', label: 'Roster' },
  { id: 'staff', label: 'Staff' },
  { id: 'style', label: 'Layout' },
  { id: 'preview', label: 'Preview' },
] as const
type StepId = (typeof STEPS)[number]['id']

export default function App() {
  const [project, setProjectState] = useState<Project>(newProject)
  const [photos, setPhotos] = useState<PhotoAsset[]>([])
  const [step, setStep] = useState<StepId>('team')
  const [loaded, setLoaded] = useState(false)
  const clubPalette = useLogoPalette(project.team.clubLogo)
  const teamPalette = useLogoPalette(project.team.teamLogo ?? null)
  // Every colour from both logos (near-duplicates dropped), offered wherever colours are picked.
  const palette = useMemo(() => mergePalettes(clubPalette, teamPalette), [clubPalette, teamPalette])
  const [modelError, setModelError] = useState('')
  const photosRef = useRef(photos)
  useEffect(() => {
    photosRef.current = photos
  }, [photos])

  // ---------- Persistence ----------
  // Saving only starts after saved work has loaded successfully: a failed load must never be
  // followed by an autosave, which would overwrite the user's work with an empty project.
  const backendRef = useRef<Backend | null>(null)
  const [saveState, setSaveState] = useState<'saved' | 'saving' | 'error'>('saved')
  const [loadError, setLoadError] = useState('')
  const [showVersions, setShowVersions] = useState(false)

  const applyLoaded = useCallback(({ project: p, photos: ph }: Loaded) => {
    setProjectState(p ? { ...newProject(), ...p, team: { ...newProject().team, ...p.team }, layout: { ...newProject().layout, ...p.layout }, rosterFields: { ...newProject().rosterFields, ...p.rosterFields }, customColors: p.customColors ?? [], links: p.links ?? [], colorPhoto: p.colorPhoto ?? null, players: renameForwards(p.players ?? []) } : newProject())
    photosRef.current.forEach((x) => URL.revokeObjectURL(x.url))
    // Photos cut out by an older version of the app are analysed again.
    setPhotos(ph.map((x) => (x.status === 'done' && x.analysis && !x.analysis.matteModel ? { ...x, status: 'pending' } : x)))
  }, [])

  const loadSaved = useCallback(async () => {
    setLoadError('')
    try {
      const backend = await getBackend()
      const data = await backend.load()
      applyLoaded(data)
      backendRef.current = backend
      setLoaded(true)
    } catch (e) {
      console.error('Could not restore saved work', e)
      setLoadError((e as Error)?.message || 'Unknown error')
    }
  }, [applyLoaded])
  useEffect(() => {
    loadSaved()
  }, [loadSaved])

  // Debounced, serialised saves of the whole state.
  const saveChain = useRef(Promise.resolve())
  useEffect(() => {
    if (!loaded || !backendRef.current) return
    const backend = backendRef.current
    const t = setTimeout(() => {
      setSaveState('saving')
      saveChain.current = saveChain.current
        .then(() => backend.persist(project, photos))
        .then(() => setSaveState('saved'))
        .catch((e) => {
          console.warn('save failed', e)
          setSaveState('error')
        })
    }, 700)
    return () => clearTimeout(t)
  }, [project, photos, loaded])

  const setProject = useCallback((fn: (p: Project) => Project) => setProjectState(fn), [])
  const setTeam = (patch: Partial<TeamInfo>) => setProject((p) => ({ ...p, team: { ...p.team, ...patch } }))
  const setLayout = (patch: Partial<LayoutSpec>) => setProject((p) => ({ ...p, layout: { ...p.layout, ...patch } }))
  const setPhotoSettings = (patch: Partial<PhotoSettings>) => setProject((p) => ({ ...p, photoSettings: { ...p.photoSettings, ...patch } }))
  const setPlayers = (fn: (p: Player[]) => Player[]) => setProject((p) => ({ ...p, players: fn(p.players) }))
  const setStaff = (fn: (s: Staff[]) => Staff[]) => setProject((p) => ({ ...p, staff: fn(p.staff) }))

  const onUseColor = (role: 'primary' | 'accent', c: string) => {
    if (role === 'primary') {
      setLayout({ primary: c })
      setPhotoSettings({ logoColor: c })
    } else setLayout({ accent: c })
  }

  // When a logo is first added, adopt its colours.
  const prevPalette = useRef<string[]>([])
  useEffect(() => {
    if (palette.length && !prevPalette.current.length && loaded) {
      const [a, b] = palette
      setProject((p) =>
        p.layout.primary === newProject().layout.primary
          ? { ...p, layout: { ...p.layout, primary: a, accent: b ?? p.layout.accent }, photoSettings: { ...p.photoSettings, logoColor: a } }
          : p,
      )
    }
    prevPalette.current = palette
  }, [palette, loaded, setProject])

  // ---------- Photos ----------
  const updatePhoto = useCallback((id: string, patch: Partial<PhotoAsset>) => {
    setPhotos((ps) => ps.map((p) => (p.id === id ? { ...p, ...patch } : p)))
  }, [])

  const processing = useRef(false)
  const processQueue = useCallback(async () => {
    if (processing.current) return
    processing.current = true
    try {
      for (;;) {
        const next = photosRef.current.find((p) => p.status === 'pending')
        if (!next) break
        updatePhoto(next.id, { status: 'processing' })
        try {
          const { analysis, width, height } = await analyzePhoto(next.blob)
          updatePhoto(next.id, { status: 'done', analysis, width, height })
        } catch (e) {
          const msg = e instanceof Error ? e.message : 'could not load the vision models (check your internet connection)'
          setModelError(msg)
          console.error('Photo analysis failed', e)
          updatePhoto(next.id, { status: 'error', error: 'Analysis failed' })
        }
        // Let React flush so photosRef reflects the update before the next iteration.
        await new Promise((r) => setTimeout(r, 0))
      }
    } finally {
      processing.current = false
    }
  }, [updatePhoto])

  useEffect(() => {
    if (photos.some((p) => p.status === 'pending')) processQueue()
  }, [photos, processQueue])

  const addFiles = async (files: File[]): Promise<string[]> => {
    const added: PhotoAsset[] = []
    for (const f of files) {
      try {
        // Keep a print-quality copy (≤2400px) rather than multi-megapixel originals.
        const { blob, width, height } = await downscaleImage(f, 2400)
        added.push({
          id: uid(),
          name: f.name,
          blob,
          url: URL.createObjectURL(blob),
          width,
          height,
          status: 'pending',
          adjust: { ...DEFAULT_ADJUST },
        })
      } catch {
        console.warn('Unsupported image', f.name)
      }
    }
    setPhotos((ps) => [...ps, ...added])
    return added.map((p) => p.id)
  }

  const removePhoto = (id: string) => {
    setPhotos((ps) => {
      const p = ps.find((x) => x.id === id)
      if (p) URL.revokeObjectURL(p.url)
      return ps.filter((x) => x.id !== id)
    })
    setProject((p) => ({
      ...p,
      players: p.players.map((x) => (x.photoId === id ? { ...x, photoId: null } : x)),
      staff: p.staff.map((x) => (x.photoId === id ? { ...x, photoId: null } : x)),
    }))
  }

  /** A photo belongs to one person: assigning it elsewhere moves it. */
  const assignPhoto = (kind: 'player' | 'staff', personId: string, photoId: string | null) => {
    setProject((p) => {
      const strip = <T extends { id: string; photoId: string | null }>(xs: T[]) =>
        xs.map((x) => (photoId && x.photoId === photoId && x.id !== personId ? { ...x, photoId: null } : x))
      let players = strip(p.players)
      let staff = strip(p.staff)
      if (kind === 'player') players = players.map((x) => (x.id === personId ? { ...x, photoId } : x))
      else staff = staff.map((x) => (x.id === personId ? { ...x, photoId } : x))
      return { ...p, players, staff }
    })
  }

  const setAdjust = (id: string, adjust: CropAdjust) => updatePhoto(id, { adjust })

  const [confirmReset, setConfirmReset] = useState(false)
  const resetAll = async () => {
    if (!confirmReset) {
      setConfirmReset(true)
      setTimeout(() => setConfirmReset(false), 4000)
      return
    }
    setConfirmReset(false)
    await saveChain.current
    // Keep a copy so "Start over" can be undone from Versions.
    await backendRef.current?.saveVersion(project, photos, 'Before starting over', 'safety').catch((e) => console.warn(e))
    photos.forEach((p) => URL.revokeObjectURL(p.url))
    setPhotos([])
    setProjectState(newProject())
    setStep('team')
  }

  const idx = STEPS.findIndex((s) => s.id === step)
  const badge: Partial<Record<StepId, string>> = {
    photos: photos.length ? String(photos.length) : '',
    roster: project.players.length ? String(project.players.length) : '',
    staff: project.staff.length ? String(project.staff.length) : '',
  }

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="logo-mark">⚽</span>
          <div>
            <b>Roster Trifold</b>
            <span className="muted small">Printable team roster brochures</span>
          </div>
        </div>
        <nav className="steps">
          {STEPS.map((s, i) => (
            <button key={s.id} className={'step-tab' + (s.id === step ? ' active' : '') + (i < idx ? ' done' : '')} onClick={() => setStep(s.id)}>
              <span className="n">{i + 1}</span> {s.label}
              {badge[s.id] && <span className="count">{badge[s.id]}</span>}
            </button>
          ))}
        </nav>
        <span className="save-state small" title={backendRef.current ? `Saved in ${backendRef.current.where}` : ''}>
          {saveState === 'saving' ? 'Saving…' : saveState === 'error' ? '⚠ Not saved' : backendRef.current ? `✓ Saved to ${backendRef.current.where}` : ''}
        </span>
        {loaded && backendRef.current && (
          <button className="btn tiny" onClick={() => setShowVersions(true)}>
            Versions & backup
          </button>
        )}
        <button className="link-btn small" onClick={resetAll} disabled={!loaded}>
          {confirmReset ? 'Click again to erase everything' : 'Start over'}
        </button>
      </header>
      <main>
        {loadError ? (
          <div className="card-box load-error">
            <strong>Your saved work couldn’t be loaded.</strong>
            <p className="small">
              Nothing has been changed or overwritten — the app won’t save anything until your work loads. ({loadError})
            </p>
            <button className="btn primary" onClick={loadSaved}>
              Try again
            </button>
          </div>
        ) : !loaded ? (
          <p className="muted">Loading your saved work…</p>
        ) : (
          <>
            {step === 'team' && <TeamStep project={project} setTeam={setTeam} logoPalettes={[{ from: 'Club logo', colors: clubPalette }, { from: 'Team logo', colors: teamPalette }]} onUseColor={onUseColor} />}
            {step === 'photos' && (
              <PhotosStep
                project={project}
                photos={photos}
                addFiles={addFiles}
                removePhoto={removePhoto}
                setAdjust={setAdjust}
                retry={(id) => updatePhoto(id, { status: 'pending', error: undefined })}
                setSettings={setPhotoSettings}
                palette={palette}
                modelError={modelError}
              />
            )}
            {step === 'roster' && <RosterStep project={project} photos={photos} setPlayers={setPlayers} assignPhoto={assignPhoto} setRosterFields={(f) => setProject((p) => ({ ...p, rosterFields: { ...p.rosterFields, ...f } }))} />}
            {step === 'staff' && <StaffStep project={project} photos={photos} setStaff={setStaff} assignPhoto={assignPhoto} addFiles={addFiles} />}
            {step === 'style' && <StyleStep project={project} setLayout={setLayout} setProject={setProject} palette={palette} photos={photos} />}
            {step === 'preview' && <PreviewStep project={project} photos={photos} />}
          </>
        )}
      </main>
      {showVersions && backendRef.current && (
        <VersionsPanel backend={backendRef.current} project={project} photos={photos} onRestore={applyLoaded} onClose={() => setShowVersions(false)} />
      )}
      <footer className="pager">
        <button className="btn" disabled={idx === 0} onClick={() => setStep(STEPS[idx - 1].id)}>
          ← Back
        </button>
        {idx < STEPS.length - 1 && (
          <button className="btn primary" onClick={() => setStep(STEPS[idx + 1].id)}>
            Next: {STEPS[idx + 1].label} →
          </button>
        )}
      </footer>
    </div>
  )
}

/** The main colours of a logo, re-read whenever the logo changes. */
function useLogoPalette(logo: Blob | null): string[] {
  const [colors, setColors] = useState<string[]>([])
  useEffect(() => {
    if (!logo) {
      setColors([])
      return
    }
    let cancelled = false
    extractPalette(logo)
      .then((c) => !cancelled && setColors(c))
      .catch(() => !cancelled && setColors([]))
    return () => {
      cancelled = true
    }
  }, [logo])
  return colors
}

/** Joins palettes in order, leaving out colours that look the same as one already listed. */
function mergePalettes(...lists: string[][]): string[] {
  const out: string[] = []
  for (const c of lists.flat()) {
    const [r, g, b] = hexToRgb(c)
    const near = out.some((o) => {
      const [r2, g2, b2] = hexToRgb(o)
      return Math.hypot(r - r2, g - g2, b - b2) < 28
    })
    if (!near) out.push(c)
  }
  return out
}

/** Forwards are now labelled ATT (attacker); rosters saved with FWD are updated when opened. */
function renameForwards(players: Player[]): Player[] {
  return players.map((p) => (p.positions.includes('FWD') ? { ...p, positions: [...new Set(p.positions.map((x) => (x === 'FWD' ? 'ATT' : x)))] } : p))
}
