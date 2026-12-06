import { MAX_LINKS, type Project, type TeamLink } from '../types'
import { uid } from './common'
import { displayUrl, fullUrl } from '../lib/pdf'

/** Rough check that a link will work once https:// is added. */
function urlProblem(u: string): string {
  const t = u.trim()
  if (!t) return ''
  if (/\s/.test(t)) return 'A web address can’t contain spaces'
  try {
    const url = new URL(fullUrl(t))
    if (url.protocol === 'mailto:' || url.protocol === 'tel:') return ''
    return url.hostname.includes('.') ? '' : 'This doesn’t look like a web address, e.g. myclub.org/schedule'
  } catch {
    return 'This doesn’t look like a web address, e.g. myclub.org/schedule'
  }
}

/** Up to 3 links (description + URL) printed under the staff on the back panel. */
export function LinksEditor({ project, setProject }: { project: Project; setProject: (fn: (p: Project) => Project) => void }) {
  const links = project.links ?? []
  const set = (fn: (l: TeamLink[]) => TeamLink[]) => setProject((p) => ({ ...p, links: fn(p.links ?? []) }))
  const update = (id: string, patch: Partial<TeamLink>) => set((ls) => ls.map((k) => (k.id === id ? { ...k, ...patch } : k)))
  return (
    <div className="card-box">
      <h3>Links</h3>
      <p className="muted small">
        Up to {MAX_LINKS} links — team website, schedule, sign-up form — printed under the coaching staff on the back panel. They can be
        clicked when the PDF is viewed on screen.
      </p>
      {links.map((k, i) => {
        const problem = urlProblem(k.url)
        return (
          <div key={k.id} className="link-row">
            <label className="field">
              <span className="field-label">Description</span>
              <input value={k.label} maxLength={40} placeholder={['Team website', 'Game schedule', 'Fundraiser'][i]} onChange={(e) => update(k.id, { label: e.target.value })} />
            </label>
            <label className="field grow">
              <span className="field-label">Web address</span>
              <input
                className={problem ? 'invalid' : ''}
                value={k.url}
                inputMode="url"
                spellCheck={false}
                placeholder="myclub.org/schedule"
                onChange={(e) => update(k.id, { url: e.target.value })}
              />
              {problem ? (
                <span className="field-hint error">{problem}</span>
              ) : (
                k.url.trim() && <span className="field-hint">Prints as {displayUrl(fullUrl(k.url))}</span>
              )}
            </label>
            <button className="icon-btn" aria-label="Remove link" onClick={() => set((ls) => ls.filter((x) => x.id !== k.id))}>
              ✕
            </button>
          </div>
        )
      })}
      <button className="btn small" disabled={links.length >= MAX_LINKS} onClick={() => set((ls) => [...ls, { id: uid(), label: '', url: '' }])}>
        + Add link {links.length >= MAX_LINKS && `(max ${MAX_LINKS})`}
      </button>
    </div>
  )
}
