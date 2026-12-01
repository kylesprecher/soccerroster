import dns from 'node:dns/promises'
import net from 'node:net'

/** Rejects loopback, private, link-local and other non-public addresses (SSRF guard). */
function isPublicAddress(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number)
    if (a === 10 || a === 127 || a === 0) return false
    if (a === 169 && b === 254) return false
    if (a === 172 && b >= 16 && b <= 31) return false
    if (a === 192 && b === 168) return false
    if (a === 100 && b >= 64 && b <= 127) return false
    if (a >= 224) return false
    return true
  }
  const v6 = ip.toLowerCase()
  if (v6 === '::1' || v6 === '::') return false
  if (v6.startsWith('fc') || v6.startsWith('fd') || v6.startsWith('fe80')) return false
  if (v6.startsWith('::ffff:')) return isPublicAddress(v6.slice(7))
  return true
}

async function assertPublic(u: URL) {
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('Only http(s) URLs are allowed')
  const host = u.hostname.replace(/^\[|\]$/g, '')
  const addrs = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true })
  if (!addrs.length || addrs.some((a) => !isPublicAddress(a.address))) throw new Error('URL resolves to a non-public address')
}

export interface FetchResult {
  url: string
  contentType: string
  body: Uint8Array
}

export async function safeFetch(raw: string, opts: { accept: string; maxBytes: number }): Promise<FetchResult> {
  let url = new URL(raw)
  for (let hop = 0; hop < 5; hop++) {
    await assertPublic(url)
    const res = await fetch(url, {
      redirect: 'manual',
      headers: {
        accept: opts.accept,
        'user-agent': 'Mozilla/5.0 (compatible; RosterTrifold/1.0)',
      },
      signal: AbortSignal.timeout(15000),
    })
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      url = new URL(res.headers.get('location')!, url)
      continue
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const len = Number(res.headers.get('content-length') ?? 0)
    if (len > opts.maxBytes) throw new Error('Response too large')
    const reader = res.body?.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    if (reader) {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        total += value.length
        if (total > opts.maxBytes) {
          await reader.cancel()
          throw new Error('Response too large')
        }
        chunks.push(value)
      }
    }
    const body = new Uint8Array(total)
    let o = 0
    for (const c of chunks) {
      body.set(c, o)
      o += c.length
    }
    return { url: url.toString(), contentType: res.headers.get('content-type') ?? '', body }
  }
  throw new Error('Too many redirects')
}
