export interface Box {
  x: number
  y: number
  w: number
  h: number
}

/** Result of analysing a photo: where the face is and a person matte. All boxes are in original-image pixels. */
export interface PhotoAnalysis {
  face: Box | null
  /** Midpoint between the eyes, if the detector found it. */
  eyes: { x: number; y: number } | null
  /**
   * Tilt of the eye line in radians (0 = level, positive = the eye on the right of the
   * image sits lower). Crops rotate by this so every player's eyes are level.
   * Undefined for photos analysed before rotation support (they get re-analysed).
   */
  roll?: number
  person: Box | null
  /** How the face was located — useful to surface low-confidence crops. */
  faceSource: 'detector' | 'segmentation' | 'estimate' | 'none'
  /**
   * PNG drawn stretched over the full image. 'cutout': the subject itself (decontaminated colours +
   * alpha), drawn instead of the photo. 'alpha' (or unset, older photos): only its alpha is used, as a mask.
   */
  matte: Blob | null
  matteKind?: 'cutout' | 'alpha'
  /** Which background remover produced the matte; photos from older versions are re-analysed. */
  matteModel?: string
}

export interface PhotoAsset {
  id: string
  name: string
  blob: Blob
  url: string
  width: number
  height: number
  status: 'pending' | 'processing' | 'done' | 'error'
  error?: string
  analysis?: PhotoAnalysis
  /** Manual tweak on top of the automatic uniform crop. */
  adjust: CropAdjust
}

/** Manual per-photo tweak applied on top of the automatic uniform crop. */
export interface CropAdjust {
  zoom: number // 1 = automatic size
  dx: number // fraction of frame width
  dy: number // fraction of frame height
  rotate?: number // extra rotation in degrees, on top of the automatic eye-levelling
}

export const DEFAULT_ADJUST: CropAdjust = { zoom: 1, dx: 0, dy: 0, rotate: 0 }

export interface Player {
  id: string
  firstName: string
  lastName: string
  number: string
  positions: string[]
  photoId: string | null
  /** Optional fields, printed only when switched on in `Project.rosterFields`. */
  grade?: string
  gradYear?: string
  gpa?: string
  birthYear?: string
}

export interface Staff {
  id: string
  firstName: string
  lastName: string
  title: string
  phone: string
  email: string
  photoId: string | null
}

export interface TeamInfo {
  clubName: string
  teamName: string
  season: string
  clubLogo: Blob | null
  clubLogoUrl: string
  /** The team's own crest; printed as the main cover logo when present. */
  teamLogo: Blob | null
  teamLogoUrl: string
  leagueLogo: Blob | null
  leagueLogoUrl: string
  eventEnabled: boolean
  eventName: string
  eventLocation: string
  eventDate: string
}

export type BackgroundMode = 'original' | 'white' | 'logo' | 'custom'
export type Framing = 'headshot' | 'shoulders' | 'chest'

export interface PhotoSettings {
  framing: Framing
  background: BackgroundMode
  logoColor: string
  customColor: string
  gradient: boolean
}

export type FontStyle = 'condensed' | 'sans' | 'display'
export type PhotoShape = 'square' | 'rounded' | 'circle'
export type NumberStyle = 'overlay' | 'badge' | 'inline'
export type CardStyle = 'band' | 'plain' | 'bordered' | 'filled'
export type PageTone = 'light' | 'tint' | 'dark'
export type SortOrder = 'number' | 'lastName' | 'position' | 'entry'

export interface LayoutSpec {
  fontStyle: FontStyle
  primary: string
  secondary: string
  accent: string
  pageTone: PageTone
  photoShape: PhotoShape
  photoAspect: number // width / height
  numberStyle: NumberStyle
  cardStyle: CardStyle
  /** stacked: small first name over a big last name; stackedFirst: the reverse. */
  nameStyle: 'stacked' | 'stackedFirst' | 'single'
  upperCaseNames: boolean
  headerBand: boolean
  sortOrder: SortOrder
  /** white: white cover, text in the main colour, event box filled with the main colour. */
  coverStyle: 'solid' | 'split' | 'light' | 'white'
  foldMarks: boolean
}

export interface InspirationResult {
  url: string
  ok: boolean
  error?: string
  summary?: string
}

/** Optional roster fields; photo, number, names and positions are always shown. */
export type OptionalField = 'grade' | 'gradYear' | 'birthYear' | 'gpa'

export const OPTIONAL_FIELDS: { key: OptionalField; label: string; short: string }[] = [
  { key: 'grade', label: 'Grade', short: 'GR' },
  { key: 'gradYear', label: 'Graduation year', short: 'CLASS' },
  { key: 'birthYear', label: 'Birth year', short: 'BORN' },
  { key: 'gpa', label: 'GPA', short: 'GPA' },
]

export interface TeamLink {
  id: string
  /** Short description, e.g. "Team website" or "Game schedule". */
  label: string
  url: string
}

export const MAX_LINKS = 3

export interface Project {
  team: TeamInfo
  /** Which optional fields are shown in the roster and printed. */
  rosterFields: Record<OptionalField, boolean>
  /** Colours the user picked from a reference photo; offered as accent colour options. */
  customColors: string[]
  /** The reference photo colours are picked from (kept so more can be picked later). */
  colorPhoto: Blob | null
  players: Player[]
  staff: Staff[]
  /** Up to 3 links printed under the staff on the back panel. */
  links: TeamLink[]
  photoSettings: PhotoSettings
  layout: LayoutSpec
  inspirationUrls: string[]
  inspirationNotes: string
}
