"use client"

import { Trophy } from "lucide-react"
import { GameTime } from "@/components/game-card"
import type { CfpBracket, CfpGame } from "@/lib/cfp"
import type { Competitor } from "@/lib/espn"

function TeamLine({ team, game }: { team: Competitor; game: CfpGame }) {
  const decided = game.state === "post"
  return (
    <div className={`flex items-center gap-2 ${decided && !team.winner ? "opacity-55" : ""}`}>
      <span className="w-4 shrink-0 text-right font-mono text-[10px] font-bold tabular-nums text-muted-foreground">
        {team.rank ?? ""}
      </span>
      {team.logo ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={team.logo} alt="" className="h-5 w-5 shrink-0 object-contain" />
      ) : (
        <span className="h-5 w-5 shrink-0 rounded-full border border-dashed border-border" aria-hidden="true" />
      )}
      <span
        className={`min-w-0 flex-1 truncate text-sm ${team.winner ? "font-bold" : "font-medium"} ${
          team.logo ? "text-foreground" : "text-muted-foreground"
        }`}
      >
        {team.shortName}
      </span>
      {game.state !== "pre" && team.score !== undefined ? (
        <span
          className={`font-mono text-sm tabular-nums ${team.winner ? "font-extrabold text-primary" : "font-semibold text-foreground"}`}
        >
          {team.score}
        </span>
      ) : null}
    </div>
  )
}

function BracketGame({ game }: { game: CfpGame }) {
  const network = game.broadcasts[0]
  const overtime = game.state === "post" ? game.statusDetail.match(/\d*OT/i)?.[0] : undefined
  const body = (
    <article
      className={`flex flex-col gap-2 rounded-xl border bg-card p-3 transition-colors ${
        game.state === "in" ? "border-destructive/40" : "border-border hover:border-primary/40"
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <GameTime iso={game.date} state={game.state} />
        <span className="shrink-0 font-mono text-[10px] font-semibold uppercase text-muted-foreground">
          {game.state === "in" ? game.statusDetail : game.state === "post" ? overtime : network}
        </span>
      </div>
      {game.competitors.map((c, i) => (
        <TeamLine key={`${game.id}-${i}`} team={c} game={game} />
      ))}
      {game.bowl ? <p className="truncate pl-6 text-[11px] text-muted-foreground">{game.bowl}</p> : null}
    </article>
  )
  if (!game.link) return body
  return (
    <a
      href={game.link}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={`${game.competitors.map((c) => c.shortName).join(" vs ")}, open game page`}
      className="rounded-xl focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
    >
      {body}
    </a>
  )
}

export function CfpBracketSection({ bracket }: { bracket: CfpBracket }) {
  const currentIndex = bracket.rounds.findIndex((r) => r.id === bracket.currentRound)
  const current = bracket.rounds[currentIndex]
  const live = current?.games.some((g) => g.state === "in")

  return (
    <section className="mt-8" aria-labelledby="cfp-heading">
      <h2
        id="cfp-heading"
        className="mb-4 flex items-center gap-2 font-mono text-[11px] font-bold uppercase tracking-[0.22em] text-muted-foreground"
      >
        <Trophy className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
        College Football Playoff
        <span className="h-px flex-1 bg-border" aria-hidden="true" />
      </h2>
      {bracket.champion ? (
        <p className="mb-4 text-lg font-bold text-foreground">{bracket.champion} are national champions</p>
      ) : null}
      <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-4 lg:gap-4">
        {bracket.rounds.map((round, i) => {
          const isCurrent = round.id === bracket.currentRound
          // On small screens, finished rounds drop below what's still to come.
          const finished = currentIndex !== -1 && i < currentIndex
          return (
            <div key={round.id} className={`flex flex-col gap-3 ${finished ? "order-last lg:order-none" : ""}`}>
              <h3
                className={`flex items-center justify-between border-b-2 pb-2 text-sm font-bold ${
                  isCurrent ? "border-primary text-foreground" : "border-border text-muted-foreground"
                }`}
              >
                {round.label}
                {isCurrent ? (
                  <span
                    className={`font-mono text-[10px] font-bold uppercase tracking-wider ${live ? "text-destructive" : "text-primary"}`}
                  >
                    {live ? "Live" : "Up next"}
                  </span>
                ) : null}
              </h3>
              <div className="flex flex-1 flex-col gap-3 lg:justify-around">
                {round.games.map((g) => (
                  <BracketGame key={g.id} game={g} />
                ))}
              </div>
            </div>
          )
        })}
      </div>
    </section>
  )
}
