import { useMemo, useState } from 'react'
import { OPTIONAL_FIELDS, type OptionalField, type PhotoAsset, type Player, type Project } from '../types'
import { POSITION_PRESETS } from '../lib/layouts'
import { autoMatch, guessFromFilename, parseRosterText, type ParsedPlayer } from '../lib/match'
import { Modal, Portrait, uid } from './common'

const DRAG_TYPE = 'application/x-roster-photo'

export function PhotoSlot({
  photo,
  project,
  onDropPhoto,
  onClick,
  onClear,
  onDropFile,
  size = 56,
}: {
  photo: PhotoAsset | null
  project: Project
  onDropPhoto: (photoId: string) => void
  /** When set, an image file dragged from the computer can be dropped here too. */
  onDropFile?: (f: File) => void
  onClick: () => void
  onClear: () => void
  size?: number
}) {
  const [over, setOver] = useState(false)
  return (
    <div
      className={'photo-slot' + (over ? ' over' : '') + (photo ? ' filled' : '')}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes(DRAG_TYPE) || (onDropFile && e.dataTransfer.types.includes('Files'))) {
          e.preventDefault()
          setOver(true)
        }
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault()
        setOver(false)
        const id = e.dataTransfer.getData(DRAG_TYPE)
        if (id) return onDropPhoto(id)
        const f = [...e.dataTransfer.files].find((x) => x.type.startsWith('image/'))
        if (f && onDropFile) onDropFile(f)
      }}
      onClick={onClick}
      title={photo ? 'Click to change photo' : 'Drop a photo here or click to choose'}
    >
      {photo ? (
        <>
          <Portrait photo={photo} settings={project.photoSettings} adjust={photo.adjust} width={size} aspect={project.layout.photoAspect} />
          <button
            className="slot-clear"
            aria-label="Unassign photo"
            onClick={(e) => {
              e.stopPropagation()
              onClear()
            }}
          >
            ✕
          </button>
        </>
      ) : (
        <span className="slot-empty" style={{ width: size, height: size / project.layout.photoAspect }}>
          + Photo
        </span>
      )}
    </div>
  )
}

export function PhotoPicker({
  photos,
  project,
  usedBy,
  onPick,
  onClose,
  onUpload,
}: {
  photos: PhotoAsset[]
  project: Project
  usedBy: Map<string, string>
  onPick: (id: string) => void
  onClose: () => void
  /** When set, offers uploading a new photo straight from this dialog. */
  onUpload?: (f: File) => void
}) {
  return (
    <Modal title="Choose a photo" onClose={onClose} wide>
      {onUpload && (
        <div className="inline">
          <UploadButton label="⬆ Upload a new photo" onFile={onUpload} />
          <span className="muted small">or pick one already uploaded:</span>
        </div>
      )}
      {!photos.length && <p className="muted">{onUpload ? 'No photos uploaded yet.' : 'Upload photos on the Photos step first.'}</p>}
      <div className="picker-grid">
        {photos.map((p) => (
          <button key={p.id} className="picker-item" onClick={() => onPick(p.id)}>
            <Portrait photo={p} settings={project.photoSettings} adjust={p.adjust} width={100} aspect={project.layout.photoAspect} />
            <span className="name">{p.name}</span>
            {usedBy.get(p.id) && <span className="tag">{usedBy.get(p.id)}</span>}
          </button>
        ))}
      </div>
    </Modal>
  )
}

/** A button that opens the file chooser for one image. */
export function UploadButton({ label, onFile, className = 'btn small' }: { label: string; onFile: (f: File) => void; className?: string }) {
  return (
    <label className={className}>
      {label}
      <input
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0]
          e.target.value = ''
          if (f) onFile(f)
        }}
      />
    </label>
  )
}

export function PhotoTray({ photos, project, usedBy }: { photos: PhotoAsset[]; project: Project; usedBy: Map<string, string> }) {
  const free = photos.filter((p) => !usedBy.has(p.id))
  return (
    <aside className="tray">
      <h4>
        Unassigned photos <span className="count">{free.length}</span>
      </h4>
      <p className="muted small">Drag onto a row.</p>
      <div className="tray-grid">
        {free.map((p) => (
          <div
            key={p.id}
            className="tray-item"
            draggable
            onDragStart={(e) => {
              e.dataTransfer.setData(DRAG_TYPE, p.id)
              e.dataTransfer.effectAllowed = 'link'
            }}
            title={p.name}
          >
            <Portrait photo={p} settings={project.photoSettings} adjust={p.adjust} width={64} aspect={project.layout.photoAspect} />
            <span className="name">{p.name}</span>
          </div>
        ))}
        {!free.length && <p className="muted small">All photos are assigned.</p>}
      </div>
    </aside>
  )
}

function PositionEditor({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const [draft, setDraft] = useState('')
  const toggle = (p: string) => onChange(value.includes(p) ? value.filter((x) => x !== p) : [...value, p])
  const custom = value.filter((v) => !POSITION_PRESETS.includes(v))
  return (
    <div className="positions">
      {POSITION_PRESETS.map((p) => (
        <button key={p} type="button" className={'chip' + (value.includes(p) ? ' on' : '')} onClick={() => toggle(p)}>
          {p}
        </button>
      ))}
      {custom.map((p) => (
        <button key={p} type="button" className="chip on" onClick={() => toggle(p)} title="Click to remove">
          {p} ✕
        </button>
      ))}
      <input
        className="chip-input"
        value={draft}
        placeholder="+ other"
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if ((e.key === 'Enter' || e.key === ',') && draft.trim()) {
            e.preventDefault()
            const v = draft.trim().toUpperCase()
            if (!value.includes(v)) onChange([...value, v])
            setDraft('')
          }
        }}
        onBlur={() => {
          const v = draft.trim().toUpperCase()
          if (v && !value.includes(v)) onChange([...value, v])
          setDraft('')
        }}
      />
    </div>
  )
}

export function newPlayer(p: Partial<Player> = {}): Player {
  return { id: uid(), firstName: '', lastName: '', number: '', positions: [], photoId: null, ...p }
}

export function usedByMap(project: Project): Map<string, string> {
  const m = new Map<string, string>()
  for (const p of project.players) if (p.photoId) m.set(p.photoId, `${p.firstName} ${p.lastName}`.trim() || `#${p.number}` || 'Player')
  for (const s of project.staff) if (s.photoId) m.set(s.photoId, `${s.firstName} ${s.lastName}`.trim() || 'Staff')
  return m
}

const ALWAYS_SHOWN = ['Photo', 'Jersey #', 'First name', 'Last name', 'Position(s)']

function FieldsPanel({ fields, onChange }: { fields: Project['rosterFields']; onChange: (f: Partial<Project['rosterFields']>) => void }) {
  return (
    <div className="card-box fields-panel">
      <strong>Fields</strong>
      <div className="fields-row">
        {ALWAYS_SHOWN.map((f) => (
          <label key={f} className="check locked" title="Always shown">
            <input type="checkbox" checked disabled /> {f}
          </label>
        ))}
        <span className="fields-sep" aria-hidden />
        {OPTIONAL_FIELDS.map((f) => (
          <label key={f.key} className="check">
            <input type="checkbox" checked={fields[f.key]} onChange={(e) => onChange({ [f.key]: e.target.checked })} /> {f.label}
          </label>
        ))}
      </div>
      <p className="muted small">Optional fields are shown here and printed on the trifold only when ticked. Hiding a field keeps what you typed.</p>
    </div>
  )
}

/** Light validation for the optional fields; returns a message when the value looks wrong. */
function optionalProblem(key: OptionalField, v: string): string {
  const t = v.trim()
  if (!t) return ''
  if (key === 'gpa') {
    const n = Number(t)
    return Number.isFinite(n) && n >= 0 && n <= 5 ? '' : 'GPA should be a number between 0 and 5'
  }
  if (key === 'gradYear') return /^\d{4}$/.test(t) ? '' : 'Use a 4-digit year, e.g. 2028'
  if (key === 'birthYear') return /^(19|20)\d{2}$/.test(t) ? '' : 'Use a 4-digit year, e.g. 2010'
  return ''
}

type SortKey = 'photo' | 'number' | 'firstName' | 'lastName'

/** Sorts rows by one column; blank values always go last. */
function sortRoster(players: Player[], key: SortKey, dir: 1 | -1, photos: PhotoAsset[]): Player[] {
  const names = new Map(photos.map((p) => [p.id, p.name]))
  const val = (p: Player): string | number | null => {
    if (key === 'number') return p.number.trim() ? Number(p.number) : null
    if (key === 'photo') return p.photoId ? (names.get(p.photoId) ?? '') : null
    return p[key].trim() || null
  }
  const coll = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true })
  return [...players].sort((a, b) => {
    const x = val(a)
    const y = val(b)
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1
    const c = typeof x === 'number' && typeof y === 'number' ? x - y : coll.compare(String(x), String(y))
    if (c) return c * dir
    // Ties: by last name, then first name.
    return coll.compare(a.lastName, b.lastName) || coll.compare(a.firstName, b.firstName)
  })
}

function SortHeader({
  label,
  k,
  sort,
  onSort,
}: {
  label: string
  k: SortKey
  sort: { key: SortKey; dir: 1 | -1 } | null
  onSort: (k: SortKey) => void
}) {
  const on = sort?.key === k
  const what = k === 'photo' ? 'photo file name (players without a photo last)' : label === '#' ? 'jersey number' : label.toLowerCase()
  return (
    <th aria-sort={on ? (sort!.dir === 1 ? 'ascending' : 'descending') : 'none'}>
      <button
        type="button"
        className={'sort-btn' + (on ? ' on' : '')}
        onClick={() => onSort(k)}
        title={on && sort!.dir === -1 ? 'Back to the order entered' : `Sort by ${what}`}
      >
        {label}
        <span className="sort-arrow" aria-hidden>
          {on ? (sort!.dir === 1 ? '▲' : '▼') : '↕'}
        </span>
      </button>
    </th>
  )
}

/** What the paste will add, so wrong columns are visible before anything is changed. */
function PastePreview({ rows }: { rows: ParsedPlayer[] }) {
  if (!rows.length) return null
  const extras = OPTIONAL_FIELDS.filter((f) => rows.some((r) => r[f.key]?.trim()))
  return (
    <div className="table-wrap paste-preview">
      <table className="roster-table">
        <thead>
          <tr>
            <th>#</th>
            <th>First name</th>
            <th>Last name</th>
            {extras.map((f) => (
              <th key={f.key}>{f.label}</th>
            ))}
            <th>Position(s)</th>
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, 8).map((r, i) => (
            <tr key={i}>
              <td>{r.number}</td>
              <td>{r.firstName}</td>
              <td>{r.lastName}</td>
              {extras.map((f) => (
                <td key={f.key}>{r[f.key]}</td>
              ))}
              <td>{r.positions.join(' / ')}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length > 8 && <p className="muted small">…and {rows.length - 8} more</p>}
    </div>
  )
}

function OptionalInput({ field, value, onChange }: { field: OptionalField; value: string; onChange: (v: string) => void }) {
  const problem = optionalProblem(field, value)
  const props =
    field === 'gpa'
      ? { inputMode: 'decimal' as const, maxLength: 4, placeholder: '3.75', clean: (v: string) => v.replace(/[^0-9.]/g, '') }
      : field === 'gradYear' || field === 'birthYear'
        ? { inputMode: 'numeric' as const, maxLength: 4, placeholder: field === 'gradYear' ? '2028' : '2010', clean: (v: string) => v.replace(/[^0-9]/g, '') }
        : { inputMode: 'text' as const, maxLength: 4, placeholder: '10', clean: (v: string) => v }
  return (
    <input
      className={'short' + (problem ? ' invalid' : '')}
      value={value}
      inputMode={props.inputMode}
      maxLength={props.maxLength}
      placeholder={props.placeholder}
      title={problem}
      onChange={(e) => onChange(props.clean(e.target.value))}
    />
  )
}

export function RosterStep({
  project,
  photos,
  setPlayers,
  assignPhoto,
  setRosterFields,
}: {
  project: Project
  photos: PhotoAsset[]
  setPlayers: (fn: (p: Player[]) => Player[]) => void
  assignPhoto: (kind: 'player' | 'staff', personId: string, photoId: string | null) => void
  setRosterFields: (f: Partial<Project['rosterFields']>) => void
}) {
  const shownOptional = OPTIONAL_FIELDS.filter((f) => project.rosterFields?.[f.key])
  const [picking, setPicking] = useState<string | null>(null)
  const [paste, setPaste] = useState<string | null>(null)
  const [msg, setMsg] = useState('')
  // Sorting only changes how the table is shown, not the saved order. The order is fixed when a
  // heading is clicked, so a row doesn't jump away while its name is being typed.
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1; ids: string[] } | null>(null)
  const sortBy = (key: SortKey) => {
    const dir: 1 | -1 = sort?.key === key ? (sort.dir === 1 ? -1 : 1) : 1
    if (sort?.key === key && sort.dir === -1) return setSort(null) // third click: back to the order entered
    setSort({ key, dir, ids: sortRoster(project.players, key, dir, photos).map((p) => p.id) })
  }
  const rows = useMemo(() => {
    if (!sort) return project.players
    const pos = new Map(sort.ids.map((id, i) => [id, i]))
    // Rows added after sorting go at the bottom, in the order they were added.
    return [...project.players].sort((a, b) => (pos.get(a.id) ?? Infinity) - (pos.get(b.id) ?? Infinity))
  }, [project.players, sort])
  const parsedPaste = useMemo(() => (paste ? parseRosterText(paste) : []), [paste])
  const usedBy = usedByMap(project)
  const photoById = new Map(photos.map((p) => [p.id, p]))
  const update = (id: string, patch: Partial<Player>) => setPlayers((ps) => ps.map((p) => (p.id === id ? { ...p, ...patch } : p)))
  const dupNumbers = new Set(
    project.players
      .map((p) => p.number.trim())
      .filter((n, i, a) => n && a.indexOf(n) !== i),
  )

  const runAutoMatch = () => {
    const m = autoMatch(project.players, photos.filter((p) => !usedBy.has(p.id)))
    setPlayers((ps) => ps.map((p) => (m.has(p.id) ? { ...p, photoId: m.get(p.id)! } : p)))
    setMsg(m.size ? `Matched ${m.size} photo${m.size > 1 ? 's' : ''} by filename.` : 'No filename matches found — drag photos onto rows instead.')
  }

  const fromPhotos = () => {
    const free = photos.filter((p) => !usedBy.has(p.id))
    setPlayers((ps) => [...ps, ...free.map((ph) => newPlayer({ ...guessFromFilename(ph.name), photoId: ph.id }))])
    setMsg(`Added ${free.length} row${free.length === 1 ? '' : 's'} from unassigned photos.`)
  }

  return (
    <div className="step roster-step">
      <div className="roster-main">
        <h2>Roster</h2>
        <p className="lead">Enter each player, then match a photo to every row — drag from the tray, click the photo slot, or auto-match by filename.</p>
        <div className="toolbar">
          <button className="btn primary" onClick={() => setPlayers((ps) => [...ps, newPlayer()])}>
            + Add player
          </button>
          <button className="btn" onClick={() => setPaste('')}>
            Paste from spreadsheet
          </button>
          <button className="btn" onClick={runAutoMatch} disabled={!photos.length || !project.players.length}>
            Auto-match photos
          </button>
          <button className="btn" onClick={fromPhotos} disabled={!photos.some((p) => !usedBy.has(p.id))}>
            Create rows from photos
          </button>
          <span className="muted small">{project.players.length} players</span>
          {sort && (
            <span className="muted small">
              Sorted for viewing only — the printed order is set in Layout.{' '}
              <button className="link-btn small" onClick={() => setSort(null)}>
                Show as entered
              </button>
            </span>
          )}
        </div>
        {msg && <p className="info small">{msg}</p>}
        <FieldsPanel fields={project.rosterFields} onChange={setRosterFields} />
        <div className="table-wrap">
          <table className="roster-table">
            <thead>
              <tr>
                <SortHeader label="Photo" k="photo" sort={sort} onSort={sortBy} />
                <SortHeader label="#" k="number" sort={sort} onSort={sortBy} />
                <SortHeader label="First name" k="firstName" sort={sort} onSort={sortBy} />
                <SortHeader label="Last name" k="lastName" sort={sort} onSort={sortBy} />
                {shownOptional.map((f) => (
                  <th key={f.key}>{f.label}</th>
                ))}
                <th>Position(s)</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => (
                <tr key={p.id}>
                  <td>
                    <PhotoSlot
                      photo={p.photoId ? photoById.get(p.photoId) ?? null : null}
                      project={project}
                      onDropPhoto={(id) => assignPhoto('player', p.id, id)}
                      onClick={() => setPicking(p.id)}
                      onClear={() => assignPhoto('player', p.id, null)}
                    />
                  </td>
                  <td>
                    <input
                      className={'num' + (dupNumbers.has(p.number.trim()) ? ' invalid' : '')}
                      value={p.number}
                      inputMode="numeric"
                      maxLength={3}
                      onChange={(e) => update(p.id, { number: e.target.value.replace(/[^0-9]/g, '') })}
                      title={dupNumbers.has(p.number.trim()) ? 'Duplicate jersey number' : ''}
                    />
                  </td>
                  <td>
                    <input value={p.firstName} onChange={(e) => update(p.id, { firstName: e.target.value })} />
                  </td>
                  <td>
                    <input value={p.lastName} onChange={(e) => update(p.id, { lastName: e.target.value })} />
                  </td>
                  {shownOptional.map((f) => (
                    <td key={f.key}>
                      <OptionalInput field={f.key} value={p[f.key] ?? ''} onChange={(v) => update(p.id, { [f.key]: v })} />
                    </td>
                  ))}
                  <td>
                    <PositionEditor value={p.positions} onChange={(positions) => update(p.id, { positions })} />
                  </td>
                  <td>
                    <button className="icon-btn" aria-label="Delete player" onClick={() => setPlayers((ps) => ps.filter((x) => x.id !== p.id))}>
                      🗑
                    </button>
                  </td>
                </tr>
              ))}
              {!project.players.length && (
                <tr>
                  <td colSpan={6 + shownOptional.length} className="empty">
                    No players yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
      <PhotoTray photos={photos} project={project} usedBy={usedBy} />

      {picking && (
        <PhotoPicker
          photos={photos}
          project={project}
          usedBy={usedBy}
          onClose={() => setPicking(null)}
          onPick={(id) => {
            assignPhoto('player', picking, id)
            setPicking(null)
          }}
        />
      )}
      {paste !== null && (
        <Modal title="Paste roster" onClose={() => setPaste(null)} wide>
          <p className="muted small">
            Copy rows from a spreadsheet (include the heading row if you have one) or type one player per line, e.g.{' '}
            <code>10, Jane, Smith, MID/ATT, 10, 2028, 2010, 3.9</code>. Headings like Grade, Class / Grad year, Birth year / DOB and GPA are recognised; other
            columns are ignored.
          </p>
          <textarea rows={8} value={paste} onChange={(e) => setPaste(e.target.value)} autoFocus />
          <PastePreview rows={parsedPaste} />
          <div className="inline">
            <span className="muted small">{parsedPaste.length} players detected</span>
            <button
              className="btn primary"
              disabled={!parsedPaste.length}
              onClick={() => {
                setPlayers((ps) => [...ps, ...parsedPaste.map((r) => newPlayer(r))])
                // Show any optional fields that came in with data.
                const found = OPTIONAL_FIELDS.filter((f) => parsedPaste.some((r) => r[f.key]?.trim()) && !project.rosterFields?.[f.key])
                if (found.length) setRosterFields(Object.fromEntries(found.map((f) => [f.key, true])))
                setMsg(
                  `Added ${parsedPaste.length} player${parsedPaste.length === 1 ? '' : 's'}.` +
                    (found.length ? ` Turned on ${found.map((f) => f.label).join(', ')} because the paste included them.` : ''),
                )
                setPaste(null)
              }}
            >
              Add players
            </button>
          </div>
        </Modal>
      )}
    </div>
  )
}
