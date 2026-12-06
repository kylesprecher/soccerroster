import { useEffect, useRef, useState } from 'react'
import type { Backend, Loaded, VersionInfo } from '../lib/store'
import { exportBackup, importBackup } from '../lib/store'
import { saveFile } from '../lib/platform'
import type { PhotoAsset, Project } from '../types'
import { Modal } from './common'

const KIND_LABEL: Record<VersionInfo['kind'], string> = { manual: 'Saved by you', auto: 'Automatic', safety: 'Safety copy' }

function when(t: number): string {
  return new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}

export function VersionsPanel({
  backend,
  project,
  photos,
  onRestore,
  onClose,
}: {
  backend: Backend
  project: Project
  photos: PhotoAsset[]
  onRestore: (l: Loaded) => void
  onClose: () => void
}) {
  const [versions, setVersions] = useState<VersionInfo[] | null>(null)
  const [label, setLabel] = useState('')
  const [busy, setBusy] = useState('')
  const [msg, setMsg] = useState('')
  const [err, setErr] = useState('')
  const [confirm, setConfirm] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  const refresh = () =>
    backend
      .listVersions()
      .then(setVersions)
      .catch((e) => setErr(`Could not list saved versions: ${(e as Error).message}`))
  useEffect(() => {
    refresh()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backend])

  const run = async (what: string, f: () => Promise<void>) => {
    setBusy(what)
    setErr('')
    setMsg('')
    try {
      await f()
    } catch (e) {
      setErr((e as Error).message)
    } finally {
      setBusy('')
    }
  }

  const saveNow = () =>
    run('save', async () => {
      await backend.saveVersion(project, photos, label.trim() || 'Saved version', 'manual')
      setLabel('')
      setMsg('Version saved.')
      await refresh()
    })

  const restore = (v: VersionInfo) => {
    if (confirm !== `restore:${v.id}`) return setConfirm(`restore:${v.id}`)
    setConfirm(null)
    run('restore', async () => {
      onRestore(await backend.restoreVersion(v.id))
      onClose()
    })
  }

  const remove = (v: VersionInfo) => {
    if (confirm !== `delete:${v.id}`) return setConfirm(`delete:${v.id}`)
    setConfirm(null)
    run('delete', async () => {
      await backend.deleteVersion(v.id)
      await refresh()
    })
  }

  const download = () =>
    run('download', async () => {
      const blob = await exportBackup(project, photos)
      const name = [project.team.clubName, project.team.teamName].filter(Boolean).join(' ') || 'team'
      const stamp = new Date().toISOString().slice(0, 10)
      const ok = await saveFile(`${name} roster backup ${stamp}.json`.replace(/[^\w .-]+/g, ''), blob)
      setMsg(ok ? 'Backup file saved.' : 'Download cancelled.')
    })

  const upload = (f: File) =>
    run('upload', async () => {
      const loaded = await importBackup(f)
      // Keep what is open now as a version before replacing it.
      await backend.saveVersion(project, photos, 'Before loading a backup file', 'safety')
      onRestore(loaded)
      onClose()
    })

  return (
    <Modal title="Saved versions & backups" onClose={onClose} wide>
      <div className="versions">
        <p className="muted small">
          Your work saves automatically to {backend.where}. Earlier versions are kept too: when the app opens, every 10 minutes while you
          work, and before anything that would replace or clear your work. Restoring a version first keeps a copy of what you have now.
        </p>

        <div className="card-box">
          <strong>Save a version</strong>
          <div className="inline">
            <input
              placeholder="Name, e.g. “Before spring tournament”"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && saveNow()}
            />
            <button className="btn primary" onClick={saveNow} disabled={!!busy}>
              {busy === 'save' ? 'Saving…' : 'Save version'}
            </button>
          </div>
        </div>

        <div className="card-box">
          <strong>Backup file</strong>
          <p className="muted small">A single file with your roster, settings and photos, to keep on your own computer.</p>
          <div className="inline">
            <button className="btn" onClick={download} disabled={!!busy}>
              {busy === 'download' ? 'Preparing…' : '⬇ Download backup'}
            </button>
            <button className="btn" onClick={() => fileRef.current?.click()} disabled={!!busy}>
              {busy === 'upload' ? 'Loading…' : 'Restore from a backup file…'}
            </button>
            <input
              ref={fileRef}
              type="file"
              accept=".json,application/json"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0]
                e.target.value = ''
                if (f) upload(f)
              }}
            />
          </div>
        </div>

        {msg && <p className="ok small">{msg}</p>}
        {err && <p className="error small">{err}</p>}

        <h4>Earlier versions</h4>
        {!versions ? (
          <p className="muted small">Loading…</p>
        ) : !versions.length ? (
          <p className="muted small">No earlier versions yet.</p>
        ) : (
          <ul className="version-list">
            {versions.map((v) => (
              <li key={v.id}>
                <div className="version-main">
                  <b>{v.label}</b> <span className={'tag' + (v.kind === 'manual' ? ' ok' : '')}>{KIND_LABEL[v.kind]}</span>
                  <div className="muted small">
                    {when(v.savedAt)} · {v.summary}
                  </div>
                </div>
                <div className="inline">
                  <button className="btn tiny" onClick={() => restore(v)} disabled={!!busy}>
                    {confirm === `restore:${v.id}` ? 'Click again to restore' : 'Restore'}
                  </button>
                  {v.kind === 'manual' && (
                    <button className="btn tiny danger" onClick={() => remove(v)} disabled={!!busy}>
                      {confirm === `delete:${v.id}` ? 'Click again to delete' : 'Delete'}
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Modal>
  )
}
