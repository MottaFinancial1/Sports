// Free, keyless sports data sources used by the Ask Ball Knowledge tools:
//   - ESPN site/common APIs   -> player resolution + per-league season stats
//   - MLB Stats API           -> official MLB player season lines
//   - Baseball Savant (CSV)   -> Statcast percentiles, expected stats, leaderboards
//   - nflverse (GitHub CSV)   -> NFL player stats and team EPA (nflfastR lineage)
//   - NHL web API             -> standings and skater leaders
// FanGraphs sits behind a Cloudflare challenge for server requests, so it is
// reached through the web search tool (fangraphs.com) rather than called directly.

const USER_AGENT = 'Mozilla/5.0 (compatible; BallKnowledge/1.0)'
const REQUEST_TIMEOUT_MS = 15_000

type CacheEntry = { expires: number; value: string }
const textCache = new Map<string, CacheEntry>()

async function fetchText(url: string, ttlSeconds = 1800): Promise<string> {
  const cached = textCache.get(url)
  if (cached && cached.expires > Date.now()) return cached.value

  const res = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT, Accept: '*/*' },
    cache: 'no-store',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
  if (!res.ok) throw new Error(`${url} responded ${res.status}`)
  const value = await res.text()
  textCache.set(url, { value, expires: Date.now() + ttlSeconds * 1000 })
  return value
}

async function fetchJson<T>(url: string, ttlSeconds = 600): Promise<T> {
  return JSON.parse(await fetchText(url, ttlSeconds)) as T
}

type CsvRow = Record<string, string>

function parseCsv(text: string): CsvRow[] {
  const rows: string[][] = []
  let field = ''
  let row: string[] = []
  let inQuotes = false
  const src = text.replace(/^\uFEFF/, '')

  for (let i = 0; i < src.length; i++) {
    const ch = src[i]
    if (inQuotes) {
      if (ch === '"' && src[i + 1] === '"') {
        field += '"'
        i++
      } else if (ch === '"') {
        inQuotes = false
      } else {
        field += ch
      }
    } else if (ch === '"') {
      inQuotes = true
    } else if (ch === ',') {
      row.push(field)
      field = ''
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++
      row.push(field)
      field = ''
      if (row.length > 1 || row[0] !== '') rows.push(row)
      row = []
    } else {
      field += ch
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field)
    rows.push(row)
  }

  const [header, ...body] = rows
  if (!header) return []
  return body.map((r) => Object.fromEntries(header.map((h, i) => [h.trim(), (r[i] ?? '').trim()])))
}

async function fetchCsv(url: string, ttlSeconds = 3600): Promise<CsvRow[]> {
  return parseCsv(await fetchText(url, ttlSeconds))
}

function fmt(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === '') return '-'
  const n = typeof value === 'number' ? value : Number(value)
  if (Number.isNaN(n)) return String(value)
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 1000) / 1000)
}

function line(row: CsvRow, columns: string[]): string {
  return columns
    .filter((c) => row[c] !== undefined && row[c] !== '')
    .map((c) => `${c}=${fmt(row[c])}`)
    .join(', ')
}

function normalize(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z\s]/g, '')
    .trim()
}

function currentYear(now = new Date()): number {
  return now.getFullYear()
}

// The NFL season spans two calendar years: Jan/Feb still belong to the prior season.
function currentNflSeason(now = new Date()): number {
  return now.getMonth() >= 2 ? now.getFullYear() : now.getFullYear() - 1
}

// ---------------------------------------------------------------------------
// MLB: official stats + Baseball Savant
// ---------------------------------------------------------------------------

const SAVANT = 'https://baseballsavant.mlb.com/leaderboard'

type MlbSearchResponse = {
  people?: { id: number; fullName: string; primaryPosition?: { abbreviation?: string; type?: string }; currentTeam?: { name?: string } }[]
}

type MlbStatsResponse = {
  stats?: { splits?: { stat?: Record<string, string | number> }[] }[]
}

const MLB_HITTING_FIELDS = ['gamesPlayed', 'avg', 'obp', 'slg', 'ops', 'homeRuns', 'rbi', 'runs', 'hits', 'doubles', 'baseOnBalls', 'strikeOuts', 'stolenBases']
const MLB_PITCHING_FIELDS = ['gamesPlayed', 'gamesStarted', 'wins', 'losses', 'saves', 'era', 'whip', 'inningsPitched', 'strikeOuts', 'baseOnBalls', 'homeRuns', 'strikeoutsPer9Inn']

function pickFields(stat: Record<string, string | number>, fields: string[]): string {
  return fields
    .filter((f) => stat[f] !== undefined && stat[f] !== '')
    .map((f) => `${f}=${stat[f]}`)
    .join(', ')
}

async function savantPlayerRow(file: string, query: string, id: string, role: 'batter' | 'pitcher', year: number): Promise<CsvRow | undefined> {
  const rows = await fetchCsv(`${SAVANT}/${file}?type=${role}&year=${year}&${query}csv=true`, 3600)
  return rows.find((r) => r.player_id === id)
}

export async function getMlbPlayerProfile(name: string, now = new Date()): Promise<string | null> {
  const search = await fetchJson<MlbSearchResponse>(
    `https://statsapi.mlb.com/api/v1/people/search?names=${encodeURIComponent(name)}`,
  )
  const person = search.people?.[0]
  if (!person) return null

  const isPitcher = person.primaryPosition?.type === 'Pitcher'
  const role = isPitcher ? 'pitcher' : 'batter'
  const group = isPitcher ? 'pitching' : 'hitting'
  const year = currentYear(now)
  const parts: string[] = [
    `${person.fullName} (${person.primaryPosition?.abbreviation ?? '?'}, ${person.currentTeam?.name ?? 'team unknown'}) — MLB Stats API / Baseball Savant`,
  ]

  // Use the latest season that actually has data (covers the offseason).
  let seasonUsed = year
  let statLine = ''
  for (const season of [year, year - 1]) {
    const stats = await fetchJson<MlbStatsResponse>(
      `https://statsapi.mlb.com/api/v1/people/${person.id}/stats?stats=season&group=${group}&season=${season}`,
    )
    const stat = stats.stats?.[0]?.splits?.[0]?.stat
    if (stat) {
      statLine = pickFields(stat, isPitcher ? MLB_PITCHING_FIELDS : MLB_HITTING_FIELDS)
      seasonUsed = season
      break
    }
  }
  if (statLine) parts.push(`${seasonUsed} season (${group}): ${statLine}`)

  const id = String(person.id)
  const [expected, percentiles] = await Promise.all([
    savantPlayerRow('expected_statistics', 'min=1&', id, role, seasonUsed).catch(() => undefined),
    savantPlayerRow('percentile-rankings', '', id, role, seasonUsed).catch(() => undefined),
  ])

  if (expected) {
    parts.push(
      `Savant expected stats (${seasonUsed}): ${line(
        expected,
        isPitcher
          ? ['ba', 'est_ba', 'slg', 'est_slg', 'woba', 'est_woba', 'era', 'xera']
          : ['ba', 'est_ba', 'slg', 'est_slg', 'woba', 'est_woba'],
      )}`,
    )
  }
  if (percentiles) {
    const skip = new Set(['player_name', 'player_id', 'year'])
    const pcts = Object.entries(percentiles)
      .filter(([k, v]) => !skip.has(k) && v !== '')
      .map(([k, v]) => `${k}=${v}`)
    if (pcts.length) parts.push(`Savant percentile ranks, 0-100 where 100 is best (${seasonUsed}): ${pcts.join(', ')}`)
  }

  return parts.join('\n')
}

const STATCAST_BOARDS = {
  expected: {
    batter: { file: 'expected_statistics', extra: 'min=q&', columns: ['pa', 'ba', 'est_ba', 'slg', 'est_slg', 'woba', 'est_woba', 'est_woba_minus_woba_diff'], defaultSort: 'est_woba' },
    pitcher: { file: 'expected_statistics', extra: 'min=q&', columns: ['pa', 'era', 'xera', 'era_minus_xera_diff', 'woba', 'est_woba'], defaultSort: 'xera' },
  },
  batted_ball: {
    batter: { file: 'statcast', extra: 'abs=50&min=q&', columns: ['attempts', 'avg_hit_speed', 'max_hit_speed', 'ev95percent', 'brl_percent', 'avg_hr_distance'], defaultSort: 'avg_hit_speed' },
    pitcher: { file: 'statcast', extra: 'abs=50&min=q&', columns: ['attempts', 'avg_hit_speed', 'max_hit_speed', 'ev95percent', 'brl_percent'], defaultSort: 'avg_hit_speed' },
  },
  sprint_speed: {
    batter: { file: 'sprint_speed', extra: 'min=10&', columns: ['team', 'position', 'competitive_runs', 'bolts', 'hp_to_1b', 'sprint_speed'], defaultSort: 'sprint_speed' },
    pitcher: { file: 'sprint_speed', extra: 'min=10&', columns: ['team', 'position', 'competitive_runs', 'bolts', 'hp_to_1b', 'sprint_speed'], defaultSort: 'sprint_speed' },
  },
} as const

export type StatcastBoard = keyof typeof STATCAST_BOARDS

export async function getStatcastLeaderboard(args: {
  board: StatcastBoard
  role: 'batter' | 'pitcher'
  sortBy?: string
  ascending?: boolean
  limit?: number
  now?: Date
}): Promise<string> {
  const { board, role, ascending = false, now = new Date() } = args
  const limit = Math.min(Math.max(args.limit ?? 10, 1), 20)
  const config = STATCAST_BOARDS[board][role]
  const year = currentYear(now)

  let rows: CsvRow[] = []
  let yearUsed = year
  for (const y of [year, year - 1]) {
    rows = await fetchCsv(`${SAVANT}/${config.file}?type=${role}&year=${y}&${config.extra}csv=true`, 3600)
    if (rows.length > 0) {
      yearUsed = y
      break
    }
  }
  if (rows.length === 0) return `Baseball Savant has no ${board} leaderboard data to show right now.`

  const sortKey = args.sortBy && args.sortBy in rows[0] ? args.sortBy : config.defaultSort
  // For pitchers, xERA and similar rate stats are better when lower unless the caller overrides.
  const lowerIsBetter = role === 'pitcher' && ['xera', 'era', 'est_woba', 'woba'].includes(sortKey)
  const direction = (ascending ? 1 : -1) * (lowerIsBetter && args.ascending === undefined ? -1 : 1)

  const nameColumn = 'last_name, first_name'
  const sorted = rows
    .filter((r) => r[sortKey] !== undefined && r[sortKey] !== '' && !Number.isNaN(Number(r[sortKey])))
    .sort((a, b) => (Number(a[sortKey]) - Number(b[sortKey])) * direction)
    .slice(0, limit)

  const body = sorted.map((r, i) => `${i + 1}. ${r[nameColumn] ?? r.player_name ?? r.player_id}: ${line(r, [...config.columns])}`).join('\n')
  const order = direction === 1 ? 'lowest' : 'highest'
  return `Baseball Savant ${board.replace('_', ' ')} leaderboard, ${role}s, ${yearUsed} (qualified), ${order} ${sortKey} first:\n${body}`
}

// ---------------------------------------------------------------------------
// NFL: nflverse player stats and team EPA
// ---------------------------------------------------------------------------

const NFLVERSE = 'https://github.com/nflverse/nflverse-data/releases/download'

const NFL_STAT_COLUMNS: Record<string, string[]> = {
  QB: ['games', 'completions', 'attempts', 'passing_yards', 'passing_tds', 'passing_interceptions', 'sacks_suffered', 'passing_epa', 'passing_cpoe', 'carries', 'rushing_yards', 'rushing_tds', 'fantasy_points_ppr'],
  RB: ['games', 'carries', 'rushing_yards', 'rushing_tds', 'rushing_epa', 'targets', 'receptions', 'receiving_yards', 'receiving_tds', 'fantasy_points_ppr'],
  REC: ['games', 'targets', 'receptions', 'receiving_yards', 'receiving_tds', 'receiving_epa', 'target_share', 'air_yards_share', 'wopr', 'fantasy_points_ppr'],
  DEF: ['games', 'def_tackles_solo', 'def_tackles_with_assist', 'def_tackles_for_loss', 'def_sacks', 'def_qb_hits', 'def_interceptions', 'def_pass_defended', 'def_fumbles_forced'],
  K: ['games', 'fg_made', 'fg_att', 'fg_pct', 'fg_long', 'pat_made', 'pat_att'],
}

function nflColumnsFor(position: string): string[] {
  if (position === 'QB') return NFL_STAT_COLUMNS.QB
  if (position === 'RB' || position === 'FB') return NFL_STAT_COLUMNS.RB
  if (['WR', 'TE'].includes(position)) return NFL_STAT_COLUMNS.REC
  if (['K', 'P'].includes(position)) return NFL_STAT_COLUMNS.K
  return NFL_STAT_COLUMNS.DEF
}

export async function getNflPlayerStats(name: string, now = new Date()): Promise<string | null> {
  const wanted = normalize(name)
  if (!wanted) return null

  for (const season of [currentNflSeason(now), currentNflSeason(now) - 1]) {
    let rows: CsvRow[]
    try {
      rows = await fetchCsv(`${NFLVERSE}/stats_player/stats_player_reg_${season}.csv`, 3600)
    } catch {
      continue
    }
    const match =
      rows.find((r) => normalize(r.player_display_name ?? '') === wanted) ??
      rows.find((r) => normalize(r.player_display_name ?? '').includes(wanted))
    if (match) {
      return `${match.player_display_name} (${match.position}, ${match.recent_team}) — nflverse ${season} regular season: ${line(match, nflColumnsFor(match.position))}`
    }
  }
  return null
}

export async function getNflTeamEpa(args: { team?: string; now?: Date }): Promise<string> {
  const season = currentNflSeason(args.now)
  let rows: CsvRow[] = []
  let seasonUsed = season
  for (const s of [season, season - 1]) {
    try {
      rows = (await fetchCsv(`${NFLVERSE}/stats_team/stats_team_week_${s}.csv`, 3600)).filter((r) => r.season_type === 'REG')
    } catch {
      rows = []
    }
    if (rows.length > 0) {
      seasonUsed = s
      break
    }
  }
  if (rows.length === 0) return 'nflverse team EPA data is not available to show right now.'

  type Tally = { games: number; passOff: number; rushOff: number; epaAllowed: number }
  const teams = new Map<string, Tally>()
  const tally = (team: string): Tally => {
    let t = teams.get(team)
    if (!t) {
      t = { games: 0, passOff: 0, rushOff: 0, epaAllowed: 0 }
      teams.set(team, t)
    }
    return t
  }

  for (const r of rows) {
    const passEpa = Number(r.passing_epa) || 0
    const rushEpa = Number(r.rushing_epa) || 0
    const own = tally(r.team)
    own.games += 1
    own.passOff += passEpa
    own.rushOff += rushEpa
    // Whatever this offense produced is EPA the opponent's defense allowed.
    if (r.opponent_team) tally(r.opponent_team).epaAllowed += passEpa + rushEpa
  }

  const table = [...teams.entries()]
    .map(([team, t]) => ({
      team,
      games: t.games,
      offEpaPerGame: (t.passOff + t.rushOff) / t.games,
      passEpaPerGame: t.passOff / t.games,
      rushEpaPerGame: t.rushOff / t.games,
      defEpaAllowedPerGame: t.epaAllowed / t.games,
    }))
    .sort((a, b) => b.offEpaPerGame - a.offEpaPerGame)
    .map((t, i) => ({ ...t, offRank: i + 1 }))

  const defRank = new Map([...table].sort((a, b) => a.defEpaAllowedPerGame - b.defEpaAllowedPerGame).map((t, i) => [t.team, i + 1]))
  const row = (t: (typeof table)[number]) =>
    `${t.team}: off EPA/g ${fmt(t.offEpaPerGame)} (#${t.offRank}; pass ${fmt(t.passEpaPerGame)}, rush ${fmt(t.rushEpaPerGame)}), def EPA allowed/g ${fmt(t.defEpaAllowedPerGame)} (#${defRank.get(t.team)}), ${t.games} games`

  const header = `nflverse team EPA, ${seasonUsed} regular season (EPA = expected points added; higher is better on offense, lower is better on defense; passing + rushing only):`
  if (args.team) {
    const q = args.team.toLowerCase()
    const hit = table.find((t) => t.team.toLowerCase() === q)
    return hit ? `${header}\n${row(hit)}` : `${header}\nNo team matching "${args.team}" — nflverse uses abbreviations like KC, SF, PHI.`
  }
  const top = table.slice(0, 8).map(row)
  const bestDefense = [...table].sort((a, b) => a.defEpaAllowedPerGame - b.defEpaAllowedPerGame).slice(0, 5).map((t) => `${t.team} ${fmt(t.defEpaAllowedPerGame)}`)
  return `${header}\nTop offenses:\n${top.join('\n')}\nBest defenses (EPA allowed/g): ${bestDefense.join(', ')}`
}

// ---------------------------------------------------------------------------
// NHL
// ---------------------------------------------------------------------------

type NhlStandings = {
  standings?: {
    teamName?: { default?: string }
    teamAbbrev?: { default?: string }
    divisionAbbrev?: string
    conferenceAbbrev?: string
    gamesPlayed?: number
    wins?: number
    losses?: number
    otLosses?: number
    points?: number
    pointPctg?: number
    goalDifferential?: number
    l10Wins?: number
    l10Losses?: number
    l10OtLosses?: number
    streakCode?: string
    streakCount?: number
  }[]
}

type NhlLeaders = Record<
  string,
  { firstName?: { default?: string }; lastName?: { default?: string }; teamAbbrev?: string; value?: number }[]
>

export async function getNhlData(kind: 'standings' | 'leaders', category = 'points'): Promise<string> {
  if (kind === 'standings') {
    const data = await fetchJson<NhlStandings>('https://api-web.nhle.com/v1/standings/now', 600)
    const teams = [...(data.standings ?? [])].sort((a, b) => (b.points ?? 0) - (a.points ?? 0)).slice(0, 12)
    if (teams.length === 0) return 'NHL standings are not available to show right now.'
    return `NHL standings by points (api-web.nhle.com):\n${teams
      .map(
        (t, i) =>
          `${i + 1}. ${t.teamName?.default ?? t.teamAbbrev?.default}: ${t.wins}-${t.losses}-${t.otLosses}, ${t.points} pts in ${t.gamesPlayed} GP, GD ${t.goalDifferential}, L10 ${t.l10Wins}-${t.l10Losses}-${t.l10OtLosses}, ${t.streakCode ?? ''}${t.streakCount ?? ''} (${t.conferenceAbbrev}/${t.divisionAbbrev})`,
      )
      .join('\n')}`
  }

  const allowed = ['points', 'goals', 'assists', 'plusMinus', 'toi']
  const cat = allowed.includes(category) ? category : 'points'
  const data = await fetchJson<NhlLeaders>(`https://api-web.nhle.com/v1/skater-stats-leaders/current?categories=${cat}&limit=10`, 600)
  const leaders = data[cat] ?? []
  if (leaders.length === 0) return `NHL ${cat} leaders are not available to show right now.`
  return `NHL skater ${cat} leaders (api-web.nhle.com):\n${leaders
    .map((p, i) => `${i + 1}. ${p.firstName?.default ?? ''} ${p.lastName?.default ?? ''} (${p.teamAbbrev}): ${fmt(p.value)}`)
    .join('\n')}`
}

// ---------------------------------------------------------------------------
// ESPN: universal player resolver + per-league season stats
// ---------------------------------------------------------------------------

type EspnSearchResponse = {
  items?: { id: string; displayName: string; sport?: string; league?: string; subtitle?: string }[]
}

type EspnOverviewResponse = {
  statistics?: {
    labels?: string[]
    displayNames?: string[]
    splits?: { displayName?: string; stats?: string[] }[]
  }
}

export async function resolveEspnPlayer(name: string) {
  const data = await fetchJson<EspnSearchResponse>(
    `https://site.web.api.espn.com/apis/common/v3/search?query=${encodeURIComponent(name)}&limit=5&type=player`,
  )
  return data.items?.[0] ?? null
}

async function getEspnPlayerStats(player: NonNullable<Awaited<ReturnType<typeof resolveEspnPlayer>>>): Promise<string | null> {
  if (!player.sport || !player.league) return null
  const overview = await fetchJson<EspnOverviewResponse>(
    `https://site.web.api.espn.com/apis/common/v3/sports/${player.sport}/${player.league}/athletes/${player.id}/overview`,
  )
  const stats = overview.statistics
  const labels = stats?.labels ?? []
  const splits = (stats?.splits ?? []).slice(0, 2)
  if (labels.length === 0 || splits.length === 0) return null

  const body = splits
    .map((s) => `${s.displayName ?? 'Season'}: ${labels.map((l, i) => `${l} ${s.stats?.[i] ?? '-'}`).join(', ')}`)
    .join('\n')
  return `${player.displayName} (${player.league.toUpperCase()}${player.subtitle ? `, ${player.subtitle}` : ''}) — ESPN:\n${body}`
}

/**
 * Looks up a player by name across ESPN, the MLB Stats API / Baseball Savant,
 * and nflverse, picking the richest source for the player's league.
 */
export async function lookupPlayer(name: string, now = new Date()): Promise<string> {
  const player = await resolveEspnPlayer(name).catch(() => null)
  const league = player?.league?.toLowerCase()
  const sections: string[] = []

  if (league === 'mlb' || !player) {
    const mlb = await getMlbPlayerProfile(player?.displayName ?? name, now).catch(() => null)
    if (mlb) sections.push(mlb)
  }
  if (league === 'nfl' || league === 'college-football' || !player) {
    const nfl = league === 'college-football' ? null : await getNflPlayerStats(player?.displayName ?? name, now).catch(() => null)
    if (nfl) sections.push(nfl)
  }
  if (player && sections.length === 0) {
    const espn = await getEspnPlayerStats(player).catch(() => null)
    if (espn) sections.push(espn)
  }
  if (player && league === 'nfl' && sections.length === 0) {
    sections.push(`${player.displayName} (NFL) found on ESPN but no season stat line could be retrieved.`)
  }

  return sections.length > 0
    ? sections.join('\n\n')
    : `I could not verify stats for "${name}" right now. Answer from the live schedule context and your general knowledge, and label anything that may have changed recently as unconfirmed.`
}

// ---------------------------------------------------------------------------
// ESPN standings, rankings, injuries, odds, plus MLB standings and Wikipedia
// ---------------------------------------------------------------------------

export const ESPN_LEAGUE_PATHS = {
  nfl: 'football/nfl',
  ncaaf: 'football/college-football',
  nba: 'basketball/nba',
  wnba: 'basketball/wnba',
  ncaam: 'basketball/mens-college-basketball',
  nhl: 'hockey/nhl',
  epl: 'soccer/eng.1',
  laliga: 'soccer/esp.1',
  bundesliga: 'soccer/ger.1',
  seriea: 'soccer/ita.1',
  ligue1: 'soccer/fra.1',
  ucl: 'soccer/uefa.champions',
  mls: 'soccer/usa.1',
} as const

export type EspnLeagueKey = keyof typeof ESPN_LEAGUE_PATHS
export const ESPN_LEAGUE_KEYS = Object.keys(ESPN_LEAGUE_PATHS) as [EspnLeagueKey, ...EspnLeagueKey[]]

type EspnStandingsResponse = {
  name?: string
  children?: {
    name?: string
    standings?: { entries?: { team: { displayName: string }; stats: { name: string; displayValue: string }[] }[] }
  }[]
}

const SOCCER_LEAGUES = new Set<EspnLeagueKey>(['epl', 'laliga', 'bundesliga', 'seriea', 'ligue1', 'ucl', 'mls'])

export async function getEspnStandings(league: EspnLeagueKey, limit = 10): Promise<string> {
  const data = await fetchJson<EspnStandingsResponse>(
    `https://site.api.espn.com/apis/v2/sports/${ESPN_LEAGUE_PATHS[league]}/standings`,
    600,
  )
  const groups = data.children ?? []
  if (groups.length === 0) return `${league.toUpperCase()} standings are not available to show right now.`
  const soccer = SOCCER_LEAGUES.has(league)

  const blocks = groups.map((group) => {
    const rows = (group.standings?.entries ?? []).map((entry) => {
      const s = Object.fromEntries(entry.stats.map((x) => [x.name, x.displayValue]))
      return { name: entry.team.displayName, s }
    })
    // ESPN returns most leagues pre-sorted; sort defensively by the headline stat.
    rows.sort((a, b) =>
      soccer
        ? Number(b.s.points ?? 0) - Number(a.s.points ?? 0) || Number(b.s.pointDifferential ?? 0) - Number(a.s.pointDifferential ?? 0)
        : Number(b.s.winPercent ?? b.s.leagueWinPercent ?? 0) - Number(a.s.winPercent ?? a.s.leagueWinPercent ?? 0),
    )
    const lines = rows.slice(0, limit).map((r, i) =>
      soccer
        ? `${i + 1}. ${r.name}: ${r.s.points} pts, ${r.s.overall ?? `${r.s.wins}-${r.s.ties}-${r.s.losses}`} (W-D-L), GD ${r.s.pointDifferential}, GP ${r.s.gamesPlayed}`
        : `${i + 1}. ${r.name}: ${r.s.overall ?? `${r.s.wins}-${r.s.losses}`}${r.s.streak ? `, ${r.s.streak}` : ''}${r.s.gamesBehind && r.s.gamesBehind !== '-' ? `, ${r.s.gamesBehind} GB` : ''}${r.s.differential ?? r.s.pointDifferential ? `, diff ${r.s.differential ?? r.s.pointDifferential}` : ''}`,
    )
    return `${group.name ?? 'Standings'}:\n${lines.join('\n')}`
  })
  return `${data.name ?? league.toUpperCase()} standings (ESPN):\n${blocks.join('\n\n')}`
}

type MlbStandingsResponse = {
  records?: {
    division?: { id: number }
    teamRecords?: { team: { name: string }; wins: number; losses: number; winningPercentage: string; gamesBack: string; streak?: { streakCode?: string }; runDifferential?: number; divisionRank: string }[]
  }[]
}

const MLB_DIVISIONS: Record<number, string> = {
  201: 'AL East',
  202: 'AL Central',
  200: 'AL West',
  204: 'NL East',
  205: 'NL Central',
  203: 'NL West',
}

export async function getMlbStandings(): Promise<string> {
  const data = await fetchJson<MlbStandingsResponse>(
    'https://statsapi.mlb.com/api/v1/standings?leagueId=103,104&standingsTypes=regularSeason',
    600,
  )
  const records = data.records ?? []
  if (records.length === 0) return 'MLB standings are not available to show right now.'
  const blocks = records.map((r) => {
    const lines = (r.teamRecords ?? []).map(
      (t) => `${t.divisionRank}. ${t.team.name}: ${t.wins}-${t.losses} (${t.winningPercentage}), ${t.gamesBack} GB${t.streak?.streakCode ? `, ${t.streak.streakCode}` : ''}${t.runDifferential !== undefined ? `, RD ${t.runDifferential > 0 ? '+' : ''}${t.runDifferential}` : ''}`,
    )
    return `${MLB_DIVISIONS[r.division?.id ?? 0] ?? 'Division'}:\n${lines.join('\n')}`
  })
  return `MLB standings (MLB Stats API):\n${blocks.join('\n\n')}`
}

type EspnRankingsResponse = {
  rankings?: { name?: string; ranks?: { current: number; recordSummary?: string; team: { nickname?: string; name?: string; location?: string } }[] }[]
}

export async function getEspnRankings(league: 'ncaaf' | 'ncaam'): Promise<string> {
  const data = await fetchJson<EspnRankingsResponse>(`https://site.api.espn.com/apis/site/v2/sports/${ESPN_LEAGUE_PATHS[league]}/rankings`, 900)
  const poll = data.rankings?.[0]
  if (!poll?.ranks?.length) return 'Rankings are not available to show right now.'
  return `${league === 'ncaaf' ? 'College football' : "Men's college basketball"} ${poll.name ?? 'poll'} (ESPN):\n${poll.ranks
    .slice(0, 25)
    .map((r) => `${r.current}. ${r.team.location ?? ''} ${r.team.name ?? r.team.nickname ?? ''} (${r.recordSummary ?? '-'})`.replace(/\s+/g, ' '))
    .join('\n')}`
}

type EspnInjuriesResponse = {
  injuries?: { displayName: string; injuries?: { status: string; shortComment?: string; athlete?: { displayName?: string; position?: { abbreviation?: string } } }[] }[]
}

export async function getEspnInjuries(league: EspnLeagueKey, team?: string): Promise<string> {
  if (!['nfl', 'nba', 'nhl', 'ncaaf', 'ncaam', 'wnba'].includes(league)) return `Injury reports are not available for ${league.toUpperCase()} from this source.`
  const data = await fetchJson<EspnInjuriesResponse>(`https://site.api.espn.com/apis/site/v2/sports/${ESPN_LEAGUE_PATHS[league]}/injuries`, 600)
  const wanted = team?.toLowerCase().trim()
  const teams = (data.injuries ?? []).filter((t) => !wanted || t.displayName.toLowerCase().includes(wanted))
  if (teams.length === 0) return wanted ? `No injury report found for "${team}" in ${league.toUpperCase()}.` : 'No injury reports are available right now.'
  const notable = (status: string) => !/^active$/i.test(status)
  return `${league.toUpperCase()} injury report (ESPN):\n${teams
    .slice(0, wanted ? 3 : 6)
    .map((t) => {
      const rows = (t.injuries ?? [])
        .filter((i) => notable(i.status))
        .slice(0, wanted ? 12 : 4)
        .map((i) => `  - ${i.athlete?.displayName ?? 'Player'}${i.athlete?.position?.abbreviation ? ` (${i.athlete.position.abbreviation})` : ''}: ${i.status}${i.shortComment ? ` — ${i.shortComment.slice(0, 140)}` : ''}`)
      return `${t.displayName}:\n${rows.join('\n') || '  - No players listed as out or questionable'}`
    })
    .join('\n')}\nNote: the ESPN feed only lists players with an injury designation. A player missing from this list is "not listed", which does NOT confirm they are healthy; say "no injury listing found" and never "he is not injured".`
}

type EspnOddsScoreboard = {
  events?: {
    name?: string
    shortName: string
    date: string
    status?: { type?: { state?: string } }
    competitions?: { odds?: { details?: string; overUnder?: number; provider?: { displayName?: string }; homeTeamOdds?: { moneyLine?: number }; awayTeamOdds?: { moneyLine?: number } }[] }[]
  }[]
}

export async function getEspnOdds(league: EspnLeagueKey, team?: string): Promise<string> {
  const data = await fetchJson<EspnOddsScoreboard>(`https://site.api.espn.com/apis/site/v2/sports/${ESPN_LEAGUE_PATHS[league]}/scoreboard`, 120)
  const wanted = team?.toLowerCase().trim()
  const lines = (data.events ?? [])
    .filter((e) => !wanted || `${e.name ?? ''} ${e.shortName}`.toLowerCase().includes(wanted))
    .flatMap((e) => {
      const odds = e.competitions?.[0]?.odds?.[0]
      if (!odds?.details && odds?.overUnder === undefined) return []
      const ml = odds.awayTeamOdds?.moneyLine !== undefined && odds.homeTeamOdds?.moneyLine !== undefined ? `, moneyline away ${odds.awayTeamOdds.moneyLine} / home ${odds.homeTeamOdds.moneyLine}` : ''
      return [`${e.shortName} (${e.status?.type?.state === 'in' ? 'LIVE' : e.status?.type?.state === 'post' ? 'final' : 'upcoming'}): spread ${odds.details ?? 'n/a'}, total ${odds.overUnder ?? 'n/a'}${ml} [${odds.provider?.displayName ?? 'sportsbook'}]`]
    })
  if (lines.length === 0) return `No betting lines are posted on the current ${league.toUpperCase()} scoreboard${wanted ? ` for "${team}"` : ''}. Lines usually appear a few days before kickoff and are not always on every game.`
  return `${league.toUpperCase()} betting lines (ESPN, informational only):\n${lines.slice(0, 12).join('\n')}`
}

type WikipediaSummary = { title?: string; description?: string; extract?: string; content_urls?: { desktop?: { page?: string } }; type?: string }

export async function getWikipediaSummary(topic: string): Promise<string> {
  const search = await fetchJson<{ pages?: { key: string; title: string }[] }>(
    `https://en.wikipedia.org/w/rest.php/v1/search/title?q=${encodeURIComponent(topic)}&limit=1`,
    86_400,
  )
  const page = search.pages?.[0]
  if (!page) return `No Wikipedia article found for "${topic}".`
  const s = await fetchJson<WikipediaSummary>(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(page.key)}`, 86_400)
  if (!s.extract) return `No Wikipedia summary available for "${topic}".`
  return `${s.title}${s.description ? ` (${s.description})` : ''} — Wikipedia:\n${s.extract.slice(0, 900)}\n${s.content_urls?.desktop?.page ?? ''}`
}

// ---------------------------------------------------------------------------
// News, motorsport and weather (all keyless)
//   - ESPN news API        -> headlines for every league ESPN covers (incl. UFC, PGA, F1, tennis)
//   - Google News RSS      -> breaking news, trades and rumors across outlets (ESPN, Yahoo, AP, ...)
//   - Jolpica (Ergast API) -> official F1 standings, schedule and results
//   - Open-Meteo           -> forecasts for game-day weather
// ---------------------------------------------------------------------------

export const ESPN_NEWS_PATHS = {
  ...ESPN_LEAGUE_PATHS,
  mlb: 'baseball/mlb',
  ufc: 'mma/ufc',
  pga: 'golf/pga',
  f1: 'racing/f1',
  atp: 'tennis/atp',
  wta: 'tennis/wta',
} as const
export type EspnNewsKey = keyof typeof ESPN_NEWS_PATHS
export const ESPN_NEWS_KEYS = Object.keys(ESPN_NEWS_PATHS) as [EspnNewsKey, ...EspnNewsKey[]]

function ageLabel(iso: string | undefined, now = new Date()): string {
  const t = iso ? new Date(iso).getTime() : NaN
  if (Number.isNaN(t)) return 'recent'
  const mins = Math.max(0, Math.round((now.getTime() - t) / 60_000))
  if (mins < 60) return `${mins}m ago`
  if (mins < 60 * 48) return `${Math.round(mins / 60)}h ago`
  return `${Math.round(mins / 1440)}d ago`
}

export async function getEspnNews(league: EspnNewsKey, query?: string, limit = 6): Promise<string> {
  const data = await fetchJson<{ articles?: { headline?: string; description?: string; published?: string; links?: { web?: { href?: string } } }[] }>(
    `https://site.api.espn.com/apis/site/v2/sports/${ESPN_NEWS_PATHS[league]}/news?limit=40`,
    300,
  )
  const tokens = (query ?? '').toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 2)
  const all = data.articles ?? []
  const matched = tokens.length ? all.filter((a) => tokens.some((t) => `${a.headline} ${a.description}`.toLowerCase().includes(t))) : all
  const rows = (matched.length ? matched : all).slice(0, limit)
  if (rows.length === 0) return `No ESPN ${league.toUpperCase()} headlines available right now.`
  const note = tokens.length && !matched.length ? ` (nothing specific to "${query}"; showing top league headlines)` : ''
  const headlines = `ESPN ${league.toUpperCase()} news${note}:\n${rows
    .map((a) => `- ${a.headline} (${ageLabel(a.published)}): ${(a.description ?? '').slice(0, 200)} ${a.links?.web?.href ?? ''}`)
    .join('\n')}`
  if (!['ufc', 'pga', 'f1', 'atp', 'wta'].includes(league)) return headlines

  // Event-based sports have no team schedule, so surface the event calendar from the scoreboard.
  try {
    const board = await fetchJson<{ events?: { name?: string; shortName?: string; date: string; status?: { type?: { description?: string } } }[] }>(
      `https://site.api.espn.com/apis/site/v2/sports/${ESPN_NEWS_PATHS[league]}/scoreboard`,
      600,
    )
    const events = (board.events ?? []).slice(0, 5)
    if (events.length === 0) return `${headlines}\n\nESPN's ${league.toUpperCase()} scoreboard currently lists no events. That does not prove none are scheduled; say you could not confirm one.`
    return `${headlines}\n\nESPN ${league.toUpperCase()} event calendar:\n${events
      .map((e) => `- ${e.name ?? e.shortName} — ${new Date(e.date).toISOString().slice(0, 10)} (${e.status?.type?.description ?? 'scheduled'})`)
      .join('\n')}`
  } catch {
    return headlines
  }
}

const decodeXml = (s: string) =>
  s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")

export async function getGoogleNews(query: string, recency: 'day' | 'week' | 'month' | 'any' = 'week', limit = 8): Promise<string> {
  const window = recency === 'any' ? '' : ` when:${recency === 'day' ? '1d' : recency === 'week' ? '7d' : '30d'}`
  const xml = await fetchText(
    `https://news.google.com/rss/search?q=${encodeURIComponent(query + window)}&hl=en-US&gl=US&ceid=US:en`,
    300,
  )
  const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map((m) => {
    const pick = (tag: string) => decodeXml(m[1].match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`))?.[1] ?? '').trim()
    const title = pick('title')
    const source = pick('source')
    return { title: source && title.endsWith(` - ${source}`) ? title.slice(0, -(source.length + 3)) : title, source: source || 'Google News', published: pick('pubDate'), link: pick('link') }
  })
  if (items.length === 0) return `No news found for "${query}" in that window.`
  return `Google News results for "${query}" (headlines only, newest first; each is attributed to its publisher):\n${items
    .slice(0, limit)
    .map((i) => `- [${i.source}] ${i.title} (${ageLabel(i.published)}) ${i.link}`)
    .join('\n')}\nNote: these are published headlines only. If none address the question, say "I did not find reporting on this", never "there are no rumors" or "it is not happening".`
}

type JolpicaTable = {
  MRData?: {
    StandingsTable?: {
      season?: string
      StandingsLists?: {
        round?: string
        DriverStandings?: { position: string; points: string; wins: string; Driver: { givenName: string; familyName: string }; Constructors?: { name: string }[] }[]
        ConstructorStandings?: { position: string; points: string; wins: string; Constructor: { name: string } }[]
      }[]
    }
    RaceTable?: {
      season?: string
      Races?: {
        round: string
        raceName: string
        date: string
        time?: string
        Circuit: { circuitName: string; Location: { locality: string; country: string } }
        Results?: { position: string; points: string; Driver: { givenName: string; familyName: string }; Constructor: { name: string }; Time?: { time: string }; status: string }[]
      }[]
    }
  }
}

export async function getF1Data(kind: 'drivers' | 'constructors' | 'next_race' | 'last_race'): Promise<string> {
  const base = 'https://api.jolpi.ca/ergast/f1/current'
  if (kind === 'drivers' || kind === 'constructors') {
    const d = await fetchJson<JolpicaTable>(`${base}/${kind === 'drivers' ? 'driverstandings' : 'constructorstandings'}.json`, 900)
    const table = d.MRData?.StandingsTable
    const list = table?.StandingsLists?.[0]
    const header = `F1 ${table?.season ?? ''} ${kind} championship after round ${list?.round ?? '?'} (Jolpica/Ergast official timing data):`
    if (kind === 'drivers') {
      const rows = (list?.DriverStandings ?? []).slice(0, 10).map((r) => `${r.position}. ${r.Driver.givenName} ${r.Driver.familyName} (${r.Constructors?.[0]?.name ?? '?'}) — ${r.points} pts, ${r.wins} wins`)
      return rows.length ? `${header}\n${rows.join('\n')}` : 'No F1 driver standings available.'
    }
    const rows = (list?.ConstructorStandings ?? []).slice(0, 10).map((r) => `${r.position}. ${r.Constructor.name} — ${r.points} pts, ${r.wins} wins`)
    return rows.length ? `${header}\n${rows.join('\n')}` : 'No F1 constructor standings available.'
  }
  if (kind === 'next_race') {
    const d = await fetchJson<JolpicaTable>(`${base}/next.json`, 900)
    const race = d.MRData?.RaceTable?.Races?.[0]
    if (!race) return 'No upcoming F1 race on the calendar (the season may be over). Say the season is complete or between seasons.'
    return `Next F1 race (Jolpica/Ergast): ${race.raceName}, round ${race.round}, ${race.Circuit.circuitName}, ${race.Circuit.Location.locality}, ${race.Circuit.Location.country}, ${race.date}${race.time ? ` ${race.time}` : ''}.`
  }
  const d = await fetchJson<JolpicaTable>(`${base}/last/results.json`, 900)
  const race = d.MRData?.RaceTable?.Races?.[0]
  if (!race?.Results) return 'No F1 race results available.'
  return `Last F1 race: ${race.raceName} (round ${race.round}, ${race.date}, ${race.Circuit.circuitName}) — Jolpica/Ergast:\n${race.Results.slice(0, 10)
    .map((r) => `${r.position}. ${r.Driver.givenName} ${r.Driver.familyName} (${r.Constructor.name}) ${r.Time?.time ?? r.status}, ${r.points} pts`)
    .join('\n')}`
}

const WEATHER_CODES: Record<number, string> = {
  0: 'clear', 1: 'mostly clear', 2: 'partly cloudy', 3: 'overcast', 45: 'fog', 48: 'freezing fog',
  51: 'light drizzle', 53: 'drizzle', 55: 'heavy drizzle', 61: 'light rain', 63: 'rain', 65: 'heavy rain',
  66: 'freezing rain', 67: 'heavy freezing rain', 71: 'light snow', 73: 'snow', 75: 'heavy snow', 77: 'snow grains',
  80: 'rain showers', 81: 'heavy showers', 82: 'violent showers', 85: 'snow showers', 86: 'heavy snow showers',
  95: 'thunderstorms', 96: 'thunderstorms with hail', 99: 'severe thunderstorms with hail',
}

export async function getGameWeather(location: string, date?: string): Promise<string> {
  const geo = await fetchJson<{ results?: { name: string; admin1?: string; country_code?: string; latitude: number; longitude: number }[] }>(
    `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(location)}&count=1`,
    86_400,
  )
  const place = geo.results?.[0]
  if (!place) return `Could not find a location called "${location}". Try the city name instead of the stadium name.`
  const w = await fetchJson<{
    timezone_abbreviation?: string
    hourly?: { time: string[]; temperature_2m: number[]; apparent_temperature: number[]; precipitation_probability: number[]; wind_speed_10m: number[]; weather_code: number[] }
  }>(
    `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}&hourly=temperature_2m,apparent_temperature,precipitation_probability,wind_speed_10m,weather_code&temperature_unit=fahrenheit&wind_speed_unit=mph&timezone=auto&forecast_days=10`,
    1800,
  )
  const h = w.hourly
  if (!h) return `No forecast available for ${place.name}.`
  const day = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : h.time[0].slice(0, 10)
  const rows = h.time
    .map((t, i) => ({ t, i }))
    .filter(({ t }) => t.startsWith(day) && Number(t.slice(11, 13)) % 3 === 0 && Number(t.slice(11, 13)) >= 9)
    .map(({ t, i }) => `${t.slice(11, 16)}: ${Math.round(h.temperature_2m[i])}F (feels ${Math.round(h.apparent_temperature[i])}F), ${WEATHER_CODES[h.weather_code[i]] ?? 'mixed'}, ${h.precipitation_probability[i]}% precip, wind ${Math.round(h.wind_speed_10m[i])} mph`)
  if (rows.length === 0) return `No forecast for ${day} at ${place.name} (forecasts cover about 10 days ahead).`
  return `Forecast for ${place.name}${place.admin1 ? `, ${place.admin1}` : ''} on ${day}, local time (Open-Meteo; note that outdoor-stadium conditions apply, domes and roofs are not accounted for):\n${rows.join('\n')}`
}
