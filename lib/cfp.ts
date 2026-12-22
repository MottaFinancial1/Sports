// College Football Playoff bracket, built from ESPN's college football
// scoreboard. Matchups, seeds and scores are live, so it advances by itself.

import type { Game } from "./espn"

export type CfpRoundId = "first" | "quarter" | "semi" | "final"

export interface CfpGame extends Game {
  bowl?: string // e.g. "Rose Bowl"
}

export interface CfpRound {
  id: CfpRoundId
  label: string
  games: CfpGame[]
}

export interface CfpBracket {
  rounds: CfpRound[]
  /** The round being played now or next; null once a champion is crowned. */
  currentRound: CfpRoundId | null
  champion?: string
}

const ROUNDS: { id: CfpRoundId; label: string; stage: string; match: RegExp }[] = [
  { id: "first", label: "First Round", stage: "CFP First Round", match: /first round/i },
  { id: "quarter", label: "Quarterfinals", stage: "CFP Quarterfinal", match: /quarterfinal/i },
  { id: "semi", label: "Semifinals", stage: "CFP Semifinal", match: /semifinal/i },
  { id: "final", label: "Championship", stage: "CFP Championship", match: /national championship/i },
]

function roundOf(note?: string) {
  // FCS playoff games share the feed, so require the CFP name.
  if (!note || !/^college football playoff/i.test(note)) return undefined
  return ROUNDS.find((r) => r.match.test(note))
}

export function cfpStage(note?: string): string | undefined {
  return roundOf(note)?.stage
}

/** "College Football Playoff Quarterfinal at the Rose Bowl Presented by X" -> "Rose Bowl". */
export function bowlName(note: string): string {
  const major = note.match(/\b(Fiesta|Cotton|Peach|Rose|Orange|Sugar) Bowl\b/i)
  if (major && roundOf(note)) return major[0]
  return note.replace(/\s+presented by .*$/i, "")
}

// The 12-team bracket is fixed (no reseeding). Seeds map to one of four
// quarterfinal slots, top to bottom; slots 0-1 and 2-3 meet in the semifinals.
const SLOT_SEEDS = [
  [1, 8, 9],
  [4, 5, 12],
  [3, 6, 11],
  [2, 7, 10],
]

// Which half of the bracket each semifinal bowl hosts changes every season and
// ESPN lists both teams as TBD until the quarterfinals finish. Keyed by the
// season's starting year; unknown seasons simply show TBD.
const SEMIFINAL_HALF: Record<number, Record<string, 0 | 1>> = {
  2026: { "Orange Bowl": 0, "Sugar Bowl": 1 },
}

function slotOf(game: Game): number {
  for (const c of game.competitors) {
    const slot = SLOT_SEEDS.findIndex((seeds) => c.rank !== undefined && seeds.includes(c.rank))
    if (slot !== -1) return slot
  }
  return -1
}

function seasonYear(iso: string): number {
  const d = new Date(iso)
  return d.getUTCMonth() < 6 ? d.getUTCFullYear() - 1 : d.getUTCFullYear()
}

function halfOf(game: CfpGame): number {
  const slot = slotOf(game)
  if (slot !== -1) return Math.floor(slot / 2)
  return SEMIFINAL_HALF[seasonYear(game.date)]?.[game.bowl ?? ""] ?? -1
}

const isTbd = (name: string) => /^tbd$/i.test(name)

const KEEP_AFTER_FINAL_MS = 7 * 86_400_000

export function buildCfpBracket(games: Game[], now: number = Date.now()): CfpBracket | null {
  const rounds: CfpRound[] = ROUNDS.map(({ id, label }) => ({
    id,
    label,
    games: games
      .filter((g) => g.leagueId === "ncaaf" && roundOf(g.note)?.id === id)
      .map((g) => ({ ...g, bowl: id === "first" || id === "final" ? undefined : bowlName(g.note!) })),
  }))
  const [first, quarter, semi, final] = rounds
  if (first.games.length + quarter.games.length === 0) return null

  const title = final.games[0]
  if (title?.state === "post" && now - new Date(title.date).getTime() > KEEP_AFTER_FINAL_MS) return null

  first.games.sort((a, b) => slotOf(a) - slotOf(b))
  quarter.games.sort((a, b) => slotOf(a) - slotOf(b))
  semi.games.sort((a, b) => halfOf(a) - halfOf(b))

  // Until a semifinal is set, name the quarterfinals that feed it.
  semi.games = semi.games.map((g) => {
    const half = halfOf(g)
    if (half === -1) return g
    const feeders = quarter.games.filter((q) => Math.floor(slotOf(q) / 2) === half)
    const known = new Set(g.competitors.map((c) => c.name))
    const open = feeders.filter((q) => !q.competitors.some((c) => known.has(c.name)))
    return {
      ...g,
      competitors: g.competitors.map((c) => {
        if (!isTbd(c.name)) return c
        const feeder = open.shift()
        if (!feeder?.bowl) return c
        const label = `${feeder.bowl} winner`
        return { ...c, name: label, shortName: label }
      }),
    }
  })
  if (title && semi.games.length === 2) {
    const known = new Set(title.competitors.map((c) => c.name))
    const open = semi.games.filter((s) => !s.competitors.some((c) => known.has(c.name)))
    final.games[0] = {
      ...title,
      competitors: title.competitors.map((c) => {
        const feeder = isTbd(c.name) ? open.shift() : undefined
        if (!feeder?.bowl) return c
        const label = `${feeder.bowl} winner`
        return { ...c, name: label, shortName: label }
      }),
    }
  }

  const populated = rounds.filter((r) => r.games.length > 0)
  return {
    rounds: populated,
    currentRound: populated.find((r) => r.games.some((g) => g.state !== "post"))?.id ?? null,
    champion: title?.state === "post" ? title.competitors.find((c) => c.winner)?.name : undefined,
  }
}

/** Plain-text bracket for the Ask panel's model context. */
export function describeCfpBracket(bracket: CfpBracket): string {
  return bracket.rounds
    .flatMap((r) =>
      r.games.map((g) => {
        const teams = g.competitors
          .map((c) => `${c.rank ? `(${c.rank}) ` : ""}${c.name}${g.state !== "pre" && c.score ? ` ${c.score}` : ""}`)
          .join(" vs ")
        const when = new Date(g.date).toLocaleString("en-US", {
          timeZone: "America/New_York",
          month: "short",
          day: "numeric",
          hour: "numeric",
          minute: "2-digit",
        })
        const status = g.state === "post" ? g.statusDetail || "Final" : g.state === "in" ? `LIVE ${g.statusDetail}` : `${when} ET`
        return `- ${r.label}${g.bowl ? ` (${g.bowl})` : ""}: ${teams}, ${status}${g.venue ? `, ${g.venue}` : ""}${g.broadcasts.length ? `, ${g.broadcasts.join("/")}` : ""}`
      }),
    )
    .join("\n")
}
