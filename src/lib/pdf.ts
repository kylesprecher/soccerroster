import { PDFDocument, PDFName, PDFString, rgb, type Color, type PDFFont, type PDFImage, type PDFPage, type RGB } from 'pdf-lib'
import fontkit from '@pdf-lib/fontkit'
import { DEFAULT_ADJUST, OPTIONAL_FIELDS, type LayoutSpec, type PhotoAsset, type Player, type Project, type Staff } from '../types'
import { backgroundColor, canvasToJpeg, renderPortrait } from './portrait'
import { contrastRatio, hexToRgb, mix, textOn } from './colors'
import { sortPlayers } from './layouts'

// US Letter landscape, in points.
const PW = 792
const PH = 612
const IN = 72
/** The panel that folds inward is slightly narrower so it tucks in without buckling. */
const FLAP = 3.625 * IN
const FULL = (PW - FLAP) / 2
const DPI = 300

/**
 * The drawing calls the card and header code uses. A real PDF page provides them, and so does
 * CanvasPage below, which lets the Layout tab preview a card with exactly the same code.
 */
type PageLike = Pick<PDFPage, 'drawRectangle' | 'drawCircle' | 'drawText' | 'drawImage' | 'drawLine'>

/** Turns a rendered portrait into something a page can draw. */
type EmbedImage = (c: HTMLCanvasElement) => Promise<PDFImage>

interface Fonts {
  heavy: PDFFont // big numbers, last names
  bold: PDFFont
  semi: PDFFont
  regular: PDFFont
  label: PDFFont // small caps-ish labels
}

const fontCache = new Map<string, ArrayBuffer>()
async function fontBytes(name: string): Promise<ArrayBuffer> {
  let b = fontCache.get(name)
  if (!b) {
    const res = await fetch(`${import.meta.env.BASE_URL}fonts/${name}.ttf`)
    if (!res.ok) throw new Error(`Missing font ${name}`)
    b = await res.arrayBuffer()
    fontCache.set(name, b)
  }
  return b
}

/** Which font file each embedded font came from (the canvas preview loads the same files). */
const fontFile = new WeakMap<PDFFont, string>()

async function loadFonts(doc: PDFDocument, style: LayoutSpec['fontStyle'], subset = true): Promise<Fonts> {
  doc.registerFontkit(fontkit)
  const embed = async (n: string) => {
    const f = await doc.embedFont(await fontBytes(n), { subset })
    fontFile.set(f, n)
    return f
  }
  if (style === 'condensed') {
    return {
      heavy: await embed('BarlowCondensed-ExtraBold'),
      bold: await embed('BarlowCondensed-Bold'),
      semi: await embed('BarlowCondensed-SemiBold'),
      regular: await embed('Barlow-Regular'),
      label: await embed('BarlowCondensed-SemiBold'),
    }
  }
  if (style === 'display') {
    const bebas = await embed('BebasNeue-Regular')
    return {
      heavy: bebas,
      bold: bebas,
      semi: await embed('Barlow-SemiBold'),
      regular: await embed('Barlow-Regular'),
      label: await embed('BarlowCondensed-SemiBold'),
    }
  }
  return {
    heavy: await embed('Barlow-Bold'),
    bold: await embed('Barlow-Bold'),
    semi: await embed('Barlow-SemiBold'),
    regular: await embed('Barlow-Regular'),
    label: await embed('Barlow-Medium'),
  }
}

function col(hex: string): RGB {
  const [r, g, b] = hexToRgb(hex)
  return rgb(r / 255, g / 255, b / 255)
}

interface Theme {
  page: string
  text: string
  muted: string
  card: string
  cardText: string
  band: string
  bandText: string
  rule: string
  primary: string
  accent: string
}

function theme(l: LayoutSpec): Theme {
  const page = l.pageTone === 'dark' ? mix(l.primary, '#000000', 0.55) : l.pageTone === 'tint' ? mix(l.primary, '#ffffff', 0.92) : '#ffffff'
  const text = textOn(page)
  const dark = text === '#ffffff'
  const card = l.cardStyle === 'filled' ? (dark ? mix(page, '#ffffff', 0.08) : mix(l.primary, '#ffffff', 0.9)) : page
  return {
    page,
    text,
    muted: dark ? mix(text, page, 0.35) : mix(text, page, 0.45),
    card,
    cardText: textOn(card),
    band: l.primary,
    bandText: textOn(l.primary),
    rule: dark ? mix(page, '#ffffff', 0.2) : mix(page, '#000000', 0.15),
    primary: l.primary,
    accent: l.accent,
  }
}

// ---- Text helpers ----------------------------------------------------------------

function fitSize(font: PDFFont, text: string, maxW: number, size: number, min = 4): number {
  const w = font.widthOfTextAtSize(text, size)
  if (w <= maxW) return size
  return Math.max(min, (size * maxW) / w)
}

/** Draws text whose `top` is the cap-height top; returns the baseline y. */
function text(
  page: PageLike,
  s: string,
  opts: { x: number; top: number; size: number; font: PDFFont; color: string; maxW?: number; align?: 'left' | 'center' | 'right'; opacity?: number; tracking?: number },
): number {
  if (!s) return opts.top
  let size = opts.size
  if (opts.maxW) size = fitSize(opts.font, s, opts.maxW, size)
  const w = opts.font.widthOfTextAtSize(s, size)
  const cap = capH(opts.font, size)
  let x = opts.x
  if (opts.align === 'center') x -= w / 2
  else if (opts.align === 'right') x -= w
  const baseline = opts.top - cap
  page.drawText(s, { x, y: baseline, size, font: opts.font, color: col(opts.color), opacity: opts.opacity })
  return baseline
}

/** Height from the top of capitals to the baseline, as text() uses it. */
function capH(font: PDFFont, size: number): number {
  return font.heightAtSize(size, { descender: false }) * 0.78
}

function wrap(font: PDFFont, s: string, size: number, maxW: number): string[] {
  const words = s.split(/\s+/).filter(Boolean)
  const lines: string[] = []
  let cur = ''
  for (const w of words) {
    const t = cur ? cur + ' ' + w : w
    if (font.widthOfTextAtSize(t, size) <= maxW || !cur) cur = t
    else {
      lines.push(cur)
      cur = w
    }
  }
  if (cur) lines.push(cur)
  return lines
}

function rect(page: PageLike, x: number, top: number, w: number, h: number, color: string, opacity?: number) {
  page.drawRectangle({ x, y: top - h, width: w, height: h, color: col(color), opacity })
}

// ---- Image helpers ------------------------------------------------------------------

async function embedLogo(doc: PDFDocument, blob: Blob | null): Promise<PDFImage | null> {
  if (!blob) return null
  try {
    const bmp = await createImageBitmap(blob)
    const k = Math.min(1, 1400 / Math.max(bmp.width, bmp.height))
    const c = document.createElement('canvas')
    c.width = Math.round(bmp.width * k)
    c.height = Math.round(bmp.height * k)
    c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height)
    bmp.close()
    const png = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/png'))
    return png ? doc.embedPng(new Uint8Array(await png.arrayBuffer())) : null
  } catch {
    return null
  }
}

function drawContained(page: PDFPage, img: PDFImage, cx: number, top: number, maxW: number, maxH: number) {
  const k = Math.min(maxW / img.width, maxH / img.height)
  const w = img.width * k
  const h = img.height * k
  page.drawImage(img, { x: cx - w / 2, y: top - h, width: w, height: h })
  return h
}

async function portraitImage(
  embed: EmbedImage,
  project: Project,
  photos: Map<string, PhotoAsset>,
  who: Player | Staff,
  wPt: number,
  hPt: number,
  outerColor: string,
  shape: LayoutSpec['photoShape'],
): Promise<PDFImage> {
  const scale = DPI / IN
  const photo = who.photoId ? photos.get(who.photoId) ?? null : null
  const canvas = await renderPortrait(photo?.status === 'done' ? photo : null, {
    width: Math.round(wPt * scale),
    height: Math.round(hPt * scale),
    settings: project.photoSettings,
    adjust: photo?.adjust ?? DEFAULT_ADJUST,
    shape,
    outerColor,
    cornerRadius: 6 * scale,
  })
  return embed(canvas)
}

const pdfEmbed =
  (doc: PDFDocument): EmbedImage =>
  async (c) =>
    doc.embedJpg(await canvasToJpeg(c, 0.9))

// ---- Player grid ----------------------------------------------------------------------

interface GridPlan {
  cols: number
  rows: number
  cardW: number
  photoW: number
  photoH: number
  textH: number
  gapX: number
  gapY: number
  perPanel: number
  /** Text block height in design units (scaled to textH). */
  units: number
}

/** The optional fields switched on for this roster. */
function shownOptional(project: Project) {
  return OPTIONAL_FIELDS.filter((f) => project.rosterFields?.[f.key])
}

/** "Grade 10 · Class of 2028 · Born 2010 · GPA 3.85" for the fields switched on (empty values skipped). */
function optionalLine(project: Project, p: Player): string {
  const parts: string[] = []
  for (const f of shownOptional(project)) {
    const v = (p[f.key] ?? '').trim()
    if (!v) continue
    if (f.key === 'grade') parts.push(/grade/i.test(v) ? v : `Grade ${v}`)
    else if (f.key === 'gradYear') parts.push(`Class of ${v}`)
    else if (f.key === 'birthYear') parts.push(`Born ${v}`)
    else parts.push(`GPA ${v}`)
  }
  const s = parts.join('  ·  ')
  return project.layout.upperCaseNames ? s.toUpperCase() : s
}

function textUnits(l: LayoutSpec, extraLine: boolean): number {
  return (l.nameStyle === 'single' ? 26 : 34) + (extraLine ? 9 : 0)
}

function textBlockHeight(units: number, cardW: number): number {
  return units * Math.max(0.75, Math.min(1, cardW / 110))
}

/** Picks the column count that maximises photo size while fitting every player. */
function planGrid(n: number, innerW: number, innerH: number, l: LayoutSpec, extraLine: boolean): GridPlan {
  const units = textUnits(l, extraLine)
  let best: GridPlan | null = null
  for (let cols = 1; cols <= 5; cols++) {
    const perPanel = Math.ceil(n / 3)
    const rows = Math.max(1, Math.ceil(perPanel / cols))
    const gapX = cols > 3 ? 6 : 9
    const gapY = rows > 4 ? 6 : 10
    const cardW = (innerW - gapX * (cols - 1)) / cols
    const textH = textBlockHeight(units, cardW)
    const rowH = (innerH - gapY * (rows - 1)) / rows
    let photoW = cardW
    let photoH = photoW / l.photoAspect
    if (photoH + textH > rowH) {
      photoH = rowH - textH
      photoW = photoH * l.photoAspect
    }
    if (photoH <= 10) continue
    const plan = { cols, rows, cardW, photoW, photoH, textH, gapX, gapY, perPanel, units }
    if (!best || photoW * photoH > best.photoW * best.photoH * 1.02) best = plan
  }
  return best!
}

function displayName(p: { firstName: string; lastName: string }, upper: boolean) {
  const f = p.firstName.trim()
  const l = p.lastName.trim()
  return upper ? { first: f.toUpperCase(), last: l.toUpperCase() } : { first: f, last: l }
}

/**
 * The big number sits on the photo background, so white only works on a darker backdrop.
 * On a light one (e.g. white) use the team colour instead so the number stays visible.
 */
function overlayNumberColor(project: Project, l: LayoutSpec): string {
  const bg = backgroundColor(project.photoSettings)
  if (!bg || contrastRatio('#ffffff', bg) >= 2.2) return '#ffffff'
  return contrastRatio(l.primary, bg) >= 2.2 ? l.primary : '#111111'
}

async function drawPlayerCard(
  embed: EmbedImage,
  page: PageLike,
  fonts: Fonts,
  project: Project,
  photos: Map<string, PhotoAsset>,
  p: Player,
  x: number,
  top: number,
  g: GridPlan,
  t: Theme,
) {
  const l = project.layout
  const cardW = g.cardW
  const cardH = g.photoH + g.textH
  const px = x + (cardW - g.photoW) / 2
  const { first, last } = displayName(p, l.upperCaseNames)
  const pos = p.positions.join(' / ')
  const meta = optionalLine(project, p)
  const num = p.number.trim()

  if (l.cardStyle === 'filled') rect(page, x, top, cardW, cardH, t.card)
  if (l.cardStyle === 'bordered') {
    page.drawRectangle({ x, y: top - cardH, width: cardW, height: cardH, borderColor: col(t.rule), borderWidth: 0.75, color: col(t.card) })
  }

  const img = await portraitImage(embed, project, photos, p, g.photoW, g.photoH, t.card, l.photoShape)
  page.drawImage(img, { x: px, y: top - g.photoH, width: g.photoW, height: g.photoH })

  const unit = Math.min(1.25, Math.max(0.6, g.photoW / 100))

  // Number treatments.
  if (num && l.numberStyle === 'overlay') {
    const size = 30 * unit
    text(page, num, { x: px + 4 * unit, top: top - 4 * unit, size, font: fonts.heavy, color: overlayNumberColor(project, l), opacity: 0.92 })
  } else if (num && l.numberStyle === 'badge') {
    const r = 9 * unit
    const cx = l.photoShape === 'circle' ? px + g.photoW * 0.85 : px + r + 3
    const cy = l.photoShape === 'circle' ? top - g.photoH * 0.85 : top - r - 3
    page.drawCircle({ x: cx, y: cy, size: r, color: col(l.accent), borderColor: col(t.card), borderWidth: 1 })
    const fs = fitSize(fonts.bold, num, r * 1.5, r * 1.15)
    const w = fonts.bold.widthOfTextAtSize(num, fs)
    page.drawText(num, { x: cx - w / 2, y: cy - fs * 0.36, size: fs, font: fonts.bold, color: col(textOn(l.accent)) })
  }

  // Name block.
  const tTop = top - g.photoH
  const pad = 4 * unit
  let fg = t.cardText
  let sub = l.cardStyle === 'filled' ? mix(t.cardText, t.card, 0.35) : t.muted
  if (l.cardStyle === 'band') {
    rect(page, l.photoShape === 'circle' ? x : px, tTop, l.photoShape === 'circle' ? cardW : g.photoW, g.textH, t.band)
    // Accent rule between photo and band.
    rect(page, l.photoShape === 'circle' ? x : px, tTop, l.photoShape === 'circle' ? cardW : g.photoW, 1.6 * unit, l.accent)
    fg = t.bandText
    sub = mix(t.bandText, t.band, 0.3)
  }
  const bandW = l.cardStyle === 'band' && l.photoShape !== 'circle' ? g.photoW : cardW
  const bx = l.cardStyle === 'band' && l.photoShape !== 'circle' ? px : x
  const align: 'left' | 'center' = l.cardStyle === 'band' || l.numberStyle === 'overlay' ? 'left' : 'center'
  const ax = align === 'center' ? bx + bandW / 2 : bx + pad
  const maxW = bandW - pad * 2
  let numPrefix = ''
  if (num && l.numberStyle === 'inline') numPrefix = num + '  '

  const s = g.textH / g.units
  if (l.nameStyle !== 'single') {
    // Stacked: the highlighted name big, the other small. Reading order is kept, so a big last
    // name sits under a small first name, and a big first name sits above a small last name.
    const bigFirst = l.nameStyle === 'stackedFirst'
    const [small, big] = bigFirst ? [last, first] : [first, last]
    const y1 = tTop - 4.5 * s
    const bigTop = bigFirst ? y1 : y1 - 10 * s
    text(page, small, { x: ax, top: bigFirst ? y1 - 12.5 * s : y1, size: 7.5 * s, font: fonts.semi, color: sub, maxW, align })
    if (numPrefix) {
      const nw = fonts.heavy.widthOfTextAtSize(numPrefix, 12 * s)
      const total = nw + fonts.heavy.widthOfTextAtSize(big, 12 * s)
      const start = align === 'center' ? ax - Math.min(total, maxW) / 2 : ax
      text(page, numPrefix, { x: start, top: bigTop, size: 12 * s, font: fonts.heavy, color: l.accent })
      text(page, big, { x: start + nw, top: bigTop, size: 12 * s, font: fonts.heavy, color: fg, maxW: maxW - nw })
    } else {
      text(page, big, { x: ax, top: bigTop, size: 12 * s, font: fonts.heavy, color: fg, maxW, align })
    }
    text(page, pos, { x: ax, top: y1 - 22.5 * s, size: 6.5 * s, font: fonts.label, color: l.cardStyle === 'band' ? sub : l.accent === t.page ? sub : mix(l.accent, t.cardText, 0.15), maxW, align })
    if (meta) text(page, meta, { x: ax, top: y1 - 31.5 * s, size: 6 * s, font: fonts.regular, color: sub, maxW, align })
  } else {
    const full = `${numPrefix}${first} ${last}`.trim()
    const y1 = tTop - 5 * s
    text(page, full, { x: ax, top: y1, size: 9.5 * s, font: fonts.bold, color: fg, maxW, align })
    text(page, pos, { x: ax, top: y1 - 11.5 * s, size: 6.8 * s, font: fonts.label, color: sub, maxW, align })
    if (meta) text(page, meta, { x: ax, top: y1 - 20.5 * s, size: 6 * s, font: fonts.regular, color: sub, maxW, align })
  }
}

// ---- Links -------------------------------------------------------------------------------

/** Links with a URL, at most 3, with a scheme added where missing. */
export function printableLinks(project: Project) {
  return (project.links ?? [])
    .filter((k) => k.url.trim())
    .slice(0, 3)
    .map((k) => ({ label: k.label.trim(), url: fullUrl(k.url) }))
}

export function fullUrl(u: string): string {
  const t = u.trim()
  if (/^(https?:|mailto:|tel:)/i.test(t)) return t
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t)) return `mailto:${t}`
  return `https://${t.replace(/^\/+/, '')}`
}

/** What's printed: no scheme, no "www.", no trailing slash — short enough to type in. */
export function displayUrl(u: string): string {
  return u.replace(/^(https?:\/\/|mailto:|tel:)/i, '').replace(/^www\./i, '').replace(/\/$/, '')
}

/** Makes an area of the page open a URL when the PDF is viewed on screen. */
function addLinkAnnotation(doc: PDFDocument, page: PDFPage, x: number, y: number, w: number, h: number, url: string) {
  const annot = doc.context.register(
    doc.context.obj({
      Type: 'Annot',
      Subtype: 'Link',
      Rect: [x, y, x + w, y + h],
      Border: [0, 0, 0],
      A: { Type: 'Action', S: 'URI', URI: PDFString.of(url) },
    }),
  )
  const annots = page.node.lookup(PDFName.of('Annots'))
  if (annots && 'push' in annots) (annots as unknown as { push(r: unknown): void }).push(annot)
  else page.node.set(PDFName.of('Annots'), doc.context.obj([annot]))
}

// ---- Page sections ---------------------------------------------------------------------

function panelBackground(page: PDFPage, t: Theme) {
  rect(page, 0, PH, PW, PH, t.page)
}

function foldMarks(page: PDFPage, xs: number[], t: Theme) {
  for (const x of xs) {
    page.drawLine({ start: { x, y: PH }, end: { x, y: PH - 10 }, thickness: 0.4, color: col(t.rule) })
    page.drawLine({ start: { x, y: 0 }, end: { x, y: 10 }, thickness: 0.4, color: col(t.rule) })
  }
}

function header(page: PageLike, fonts: Fonts, x: number, w: number, title: string, subtitle: string, t: Theme, l: LayoutSpec, margin: number): number {
  const top = PH - margin
  if (l.headerBand) {
    const h = 26
    rect(page, x, top, w, h, t.band)
    rect(page, x, top - h, w, 2, l.accent)
    text(page, title.toUpperCase(), { x: x + 9, top: top - 8, size: 12, font: fonts.heavy, color: t.bandText, maxW: w * 0.62 })
    if (subtitle) text(page, subtitle.toUpperCase(), { x: x + w - 9, top: top - 9.5, size: 8, font: fonts.label, color: mix(t.bandText, t.band, 0.25), maxW: w * 0.34, align: 'right' })
    return top - h - 12
  }
  text(page, title.toUpperCase(), { x, top: top - 2, size: 14, font: fonts.heavy, color: t.text, maxW: w * 0.65 })
  if (subtitle) text(page, subtitle.toUpperCase(), { x: x + w, top: top - 4, size: 8, font: fonts.label, color: t.muted, maxW: w * 0.33, align: 'right' })
  page.drawLine({ start: { x, y: top - 18 }, end: { x: x + w, y: top - 18 }, thickness: 1.2, color: col(l.accent) })
  return top - 28
}

function teamTitle(project: Project): string {
  const { clubName, teamName } = project.team
  return [clubName, teamName].filter(Boolean).join(' ') || 'Team Roster'
}

const INSIDE_MARGIN = 0.3 * IN
const INSIDE_BOTTOM = INSIDE_MARGIN + 4
/** Narrowest panel's usable width: the grid is planned for it so cards match on every panel. */
const insideInnerW = () => Math.min(FULL, FLAP) - INSIDE_MARGIN * 2

async function drawInside(doc: PDFDocument, fonts: Fonts, project: Project, photos: Map<string, PhotoAsset>, t: Theme) {
  const page = doc.addPage([PW, PH])
  const l = project.layout
  panelBackground(page, t)
  const margin = INSIDE_MARGIN
  const players = sortPlayers(project.players, l.sortOrder)
  const panels = [
    { x: 0, w: FULL },
    { x: FULL, w: FULL },
    { x: 2 * FULL, w: FLAP },
  ]
  const innerW = insideInnerW()
  // Each panel gets its own header strip so nothing ever crosses a fold.
  const team = project.team
  const third = (team.eventEnabled && team.eventName) || team.season || 'Roster'
  const titles = [teamTitle(project), 'Squad', third]
  let contentTop = 0
  panels.forEach((pn, i) => {
    contentTop = header(page, fonts, pn.x + margin, pn.w - margin * 2, titles[i], i === 0 ? `${players.length} players` : '', t, l, margin)
  })
  const innerH = contentTop - INSIDE_BOTTOM
  if (!players.length) {
    text(page, 'Add players to see the roster grid', { x: PW / 2, top: PH / 2, size: 14, font: fonts.semi, color: t.muted, align: 'center' })
  } else {
    const g = planGrid(players.length, innerW, innerH, l, shownOptional(project).length > 0)
    // Fill panels as evenly as possible, front to back.
    const counts = [0, 0, 0]
    players.forEach((_, i) => counts[Math.floor(i / g.perPanel)]++)
    let idx = 0
    for (let pi = 0; pi < 3; pi++) {
      const pn = panels[pi]
      const n = counts[pi]
      if (!n) continue
      // Same top for every panel so rows line up across the folds; centre the full grid vertically.
      const fullH = g.rows * (g.photoH + g.textH) + (g.rows - 1) * g.gapY
      const startTop = contentTop - Math.max(0, (innerH - fullH) / 2)
      const gridW = g.cols * g.cardW + (g.cols - 1) * g.gapX
      const left0 = pn.x + (pn.w - gridW) / 2
      for (let k = 0; k < n; k++) {
        const r = Math.floor(k / g.cols)
        const c = k % g.cols
        const inRow = Math.min(g.cols, n - r * g.cols)
        const rowOffset = ((g.cols - inRow) * (g.cardW + g.gapX)) / 2
        const x = left0 + rowOffset + c * (g.cardW + g.gapX)
        const top = startTop - r * (g.photoH + g.textH + g.gapY)
        await drawPlayerCard(pdfEmbed(doc), page, fonts, project, photos, players[idx++], x, top, g, t)
      }
    }
  }
  if (l.foldMarks) foldMarks(page, [FULL, 2 * FULL], t)
}

async function drawOutside(doc: PDFDocument, fonts: Fonts, project: Project, photos: Map<string, PhotoAsset>, t: Theme) {
  const page = doc.addPage([PW, PH])
  const l = project.layout
  const team = project.team
  panelBackground(page, t)
  const margin = 0.3 * IN
  const clubLogo = await embedLogo(doc, team.clubLogo)
  const teamLogo = await embedLogo(doc, team.teamLogo ?? null)
  const leagueLogo = await embedLogo(doc, team.leagueLogo)

  // ---------- Left: inward flap — roster at a glance ----------
  {
    const x = margin
    const w = FLAP - margin * 2
    let y = header(page, fonts, x, w, 'Roster at a glance', '', t, l, margin)
    const players = sortPlayers(project.players, l.sortOrder)
    const rowH = Math.min(17, (y - margin - 30) / Math.max(1, players.length + 1))
    const fs = Math.min(10, rowH * 0.6)
    const numW = 26
    const extras = shownOptional(project)
    const headSize = fs * 0.8
    const valSize = fs * 0.85
    const gap = 9
    // Data columns (optional fields, then positions) are sized to their widest entry and packed
    // against the right edge, so the names get all the remaining width. Each column's heading
    // and values start on the same vertical line.
    const cols = [
      ...extras.map((f) => ({ head: f.short, font: fonts.regular, value: (p: Player) => (p[f.key] ?? '').trim() })),
      { head: 'POS', font: fonts.label, value: (p: Player) => p.positions.join('/') },
    ].map((c) => {
      const widest = Math.max(fonts.label.widthOfTextAtSize(c.head, headSize), ...players.map((p) => c.font.widthOfTextAtSize(c.value(p), valSize)))
      return { ...c, w: Math.min(widest, w * 0.3) }
    })
    let edge = x + w - 4
    const colX: number[] = []
    for (let k = cols.length - 1; k >= 0; k--) {
      edge -= cols[k].w
      colX[k] = edge
      edge -= gap
    }
    const nameW = edge - (x + numW) + gap - 6
    // One size for every name, set by the longest, but never below 88% of normal: an unusually
    // long name shrinks a little more on its own rather than making every name small.
    const names = players.map((p) => {
      const { first, last } = displayName(p, l.upperCaseNames)
      return `${first} ${last}`.trim()
    })
    const nameSize = Math.max(fs * 0.88, Math.min(fs, ...names.map((n) => fitSize(fonts.semi, n, nameW, fs))))
    text(page, '#', { x: x + 4, top: y, size: headSize, font: fonts.label, color: t.muted })
    text(page, 'PLAYER', { x: x + numW, top: y, size: headSize, font: fonts.label, color: t.muted })
    cols.forEach((c, k) => text(page, c.head, { x: colX[k], top: y, size: headSize, font: fonts.label, color: t.muted }))
    y -= rowH * 0.9
    players.forEach((p, i) => {
      if (i % 2 === 0) rect(page, x, y + 3, w, rowH, l.pageTone === 'dark' ? mix(t.page, '#ffffff', 0.06) : mix(l.primary, '#ffffff', 0.93))
      const top = y + 3 - (rowH - fs * 0.75) / 2
      text(page, p.number, { x: x + 4, top, size: fs, font: fonts.bold, color: l.pageTone === 'dark' ? l.accent : l.primary })
      const baseline = top - capH(fonts.bold, fs)
      // Names share the number's baseline whatever their size.
      if (names[i]) page.drawText(names[i], { x: x + numW, y: baseline, size: fitSize(fonts.semi, names[i], nameW, nameSize), font: fonts.semi, color: col(t.text) })
      cols.forEach((c, k) => {
        const v = c.value(p)
        if (v) text(page, v, { x: colX[k], top, size: valSize, font: c.font, color: c.head === 'POS' ? t.muted : t.text, maxW: c.w })
      })
      y -= rowH
    })
    if (!players.length) text(page, 'No players yet', { x: x + 4, top: y, size: 10, font: fonts.regular, color: t.muted })
  }

  // ---------- Middle: back panel — staff ----------
  {
    const px = FLAP
    const x = px + margin
    const w = FULL - margin * 2
    let y = header(page, fonts, x, w, 'Coaching Staff', '', t, l, margin)
    const staff = project.staff.slice(0, 3)
    const links = printableLinks(project)
    const footerH = clubLogo || teamLogo || leagueLogo ? 70 : 20
    const linksH = links.length ? 30 + links.length * 27 : 0
    const avail = y - margin - footerH - linksH
    if (staff.length) {
      const blockH = Math.min(150, avail / staff.length)
      const photoH = Math.min(blockH - 14, 120)
      const photoW = photoH * (l.photoShape === 'circle' ? 1 : 0.8)
      for (const s of staff) {
        const img = await portraitImage(pdfEmbed(doc), project, photos, s, photoW, photoH, t.page, l.photoShape)
        page.drawImage(img, { x, y: y - photoH, width: photoW, height: photoH })
        const tx = x + photoW + 12
        const tw = w - photoW - 12
        const { first, last } = displayName(s, l.upperCaseNames)
        let ty = y - 6
        if (s.title) {
          text(page, s.title.toUpperCase(), { x: tx, top: ty, size: 8, font: fonts.label, color: l.pageTone === 'dark' ? l.accent : mix(l.accent, '#000000', 0.25), maxW: tw })
          ty -= 13
        }
        text(page, first, { x: tx, top: ty, size: 10, font: fonts.semi, color: t.text, maxW: tw })
        ty -= 13
        text(page, last, { x: tx, top: ty, size: 16, font: fonts.heavy, color: t.text, maxW: tw })
        ty -= 22
        if (s.phone) {
          text(page, s.phone, { x: tx, top: ty, size: 8.5, font: fonts.regular, color: t.muted, maxW: tw })
          ty -= 12
        }
        if (s.email) text(page, s.email, { x: tx, top: ty, size: 8.5, font: fonts.regular, color: t.muted, maxW: tw })
        y -= blockH
      }
    } else if (!links.length) {
      text(page, 'Add staff to show contacts here', { x: x + w / 2, top: y - 40, size: 10, font: fonts.regular, color: t.muted, align: 'center' })
    }
    // Links sit just above the footer logos, under the staff.
    if (links.length) {
      let ly = margin + footerH + linksH
      text(page, 'LINKS', { x, top: ly, size: 8, font: fonts.label, color: l.pageTone === 'dark' ? l.accent : mix(l.accent, '#000000', 0.25) })
      page.drawLine({ start: { x, y: ly - 12 }, end: { x: x + w, y: ly - 12 }, thickness: 0.8, color: col(l.accent) })
      ly -= 21
      for (const k of links) {
        const shown = displayUrl(k.url)
        if (k.label) {
          text(page, k.label, { x, top: ly, size: 10, font: fonts.semi, color: t.text, maxW: w })
          text(page, shown, { x, top: ly - 12.5, size: 8.5, font: fonts.regular, color: l.pageTone === 'dark' ? l.accent : mix(l.primary, t.text, 0.2), maxW: w })
        } else {
          text(page, shown, { x, top: ly, size: 10, font: fonts.semi, color: t.text, maxW: w })
        }
        addLinkAnnotation(doc, page, x, ly - 22, w, 24, k.url)
        ly -= 27
      }
    }
    // Footer logos.
    const logos = [clubLogo, teamLogo, leagueLogo].filter(Boolean) as PDFImage[]
    // Up to three logos in a row, evenly spaced across the panel.
    const step = logos.length === 3 ? 78 : 90
    logos.forEach((img, i) => {
      const cx = px + FULL / 2 + (i - (logos.length - 1) / 2) * step
      drawContained(page, img, cx, margin + 52, logos.length === 3 ? 64 : 70, logos.length === 3 ? 46 : 50)
    })
  }

  // ---------- Right: front cover ----------
  {
    const px = FLAP + FULL
    const w = FULL
    const cx = px + w / 2
    let bgCol = t.page
    if (l.coverStyle === 'solid') {
      bgCol = l.primary
      rect(page, px, PH, w, PH, bgCol)
      rect(page, px, 0 + 10, w, 10, l.accent)
    } else if (l.coverStyle === 'split') {
      rect(page, px, PH, w, PH * 0.58, l.primary)
      rect(page, px, PH - PH * 0.58, w, 5, l.accent)
    } else if (l.coverStyle === 'white') {
      // Always white, whatever the page tone.
      bgCol = '#ffffff'
      rect(page, px, PH, w, PH, bgCol)
    }
    const white = l.coverStyle === 'white'
    const fg = l.coverStyle === 'solid' ? textOn(l.primary) : white ? l.primary : t.text
    const topRegionFg = l.coverStyle === 'light' ? t.text : white ? l.primary : textOn(l.primary)

    let y = PH - 0.55 * IN
    // Only the team logo goes on the cover (the club logo stands in when there is no team logo).
    // Club and league logos appear together on the back panel.
    const mainLogo = teamLogo ?? clubLogo
    if (mainLogo) {
      const logoMax = l.coverStyle === 'split' ? 170 : 190
      const h = drawContained(page, mainLogo, cx, y, w - 1.1 * IN, logoMax)
      y -= h + 22
    } else {
      y -= 30
    }
    const titleColor = l.coverStyle === 'split' && y > PH * 0.42 ? topRegionFg : fg
    if (team.clubName) {
      text(page, team.clubName.toUpperCase(), { x: cx, top: y, size: 13, font: fonts.semi, color: titleColor, align: 'center', maxW: w - 50 })
      y -= 22
    }
    const teamName = team.teamName || (team.clubName ? '' : 'Team Name')
    if (teamName) {
      const size = fitSize(fonts.heavy, teamName.toUpperCase(), w - 46, 34)
      text(page, teamName.toUpperCase(), { x: cx, top: y, size, font: fonts.heavy, color: titleColor, align: 'center' })
      y -= size + 8
    }
    rect(page, cx - 24, y, 48, 2.5, l.accent)
    y -= 18
    text(page, 'OFFICIAL TEAM ROSTER', { x: cx, top: y, size: 9, font: fonts.label, color: l.coverStyle === 'solid' ? mix(fg, l.primary, 0.2) : white ? l.primary : t.muted, align: 'center' })
    y -= 26

    if (team.eventEnabled && (team.eventName || team.eventLocation || team.eventDate)) {
      const boxW = w - 0.8 * IN
      const lines: { s: string; font: PDFFont; size: number }[] = []
      if (team.eventName) wrap(fonts.bold, team.eventName.toUpperCase(), 13, boxW - 20).forEach((s) => lines.push({ s, font: fonts.bold, size: 13 }))
      if (team.eventDate) lines.push({ s: team.eventDate, font: fonts.semi, size: 9.5 })
      if (team.eventLocation) wrap(fonts.regular, team.eventLocation, 9, boxW - 20).forEach((s) => lines.push({ s, font: fonts.regular, size: 9 }))
      const boxH = lines.reduce((a, ln) => a + ln.size * 1.45, 0) + 18
      const boxTop = Math.min(y, 1.35 * IN + boxH)
      const boxBg = l.coverStyle === 'solid' ? mix(l.primary, '#ffffff', 0.12) : white ? l.primary : mix(l.primary, '#ffffff', 0.92)
      rect(page, cx - boxW / 2, boxTop, boxW, boxH, boxBg)
      let ly = boxTop - 10
      // White cover: event text stays white (unless the main colour is too pale to read it on).
      const ec = white && contrastRatio('#ffffff', boxBg) >= 1.8 ? '#ffffff' : textOn(boxBg)
      lines.forEach((ln, i) => {
        text(page, ln.s, { x: cx, top: ly, size: ln.size, font: ln.font, color: white || (i === 0 && team.eventName) ? ec : mix(ec, boxBg, 0.2), align: 'center', maxW: boxW - 16 })
        ly -= ln.size * 1.45
      })
    }

  }
  if (l.foldMarks) foldMarks(page, [FLAP, FLAP + FULL], t)
}

export async function generateTrifold(project: Project, photos: PhotoAsset[]): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  doc.setTitle(`${teamTitle(project)} — Roster`)
  doc.setCreator('Soccer Roster Trifold')
  const fonts = await loadFonts(doc, project.layout.fontStyle)
  const t = theme(project.layout)
  const map = new Map(photos.map((p) => [p.id, p]))
  await drawOutside(doc, fonts, project, map, t)
  await drawInside(doc, fonts, project, map, t)
  return doc.save()
}

// ---- Live card preview -------------------------------------------------------------------

function cssColor(c: Color | undefined): string {
  const r = c as RGB | undefined
  if (!r || r.type !== 'RGB') return '#000'
  return `rgb(${Math.round(r.red * 255)},${Math.round(r.green * 255)},${Math.round(r.blue * 255)})`
}

/** Implements the page drawing calls on a canvas (PDF coordinates: points, y up). */
class CanvasPage implements PageLike {
  private ctx: CanvasRenderingContext2D
  private heightPt: number
  private k: number
  constructor(ctx: CanvasRenderingContext2D, heightPt: number, k: number) {
    this.ctx = ctx
    this.heightPt = heightPt
    this.k = k
  }
  private y(v: number) {
    return (this.heightPt - v) * this.k
  }
  drawRectangle(o: Parameters<PDFPage['drawRectangle']>[0] = {}) {
    const { ctx, k } = this
    const x = (o.x ?? 0) * k
    const w = (o.width ?? 0) * k
    const h = (o.height ?? 0) * k
    const top = this.y((o.y ?? 0) + (o.height ?? 0))
    ctx.globalAlpha = o.opacity ?? 1
    if (o.color) {
      ctx.fillStyle = cssColor(o.color)
      ctx.fillRect(x, top, w, h)
    }
    if (o.borderColor && o.borderWidth) {
      ctx.strokeStyle = cssColor(o.borderColor)
      ctx.lineWidth = o.borderWidth * k
      ctx.strokeRect(x, top, w, h)
    }
    ctx.globalAlpha = 1
  }
  drawCircle(o: Parameters<PDFPage['drawCircle']>[0] = {}) {
    const { ctx, k } = this
    ctx.beginPath()
    ctx.arc((o.x ?? 0) * k, this.y(o.y ?? 0), (o.size ?? 0) * k, 0, Math.PI * 2)
    if (o.color) {
      ctx.fillStyle = cssColor(o.color)
      ctx.fill()
    }
    if (o.borderColor && o.borderWidth) {
      ctx.strokeStyle = cssColor(o.borderColor)
      ctx.lineWidth = o.borderWidth * k
      ctx.stroke()
    }
  }
  drawLine(o: Parameters<PDFPage['drawLine']>[0]) {
    const { ctx, k } = this
    ctx.beginPath()
    ctx.moveTo(o.start.x * k, this.y(o.start.y))
    ctx.lineTo(o.end.x * k, this.y(o.end.y))
    ctx.strokeStyle = cssColor(o.color)
    ctx.lineWidth = (o.thickness ?? 1) * k
    ctx.stroke()
  }
  drawText(s: string, o: Parameters<PDFPage['drawText']>[1] = {}) {
    const { ctx, k } = this
    const file = o.font ? fontFile.get(o.font) : undefined
    ctx.font = `${(o.size ?? 12) * k}px ${file ? `"rt-${file}"` : 'sans-serif'}`
    ctx.fillStyle = cssColor(o.color)
    ctx.globalAlpha = o.opacity ?? 1
    ctx.textBaseline = 'alphabetic'
    ctx.fillText(s, (o.x ?? 0) * k, this.y(o.y ?? 0))
    ctx.globalAlpha = 1
  }
  drawImage(img: PDFImage, o: Parameters<PDFPage['drawImage']>[1] = {}) {
    const { k } = this
    const c = (img as unknown as { canvas: HTMLCanvasElement }).canvas
    this.ctx.drawImage(c, (o.x ?? 0) * k, this.y((o.y ?? 0) + (o.height ?? 0)), (o.width ?? 0) * k, (o.height ?? 0) * k)
  }
}

/** Fonts for measuring and drawing the preview: embedded once per style, files loaded as web fonts. */
const previewFonts = new Map<string, Promise<Fonts>>()
function getPreviewFonts(style: LayoutSpec['fontStyle']): Promise<Fonts> {
  let p = previewFonts.get(style)
  if (!p) {
    p = (async () => {
      const fonts = await loadFonts(await PDFDocument.create(), style, false)
      const files = [...new Set(Object.values(fonts).map((f) => fontFile.get(f)!))]
      await Promise.all(
        files.map(async (n) => {
          const face = new FontFace(`rt-${n}`, (await fontBytes(n)).slice(0))
          await face.load()
          document.fonts.add(face)
        }),
      )
      return fonts
    })()
    p.catch(() => previewFonts.delete(style))
    previewFonts.set(style, p)
  }
  return p
}

/**
 * Draws one player card exactly as it will print: same grid size as the real roster, same
 * fonts, colours and photo treatment. `cssWidth` is the displayed width of the card area.
 */
export async function renderCardPreview(
  project: Project,
  photos: PhotoAsset[],
  player: Player,
  rosterSize: number,
  cssWidth: number,
): Promise<{ canvas: HTMLCanvasElement; cardWpt: number; cardHpt: number }> {
  const l = project.layout
  const fonts = await getPreviewFonts(l.fontStyle)
  const t = theme(l)
  // Measure the header with a page that draws nothing, to get the same grid as the PDF.
  const noop: PageLike = { drawRectangle() {}, drawCircle() {}, drawText() {}, drawImage() {}, drawLine() {} }
  const contentTop = header(noop, fonts, 0, insideInnerW(), 'Team', '', t, l, INSIDE_MARGIN)
  const g = planGrid(Math.max(1, rosterSize), insideInnerW(), contentTop - INSIDE_BOTTOM, l, shownOptional(project).length > 0)
  const pad = 10
  const wPt = g.cardW + pad * 2
  const hPt = g.photoH + g.textH + pad * 2
  const dpr = Math.min(3, window.devicePixelRatio || 1)
  const k = (cssWidth / wPt) * dpr
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(wPt * k)
  canvas.height = Math.round(hPt * k)
  const ctx = canvas.getContext('2d')!
  const page = new CanvasPage(ctx, hPt, k)
  rect(page, 0, hPt, wPt, hPt, t.page)
  const embed: EmbedImage = async (c) => ({ canvas: c, width: c.width, height: c.height }) as unknown as PDFImage
  await drawPlayerCard(embed, page, fonts, project, new Map(photos.map((p) => [p.id, p])), player, pad, hPt - pad, g, t)
  return { canvas, cardWpt: g.cardW, cardHpt: g.photoH + g.textH }
}
