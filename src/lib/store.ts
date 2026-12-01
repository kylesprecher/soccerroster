import { del, get, set } from 'idb-keyval'
import { DEFAULT_ADJUST, type PhotoAsset, type Project } from '../types'
import { cap, isArtifact } from './platform'

export interface Loaded {
  project?: Project
  photos: PhotoAsset[]
}

export interface Backend {
  /** Where data is kept, for the status indicator. */
  where: string
  load(): Promise<Loaded>
  persist(project: Project, photos: PhotoAsset[]): Promise<void>
  clear(): Promise<void>
}

function restorePhoto(p: Omit<PhotoAsset, 'url'>): PhotoAsset {
  return {
    ...p,
    adjust: p.adjust ?? { ...DEFAULT_ADJUST },
    url: URL.createObjectURL(p.blob),
    status: p.status === 'processing' ? 'pending' : p.status,
  }
}

// ---------------------------------------------------------------- Browser (IndexedDB)

function idbBackend(): Backend {
  const saved = new WeakSet<PhotoAsset>()
  return {
    where: 'this browser',
    async load() {
      const project = await get<Project>('project')
      const ids = (await get<string[]>('photoIds')) ?? []
      const photos: PhotoAsset[] = []
      for (const id of ids) {
        const p = await get<Omit<PhotoAsset, 'url'>>(`photo:${id}`)
        if (p) photos.push(restorePhoto(p))
      }
      photos.forEach((p) => saved.add(p))
      return { project, photos }
    },
    async persist(project, photos) {
      await set('project', project)
      const prev = (await get<string[]>('photoIds')) ?? []
      for (const p of photos) {
        if (saved.has(p)) continue
        const { url: _u, ...rest } = p
        void _u
        await set(`photo:${p.id}`, rest)
        saved.add(p)
      }
      const ids = photos.map((p) => p.id)
      for (const id of prev) if (!ids.includes(id)) await del(`photo:${id}`)
      await set('photoIds', ids)
    },
    async clear() {
      const ids = (await get<string[]>('photoIds')) ?? []
      for (const id of ids) await del(`photo:${id}`)
      await del('photoIds')
      await del('project')
    },
  }
}

// ---------------------------------------------------------------- Claude account (db + assets)

interface DocSnap {
  exists: boolean
  data(): Record<string, unknown> | undefined
}
interface DocRef {
  get(): Promise<DocSnap>
  set(d: Record<string, unknown>): Promise<void>
  delete(): Promise<void>
}
interface Db {
  doc(path: string): DocRef
}
interface Assets {
  upload(blob: Blob, opts?: { contentType?: string }): Promise<{ id: string }>
  delete(id: string): Promise<unknown>
}
interface User {
  id(): Promise<string | null>
}

type Ref = { $asset: string } | null

/** Serialised form of a photo inside the project document (blobs replaced by asset ids). */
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

async function claudeBackend(): Promise<Backend | null> {
  const [db, assets, user] = await Promise.all([cap<Db>('db'), cap<Assets>('assets'), cap<User>('user')])
  if (!db || !assets || !user) return null
  const uid = await user.id()
  if (!uid) return null
  const doc = db.doc(`data/users/${uid}/rosterTrifold`)
  const ids = new WeakMap<Blob, string>()
  const uploading = new WeakMap<Blob, Promise<string>>()
  let lastRefs = new Set<string>()

  const ref = async (b: Blob | null | undefined): Promise<Ref> => {
    if (!b) return null
    let id = ids.get(b)
    if (!id) {
      let p = uploading.get(b)
      if (!p) {
        p = assets.upload(b, { contentType: b.type || 'image/png' }).then((r) => r.id)
        uploading.set(b, p)
      }
      id = await p
      ids.set(b, id)
    }
    return { $asset: id }
  }
  const fetchRef = async (r: unknown): Promise<Blob | null> => {
    const id = (r as Ref)?.$asset
    if (!id) return null
    const res = await fetch(`/_blob/${id}`)
    if (!res.ok) return null
    const b = await res.blob()
    ids.set(b, id)
    return b
  }

  return {
    where: 'your Claude account',
    async load() {
      const snap = await doc.get()
      if (!snap.exists) return { photos: [] }
      const d = snap.data() as { project?: Project & { team: Record<string, unknown> }; photos?: StoredPhoto[] }
      const project = d.project
      if (project) {
        project.team.clubLogo = await fetchRef(project.team.clubLogo)
        project.team.leagueLogo = await fetchRef(project.team.leagueLogo)
      }
      const photos: PhotoAsset[] = []
      for (const sp of d.photos ?? []) {
        const blob = await fetchRef(sp.blob)
        if (!blob) continue
        const matte = sp.analysis ? await fetchRef(sp.analysis.matte) : null
        photos.push(
          restorePhoto({
            ...sp,
            blob,
            analysis: sp.analysis ? { ...sp.analysis, matte } : undefined,
          }),
        )
      }
      lastRefs = collectRefs(d)
      return { project, photos }
    },
    async persist(project, photos) {
      const team = { ...project.team, clubLogo: await ref(project.team.clubLogo), leagueLogo: await ref(project.team.leagueLogo) }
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
          blob: await ref(p.blob),
          ...(p.analysis ? { analysis: { ...p.analysis, matte: await ref(p.analysis.matte) } } : {}),
        })
      }
      const body = JSON.parse(JSON.stringify({ project: { ...project, team }, photos: stored, savedAt: Date.now() }))
      await doc.set(body)
      // Remove uploads nothing points to any more (deleted photos, replaced logos).
      const now = collectRefs(body)
      for (const id of lastRefs) if (!now.has(id)) assets.delete(id).catch(() => {})
      lastRefs = now
    },
    async clear() {
      for (const id of lastRefs) await assets.delete(id).catch(() => {})
      lastRefs = new Set()
      await doc.delete()
    },
  }
}

function collectRefs(v: unknown, out = new Set<string>()): Set<string> {
  if (v && typeof v === 'object') {
    const a = (v as { $asset?: unknown }).$asset
    if (typeof a === 'string') out.add(a)
    else for (const x of Object.values(v)) collectRefs(x, out)
  }
  return out
}

export async function getBackend(): Promise<Backend> {
  if (isArtifact) {
    const b = await claudeBackend()
    if (b) return b
  }
  return idbBackend()
}
