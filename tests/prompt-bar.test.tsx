import { expect, mock, test } from 'claude-code/testing'
import type { On, SessionMeasureInput } from 'claude-code'

import { clean, level, ringSvg } from '../hooks/register'

const BAND = {
  plugin: 'prompt-bar',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 10,
    bodyColumns: 120,
    scroll: { offset: 0, bodyRows: 10 },
    view: {},
  },
} as const

const T0 = 1_800_000_000_000

const MEASURE: SessionMeasureInput = {
  context: { tokens: 84_000, window: 200_000, percent: 42 },
  rateLimits: [
    { kind: 'five_hour', percentUsed: 73.5, resetsAt: new Date(T0 + 2 * 3600_000).toISOString() },
    { kind: 'seven_day', percentUsed: 12 },
  ],
  promptCache: { isWarm: true, expiresAt: T0 + 41 * 60_000, ttl: '1h', recacheTokens: 180_000 },
  changed: ['context', 'rateLimits', 'promptCache'],
} as SessionMeasureInput

// Stands in for the engine beneath the mod: the draft box, the model, the usage figures.
function engine(on: On, draft: { text: string }, reply = 'SHARPENED PROMPT', usageFails = false) {
  const calls: { prompt: string; system: string }[] = []
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.usage', () => {
    if (usageFails) throw new Error('usage unavailable')
    return { value: { startedAt: T0, context: { window: 200_000 }, rateLimits: [] } }
  })
  on('session.measure', (_, e) => ({ changed: e.changed }))
  on('prompt.read', () => ({ value: { text: draft.text, cursor: draft.text.length } }))
  on('prompt.fill', (_, e) => {
    draft.text = e.text
    return { isFilled: true }
  })
  on('model.complete', (_, e) => {
    calls.push({ prompt: String(e.prompt), system: String(e.system) })
    const usage = { input_tokens: 10, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
    return { value: { isAnswered: true, text: reply, usage, model: 'sonnet' } } as never
  })
  on('ui.toast', () => ({ value: undefined }))
  return calls
}

test('the band shows rings, reset time and a warm cache on every surface', async ($, on) => {
  const clock = mock.clock(on, { now: T0 })
  engine(on, { text: '' })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.session.measure(MEASURE)

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    expect((await ui.find({ type: 'Text', text: /Ctx/ }))?.text).toContain('42%')
    expect((await ui.find({ type: 'Text', text: /5h/ }))?.text).toContain('74% ↻ 2h')
    expect((await ui.find({ type: 'Text', text: /7d/ }))?.text).toContain('12%')
    expect((await ui.find({ type: 'Text', text: /Warm/ }))?.text).toContain('Warm 41m')
    // A ring: a glyph on the terminal, an Svg elsewhere.
    if (surface === 'terminal') expect(await ui.find({ type: 'Text', text: '◑' })).toBeDefined()
    else expect(await ui.find({ type: 'Svg' })).toBeDefined()
    await ui.unmount()
  }

  // An hour later the cache has expired: the band says what resuming costs.
  await clock.advance(60 * 60_000)
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /Cold/ }))?.text).toContain('Cold 180k to re-read')
  await ui.unmount()
})

test('Sharpen rewrites the draft with recent context, and Undo puts it back', async ($, on) => {
  mock.clock(on, { now: T0 })
  const draft = { text: 'fix the login bug' }
  const calls = engine(on, draft)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  for (const surface of ['terminal', 'desktop'] as const) {
    draft.text = 'fix the login bug'
    const ui = await $.ui.mount({ ...BAND, surface })
    await ui.press({ key: 'sharpen' })
    expect(draft.text).toBe('SHARPENED PROMPT')
    await ui.press({ key: 'undo' })
    expect(draft.text).toBe('fix the login bug')
    await ui.unmount()
  }

  expect(calls.length).toBe(2)
  expect(calls[0]?.prompt).toContain('fix the login bug')
  expect(calls[0]?.system).toContain('sharper, not bigger')
})

test('Elevate uses its own instructions', async ($, on) => {
  mock.clock(on, { now: T0 })
  const draft = { text: 'add a dark mode' }
  const calls = engine(on, draft, 'ELEVATED PROMPT')
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await ui.press({ key: 'elevate' })
  expect(draft.text).toBe('ELEVATED PROMPT')
  expect(calls[0]?.system).toContain('Raise the ambition')
  await ui.unmount()
})

test('an empty draft calls no model', async ($, on) => {
  mock.clock(on, { now: T0 })
  const calls = engine(on, { text: '   ' })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await ui.press({ key: 'sharpen' })
  expect(calls.length).toBe(0)
  await ui.unmount()
})

test('rings go blue, then orange from 50%, then red from 80%', async () => {
  expect([0, 49.9, 50, 79.9, 80, 100].map(level)).toEqual(['low', 'low', 'mid', 'mid', 'high', 'high'])
})

// The figures a measurement carries, with the parts a test changes.
const measured = (rateLimits: SessionMeasureInput['rateLimits'], context?: number, promptCache = MEASURE.promptCache) =>
  ({ ...MEASURE, context: { window: 200_000, percent: context }, rateLimits, promptCache }) as SessionMeasureInput

// A metric's ring: the first child of the Box keyed by the metric.
const ringOf = async (ui: { find: (q: { type: string; key: string }) => Promise<{ children: unknown[] } | undefined> }, key: string) =>
  ((await ui.find({ type: 'Box', key }))?.children[0] as { props: Record<string, unknown> } | undefined)?.props

const inTwoHours = new Date(T0 + 2 * 3600_000).toISOString()

test('0%, past 100% and a missing or broken reading each draw sensibly', async ($, on) => {
  mock.clock(on, { now: T0 })
  engine(on, { text: '' })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.session.measure(
    measured([{ kind: 'five_hour', percentUsed: 112, resetsAt: inTwoHours }, { kind: 'seven_day', percentUsed: Number.NaN }], 0),
  )

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    expect((await ui.find({ type: 'Text', text: /Ctx/ }))?.text).toContain('Ctx 0%')
    // Past the limit: the real figure, the reset inline, the ring full.
    expect((await ui.find({ type: 'Text', text: /5h/ }))?.text).toContain('5h 112% ↻ 2h')
    expect((await ui.find({ type: 'Text', text: /7d/ }))?.text).toContain('7d –')
    await ui.unmount()
  }

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect((await ringOf(ui, '5h'))?.alt).toBe('5-hour limit: 112% used, limit reached, resets in 2h')
  expect((await ringOf(ui, '7d'))?.alt).toBe('7-day limit: no reading yet')
  await ui.unmount()
})

test('a low limit keeps its reset time in the tooltip, not inline', async ($, on) => {
  mock.clock(on, { now: T0 })
  engine(on, { text: '' })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.session.measure(measured([{ kind: 'five_hour', percentUsed: 20, resetsAt: inTwoHours }], 21))

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /5h/ }))?.text).not.toContain('↻')
  const ring = await ringOf(ui, '5h')
  expect(ring?.alt).toBe('5-hour limit: 20% used, resets in 2h')
  expect(String(ring?.source)).toContain('<title>5-hour limit: 20% used, resets in 2h</title>')
  // The cache's TTL and hit rate live in its tooltip too.
  expect((await ui.find({ type: 'Text', text: /Cache/ }))?.text).toContain('Cache Warm 41m')
  expect((await ringOf(ui, 'cache'))?.alt).toBe('Prompt cache: warm for 41m more of its 1h')
  await ui.unmount()
})

test('a narrow band drops inline details but keeps them in the alt text', async ($, on) => {
  mock.clock(on, { now: T0 })
  engine(on, { text: '' })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.session.measure(measured([{ kind: 'five_hour', percentUsed: 73.5, resetsAt: inTwoHours }], 42))

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface, props: { ...BAND.props, bodyColumns: 60 } })
    expect((await ui.find({ type: 'Text', text: /5h/ }))?.text).not.toContain('↻')
    await ui.unmount()
  }
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop', props: { ...BAND.props, bodyColumns: 60 } })
  expect((await ringOf(ui, '5h'))?.alt).toContain('resets in 2h')
  await ui.unmount()
})

test('a failed usage read at start still draws the band, with no readings', async ($, on) => {
  mock.clock(on, { now: T0 })
  engine(on, { text: '' }, 'unused', true)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /Ctx/ }))?.text).toContain('Ctx –')
  expect((await ui.find({ type: 'Text', text: /Cache/ }))?.text).toContain('Cache –')
  await ui.unmount()
})

test('the ring clamps its arc and escapes its tooltip', async () => {
  const full = 2 * Math.PI * 6
  expect(ringSvg(150, '#000', 'x')).toContain(`stroke-dasharray="${full.toFixed(2)} ${full.toFixed(2)}"`)
  expect(ringSvg(0, '#000', 'x')).not.toContain('stroke-dasharray')
  expect(ringSvg(10, '#000', '<b> & "q"')).toContain('<title>&#60;b&#62; &#38; &#34;q&#34;</title>')
  expect([undefined, Number.NaN, Number.POSITIVE_INFINITY, -5, 42].map(clean)).toEqual([undefined, undefined, undefined, 0, 42])
})
