'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { useChat } from '@ai-sdk/react'
import { DefaultChatTransport, getToolName, isTextUIPart, isToolUIPart, type UIMessage } from 'ai'
import ReactMarkdown from 'react-markdown'
import { AlertCircle, Bot, Check, CircleCheck, Copy, ExternalLink, RotateCw, Send, Sparkles, Star, X } from 'lucide-react'
import type { Game } from '@/lib/espn'
import { getSeasonalSuggestions } from '@/lib/season'

const STORAGE_KEY = 'ask-slate:conversation'
const MAX_STORED_MESSAGES = 20
const MAX_INPUT_LENGTH = 500

const ACTIVE_LABELS: Record<string, string> = {
  searchSchedule: "Checking today's slate",
  findNextGame: 'Finding the next game',
  playerStats: 'Pulling player stats',
  statcastLeaderboard: 'Pulling Statcast leaders',
  nflTeamAnalytics: 'Crunching NFL team EPA',
  nhlData: 'Checking NHL standings and leaders',
  standings: 'Pulling the standings',
  rankings: 'Checking the polls',
  injuries: 'Checking the injury report',
  bettingLines: 'Pulling posted lines',
  background: 'Pulling background',
  webSearch: 'Searching the web',
}

const SOURCE_LABELS: Record<string, string> = {
  searchSchedule: 'Live schedule',
  findNextGame: 'Live schedule',
  playerStats: 'ESPN · MLB Stats · Savant · nflverse',
  statcastLeaderboard: 'Baseball Savant',
  nflTeamAnalytics: 'nflverse',
  nhlData: 'NHL API',
  standings: 'ESPN · MLB Stats',
  rankings: 'ESPN polls',
  injuries: 'ESPN injuries',
  bettingLines: 'ESPN lines',
  background: 'Wikipedia',
}

const FOLLOW_UPS: Record<string, string[]> = {
  searchSchedule: ["What's the best game on right now?", 'Where can I watch it?'],
  findNextGame: ['Where can I watch it?', 'Who has the edge in that matchup?'],
  playerStats: ['How does he compare to last season?', 'Who is playing best at his position right now?'],
  statcastLeaderboard: ['Who is most likely to regress?', 'Show me the pitcher version'],
  nflTeamAnalytics: ['Which defenses are best against the pass?', 'Who is most overrated by record?'],
  nhlData: ['Who is on the playoff bubble?', 'Who leads in goals?'],
  standings: ['Who is on the playoff bubble?', 'What is the toughest remaining schedule?'],
  rankings: ['Who is the most overrated team in the poll?', 'Which ranked teams play this week?'],
  injuries: ['Who is the biggest name out?', 'How does that change the matchup?'],
  bettingLines: ['Which game has the closest line?', 'Where can I watch the biggest game?'],
  background: ['What is the biggest rivalry here?', 'How is he playing this season?'],
  webSearch: ['What are insiders saying on social?', 'What does this mean for the standings?'],
}

type Source = { label: string; href?: string; unverified?: boolean }

type GameCardData = {
  id: string
  league: string
  state: 'pre' | 'in' | 'post'
  status: string
  date: string
  broadcasts: string[]
  link?: string
  teams: { name: string; score?: string; isHome: boolean }[]
}

function getCards(message: UIMessage): GameCardData[] {
  const cards: GameCardData[] = []
  for (const part of getToolParts(message)) {
    if (part.state !== 'output-available') continue
    const output = part.output as { cards?: GameCardData[] } | string | undefined
    if (output && typeof output === 'object' && Array.isArray(output.cards)) {
      for (const card of output.cards) {
        if (!cards.some((c) => c.id === card.id)) cards.push(card)
      }
    }
  }
  return cards.slice(0, 4)
}

const FAVORITE_KEY = 'ask-slate:favorite'

function MiniGameCard({ card }: { card: GameCardData }) {
  const live = card.state === 'in'
  const when =
    card.state === 'pre'
      ? new Date(card.date).toLocaleString('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', minute: '2-digit' }) + ' ET'
      : card.status
  const body = (
    <>
      <div className="flex items-center justify-between gap-2 font-mono text-[9px] font-bold uppercase tracking-wider">
        <span className="text-muted-foreground">{card.league}</span>
        <span className={live ? 'flex items-center gap-1 text-primary' : 'text-muted-foreground'}>
          {live ? <span className="live-dot h-1.5 w-1.5 rounded-full bg-primary" aria-hidden="true" /> : null}
          {when}
        </span>
      </div>
      {card.teams.map((t) => (
        <div key={t.name} className="flex items-center justify-between gap-3 text-sm">
          <span className="truncate font-semibold text-foreground">{t.name}</span>
          <span className="font-mono font-bold tabular-nums text-foreground">{card.state === 'pre' ? '' : (t.score ?? '-')}</span>
        </div>
      ))}
      {card.broadcasts.length > 0 ? (
        <p className="truncate font-mono text-[10px] text-muted-foreground">{card.broadcasts.join(' · ')}</p>
      ) : null}
    </>
  )
  const className = 'flex min-w-[9.5rem] flex-1 flex-col gap-1 rounded-lg border border-border bg-background px-3 py-2 shadow-sm'
  return card.link ? (
    <a href={card.link} target="_blank" rel="noopener noreferrer" className={`${className} transition-colors hover:border-primary/40`}>
      {body}
    </a>
  ) : (
    <div className={className}>{body}</div>
  )
}

const isUnverified = (output: unknown) =>
  typeof output === 'string' && output.startsWith('I could not verify')

const hostname = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

function getToolParts(message: UIMessage) {
  return message.parts.filter(isToolUIPart)
}

function getSources(message: UIMessage): Source[] {
  const sources: Source[] = []
  const seen = new Set<string>()
  const add = (source: Source) => {
    const key = `${source.href ?? source.label}|${source.unverified ? 'u' : 'v'}`
    if (seen.has(key)) return
    seen.add(key)
    sources.push(source)
  }

  for (const part of getToolParts(message)) {
    const name = getToolName(part)
    if (part.state === 'output-error') {
      add({ label: `${name === 'webSearch' ? 'Web search' : (SOURCE_LABELS[name] ?? name)} unavailable`, unverified: true })
      continue
    }
    if (part.state !== 'output-available') continue

    if (isUnverified(part.output)) {
      add({ label: `${name === 'webSearch' ? 'Web search' : (SOURCE_LABELS[name] ?? name)} unverified`, unverified: true })
      continue
    }

    if (name === 'webSearch' && typeof part.output === 'string') {
      const urls = [...part.output.matchAll(/— (https?:\/\/\S+) \(/g)].map((m) => m[1])
      for (const url of urls.slice(0, 4)) add({ label: hostname(url), href: url })
      continue
    }

    add({ label: SOURCE_LABELS[name] ?? name })
  }
  return sources
}

function getPendingLabel(message: UIMessage | undefined) {
  if (!message || message.role !== 'assistant') return null
  const pending = getToolParts(message).find(
    (p) => p.state === 'input-streaming' || p.state === 'input-available',
  )
  if (!pending) return null
  const name = getToolName(pending)
  return ACTIVE_LABELS[name] ?? 'Working on it'
}

function getFollowUps(message: UIMessage | undefined) {
  if (!message || message.role !== 'assistant') return []
  const names = getToolParts(message).map((p) => getToolName(p))
  const picks: string[] = []
  for (const name of [...new Set(names)]) {
    for (const q of FOLLOW_UPS[name] ?? []) {
      if (!picks.includes(q)) picks.push(q)
    }
  }
  return picks.slice(0, 3)
}

const messageText = (message: UIMessage) =>
  message.parts
    .filter(isTextUIPart)
    .map((p) => p.text)
    .join('')

function friendlyError(error: Error | undefined) {
  if (!error) return null
  try {
    const parsed = JSON.parse(error.message) as { error?: string }
    if (parsed.error) return parsed.error
  } catch {
    // Not a JSON body; fall through to the generic message.
  }
  return 'That question did not go through. Try it again in a moment.'
}

export function AskSlate({ games = [] }: { games?: Game[] }) {
  const suggestions = useMemo(() => getSeasonalSuggestions(games), [games])
  const bottomRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const hydrated = useRef(false)
  const [input, setInput] = useState('')
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [favorite, setFavorite] = useState('')
  const [editingFavorite, setEditingFavorite] = useState(false)
  const favoriteRef = useRef('')

  const transport = useMemo(
    () => new DefaultChatTransport({ api: '/api/ask-slate', body: () => ({ favorite: favoriteRef.current }) }),
    [],
  )
  const { messages, sendMessage, status, setMessages, regenerate, error } = useChat({ transport })

  useEffect(() => {
    try {
      const saved = localStorage.getItem(FAVORITE_KEY) ?? ''
      favoriteRef.current = saved
      setFavorite(saved)
    } catch {
      // Storage blocked: favorites simply are not remembered.
    }
  }, [])

  const saveFavorite = (value: string) => {
    const clean = value.trim().slice(0, 40)
    favoriteRef.current = clean
    setFavorite(clean)
    setEditingFavorite(false)
    try {
      if (clean) localStorage.setItem(FAVORITE_KEY, clean)
      else localStorage.removeItem(FAVORITE_KEY)
    } catch {
      // Ignore storage errors.
    }
  }

  const isLoading = status === 'submitted' || status === 'streaming'

  // Restore the last conversation for this browser session.
  useEffect(() => {
    try {
      const stored = sessionStorage.getItem(STORAGE_KEY)
      if (stored) setMessages(JSON.parse(stored) as UIMessage[])
    } catch {
      sessionStorage.removeItem(STORAGE_KEY)
    }
    hydrated.current = true
  }, [setMessages])

  // Save once a reply has finished so partial streams are never stored.
  useEffect(() => {
    if (!hydrated.current || status !== 'ready') return
    try {
      if (messages.length === 0) sessionStorage.removeItem(STORAGE_KEY)
      else sessionStorage.setItem(STORAGE_KEY, JSON.stringify(messages.slice(-MAX_STORED_MESSAGES)))
    } catch {
      // Storage can be full or blocked; the chat still works without it.
    }
  }, [messages, status])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages, isLoading])

  const send = (text: string) => {
    const trimmed = text.trim()
    if (!trimmed || isLoading) return
    setInput('')
    sendMessage({ text: trimmed })
  }

  const handleSend = () => send(input)

  const handleSuggestion = (q: string) => send(q)

  const handleClear = () => setMessages([])

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedId(id)
      setTimeout(() => setCopiedId((current) => (current === id ? null : current)), 1500)
    } catch {
      // Clipboard access can be denied; nothing else to do.
    }
  }

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) {
      handleSend()
    }
  }

  const hasMessages = messages.length > 0
  const lastMessage = messages[messages.length - 1]
  const lastAssistant = lastMessage?.role === 'assistant' ? lastMessage : undefined
  const lastHasText = lastAssistant ? messageText(lastAssistant).length > 0 : false
  const pendingLabel = isLoading ? getPendingLabel(lastAssistant) : null
  const showProgress = isLoading && !(lastAssistant && lastHasText && !pendingLabel)
  const followUps = !isLoading && !error ? getFollowUps(lastAssistant) : []
  const errorText = friendlyError(error)

  return (
    <section className="flex h-full flex-col">
      {/* Section header */}
      <div className="mb-3 flex items-center gap-2">
        <div className="flex items-center gap-1.5">
          <Sparkles className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
          <h2 className="font-mono text-xs font-bold uppercase tracking-[0.22em] text-primary">
            Ask Ball Knowledge
          </h2>
        </div>
        <span className="h-px flex-1 bg-border" aria-hidden="true" />
        {editingFavorite ? (
          <form
            className="flex items-center gap-1"
            onSubmit={(e) => {
              e.preventDefault()
              saveFavorite(new FormData(e.currentTarget).get('favorite')?.toString() ?? '')
            }}
          >
            <input
              name="favorite"
              defaultValue={favorite}
              autoFocus
              maxLength={40}
              placeholder="Team, e.g. Lakers"
              aria-label="Favorite team"
              className="w-32 rounded-full border border-border bg-background px-2.5 py-1 font-mono text-[10px] focus:border-primary focus:outline-none"
            />
            <button type="submit" className="rounded-full border border-primary/30 px-2 py-1 font-mono text-[10px] font-semibold uppercase tracking-wider text-primary">
              Save
            </button>
          </form>
        ) : (
          <button
            type="button"
            onClick={() => setEditingFavorite(true)}
            className="flex items-center gap-1 rounded-full border border-border px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-wider text-muted-foreground transition-colors hover:border-primary/40 hover:text-primary"
            aria-label={favorite ? `Favorite team: ${favorite}. Change` : 'Set a favorite team'}
          >
            <Star className={`h-3 w-3 ${favorite ? 'fill-primary text-primary' : ''}`} aria-hidden="true" />
            {favorite || 'My team'}
          </button>
        )}
        {hasMessages ? (
          <button
            type="button"
            onClick={handleClear}
            className="flex items-center gap-1 rounded-full border border-border px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-wider text-muted-foreground transition-colors hover:border-destructive/40 hover:text-destructive"
            aria-label="Clear conversation"
          >
            <X className="h-3 w-3" />
            Clear
          </button>
        ) : null}
      </div>

      {/* Main panel */}
      <div className="data-grid relative flex flex-1 flex-col overflow-hidden rounded-xl border border-primary/20 bg-gradient-to-br from-primary/5 via-background to-background shadow-sm">

        {/* Top accent bar */}
        <div className="flex h-1 w-full overflow-hidden rounded-t-xl">
          <div className="h-full w-full bg-gradient-to-r from-primary via-primary/60 to-primary/20" />
        </div>

        {/* Signal row */}
        <div className="flex items-center justify-between border-b border-primary/10 bg-primary/[0.025] px-4 py-2.5 sm:px-5">
          <div className="flex items-center gap-2 font-mono text-[9px] font-bold uppercase tracking-[0.16em] text-muted-foreground">
            <span className="flex h-5 w-5 items-center justify-center rounded-md bg-primary/10 text-primary" aria-hidden="true">
              <CircleCheck className="h-3 w-3" />
            </span>
            Live sports context
          </div>
          <span className="flex items-center gap-1.5 font-mono text-[9px] font-bold uppercase tracking-[0.16em] text-primary">
            <span className="live-dot h-1.5 w-1.5 rounded-full bg-primary" />
            {isLoading ? 'Working' : 'Ready'}
          </span>
        </div>

        {/* Message thread */}
        <div
          className="flex max-h-[460px] min-h-[120px] flex-col gap-3 overflow-y-auto p-4 sm:p-5"
          aria-live="polite"
        >
          {!hasMessages ? (
            <div className="flex flex-col gap-4">
              {/* Empty state */}
              <div className="flex items-start gap-3">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
                  <Bot className="h-4 w-4" />
                </div>
                <div className="flex flex-col gap-1">
                  <p className="text-sm font-bold text-foreground">Sports Intelligence, live.</p>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    Scores, schedules, stats, injuries, trades — sourced live from ESPN, The Athletic, and wire services. Ask anything.
                  </p>
                </div>
              </div>
              {/* Suggested questions */}
              <div className="flex flex-wrap gap-2">
                {[...(favorite ? [`What's next for the ${favorite}?`] : []), ...suggestions].map((q) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => handleSuggestion(q)}
                    className="rounded-full border border-border bg-background px-3 py-1.5 text-left text-xs font-medium text-muted-foreground transition-colors hover:border-primary/40 hover:bg-primary/5 hover:text-primary"
                  >
                    {q}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <>
              {messages.map((msg) => {
                const text = messageText(msg)
                const isAssistant = msg.role === 'assistant'
                const sources = isAssistant ? getSources(msg) : []
                const cards = isAssistant ? getCards(msg) : []
                const isStreamingThis = isLoading && msg.id === lastMessage?.id
                if (isAssistant && !text && sources.length === 0) return null

                return (
                  <div
                    key={msg.id}
                    className={`flex gap-2.5 ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
                  >
                    {isAssistant ? (
                      <div className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
                        <Bot className="h-3.5 w-3.5" aria-hidden="true" />
                      </div>
                    ) : null}
                    <div className="flex max-w-[85%] flex-col gap-1.5">
                      {text || msg.role === 'user' ? (
                        <div
                          className={`rounded-xl px-3.5 py-2.5 text-sm leading-relaxed ${
                            msg.role === 'user'
                              ? 'bg-primary font-medium text-primary-foreground'
                              : 'border border-border bg-card text-foreground shadow-sm'
                          }`}
                        >
                          {msg.role === 'user' ? (
                            text
                          ) : (
                            <ReactMarkdown
                              components={{
                                p: ({ children }) => (
                                  <p className="mb-1.5 last:mb-0">{children}</p>
                                ),
                                strong: ({ children }) => (
                                  <strong className="font-bold text-foreground">{children}</strong>
                                ),
                                ul: ({ children }) => (
                                  <ul className="mb-1.5 ml-4 list-disc space-y-0.5">{children}</ul>
                                ),
                                ol: ({ children }) => (
                                  <ol className="mb-1.5 ml-4 list-decimal space-y-0.5">{children}</ol>
                                ),
                                li: ({ children }) => <li className="text-sm">{children}</li>,
                                a: ({ href, children }) => (
                                  <a
                                    href={href}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="text-primary underline underline-offset-2 hover:opacity-80"
                                  >
                                    {children}
                                  </a>
                                ),
                                code: ({ children }) => (
                                  <code className="rounded bg-secondary px-1 py-0.5 font-mono text-xs">
                                    {children}
                                  </code>
                                ),
                              }}
                            >
                              {text}
                            </ReactMarkdown>
                          )}
                        </div>
                      ) : null}

                      {cards.length > 0 && !isStreamingThis ? (
                        <div className="flex flex-wrap gap-2">
                          {cards.map((c) => (
                            <MiniGameCard key={c.id} card={c} />
                          ))}
                        </div>
                      ) : null}

                      {/* Source chips */}
                      {sources.length > 0 && !isStreamingThis ? (
                        <ul className="flex flex-wrap items-center gap-1.5" aria-label="Sources">
                          {sources.map((s) => {
                            const className = `inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold ${
                              s.unverified
                                ? 'border-destructive/30 bg-destructive/5 text-destructive'
                                : 'border-primary/20 bg-primary/5 text-primary'
                            }`
                            return (
                              <li key={`${s.href ?? s.label}-${s.unverified ? 'u' : 'v'}`}>
                                {s.href ? (
                                  <a
                                    href={s.href}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className={`${className} transition-opacity hover:opacity-80`}
                                  >
                                    {s.label}
                                    <ExternalLink className="h-2.5 w-2.5" aria-hidden="true" />
                                  </a>
                                ) : (
                                  <span className={className}>
                                    {s.unverified ? (
                                      <AlertCircle className="h-2.5 w-2.5" aria-hidden="true" />
                                    ) : (
                                      <Check className="h-2.5 w-2.5" aria-hidden="true" />
                                    )}
                                    {s.label}
                                  </span>
                                )}
                              </li>
                            )
                          })}
                        </ul>
                      ) : null}

                      {/* Copy and retry */}
                      {isAssistant && text && !isStreamingThis ? (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => handleCopy(msg.id, text)}
                            className="flex items-center gap-1 rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-muted-foreground transition-colors hover:bg-primary/5 hover:text-primary"
                            aria-label="Copy answer"
                          >
                            {copiedId === msg.id ? (
                              <Check className="h-3 w-3" aria-hidden="true" />
                            ) : (
                              <Copy className="h-3 w-3" aria-hidden="true" />
                            )}
                            {copiedId === msg.id ? 'Copied' : 'Copy'}
                          </button>
                          {msg.id === lastMessage?.id ? (
                            <button
                              type="button"
                              onClick={() => regenerate()}
                              className="flex items-center gap-1 rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-muted-foreground transition-colors hover:bg-primary/5 hover:text-primary"
                              aria-label="Regenerate answer"
                            >
                              <RotateCw className="h-3 w-3" aria-hidden="true" />
                              Retry
                            </button>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  </div>
                )
              })}

              {showProgress && (
                <div className="flex justify-start gap-2.5" role="status">
                  <div className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
                    <Bot className="h-3.5 w-3.5" aria-hidden="true" />
                  </div>
                  <div className="flex items-center gap-2 rounded-xl border border-border bg-card px-3.5 py-2.5 shadow-sm">
                    <span className="flex items-center gap-1" aria-hidden="true">
                      <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-primary [animation-delay:0ms]" />
                      <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-primary [animation-delay:150ms]" />
                      <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-primary [animation-delay:300ms]" />
                    </span>
                    <span className="font-mono text-[11px] font-semibold text-muted-foreground">
                      {pendingLabel ?? 'Thinking'}…
                    </span>
                  </div>
                </div>
              )}

              {errorText && !isLoading && (
                <div className="flex items-center gap-2 rounded-xl border border-destructive/30 bg-destructive/5 px-3.5 py-2.5 text-xs text-destructive">
                  <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span className="flex-1">{errorText}</span>
                  <button
                    type="button"
                    onClick={() => regenerate()}
                    className="flex items-center gap-1 rounded-full border border-destructive/30 px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-wider transition-colors hover:bg-destructive/10"
                  >
                    <RotateCw className="h-3 w-3" aria-hidden="true" />
                    Retry
                  </button>
                </div>
              )}

              {followUps.length > 0 && (
                <div className="flex flex-wrap gap-2 pl-8">
                  {followUps.map((q) => (
                    <button
                      key={q}
                      type="button"
                      onClick={() => send(q)}
                      className="rounded-full border border-border bg-background px-3 py-1.5 text-left text-xs font-medium text-muted-foreground transition-colors hover:border-primary/40 hover:bg-primary/5 hover:text-primary"
                    >
                      {q}
                    </button>
                  ))}
                </div>
              )}
              <div ref={bottomRef} />
            </>
          )}
        </div>

        {/* Input bar */}
        <div className="border-t border-border bg-background/80 p-3 backdrop-blur sm:p-4">
          <div className="flex gap-2">
            <input
              ref={inputRef}
              type="text"
              placeholder="Ask about any game, player, trade, or stat..."
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={onKeyDown}
              disabled={isLoading}
              maxLength={MAX_INPUT_LENGTH}
              className="flex-1 rounded-full border border-border bg-background px-4 py-2 text-sm placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20 disabled:opacity-50"
              aria-label="Ask Ball Knowledge a question"
            />
            <button
              type="button"
              onClick={handleSend}
              disabled={isLoading || !input.trim()}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground transition-all hover:bg-primary/90 hover:shadow-lg disabled:opacity-40"
              aria-label="Send"
            >
              <Send className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>
    </section>
  )
}
