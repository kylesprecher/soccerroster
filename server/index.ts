import express from 'express'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { safeFetch } from './safeFetch.ts'
import { aiAvailable, inspire } from './inspire.ts'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const isProd = process.env.NODE_ENV === 'production'
const port = Number(process.env.PORT ?? 5173)

const app = express()
app.use(express.json({ limit: '1mb' }))

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, ai: aiAvailable() })
})

/** Fetches a remote logo so the browser can use it without CORS problems. */
app.get('/api/proxy-image', async (req, res) => {
  try {
    const url = String(req.query.url ?? '')
    const r = await safeFetch(url, { accept: 'image/*', maxBytes: 12_000_000 })
    const type = r.contentType.split(';')[0].trim()
    const isSvg = type === 'image/svg+xml' || /\.svg(\?|$)/i.test(r.url)
    if (!type.startsWith('image/') && !isSvg) throw new Error('That link is not an image')
    res.setHeader('content-type', isSvg ? 'image/svg+xml' : type)
    // Served as a download-only resource: never let proxied SVG run scripts on this origin.
    res.setHeader('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'")
    res.setHeader('x-content-type-options', 'nosniff')
    res.send(Buffer.from(r.body))
  } catch (e) {
    res.status(400).json({ error: (e as Error).message })
  }
})

app.post('/api/inspire', async (req, res) => {
  const urls = (Array.isArray(req.body?.urls) ? req.body.urls : []).map(String).filter((u: string) => /^https?:\/\//i.test(u))
  if (!urls.length) {
    res.status(400).json({ error: 'Provide at least one http(s) URL' })
    return
  }
  try {
    res.json(await inspire(urls, String(req.body?.notes ?? '').slice(0, 2000)))
  } catch (e) {
    res.status(502).json({ error: (e as Error).message })
  }
})

if (isProd) {
  app.use(express.static(path.join(root, 'dist')))
  app.get(/^(?!\/api\/).*/, (_req, res) => res.sendFile(path.join(root, 'dist', 'index.html')))
} else {
  const { createServer } = await import('vite')
  const vite = await createServer({ root, server: { middlewareMode: true }, appType: 'spa' })
  app.use(vite.middlewares)
}

app.listen(port, () => {
  console.log(`Roster trifold app running at http://localhost:${port}  (AI layout inspiration: ${aiAvailable() ? 'on' : 'off — set ANTHROPIC_API_KEY to enable'})`)
})
