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

export type ParsedPlayer = Pick<Player, 'firstName' | 'lastName' | 'number' | 'positions' | 'grade' | 'gradYear' | 'birthYear' | 'gpa'>
type Col = 'number' | 'first' | 'last' | 'name' | 'positions' | 'grade' | 'gradYear' | 'birthYear' | 'gpa' | 'skip'

/** Recognises a header cell. Unknown headers are skipped rather than guessed. */
function headerCol(h: string): Col | null {
  // "player_first_name", "Athlete Last Name", "Player #" → the plain heading.
  const t = h
    .toLowerCase()
    .replace(/[^a-z#.]+/g, ' ')
    .trim()
    .replace(/^(player|athlete|student|member|participant|child|kid)s?\b\s*(?=\S)/, '')
  if (!t) return null
  if (/^(#|no\.?|num(ber)?|jersey( (no|num(ber)?|#))?|shirt( (no|num(ber)?))?|kit( no)?)$/.test(t)) return 'number'
  if (/^(first( name)?|given( name)?|fname|forename)$/.test(t)) return 'first'
  if (/^(last( name)?|surname|family( name)?|lname)$/.test(t)) return 'last'
  if (/^((full |player |athlete )?name|player|athlete)$/.test(t)) return 'name'
  if (/^(pos\.?|position(s)?|role)$/.test(t)) return 'positions'
  if (/^(gr\.?|grade|grade level|school grade|yr|year in school)$/.test(t)) return 'grade'
  if (/^(class( of)?|grad( year| yr)?|graduation( year)?|hs grad( year)?|cls)$/.test(t)) return 'gradYear'
  if (/^(birth ?year|year of birth|yob|by|born|dob|birth ?date|date of birth|birthday)$/.test(t)) return 'birthYear'
  if (/^(gpa|grade point average|cum gpa|gpa cumulative)$/.test(t)) return 'gpa'
  return null
}

const POSITION_WORDS: Record<string, string> = {
  GK: 'GK', G: 'GK', GOALKEEPER: 'GK', GOALIE: 'GK', KEEPER: 'GK',
  DEF: 'DEF', D: 'DEF', DEFENDER: 'DEF', DEFENSE: 'DEF', DEFENCE: 'DEF', BACK: 'DEF',
  MID: 'MID', M: 'MID', MF: 'MID', MIDFIELD: 'MID', MIDFIELDER: 'MID',
  ATT: 'ATT', A: 'ATT', ATTACK: 'ATT', FWD: 'ATT', F: 'ATT', FW: 'ATT', FORWARD: 'ATT', ATTACKER: 'ATT', STRIKER: 'ATT',
}
/** Specific roles kept as their own tag. */
const POSITION_CODES = new Set(['CB', 'LB', 'RB', 'LWB', 'RWB', 'SW', 'CDM', 'DM', 'CM', 'CAM', 'AM', 'LM', 'RM', 'LW', 'RW', 'ST', 'CF', 'SS', 'WB', 'W'])

function positionTokens(cell: string): string[] | null {
  const toks = cell.split(/[\/;|,&+]+|\s+/).map((x) => x.trim().toUpperCase().replace(/\.$/, '')).filter(Boolean)
  if (!toks.length) return null
  const out: string[] = []
  for (const t of toks) {
    if (POSITION_WORDS[t]) out.push(POSITION_WORDS[t])
    else if (POSITION_CODES.has(t)) out.push(t)
    else return null
  }
  return [...new Set(out)]
}

const YEAR_NOW = new Date().getFullYear()

/** A year near now or later is a graduation year; one well in the past is a birth year. */
function yearKind(y: number): 'gradYear' | 'birthYear' {
  return y >= YEAR_NOW - 2 ? 'gradYear' : 'birthYear'
}

function birthYearOf(v: string): string {
  const t = v.trim()
  const m = t.match(/\b(19\d{2}|20\d{2})\b/) ?? t.match(/^\d{1,2}[\/.-]\d{1,2}[\/.-](\d{2})$/)
  if (!m) return t
  if (m[1].length === 2) return String(+m[1] > (YEAR_NOW % 100) ? 1900 + +m[1] : 2000 + +m[1])
  return m[1]
}

function cleanGrade(v: string): string {
  const t = v.trim()
  const m = t.match(/^(?:grade\s*)?(\d{1,2})(?:st|nd|rd|th)?(?:\s*grade)?$/i)
  if (m) return m[1]
  if (/^k(indergarten)?$/i.test(t)) return 'K'
  const named: Record<string, string> = { freshman: '9', sophomore: '10', junior: '11', senior: '12', fr: '9', so: '10', jr: '11', sr: '12' }
  return named[t.toLowerCase().replace(/\.$/, '')] ?? t
}

function cleanYear(v: string): string {
  const m = v.match(/(19|20)\d{2}/)
  if (m) return m[0]
  const s = v.match(/^'?(\d{2})$/)
  return s ? `20${s[1]}` : v.trim()
}

function splitCells(row: string): string[] {
  if (row.includes('\t')) return row.split('\t').map((c) => c.trim())
  // CSV with optional quotes.
  const out: string[] = []
  let cur = ''
  let q = false
  for (const ch of row) {
    if (ch === '"') q = !q
    else if (ch === ',' && !q) {
      out.push(cur.trim())
      cur = ''
    } else cur += ch
  }
  out.push(cur.trim())
  return out
}

function splitName(full: string): [string, string] {
  const t = full.trim()
  if (t.includes(',')) {
    const [last, first] = t.split(',', 2)
    return [first.trim(), last.trim()]
  }
  const parts = t.split(/\s+/)
  return [parts[0] ?? '', parts.slice(1).join(' ')]
}

/**
 * Parses pasted spreadsheet / CSV rows into players. With a header row, columns are read by
 * their headings (unknown columns are ignored). Without one, each cell is recognised by what it
 * looks like: jersey number, positions, grade, graduation or birth year, GPA, or name.
 */
export function parseRosterText(text: string): ParsedPlayer[] {
  const rows = text.split(/\r?\n/).filter((l) => l.trim())
  if (!rows.length) return []
  const first = splitCells(rows[0])
  const heads = first.map(headerCol)
  const known = heads.filter(Boolean).length
  const hasHeader = known >= 2 || (known >= 1 && first.every((c) => !/\d/.test(c)) && heads.some((h) => h === 'number' || h === 'name' || h === 'first'))
  const out: ParsedPlayer[] = []
  for (const row of hasHeader ? rows.slice(1) : rows) {
    const cells = splitCells(row)
    if (!cells.some(Boolean)) continue
    const p: ParsedPlayer = { firstName: '', lastName: '', number: '', positions: [] }
    if (hasHeader) {
      cells.forEach((c, i) => {
        const col = heads[i]
        if (!c || !col) return
        if (col === 'number') p.number = c.replace(/[^0-9]/g, '').slice(0, 3)
        else if (col === 'first') p.firstName = c
        else if (col === 'last') p.lastName = c
        else if (col === 'name') [p.firstName, p.lastName] = splitName(c)
        else if (col === 'positions') p.positions = positionTokens(c) ?? c.split(/[\/;|,]+/).map((x) => x.trim().toUpperCase()).filter(Boolean)
        else if (col === 'grade') p.grade = cleanGrade(c)
        else if (col === 'gradYear') p.gradYear = cleanYear(c)
        else if (col === 'birthYear') p.birthYear = birthYearOf(c)
        else if (col === 'gpa') p.gpa = c.replace(/[^0-9.]/g, '')
      })
    } else {
      const names: string[] = []
      for (const raw of cells) {
        const c = raw.trim()
        if (!c) continue
        let m: RegExpMatchArray | null
        if (!p.number && (m = c.match(/^#?(\d{1,3})$/))) p.number = m[1]
        else if ((m = c.match(/^class\s*of\s*'?(\d{2,4})$/i))) p.gradYear = cleanYear(m[1])
        else if ((m = c.match(/^(?:born|b\.|yob|by)\s*:?\s*(.+)$/i))) p.birthYear = birthYearOf(m[1])
        else if ((m = c.match(/^gpa\s*:?\s*(\d(?:\.\d+)?)$/i))) p.gpa = m[1]
        else if (/^(grade\s*\d{1,2}|\d{1,2}(st|nd|rd|th)(\s*grade)?|k|kindergarten|freshman|sophomore|junior|senior)$/i.test(c)) p.grade = cleanGrade(c)
        else if (/^(19|20)\d{2}$/.test(c)) {
          const y = +c
          p[yearKind(y)] = c
        } else if (/^\d{1,2}[\/.-]\d{1,2}[\/.-]\d{2,4}$|^(19|20)\d{2}-\d{2}-\d{2}$/.test(c)) p.birthYear = birthYearOf(c)
        else if (/^\d\.\d{1,3}$/.test(c) && +c <= 5) p.gpa = c
        else if (/^\d{1,2}$/.test(c) && +c >= 1 && +c <= 12 && p.number) p.grade = c
        else if (p.positions.length === 0 && names.length && positionTokens(c)) p.positions = positionTokens(c)!
        else if (!names.length || names.length < 2) names.push(c)
      }
      if (names.length === 1) [p.firstName, p.lastName] = splitName(names[0])
      else if (names.length >= 2) [p.firstName, p.lastName] = [names[0], names[1]]
      // "Jane Smith MID/FWD" in one cell
      if (!p.positions.length && p.lastName.includes(' ')) {
        const parts = p.lastName.split(/\s+/)
        const tail = positionTokens(parts[parts.length - 1])
        if (tail) {
          p.positions = tail
          p.lastName = parts.slice(0, -1).join(' ')
        }
      }
    }
    if (!p.firstName && !p.lastName && !p.number) continue
    out.push(p)
  }
  return out
}
