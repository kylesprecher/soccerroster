// Saving and restoring work.
//
// Safety rules (the app must never lose a user's work):
//  - If saved work can't be loaded, the app does not save at all (see App: `loadError`), so a failed
//    load can never be overwritten by an empty project.
//  - Every write of the current state is backed by a version history: a snapshot when the app opens,
//    every few minutes while editing, before anything that would empty the project, before
//    "Start over" and before a restore, plus versions the user names.
//  - Uploaded images are never deleted automatically, so every version keeps its photos.
import { del, get, set } from 'idb-keyval'
import { DEFAULT_ADJUST, type PhotoAsset, type Project } from '../types'
import { cap, isArtifact } from './platform'

export interface Loaded {
  project?: Project
  photos: PhotoAsset[]
}

export type VersionKind = 'manual' | 'auto' | 'safety'

export interface VersionInfo {
  id: string
  savedAt: number
  label: string
  kind: VersionKind
  summary: string
}

export interface Backend {
  /** Where data is kept, for the status indicator. */
  where: string
  /** Throws if saved work exists but can't be read — callers must not save after a failed load. */
  load(): Promise<Loaded>
  persist(project: Project, photos: PhotoAsset[]): Promise<void>
  listVersions(): Promise<VersionInfo[]>
  saveVersion(project: Project, photos: PhotoAsset[], label: string, kind?: VersionKind): Promise<void>
  /** Snapshots the current state first, then returns the chosen version for the app to show. */
  restoreVersion(id: string): Promise<Loaded>
  deleteVersion(id: string): Promise<void>
}

// ------------------------------------------------------------------ Serialised form

/** A stored image: an id in the blob store, plus its content hash for de-duplication. */
type Ref = { $asset: string; sha?: string } | null

interface StoredPhoto {
  id: string
  name: string
  width: number
  height: number
  status: PhotoAsset['status']
  error?: string
  adjust: PhotoAsset['adjust']
  blob: Ref
  analysis?: Omit<NonNullable<PhotoAsset['analysis']>, 'matte'> & { matte: Ref }
}

type StoredProject = Omit<Project, 'team' | 'colorPhoto'> & {
  team: Omit<Project['team'], 'clubLogo' | 'teamLogo' | 'leagueLogo'> & { clubLogo: Ref; teamLogo?: Ref; leagueLogo: Ref }
  colorPhoto?: Ref
}

export interface StoredState {
  project: StoredProject | null
  photos: StoredPhoto[]
  savedAt: number
}

interface BlobStore {
  put(b: Blob): Promise<Ref>
  get(r: Ref): Promise<Blob | null>
}

async function sha256(b: Blob): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', await b.arrayBuffer())
  return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, '0')).join('')
}

async function serialize(project: Project, photos: PhotoAsset[], bs: BlobStore): Promise<StoredState> {
  const team = {
    ...project.team,
    clubLogo: await bs.put(project.team.clubLogo!),
    teamLogo: await bs.put(project.team.teamLogo!),
    leagueLogo: await bs.put(project.team.leagueLogo!),
  }
  const colorPhoto = await bs.put(project.colorPhoto!)
  const stored: StoredPhoto[] = []
  for (const p of photos) {
    stored.push({
      id: p.id,
      name: p.name,
      width: p.width,
      height: p.height,
      status: p.status === 'processing' ? 'pending' : p.status,
      ...(p.error ? { error: p.error } : {}),
      adjust: p.adjust,
      blob: await bs.put(p.blob),
      ...(p.analysis ? { analysis: { ...p.analysis, matte: await bs.put(p.analysis.matte!) } } : {}),
    })
  }
  return JSON.parse(JSON.stringify({ project: { ...project, team, colorPhoto }, photos: stored, savedAt: Date.now() }))
}

function restorePhoto(p: Omit<PhotoAsset, 'url'>): PhotoAsset {
  return {
    ...p,
    adjust: p.adjust ?? { ...DEFAULT_ADJUST },
    url: URL.createObjectURL(p.blob),
    status: p.status === 'processing' ? 'pending' : p.status,
  }
}

/** Throws if any stored image can't be fetched, rather than silently dropping it. */
async function deserialize(s: StoredState, bs: BlobStore): Promise<Loaded> {
  const need = async (r: Ref, what: string) => {
    if (!r) return null
    const b = await bs.get(r)
    if (!b) throw new Error(`Could not load ${what}`)
    return b
  }
  let project: Project | undefined
  if (s.project) {
    project = {
      ...s.project,
      team: {
        ...s.project.team,
        clubLogo: await need(s.project.team.clubLogo, 'the club logo'),
        teamLogo: await need(s.project.team.teamLogo ?? null, 'the team logo'),
        teamLogoUrl: s.project.team.teamLogoUrl ?? '',
        leagueLogo: await need(s.project.team.leagueLogo, 'the league logo'),
      },
      // Only a colour reference: a missing one doesn't block loading.
      colorPhoto: s.project.colorPhoto ? await bs.get(s.project.colorPhoto).catch(() => null) : null,
    } as Project
  }
  const photos: PhotoAsset[] = []
  for (const sp of s.photos ?? []) {
    const blob = (await need(sp.blob, `photo ${sp.name}`))!
    // A missing matte is regenerated, so it doesn't block loading.
    const matte = sp.analysis?.matte ? await bs.get(sp.analysis.matte).catch(() => null) : null
    const analysis = sp.analysis ? (matte ? { ...sp.analysis, matte } : { ...sp.analysis, matte: null, matteModel: undefined }) : undefined
    photos.push(restorePhoto({ ...sp, blob, analysis, status: sp.status === 'done' && sp.analysis && !matte && sp.analysis.matte ? 'pending' : sp.status }))
  }
  return { project, photos }
}

function isEmpty(s: StoredState | null): boolean {
  if (!s) return true
  const p = s.project
  return (
    !s.photos.length &&
    (!p || (!p.players.length && !p.staff.length && !p.team.teamName && !p.team.clubName && !p.team.clubLogo && !p.team.teamLogo && !p.team.leagueLogo))
  )
}

function summarize(s: StoredState): string {
  const p = s.project
  const name = [p?.team.clubName, p?.team.teamName].filter(Boolean).join(' ') || 'Untitled team'
  const n = (k: number, w: string) => `${k} ${w}${k === 1 ? '' : 's'}`
  return `${name} · ${n(p?.players.length ?? 0, 'player')} · ${n(s.photos.length, 'photo')}`
}

// ------------------------------------------------------------------ Document stores

interface DocStore {
  where: string
  getCurrent(): Promise<StoredState | null>
  setCurrent(s: StoredState): Promise<void>
  listVersions(): Promise<VersionInfo[]>
  getVersion(id: string): Promise<StoredState | null>
  putVersion(v: VersionInfo, s: StoredState): Promise<void>
  deleteVersion(id: string): Promise<void>
}

const AUTO_EVERY_MS = 10 * 60 * 1000
const KEEP_AUTO = 40

function makeBackend(docs: DocStore, bs: BlobStore, legacyLoad?: () => Promise<StoredState | null>): Backend {
  let last: StoredState | null = null
  let lastAutoAt = 0

  const snapshot = async (s: StoredState, label: string, kind: VersionKind) => {
    const v: VersionInfo = { id: `v${Date.now()}${Math.random().toString(36).slice(2, 6)}`, savedAt: s.savedAt || Date.now(), label, kind, summary: summarize(s) }
    await docs.putVersion(v, s)
    if (kind === 'auto') {
      lastAutoAt = Date.now()
      const autos = (await docs.listVersions()).filter((x) => x.kind === 'auto').sort((a, b) => b.savedAt - a.savedAt)
      for (const old of autos.slice(KEEP_AUTO)) await docs.deleteVersion(old.id).catch(() => {})
    }
  }

  return {
    where: docs.where,
    async load() {
      let s = await docs.getCurrent()
      if (!s && legacyLoad) s = await legacyLoad()
      if (!s) return { photos: [] }
      const loaded = await deserialize(s, bs)
      last = s
      // Snapshot what was saved before this version of the app changes anything.
      const versions = await docs.listVersions()
      const newest = versions.reduce((m, v) => Math.max(m, v.savedAt), 0)
      if (!isEmpty(s) && newest < s.savedAt) await snapshot(s, 'When the app was opened', 'auto').catch((e) => console.warn('snapshot failed', e))
      lastAutoAt = Date.now()
      return loaded
    },
    async persist(project, photos) {
      const s = await serialize(project, photos, bs)
      // Work saved meanwhile from another window or device would be replaced: keep it as a version.
      const remote = await docs.getCurrent()
      if (remote && !isEmpty(remote) && remote.savedAt > (last?.savedAt ?? 0)) {
        await snapshot(remote, 'Saved from another window or device', 'safety')
        last = remote
      }
      // Never let a save empty the project without keeping what was there.
      if (isEmpty(s) && !isEmpty(last)) await snapshot(last!, 'Before the project was emptied', 'safety')
      await docs.setCurrent(s)
      last = s
      if (!isEmpty(s) && Date.now() - lastAutoAt > AUTO_EVERY_MS) await snapshot(s, 'Autosave', 'auto').catch((e) => console.warn('snapshot failed', e))
    },
    async listVersions() {
      return (await docs.listVersions()).sort((a, b) => b.savedAt - a.savedAt)
    },
    async saveVersion(project, photos, label, kind = 'manual') {
      const s = await serialize(project, photos, bs)
      await snapshot(s, label, kind)
    },
    async restoreVersion(id) {
      const s = await docs.getVersion(id)
      if (!s) throw new Error('That version no longer exists')
      const loaded = await deserialize(s, bs)
      if (last && !isEmpty(last)) await snapshot(last, 'Before restoring an earlier version', 'safety')
      return loaded
    },
    deleteVersion: (id) => docs.deleteVersion(id),
  }
}

// ------------------------------------------------------------------ Browser (IndexedDB)

function idbBackend(): Backend {
  const known = new WeakMap<Blob, Ref>()
  const bs: BlobStore = {
    async put(b) {
      if (!b) return null
      const k = known.get(b)
      if (k) return k
      const sha = await sha256(b)
      const key = `blob:${sha}`
      if (!(await get(key))) await set(key, b)
      const r = { $asset: key, sha }
      known.set(b, r)
      return r
    },
    async get(r) {
      if (!r) return null
      const b = (await get<Blob>(r.$asset)) ?? null
      if (b) known.set(b, r)
      return b
    },
  }
  const docs: DocStore = {
    where: 'this browser',
    getCurrent: async () => (await get<StoredState>('state')) ?? null,
    setCurrent: (s) => set('state', s),
    listVersions: async () => (await get<VersionInfo[]>('versions')) ?? [],
    getVersion: async (id) => (await get<StoredState>(`version:${id}`)) ?? null,
    async putVersion(v, s) {
      await set(`version:${v.id}`, s)
      await set('versions', [...((await get<VersionInfo[]>('versions')) ?? []), v])
    },
    async deleteVersion(id) {
      await set('versions', ((await get<VersionInfo[]>('versions')) ?? []).filter((v) => v.id !== id))
      await del(`version:${id}`)
    },
  }
  // Earlier versions of the app kept the project and each photo (with its images) under separate keys.
  const legacyLoad = async (): Promise<StoredState | null> => {
    const project = await get<Project>('project')
    const ids = (await get<string[]>('photoIds')) ?? []
    if (!project && !ids.length) return null
    const photos: PhotoAsset[] = []
    for (const id of ids) {
      const p = await get<Omit<PhotoAsset, 'url'>>(`photo:${id}`)
      if (p) photos.push({ ...p, url: '' })
    }
    const fresh = await serialize(project ?? ({} as Project), photos, bs)
    if (!project) fresh.project = null
    return fresh
  }
  return makeBackend(docs, bs, legacyLoad)
}

// ------------------------------------------------------------------ Claude account (db + assets)

interface DocSnap {
  id: string
  exists: boolean
  data(): Record<string, unknown> | undefined
}
interface DocRef {
  get(): Promise<DocSnap>
  set(d: Record<string, unknown>): Promise<void>
  delete(): Promise<void>
}
interface Query {
  orderBy(field: string, dir?: 'asc' | 'desc'): Query
  limit(n: number): Query
  get(): Promise<{ docs: DocSnap[] }>
}
interface Db {
  doc(path: string): DocRef
  collection(path: string): Query & { doc(id: string): DocRef }
}
interface Assets {
  upload(blob: Blob, opts?: { contentType?: string }): Promise<{ id: string }>
}
interface User {
  id(): Promise<string | null>
}

/** Retries a call once after a short random delay (the store's advice for transient errors). */
async function retry<T>(f: () => Promise<T>): Promise<T> {
  try {
    return await f()
  } catch {
    await new Promise((r) => setTimeout(r, 400 + Math.random() * 800))
    return f()
  }
}

async function claudeBackend(): Promise<Backend | null> {
  const [db, assets, user] = await Promise.all([cap<Db>('db'), cap<Assets>('assets'), cap<User>('user')])
  if (!db || !assets || !user) return null
  const uid = await user.id()
  if (!uid) return null
  const base = `data/users/${uid}/rosterTrifold`
  const current = db.doc(base)
  const versions = db.collection(`${base}/versions`)

  const known = new WeakMap<Blob, Ref>()
  const bySha = new Map<string, Ref>()
  const uploading = new Map<string, Promise<Ref>>()
  const bs: BlobStore = {
    async put(b) {
      if (!b) return null
      const k = known.get(b)
      if (k) return k
      const sha = await sha256(b)
      const have = bySha.get(sha)
      if (have) return (known.set(b, have), have)
      let p = uploading.get(sha)
      if (!p) {
        p = retry(() => assets.upload(b, { contentType: b.type || 'image/png' })).then((r) => ({ $asset: r.id, sha }))
        uploading.set(sha, p)
        p.catch(() => uploading.delete(sha))
      }
      const r = await p
      bySha.set(sha, r)
      known.set(b, r)
      return r
    },
    async get(r) {
      if (!r?.$asset) return null
      const res = await retry(async () => {
        const x = await fetch(`/_blob/${r.$asset}`)
        if (!x.ok && x.status >= 500) throw new Error(`HTTP ${x.status}`)
        return x
      })
      if (!res.ok) return null
      const b = await res.blob()
      known.set(b, r)
      if (r.sha) bySha.set(r.sha, r)
      return b
    },
  }

  const docs: DocStore = {
    where: 'your Claude account',
    async getCurrent() {
      const snap = await retry(() => current.get())
      return snap.exists ? (snap.data() as unknown as StoredState) : null
    },
    setCurrent: (s) => retry(() => current.set(s as unknown as Record<string, unknown>)),
    async listVersions() {
      const snap = await retry(() => versions.orderBy('savedAt', 'desc').limit(500).get())
      return snap.docs.map((d) => (d.data() as { meta: VersionInfo }).meta).filter(Boolean)
    },
    async getVersion(id) {
      const snap = await retry(() => versions.doc(id).get())
      return snap.exists ? ((snap.data() as { state: StoredState }).state ?? null) : null
    },
    putVersion: (v, s) => retry(() => versions.doc(v.id).set({ savedAt: v.savedAt, meta: v, state: s })),
    deleteVersion: (id) => retry(() => versions.doc(id).delete()),
  }
  return makeBackend(docs, bs)
}

export async function getBackend(): Promise<Backend> {
  if (isArtifact) {
    const b = await claudeBackend()
    if (b) return b
  }
  return idbBackend()
}

// ------------------------------------------------------------------ Backup files

const BACKUP_FORMAT = 'roster-trifold-backup'

function blobToDataUrl(b: Blob): Promise<string> {
  return new Promise((res, rej) => {
    const r = new FileReader()
    r.onload = () => res(r.result as string)
    r.onerror = () => rej(r.error)
    r.readAsDataURL(b)
  })
}

/** One self-contained file with the project and every image (background cut-outs are rebuilt on restore). */
export async function exportBackup(project: Project, photos: PhotoAsset[]): Promise<Blob> {
  const blobs: Record<string, string> = {}
  const bs: BlobStore = {
    async put(b) {
      if (!b) return null
      const sha = await sha256(b)
      blobs[sha] ??= await blobToDataUrl(b)
      return { $asset: sha, sha }
    },
    get: async () => null,
  }
  const light = photos.map((p) => (p.analysis ? { ...p, analysis: { ...p.analysis, matte: null, matteModel: undefined } } : p))
  const state = await serialize(project, light, bs)
  return new Blob([JSON.stringify({ format: BACKUP_FORMAT, version: 1, state, blobs })], { type: 'application/json' })
}

export async function importBackup(file: Blob): Promise<Loaded> {
  let data: { format?: string; state?: StoredState; blobs?: Record<string, string> }
  try {
    data = JSON.parse(await file.text())
  } catch {
    throw new Error('That file is not a roster backup')
  }
  if (data.format !== BACKUP_FORMAT || !data.state) throw new Error('That file is not a roster backup')
  const blobs = data.blobs ?? {}
  const bs: BlobStore = {
    put: async () => null,
    async get(r) {
      const u = r && blobs[r.$asset]
      if (!u) return null
      const m = /^data:([^;,]*)(;base64)?,(.*)$/s.exec(u)
      if (!m) return null
      const bin = m[2] ? atob(m[3]) : decodeURIComponent(m[3])
      const bytes = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
      return new Blob([bytes], { type: m[1] || 'application/octet-stream' })
    },
  }
  const loaded = await deserialize(data.state, bs)
  // Cut-outs aren't in the file: analyse the photos again.
  loaded.photos = loaded.photos.map((p) => (p.status === 'done' ? { ...p, status: 'pending' } : p))
  return loaded
}
