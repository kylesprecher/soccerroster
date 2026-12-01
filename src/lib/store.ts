import { del, get, set } from 'idb-keyval'
import type { PhotoAsset, Project } from '../types'

/** Saved photo record (no object URL — that's recreated on load). */
type StoredPhoto = Omit<PhotoAsset, 'url'>

export async function saveProject(p: Project) {
  await set('project', p)
}

export async function loadProject(): Promise<Project | undefined> {
  return get<Project>('project')
}

export async function savePhoto(p: PhotoAsset) {
  const { url: _url, ...rest } = p
  void _url
  await set(`photo:${p.id}`, rest satisfies StoredPhoto)
  const ids = (await get<string[]>('photoIds')) ?? []
  if (!ids.includes(p.id)) await set('photoIds', [...ids, p.id])
}

export async function deletePhoto(id: string) {
  await del(`photo:${id}`)
  const ids = (await get<string[]>('photoIds')) ?? []
  await set('photoIds', ids.filter((x) => x !== id))
}

export async function loadPhotos(): Promise<PhotoAsset[]> {
  const ids = (await get<string[]>('photoIds')) ?? []
  const out: PhotoAsset[] = []
  for (const id of ids) {
    const p = await get<StoredPhoto>(`photo:${id}`)
    if (p) out.push({ ...p, url: URL.createObjectURL(p.blob), status: p.status === 'processing' ? 'pending' : p.status })
  }
  return out
}

export async function clearAll() {
  const ids = (await get<string[]>('photoIds')) ?? []
  for (const id of ids) await del(`photo:${id}`)
  await del('photoIds')
  await del('project')
}
