import type { LayoutSpec, Player, Project } from '../types'

export const POSITION_PRESETS = ['GK', 'DEF', 'MID', 'ATT']

const POSITION_RANK: Record<string, number> = {
  GK: 0, G: 0, GOALKEEPER: 0, KEEPER: 0,
  DEF: 1, D: 1, DEFENDER: 1, CB: 1, LB: 1, RB: 1, FB: 1, WB: 1, LWB: 1, RWB: 1, SW: 1,
  MID: 2, M: 2, MIDFIELDER: 2, CM: 2, DM: 2, CDM: 2, AM: 2, CAM: 2, LM: 2, RM: 2,
  ATT: 3, ATTACKER: 3, FWD: 3, F: 3, FORWARD: 3, ST: 3, CF: 3, W: 3, LW: 3, RW: 3, STRIKER: 3, WINGER: 3,
}

export function positionRank(p: Player): number {
  const ranks = p.positions.map((x) => POSITION_RANK[x.trim().toUpperCase()] ?? 4)
  return ranks.length ? Math.min(...ranks) : 5
}

function num(p: Player): number {
  const n = parseInt(p.number, 10)
  return Number.isFinite(n) ? n : 999
}

export function sortPlayers(players: Player[], order: LayoutSpec['sortOrder']): Player[] {
  const list = [...players]
  const byName = (a: Player, b: Player) =>
    a.lastName.localeCompare(b.lastName) || a.firstName.localeCompare(b.firstName)
  switch (order) {
    case 'number':
      return list.sort((a, b) => num(a) - num(b) || byName(a, b))
    case 'lastName':
      return list.sort(byName)
    case 'position':
      return list.sort((a, b) => positionRank(a) - positionRank(b) || num(a) - num(b))
    default:
      return list
  }
}

export const LAYOUT_PRESETS: Record<string, { label: string; description: string; spec: Partial<LayoutSpec> }> = {
  proClub: {
    label: 'Pro Club',
    description: 'Big translucent numbers over the photo, colour name band — the look of top-flight club rosters.',
    spec: {
      fontStyle: 'condensed', pageTone: 'light', photoShape: 'square', photoAspect: 0.8,
      numberStyle: 'overlay', cardStyle: 'band', nameStyle: 'stacked', upperCaseNames: true,
      headerBand: true, coverStyle: 'solid',
    },
  },
  classic: {
    label: 'Classic',
    description: 'Clean bordered cards with a number badge, title-case names.',
    spec: {
      fontStyle: 'sans', pageTone: 'light', photoShape: 'rounded', photoAspect: 0.8,
      numberStyle: 'badge', cardStyle: 'bordered', nameStyle: 'single', upperCaseNames: false,
      headerBand: true, coverStyle: 'split',
    },
  },
  minimal: {
    label: 'Minimal',
    description: 'Lots of white space, number set inline with the name.',
    spec: {
      fontStyle: 'sans', pageTone: 'light', photoShape: 'square', photoAspect: 1,
      numberStyle: 'inline', cardStyle: 'plain', nameStyle: 'single', upperCaseNames: false,
      headerBand: false, coverStyle: 'light',
    },
  },
  matchday: {
    label: 'Matchday Dark',
    description: 'Dark pages, display type and circular portraits — a broadcast-graphics feel.',
    spec: {
      fontStyle: 'display', pageTone: 'dark', photoShape: 'circle', photoAspect: 1,
      numberStyle: 'badge', cardStyle: 'plain', nameStyle: 'stacked', upperCaseNames: true,
      headerBand: true, coverStyle: 'solid',
    },
  },
}

export const DEFAULT_LAYOUT: LayoutSpec = {
  primary: '#0b2545',
  secondary: '#13315c',
  accent: '#e4b61a',
  sortOrder: 'number',
  foldMarks: true,
  ...(LAYOUT_PRESETS.proClub.spec as Omit<LayoutSpec, 'primary' | 'secondary' | 'accent' | 'sortOrder' | 'foldMarks'>),
}

export function newProject(): Project {
  return {
    team: {
      clubName: '',
      teamName: '',
      season: '',
      clubLogo: null,
      clubLogoUrl: '',
      teamLogo: null,
      teamLogoUrl: '',
      leagueLogo: null,
      leagueLogoUrl: '',
      eventEnabled: false,
      eventName: '',
      eventLocation: '',
      eventDate: '',
    },
    players: [],
    staff: [],
    rosterFields: { grade: false, gradYear: false, birthYear: false, gpa: false },
    customColors: [],
    links: [],
    colorPhoto: null,
    photoSettings: {
      framing: 'shoulders',
      background: 'white',
      logoColor: '#0b2545',
      customColor: '#1d3557',
      gradient: false,
    },
    layout: { ...DEFAULT_LAYOUT },
    inspirationUrls: [''],
    inspirationNotes: '',
  }
}
