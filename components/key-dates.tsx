"use client"

import { Calendar } from "lucide-react"
import { useEffect, useMemo, useState } from "react"

export interface KeyDate {
  label: string
  date: Date
  league: string
  leagueShort: string
  category: "draft" | "deadline" | "opening" | "playoffs" | "championship" | "event"
  note?: string
}

/** Local midnight, so a date never shows a day early west of UTC. */
function day(ymd: string): Date {
  const [y, m, d] = ymd.split("-").map(Number)
  return new Date(y, m - 1, d)
}

// 2026–27 sports calendar. Checked December 22, 2026.
const ALL_KEY_DATES: KeyDate[] = [
  { label: "CFP Quarterfinals begin", date: day("2026-12-30"), league: "CFP", leagueShort: "CFP", category: "playoffs", note: "Fiesta Bowl • three more Jan 1" },
  { label: "CFP Semifinal: Orange Bowl", date: day("2027-01-14"), league: "CFP", leagueShort: "CFP", category: "playoffs", note: "Miami Gardens, FL" },
  { label: "CFP Semifinal: Sugar Bowl", date: day("2027-01-15"), league: "CFP", leagueShort: "CFP", category: "playoffs", note: "New Orleans, LA" },
  { label: "CFP National Championship", date: day("2027-01-25"), league: "CFP", leagueShort: "CFP", category: "championship", note: "Las Vegas, NV" },
  { label: "NFL Wild Card Weekend", date: day("2027-01-16"), league: "NFL", leagueShort: "NFL", category: "playoffs", note: "Jan 16–18" },
  { label: "NFL Divisional Round", date: day("2027-01-23"), league: "NFL", leagueShort: "NFL", category: "playoffs", note: "Jan 23–24" },
  { label: "NFL Conference Championships", date: day("2027-01-31"), league: "NFL", leagueShort: "NFL", category: "playoffs" },
  { label: "Super Bowl LXI", date: day("2027-02-14"), league: "NFL", leagueShort: "NFL", category: "championship", note: "SoFi Stadium, Inglewood" },
  { label: "NFL Draft", date: day("2027-04-29"), league: "NFL", leagueShort: "NFL", category: "draft", note: "Washington, DC" },
  { label: "NBA on Christmas Day", date: day("2026-12-25"), league: "NBA", leagueShort: "NBA", category: "event" },
  { label: "NBA Trade Deadline", date: day("2027-02-11"), league: "NBA", leagueShort: "NBA", category: "deadline" },
  { label: "NBA All-Star Weekend", date: day("2027-02-19"), league: "NBA", leagueShort: "NBA", category: "event", note: "Phoenix, AZ" },
  { label: "NBA Playoffs Begin", date: day("2027-04-17"), league: "NBA", leagueShort: "NBA", category: "playoffs" },
  { label: "Selection Sunday", date: day("2027-03-14"), league: "NCAAM", leagueShort: "NCAAM", category: "event" },
  { label: "Men's Final Four", date: day("2027-04-03"), league: "NCAAM", leagueShort: "NCAAM", category: "playoffs", note: "Ford Field, Detroit" },
  { label: "NCAA Championship Game", date: day("2027-04-05"), league: "NCAAM", leagueShort: "NCAAM", category: "championship", note: "Ford Field, Detroit" },
  { label: "MLB Opening Day", date: day("2027-03-25"), league: "MLB", leagueShort: "MLB", category: "opening", note: "Scheduled, pending labor talks" },
  { label: "MLB All-Star Game", date: day("2027-07-13"), league: "MLB", leagueShort: "MLB", category: "event", note: "Wrigley Field, Chicago" },
  { label: "UEFA Champions League Final", date: day("2027-06-05"), league: "UCL", leagueShort: "UCL", category: "championship", note: "Madrid" },
  { label: "F1 Season Opener: Bahrain GP", date: day("2027-03-14"), league: "F1", leagueShort: "F1", category: "opening", note: "Sakhir" },
  { label: "The Masters", date: day("2027-04-08"), league: "PGA", leagueShort: "PGA", category: "event", note: "Major • Augusta National" },
  { label: "PGA Championship", date: day("2027-05-20"), league: "PGA", leagueShort: "PGA", category: "event", note: "Major • Frisco, TX" },
  { label: "US Open", date: day("2027-06-17"), league: "PGA", leagueShort: "PGA", category: "event", note: "Major • Pebble Beach" },
  { label: "The Open Championship", date: day("2027-07-15"), league: "PGA", leagueShort: "PGA", category: "event", note: "Major • St Andrews" },
  { label: "Australian Open", date: day("2027-01-17"), league: "Tennis", leagueShort: "Tennis", category: "event", note: "Grand Slam • Melbourne" },
  { label: "Roland Garros", date: day("2027-05-23"), league: "Tennis", leagueShort: "Tennis", category: "event", note: "Grand Slam • Paris" },
  { label: "Wimbledon", date: day("2027-06-28"), league: "Tennis", leagueShort: "Tennis", category: "event", note: "Grand Slam • London" },
]

const CATEGORY_COLOR: Record<KeyDate["category"], string> = {
  draft: "border-blue-500/40 bg-blue-500/10 text-blue-500",
  deadline: "border-destructive/40 bg-destructive/10 text-destructive",
  opening: "border-primary/40 bg-primary/10 text-primary",
  playoffs: "border-orange-500/40 bg-orange-500/10 text-orange-500",
  championship: "border-yellow-500/40 bg-yellow-500/15 text-yellow-600 dark:text-yellow-400",
  event: "border-border bg-secondary text-secondary-foreground",
}

const CATEGORY_LABEL: Record<KeyDate["category"], string> = {
  draft: "Draft",
  deadline: "Deadline",
  opening: "Opening",
  playoffs: "Playoffs",
  championship: "Championship",
  event: "Event",
}

function daysUntil(date: Date, now: Date): number {
  const diff = date.getTime() - now.getTime()
  return Math.ceil(diff / (1000 * 60 * 60 * 24))
}

function formatDate(date: Date): string {
  return date.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })
}

export function KeyDates() {
  // Client-only: the server's clock is UTC and can be on a different day.
  const [now, setNow] = useState<Date | null>(null)
  useEffect(() => setNow(new Date()), [])

  const upcoming = useMemo(() => {
    if (!now) return []
    return ALL_KEY_DATES
      .map((d) => ({ ...d, daysUntil: daysUntil(d.date, now) }))
      .filter((d) => d.daysUntil >= -1) // include yesterday in case it spans days
      .sort((a, b) => a.daysUntil - b.daysUntil)
      .slice(0, 18)
  }, [now])

  if (upcoming.length === 0) return null

  return (
    <section className="mb-10">
      <h2 className="mb-4 flex items-center gap-2 font-mono text-[10px] font-bold uppercase tracking-[0.2em] text-muted-foreground/50">
        <span className="inline-block h-3 w-1 bg-primary" aria-hidden="true" />
        Key Dates
        <span className="h-px flex-1 bg-border" aria-hidden="true" />
      </h2>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {upcoming.map((d, i) => {
          const isToday = d.daysUntil === 0
          const isSoon = d.daysUntil > 0 && d.daysUntil <= 7
          const isPast = d.daysUntil < 0

          return (
            <div
              key={`${d.label}-${i}`}
              className={`flex items-start gap-3 rounded-lg border p-3 transition-colors ${
                isToday
                  ? "border-primary/50 bg-primary/8"
                  : isSoon
                    ? "border-border bg-card hover:border-primary/30"
                    : isPast
                      ? "border-border/50 bg-card/50 opacity-60"
                      : "border-border bg-card hover:border-border/80"
              }`}
            >
              {/* Date column */}
              <div className="flex w-12 shrink-0 flex-col items-center rounded-md border border-border bg-secondary/60 py-1.5">
                <span className="font-mono text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                  {d.date.toLocaleDateString(undefined, { month: "short" })}
                </span>
                <span className="font-mono text-lg font-black leading-none text-foreground">
                  {d.date.getDate()}
                </span>
              </div>

              {/* Content */}
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span
                    className={`rounded-sm border px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase tracking-wider ${CATEGORY_COLOR[d.category]}`}
                  >
                    {CATEGORY_LABEL[d.category]}
                  </span>
                  <span className="rounded-sm bg-secondary px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-wider text-muted-foreground">
                    {d.leagueShort}
                  </span>
                  {isToday ? (
                    <span className="rounded-sm bg-primary px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase tracking-wider text-primary-foreground">
                      Today
                    </span>
                  ) : isSoon ? (
                    <span className="rounded-sm bg-primary/15 px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase tracking-wider text-primary">
                      {d.daysUntil}d
                    </span>
                  ) : null}
                </div>
                <p className="text-sm font-bold leading-tight text-foreground">{d.label}</p>
                {d.note ? (
                  <p className="font-mono text-[10px] text-muted-foreground">{d.note}</p>
                ) : (
                  <p className="font-mono text-[10px] text-muted-foreground">{formatDate(d.date)}</p>
                )}
              </div>
            </div>
          )
        })}
      </div>
    </section>
  )
}
