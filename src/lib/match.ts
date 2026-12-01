import type { PhotoAsset, Player } from '../types'

function tokens(s: string): string[] {
  return s
    .replace(/\.[a-z0-9]+$/i, '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
}

function scorePair(player: Player, photo: PhotoAsset): number {
  const t = tokens(photo.name)
  const first = player.firstName.trim().toLowerCase()
  const last = player.lastName.trim().toLowerCase()
  let s = 0
  if (last && t.includes(last)) s += 5
  if (first && t.includes(first)) s += 3
  if (first && last && t.join('').includes(first + last)) s += 4
  if (first && last && t.join('').includes(last + first)) s += 4
  const num = player.number.trim()
  if (num && t.includes(num)) s += 2
  if (num && t.some((x) => x === `no${num}` || x === `n${num}` || x === `num${num}`)) s += 2
  return s
}

/** Greedy best-first assignment of unassigned photos to unassigned players by filename. */
export function autoMatch(players: Player[], photos: PhotoAsset[]): Map<string, string> {
  const used = new Set(players.map((p) => p.photoId).filter(Boolean) as string[])
  const pairs: { pl: string; ph: string; s: number }[] = []
  for (const pl of players) {
    if (pl.photoId) continue
    for (const ph of photos) {
      if (used.has(ph.id)) continue
      const s = scorePair(pl, ph)
      if (s >= 3) pairs.push({ pl: pl.id, ph: ph.id, s })
    }
  }
  pairs.sort((a, b) => b.s - a.s)
  const result = new Map<string, string>()
  const takenPh = new Set<string>()
  for (const p of pairs) {
    if (result.has(p.pl) || takenPh.has(p.ph)) continue
    result.set(p.pl, p.ph)
    takenPh.add(p.ph)
  }
  return result
}

/** Guesses a name / number from a filename like "07_jane-smith.jpg". */
export function guessFromFilename(name: string): { firstName: string; lastName: string; number: string } {
  const t = name
    .replace(/\.[a-z0-9]+$/i, '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .split(/[^A-Za-z0-9']+/)
    .filter(Boolean)
  const numTok = t.find((x) => /^\d{1,2}$/.test(x)) ?? ''
  const words = t.filter((x) => !/\d/.test(x) && !/^(img|dsc|photo|pic|image|headshot|player)$/i.test(x))
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase()
  return {
    number: numTok.replace(/^0+(?=\d)/, ''),
    firstName: words[0] ? cap(words[0]) : '',
    lastName: words.slice(1).map(cap).join(' '),
  }
}

/** Parses pasted spreadsheet / CSV rows into players. Accepts columns in any common order. */
export function parseRosterText(text: string): Array<Pick<Player, 'firstName' | 'lastName' | 'number' | 'positions'>> {
  const rows = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  const out: Array<Pick<Player, 'firstName' | 'lastName' | 'number' | 'positions'>> = []
  for (const row of rows) {
    const cells = (row.includes('\t') ? row.split('\t') : row.split(/\s*,\s*/)).map((c) => c.trim()).filter((c) => c !== '')
    if (!cells.length) continue
    if (/^(#|no\.?|number|first)/i.test(cells[0]) && cells.some((c) => /name/i.test(c))) continue // header row
    let number = ''
    const rest: string[] = []
    for (const c of cells) {
      const m = c.match(/^#?(\d{1,3})$/)
      if (m && !number) number = m[1]
      else rest.push(c)
    }
    let firstName = ''
    let lastName = ''
    let positions: string[] = []
    if (rest.length === 1) {
      const parts = rest[0].split(/\s+/)
      firstName = parts[0] ?? ''
      lastName = parts.slice(1).join(' ')
    } else if (rest.length >= 2) {
      // "First Last, POS" vs "First, Last, POS"
      if (rest[0].includes(' ') && rest.length === 2) {
        const parts = rest[0].split(/\s+/)
        firstName = parts[0]
        lastName = parts.slice(1).join(' ')
        positions = rest[1].split(/[\/;|]+|\s+/).filter(Boolean)
      } else {
        firstName = rest[0]
        lastName = rest[1]
        positions = rest.slice(2).join('/').split(/[\/;|]+/).map((x) => x.trim()).filter(Boolean)
      }
    }
    out.push({ firstName, lastName, number, positions: positions.map((p) => p.toUpperCase()) })
  }
  return out
}
