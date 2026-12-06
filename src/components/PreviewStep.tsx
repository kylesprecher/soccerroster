import { useEffect, useRef, useState } from 'react'
import type { PhotoAsset, Project } from '../types'
import { generateTrifold } from '../lib/pdf'
import { isArtifact, saveFile } from '../lib/platform'

const PDFJS = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/'

interface PdfJs {
  GlobalWorkerOptions: { workerSrc: string }
  getDocument(src: { data: Uint8Array; isEvalSupported?: boolean }): {
    promise: Promise<{ numPages: number; getPage(n: number): Promise<PdfPage> }>
  }
}
interface PdfPage {
  getViewport(o: { scale: number }): { width: number; height: number }
  render(o: { canvasContext: CanvasRenderingContext2D; viewport: unknown }): { promise: Promise<void> }
}

function loadScript(src: string): Promise<void> {
  return new Promise((res, rej) => {
    const el = document.createElement('script')
    el.src = src
    el.onload = () => res()
    el.onerror = () => rej(new Error('Could not load the PDF previewer'))
    document.head.appendChild(el)
  })
}

let pdfjsPromise: Promise<PdfJs> | null = null
function pdfjs(): Promise<PdfJs> {
  // The worker script is loaded as a plain script so pdf.js runs it on the main thread
  // (cross-origin workers aren't allowed inside the artifact sandbox).
  pdfjsPromise ??= loadScript(PDFJS + 'pdf.min.js')
    .then(() => loadScript(PDFJS + 'pdf.worker.min.js'))
    .then(() => {
      const lib = (window as unknown as { pdfjsLib: PdfJs }).pdfjsLib
      lib.GlobalWorkerOptions.workerSrc = PDFJS + 'pdf.worker.min.js'
      return lib
    })
  pdfjsPromise.catch(() => (pdfjsPromise = null))
  return pdfjsPromise
}

/** Renders each PDF page to a canvas — used where the browser's PDF viewer isn't available. */
function PdfPages({ bytes }: { bytes: Uint8Array }) {
  const ref = useRef<HTMLDivElement>(null)
  const [err, setErr] = useState('')
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const lib = await pdfjs()
        const doc = await lib.getDocument({ data: bytes.slice(), isEvalSupported: false }).promise
        const host = ref.current
        if (!host || cancelled) return
        host.replaceChildren()
        for (let i = 1; i <= doc.numPages; i++) {
          const page = await doc.getPage(i)
          const vp = page.getViewport({ scale: 2 })
          const c = document.createElement('canvas')
          c.width = vp.width
          c.height = vp.height
          await page.render({ canvasContext: c.getContext('2d')!, viewport: vp }).promise
          if (cancelled) return
          const label = document.createElement('p')
          label.textContent = i === 1 ? 'Page 1 — outside (flap · back · cover)' : 'Page 2 — inside (player grid)'
          host.append(label, c)
        }
      } catch (e) {
        if (!cancelled) setErr((e as Error).message)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [bytes])
  return (
    <div className="pdf-pages" ref={ref}>
      {err ? <p className="error">{err} — use Download PDF to view it.</p> : <p className="muted">Rendering preview…</p>}
    </div>
  )
}

const JPG_DPI = 300

/** Marks a browser-made JPEG as `dpi` dots per inch, so printing apps print it at the real size. */
async function setJpegDpi(blob: Blob, dpi: number): Promise<Blob> {
  const b = new Uint8Array(await blob.arrayBuffer())
  // FF D8 FF E0 .. 'JFIF\0': units at byte 13, X density 14–15, Y density 16–17.
  const jfif = b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff && b[3] === 0xe0 && String.fromCharCode(...b.slice(6, 10)) === 'JFIF'
  if (!jfif) return blob
  b[13] = 1
  b[14] = b[16] = dpi >> 8
  b[15] = b[17] = dpi & 0xff
  return new Blob([b], { type: 'image/jpeg' })
}

/** Renders each PDF page to a high-resolution JPG. */
async function pdfToJpgs(bytes: Uint8Array, onPage: (n: number, total: number) => void): Promise<Blob[]> {
  const lib = await pdfjs()
  const doc = await lib.getDocument({ data: bytes.slice(), isEvalSupported: false }).promise
  const out: Blob[] = []
  for (let i = 1; i <= doc.numPages; i++) {
    onPage(i, doc.numPages)
    const page = await doc.getPage(i)
    const vp = page.getViewport({ scale: JPG_DPI / 72 })
    const c = document.createElement('canvas')
    c.width = Math.round(vp.width)
    c.height = Math.round(vp.height)
    const ctx = c.getContext('2d')!
    // JPG has no transparency: start from white paper.
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, c.width, c.height)
    await page.render({ canvasContext: ctx, viewport: vp }).promise
    const jpg = await new Promise<Blob>((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('Could not make the image'))), 'image/jpeg', 0.95))
    out.push(await setJpegDpi(jpg, JPG_DPI))
    c.width = c.height = 0 // free the memory before the next page
  }
  return out
}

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
  const shown = project.rosterFields ?? { grade: false, gradYear: false, birthYear: false, gpa: false }
  const badGpa = shown.gpa ? project.players.filter((p) => p.gpa?.trim() && !(Number(p.gpa) >= 0 && Number(p.gpa) <= 5)).length : 0
  if (badGpa) out.push(`${badGpa} GPA value${badGpa > 1 ? 's look' : ' looks'} wrong (should be 0–5).`)
  const badYear = shown.gradYear ? project.players.filter((p) => p.gradYear?.trim() && !/^\d{4}$/.test(p.gradYear.trim())).length : 0
  if (badYear) out.push(`${badYear} graduation year${badYear > 1 ? 's are' : ' is'} not a 4-digit year.`)
  const badBirth = shown.birthYear ? project.players.filter((p) => p.birthYear?.trim() && !/^(19|20)\d{2}$/.test(p.birthYear.trim())).length : 0
  if (badBirth) out.push(`${badBirth} birth year${badBirth > 1 ? 's are' : ' is'} not a 4-digit year.`)
  if (!project.team.teamLogo) out.push(project.team.clubLogo ? 'No team logo — the cover shows the club logo instead.' : 'No team logo on the cover.')
  if (!project.team.leagueLogo) out.push('No league logo on the back panel.')
  const pending = photos.filter((p) => p.status === 'pending' || p.status === 'processing').length
  if (pending) out.push(`${pending} photo${pending > 1 ? 's are' : ' is'} still being analysed.`)
  return out
}

export function PreviewStep({ project, photos }: { project: Project; photos: PhotoAsset[] }) {
  const [url, setUrl] = useState('')
  const [bytes, setBytes] = useState<Uint8Array | null>(null)
  const [saveMsg, setSaveMsg] = useState('')
  const [jpgBusy, setJpgBusy] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [stale, setStale] = useState(true)
  const firstRun = useRef(true)
  const issues = checklist(project, photos)

  const generate = async () => {
    setBusy(true)
    setErr('')
    try {
      const out = await generateTrifold(project, photos)
      setBytes(out)
      const blob = new Blob([out as BlobPart], { type: 'application/pdf' })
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
          {bytes && (
            <button
              className="btn"
              onClick={async () => {
                setSaveMsg('')
                try {
                  const ok = await saveFile(fileName, new Blob([bytes as BlobPart], { type: 'application/pdf' }))
                  if (!ok) setSaveMsg('Download cancelled.')
                } catch (e) {
                  setSaveMsg((e as Error).message)
                }
              }}
            >
              ⬇ Download PDF
            </button>
          )}
          {bytes && (
            <button
              className="btn"
              disabled={!!jpgBusy}
              title={`Each page as a ${JPG_DPI} dpi JPG (${Math.round(11 * JPG_DPI)} × ${Math.round(8.5 * JPG_DPI)} pixels)`}
              onClick={async () => {
                setSaveMsg('')
                try {
                  const jpgs = await pdfToJpgs(bytes, (n, total) => setJpgBusy(`Making image ${n} of ${total}…`))
                  setJpgBusy('Saving…')
                  const base = fileName.replace(/\.pdf$/, '')
                  const names = ['page 1 outside', 'page 2 inside']
                  let saved = 0
                  for (let i = 0; i < jpgs.length; i++) if (await saveFile(`${base} ${names[i] ?? `page ${i + 1}`}.jpg`, jpgs[i])) saved++
                  setSaveMsg(saved ? `Saved ${saved} JPG image${saved > 1 ? 's' : ''} (${JPG_DPI} dpi).` : 'Download cancelled.')
                } catch (e) {
                  setSaveMsg((e as Error).message)
                } finally {
                  setJpgBusy('')
                }
              }}
            >
              {jpgBusy || `⬇ Download JPG images (${JPG_DPI} dpi)`}
            </button>
          )}
          {saveMsg && <span className="muted small">{saveMsg}</span>}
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
        {isArtifact && bytes ? (
          <PdfPages bytes={bytes} />
        ) : url ? (
          <iframe title="Roster PDF preview" src={url} />
        ) : (
          <div className="placeholder">{busy ? 'Building your trifold…' : 'No preview yet'}</div>
        )}
      </div>
    </div>
  )
}
