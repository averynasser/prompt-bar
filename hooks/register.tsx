import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, SessionPromptCache, SessionRateLimit } from 'claude-code'

import type { Gauges, Limit } from '../types'

const gauges = atom({ plugin: 'prompt-bar', key: 'gauges' } as const, {})
const now = atom({ plugin: 'prompt-bar', key: 'now' } as const, 0)
const busy = atom({ plugin: 'prompt-bar', key: 'busy' } as const, null)
const undoText = atom({ plugin: 'prompt-bar', key: 'undoText' } as const, null)

// The rewrite model: a quick, capable one so a press stays cheap against the limits.
const REWRITE_MODEL = 'sonnet'

const RULES = `You rewrite a draft prompt that a person is about to send to Claude Code, an AI coding agent working in their project.
Reply with the rewritten prompt only: no preamble, no explanation, no code fence around it.
Write in the same language as the draft. Keep the person's intent and voice.
Use the recent conversation only to fill in context the draft leaves implicit; never invent facts about the project.`

const MODES = {
  sharpen: `Make the draft sharper, not bigger. Do not add features or widen the scope.
1. State the goal plainly and what "done" looks like (how to check it).
2. Add the constraints and context the recent conversation makes clear but the draft leaves out (files, names, decisions already taken).
3. End with a short list headed "Questions to settle first:" naming what the agent would otherwise have to guess. Leave the list out if nothing is unclear.`,
  elevate: `Raise the ambition of the draft while keeping it one coherent task.
Propose the stronger version: a higher quality bar, the edge cases worth handling, tests or verification, and the one or two improvements a senior engineer would add.
State the goal and what "done" looks like. Do not pile on unrelated features; every addition must serve the draft's goal.`,
} as const

type Exchange = { user: string; answer: string }

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text)

function limitOf(limits: readonly SessionRateLimit[], kind: string): Limit | undefined {
  const found = limits.find(l => l.kind === kind)
  return found && { percent: found.percentUsed, resetsAt: found.resetsAt }
}

function cacheOf(cache: SessionPromptCache | undefined): Partial<Gauges> {
  return {
    cacheExpiresAt: cache?.expiresAt,
    cacheTtl: cache?.ttl,
    recacheTokens: cache?.recacheTokens,
  }
}

export function tokens(n: number): string {
  return n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : `${n}`
}

export function duration(ms: number): string {
  const minutes = Math.max(0, Math.ceil(ms / 60_000))
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  return hours < 24 ? `${hours}h${minutes % 60 ? `${minutes % 60}m` : ''}` : `${Math.floor(hours / 24)}d${hours % 24}h`
}

// Severity scale, blue (plenty left) to orange to red (nearly spent); the number beside it carries the meaning.
export function level(percent: number): 'low' | 'mid' | 'high' {
  return percent >= 80 ? 'high' : percent >= 50 ? 'mid' : 'low'
}

// Each passes 3:1 against white and against the dark band, so the ring reads in either theme.
const HEX = { low: '#3B82F6', mid: '#EA580C', high: '#EF4444' } as const
const TRACK = '#8884'

/** A percentage the band can draw: undefined for no reading, else finite and never below 0. */
export function clean(percent: number | undefined): number | undefined {
  return percent === undefined || !Number.isFinite(percent) ? undefined : Math.max(0, percent)
}

export function ringSvg(percent: number, color: string, title: string): string {
  const r = 6
  const c = 2 * Math.PI * r
  const filled = (Math.min(100, Math.max(0, percent)) / 100) * c
  const arc = filled > 0 ? `<circle cx="8" cy="8" r="${r}" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-dasharray="${filled.toFixed(2)} ${c.toFixed(2)}" transform="rotate(-90 8 8)"/>` : ''
  const safe = title.replace(/[<&>"]/g, ch => `&#${ch.charCodeAt(0)};`)
  return `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16"><title>${safe}</title><circle cx="8" cy="8" r="${r}" fill="none" stroke="${TRACK}" stroke-width="2"/>${arc}</svg>`
}

// The terminal has no Svg: a quarter-step circle glyph stands in for the ring.
export function ringGlyph(percent: number): string {
  return ['○', '◔', '◑', '◕', '●'][Math.min(4, Math.max(0, Math.round(percent / 25)))] ?? '●'
}

// shortcut: kept in memory, so a mod reload forgets the recent turns; move to $.state if that matters.
const recent: Exchange[] = []
let lastPrompt = ''

async function rewrite($: EngineInterface, mode: keyof typeof MODES) {
  if ((await read($, busy)) !== null) return
  const { text } = await $.prompt.read()
  if (!text.trim()) {
    $.ui.toast('Type a draft in the prompt box first.')
    return
  }

  await update($, busy, () => mode)
  try {
    const history = recent
      .map(x => `Person: ${clip(x.user, 1500)}\nClaude: ${clip(x.answer, 1500)}`)
      .join('\n\n')
    const r = await $.model.complete({
      model: REWRITE_MODEL,
      system: `${RULES}\n\n${MODES[mode]}`,
      prompt: `${history ? `Recent conversation:\n${history}\n\n` : ''}Draft to rewrite:\n${text}`,
      maxTokens: 2048,
      timeoutMs: 90_000,
    })
    if (!r.isAnswered) {
      $.ui.toast(`Rewrite failed (${r.reason}). Your draft is unchanged.`)
      return
    }
    // The draft may have changed while the model ran: never overwrite newer typing.
    if ((await $.prompt.read()).text !== text) {
      $.ui.toast('You edited the draft meanwhile, so it was left as is.')
      return
    }
    const filled = await $.prompt.fill({ text: r.text.trim(), mode: 'replace' })
    if (filled.isFilled) await update($, undoText, () => text)
    else $.ui.toast('Could not put the rewrite in the prompt box.')
  } finally {
    await update($, busy, () => null)
  }
}

async function tick($: EngineInterface) {
  const t = await $.clock.now()
  await update($, now, () => t)
}

async function measure($: EngineInterface) {
  const u = await $.session.usage()
  await update($, gauges, g => ({
    ...g,
    context: u.context.percent,
    fiveHour: limitOf(u.rateLimits, 'five_hour'),
    sevenDay: limitOf(u.rateLimits, 'seven_day'),
    ...cacheOf(u.promptCache),
  }))
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const result = await next(e)
    await tick($)
    // No reading yet is a state the band draws ("–"), so a failed read only waits for session.measure.
    await measure($).catch(() => undefined)
    // Redraws the countdowns; the figures themselves arrive with session.measure.
    $.clock.every(30_000, () => tick($))
    return result
  })

  on('session.measure', async ($, e, next) => {
    await update($, gauges, g => ({
      ...g,
      context: e.context.percent,
      fiveHour: limitOf(e.rateLimits, 'five_hour') ?? g.fiveHour,
      sevenDay: limitOf(e.rateLimits, 'seven_day') ?? g.sevenDay,
      ...cacheOf(e.promptCache),
    }))
    await tick($)
    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    if (!e.isMeta && !e.command) lastPrompt = e.text
    await update($, undoText, () => null)
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) {
      if (lastPrompt) {
        recent.push({ user: lastPrompt, answer: e.answer })
        if (recent.length > 3) recent.shift()
      }
      const u = e.usage
      const total = u ? u.input_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens : 0
      if (u && total > 0) {
        await update($, gauges, g => ({ ...g, lastHitPercent: Math.round((u.cache_read_input_tokens / total) * 100) }))
      }
    }
    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)

    const elements = $.ui.resolve(e)
    const { Box, Button, Text } = elements
    // The terminal draws no Svg, whatever its table holds: a glyph stands in there.
    const Svg = e.surface !== 'terminal' && 'Svg' in elements ? elements.Svg : null
    const g = await read($, gauges)
    const at = await read($, now)
    const working = await read($, busy)
    const undo = await read($, undoText)

    // Narrow band: inline details go, the ring's tooltip and alt text still carry them.
    const isCompact = e.props.bodyColumns < 80

    // One metric: ring, dim label, bold value, and a dim detail only where it changes what to do.
    // `fill` drives the ring, `severity` its color; `alt` holds everything, inline or not.
    const metric = (key: string, label: string, fill: number | undefined, severity: number, value: string, detail: string, alt: string) => {
      const color = fill === undefined ? TRACK : HEX[level(severity)]
      return (
        <Box key={key} flexDirection="row" alignItems="center" gap="xs">
          {Svg ? (
            <Svg source={ringSvg(fill ?? 0, color, alt)} alt={alt} width={16} height={16} isInteractive />
          ) : (
            <Text color={color}>{fill === undefined ? '○' : ringGlyph(fill)}</Text>
          )}
          <Text wrap="truncate">
            <Text dimColor>{label} </Text>
            <Text bold tabular>{value}</Text>
            {detail && !isCompact ? <Text dimColor tabular> {detail}</Text> : null}
          </Text>
        </Box>
      )
    }

    const usage = (key: string, label: string, name: string, raw: number | undefined, resetsAt?: string) => {
      const percent = clean(raw)
      if (percent === undefined) return metric(key, label, undefined, 0, '–', '', `${name}: no reading yet`)
      const reset = resetsAt ? Date.parse(resetsAt) - at : NaN
      const resetIn = Number.isFinite(reset) && reset > 0 ? duration(reset) : ''
      const shown = `${Math.round(percent)}%`
      // The reset time matters once the limit is in sight; before that it waits in the tooltip.
      const detail = resetIn && level(percent) !== 'low' ? `↻ ${resetIn}` : ''
      const state = percent >= 100 ? ', limit reached' : ''
      return metric(key, label, percent, percent, shown, detail, `${name}: ${shown} used${state}${resetIn ? `, resets in ${resetIn}` : ''}`)
    }

    const ttlMs = g.cacheTtl === '5m' ? 5 * 60_000 : 60 * 60_000
    const left = g.cacheExpiresAt === undefined ? 0 : g.cacheExpiresAt - at
    const hit = g.lastHitPercent === undefined ? '' : `, last turn ${g.lastHitPercent}% cached`
    const reread = g.recacheTokens ? tokens(g.recacheTokens) : ''
    const cache =
      g.cacheTtl === undefined
        ? metric('cache', 'Cache', undefined, 0, '–', '', 'Prompt cache: no request yet')
        : left > 0
          ? (() => {
              const remaining = Math.min(100, (left / ttlMs) * 100)
              return metric('cache', 'Cache', remaining, 100 - remaining, `Warm ${duration(left)}`, '', `Prompt cache: warm for ${duration(left)} more of its ${g.cacheTtl}${hit}`)
            })()
          : metric('cache', 'Cache', 0, 100, 'Cold', reread ? `${reread} to re-read` : '', `Prompt cache: cold${reread ? `, the next message re-reads ${reread} tokens` : ''}${hit}`)

    return (
      <Box flexDirection="row" flexWrap="wrap" alignItems="center" columnGap="lg" rowGap="xs">
        <Box key="metrics" flexDirection="row" flexWrap="wrap" alignItems="center" columnGap="md" rowGap="xs">
          {usage('ctx', 'Ctx', 'Context window', g.context)}
          {usage('5h', '5h', '5-hour limit', g.fiveHour?.percent, g.fiveHour?.resetsAt)}
          {usage('7d', '7d', '7-day limit', g.sevenDay?.percent, g.sevenDay?.resetsAt)}
          {cache}
        </Box>
        {/* flexGrow keeps the actions pinned right, on this row or, when narrow, their own. */}
        <Box key="actions" flexDirection="row" flexGrow={1} justifyContent="flex-end" alignItems="center" gap="xs">
          {undo !== null && !working ? (
            <Button
              key="undo"
              label="Undo"
              hotkey="u"
              dimColor
              onPress={async () => {
                await $.prompt.fill({ text: undo, mode: 'replace' })
                await update($, undoText, () => null)
              }}
            />
          ) : null}
          <Button key="sharpen" label="Sharpen" hotkey="s" variant="secondary" onPress={() => rewrite($, 'sharpen')}>
            <Text color="#60A5FA">◆</Text> {working === 'sharpen' ? 'Sharpening…' : 'Sharpen'}
          </Button>
          <Button key="elevate" label="Elevate" hotkey="e" variant="primary" onPress={() => rewrite($, 'elevate')}>
            <Text color="#FBBF24">✦</Text> {working === 'elevate' ? 'Elevating…' : 'Elevate'}
          </Button>
        </Box>
      </Box>
    )
  })
}
