import { useEffect, useRef, useState } from 'react'
import type { PhotoAsset, Project } from '../types'
import { generateTrifold } from '../lib/pdf'

function checklist(project: Project, photos: PhotoAsset[]): string[] {
  const out: string[] = []
  const noPhoto = project.players.filter((p) => !p.photoId).length
  if (!project.players.length) out.push('No players on the roster yet.')
  if (noPhoto) out.push(`${noPhoto} player${noPhoto > 1 ? 's have' : ' has'} no photo (a placeholder silhouette is used).`)
  const noNum = project.players.filter((p) => !p.number.trim()).length
  if (noNum) out.push(`${noNum} player${noNum > 1 ? 's are' : ' is'} missing a jersey number.`)
  const nums = project.players.map((p) => p.number.trim()).filter(Boolean)
  const dups = [...new Set(nums.filter((n, i) => nums.indexOf(n) !== i))]
  if (dups.length) out.push(`Duplicate jersey number${dups.length > 1 ? 's' : ''}: ${dups.join(', ')}.`)
  if (!project.team.clubLogo) out.push('No club logo on the cover.')
  if (!project.team.leagueLogo) out.push('No league logo on the cover.')
  const pending = photos.filter((p) => p.status === 'pending' || p.status === 'processing').length
  if (pending) out.push(`${pending} photo${pending > 1 ? 's are' : ' is'} still being analysed.`)
  return out
}

export function PreviewStep({ project, photos }: { project: Project; photos: PhotoAsset[] }) {
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [stale, setStale] = useState(true)
  const firstRun = useRef(true)
  const issues = checklist(project, photos)

  const generate = async () => {
    setBusy(true)
    setErr('')
    try {
      const bytes = await generateTrifold(project, photos)
      const blob = new Blob([bytes as BlobPart], { type: 'application/pdf' })
      setUrl((old) => {
        if (old) URL.revokeObjectURL(old)
        return URL.createObjectURL(blob)
      })
      setStale(false)
    } catch (e) {
      console.error(e)
      setErr((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  // Generate on first visit; afterwards mark the preview as outdated when inputs change.
  useEffect(() => {
    if (firstRun.current) {
      firstRun.current = false
      generate()
    } else setStale(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project, photos])

  const fileName = `${[project.team.clubName, project.team.teamName].filter(Boolean).join(' ') || 'team'} roster trifold.pdf`.replace(/[^\w .-]+/g, '')

  return (
    <div className="step preview-step">
      <div className="preview-side">
        <h2>Preview & download</h2>
        <div className="toolbar vertical">
          <button className="btn primary" onClick={generate} disabled={busy}>
            {busy ? 'Building PDF…' : stale && url ? 'Update preview' : 'Regenerate PDF'}
          </button>
          {url && (
            <a className="btn" href={url} download={fileName}>
              ⬇ Download PDF
            </a>
          )}
        </div>
        {stale && url && !busy && <p className="warn small">Changes since this preview — click “Update preview”.</p>}
        {err && <p className="error">{err}</p>}
        {issues.length > 0 && (
          <div className="card-box">
            <strong>Before you print</strong>
            <ul className="small">
              {issues.map((i) => (
                <li key={i}>{i}</li>
              ))}
            </ul>
          </div>
        )}
        <div className="card-box small">
          <strong>Printing & folding</strong>
          <ol>
            <li>US Letter, landscape, “Actual size” (100%).</li>
            <li>Print double-sided, <b>flip on short edge</b>.</li>
            <li>Page 1 is the outside: inward flap · back · front cover.</li>
            <li>Page 2 is the inside roster. Fold the right panel in first, then the cover over it.</li>
          </ol>
        </div>
      </div>
      <div className="preview-frame">
        {url ? <iframe title="Roster PDF preview" src={url} /> : <div className="placeholder">{busy ? 'Building your trifold…' : 'No preview yet'}</div>}
      </div>
    </div>
  )
}
