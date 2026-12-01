import { useCallback, useEffect, useRef, useState } from 'react'
import { DEFAULT_ADJUST, type CropAdjust, type LayoutSpec, type PhotoAsset, type PhotoSettings, type Player, type Project, type Staff, type TeamInfo } from './types'
import { newProject } from './lib/layouts'
import { analyzePhoto, decodeImage } from './lib/vision'
import { extractPalette } from './lib/colors'
import * as store from './lib/store'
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
  const [palette, setPalette] = useState<string[]>([])
  const [modelError, setModelError] = useState('')
  const photosRef = useRef(photos)
  useEffect(() => {
    photosRef.current = photos
  }, [photos])

  // ---------- Persistence ----------
  useEffect(() => {
    ;(async () => {
      try {
        const [p, ph] = await Promise.all([store.loadProject(), store.loadPhotos()])
        if (p) setProjectState({ ...newProject(), ...p, team: { ...newProject().team, ...p.team }, layout: { ...newProject().layout, ...p.layout } })
        if (ph.length) setPhotos(ph.map((x) => ({ ...x, adjust: x.adjust ?? { ...DEFAULT_ADJUST } })))
      } catch (e) {
        console.warn('Could not restore saved work', e)
      } finally {
        setLoaded(true)
      }
    })()
  }, [])

  useEffect(() => {
    if (!loaded) return
    const t = setTimeout(() => store.saveProject(project).catch((e) => console.warn('save failed', e)), 400)
    return () => clearTimeout(t)
  }, [project, loaded])

  const setProject = useCallback((fn: (p: Project) => Project) => setProjectState(fn), [])
  const setTeam = (patch: Partial<TeamInfo>) => setProject((p) => ({ ...p, team: { ...p.team, ...patch } }))
  const setLayout = (patch: Partial<LayoutSpec>) => setProject((p) => ({ ...p, layout: { ...p.layout, ...patch } }))
  const setPhotoSettings = (patch: Partial<PhotoSettings>) => setProject((p) => ({ ...p, photoSettings: { ...p.photoSettings, ...patch } }))
  const setPlayers = (fn: (p: Player[]) => Player[]) => setProject((p) => ({ ...p, players: fn(p.players) }))
  const setStaff = (fn: (s: Staff[]) => Staff[]) => setProject((p) => ({ ...p, staff: fn(p.staff) }))

  // ---------- Logo palette ----------
  const clubLogo = project.team.clubLogo
  useEffect(() => {
    if (!clubLogo) {
      setPalette([])
      return
    }
    let cancelled = false
    extractPalette(clubLogo)
      .then((c) => !cancelled && setPalette(c))
      .catch(() => !cancelled && setPalette([]))
    return () => {
      cancelled = true
    }
  }, [clubLogo])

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
  const updatePhoto = useCallback((id: string, patch: Partial<PhotoAsset>, persist = true) => {
    setPhotos((ps) => {
      const next = ps.map((p) => (p.id === id ? { ...p, ...patch } : p))
      const changed = next.find((p) => p.id === id)
      if (persist && changed) store.savePhoto(changed).catch(() => {})
      return next
    })
  }, [])

  const processing = useRef(false)
  const processQueue = useCallback(async () => {
    if (processing.current) return
    processing.current = true
    try {
      for (;;) {
        const next = photosRef.current.find((p) => p.status === 'pending')
        if (!next) break
        updatePhoto(next.id, { status: 'processing' }, false)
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

  const addFiles = async (files: File[]) => {
    const added: PhotoAsset[] = []
    for (const f of files) {
      try {
        const bmp = await decodeImage(f)
        added.push({
          id: uid(),
          name: f.name,
          blob: f,
          url: URL.createObjectURL(f),
          width: bmp.width,
          height: bmp.height,
          status: 'pending',
          adjust: { ...DEFAULT_ADJUST },
        })
        bmp.close()
      } catch {
        console.warn('Unsupported image', f.name)
      }
    }
    added.forEach((p) => store.savePhoto(p).catch(() => {}))
    setPhotos((ps) => [...ps, ...added])
  }

  const removePhoto = (id: string) => {
    setPhotos((ps) => {
      const p = ps.find((x) => x.id === id)
      if (p) URL.revokeObjectURL(p.url)
      return ps.filter((x) => x.id !== id)
    })
    store.deletePhoto(id).catch(() => {})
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

  const resetAll = async () => {
    if (!confirm('Start over? This clears the roster, photos and settings saved in this browser.')) return
    await store.clearAll()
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
        <button className="link-btn small" onClick={resetAll}>
          Start over
        </button>
      </header>
      <main>
        {!loaded ? (
          <p className="muted">Loading…</p>
        ) : (
          <>
            {step === 'team' && <TeamStep project={project} setTeam={setTeam} palette={palette} onUseColor={onUseColor} />}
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
            {step === 'roster' && <RosterStep project={project} photos={photos} setPlayers={setPlayers} assignPhoto={assignPhoto} />}
            {step === 'staff' && <StaffStep project={project} photos={photos} setStaff={setStaff} assignPhoto={assignPhoto} />}
            {step === 'style' && <StyleStep project={project} setLayout={setLayout} setProject={setProject} palette={palette} />}
            {step === 'preview' && <PreviewStep project={project} photos={photos} />}
          </>
        )}
      </main>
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
