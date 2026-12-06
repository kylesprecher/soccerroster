import { useState } from 'react'
import type { PhotoAsset, Project, Staff } from '../types'
import { Field, uid } from './common'
import { PhotoPicker, PhotoSlot, PhotoTray, UploadButton, usedByMap } from './RosterStep'

const TITLES = ['Head Coach', 'Assistant Coach', 'Director of Coaching', 'Team Manager', 'Goalkeeper Coach']

export function StaffStep({
  project,
  photos,
  setStaff,
  assignPhoto,
  addFiles,
}: {
  project: Project
  photos: PhotoAsset[]
  setStaff: (fn: (s: Staff[]) => Staff[]) => void
  assignPhoto: (kind: 'player' | 'staff', personId: string, photoId: string | null) => void
  addFiles: (files: File[]) => Promise<string[]>
}) {
  const [picking, setPicking] = useState<string | null>(null)
  const [err, setErr] = useState('')
  /** Adds the photo to the project (it gets the same background removal and crop) and assigns it. */
  const upload = async (staffId: string, f: File) => {
    setErr('')
    const [id] = await addFiles([f])
    if (id) assignPhoto('staff', staffId, id)
    else setErr(`“${f.name}” isn't an image this browser can open.`)
  }
  const usedBy = usedByMap(project)
  const photoById = new Map(photos.map((p) => [p.id, p]))
  const update = (id: string, patch: Partial<Staff>) => setStaff((ss) => ss.map((s) => (s.id === id ? { ...s, ...patch } : s)))
  const add = () =>
    setStaff((ss) =>
      ss.length >= 3
        ? ss
        : [...ss, { id: uid(), firstName: '', lastName: '', title: TITLES[ss.length] ?? '', phone: '', email: '', photoId: null }],
    )

  return (
    <div className="step roster-step">
      <div className="roster-main">
        <h2>Staff</h2>
        <p className="lead">Optional — up to 3 staff members (head coach, director of coaching…). They appear with contact details on the back panel.</p>
        <datalist id="staff-titles">
          {TITLES.map((t) => (
            <option key={t} value={t} />
          ))}
        </datalist>
        {err && <p className="error small">{err}</p>}
        <div className="staff-list">
          {project.staff.map((s) => (
            <div key={s.id} className="staff-card card-box">
              <div className="staff-photo">
                <PhotoSlot
                  photo={s.photoId ? photoById.get(s.photoId) ?? null : null}
                  project={project}
                  size={84}
                  onDropPhoto={(id) => assignPhoto('staff', s.id, id)}
                  onDropFile={(f) => upload(s.id, f)}
                  onClick={() => setPicking(s.id)}
                  onClear={() => assignPhoto('staff', s.id, null)}
                />
                <UploadButton label={s.photoId ? 'Replace photo' : 'Upload photo'} onFile={(f) => upload(s.id, f)} className="btn tiny" />
                {s.photoId && photoById.get(s.photoId)?.status !== 'done' && photoById.get(s.photoId)?.status !== 'error' && (
                  <span className="muted small">Removing background…</span>
                )}
              </div>
              <div className="grid3 grow">
                <Field label="Title / role">
                  <input list="staff-titles" value={s.title} onChange={(e) => update(s.id, { title: e.target.value })} />
                </Field>
                <Field label="First name">
                  <input value={s.firstName} onChange={(e) => update(s.id, { firstName: e.target.value })} />
                </Field>
                <Field label="Last name">
                  <input value={s.lastName} onChange={(e) => update(s.id, { lastName: e.target.value })} />
                </Field>
                <Field label="Phone">
                  <input type="tel" value={s.phone} onChange={(e) => update(s.id, { phone: e.target.value })} />
                </Field>
                <Field label="Email">
                  <input type="email" value={s.email} onChange={(e) => update(s.id, { email: e.target.value })} />
                </Field>
                <div className="field end">
                  <button className="btn danger small" onClick={() => setStaff((ss) => ss.filter((x) => x.id !== s.id))}>
                    Remove
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
        <button className="btn primary" onClick={add} disabled={project.staff.length >= 3}>
          + Add staff member {project.staff.length >= 3 && '(max 3)'}
        </button>
      </div>
      <PhotoTray photos={photos} project={project} usedBy={usedBy} />
      {picking && (
        <PhotoPicker
          photos={photos}
          project={project}
          usedBy={usedBy}
          onClose={() => setPicking(null)}
          onPick={(id) => {
            assignPhoto('staff', picking, id)
            setPicking(null)
          }}
          onUpload={(f) => {
            upload(picking, f)
            setPicking(null)
          }}
        />
      )}
    </div>
  )
}
