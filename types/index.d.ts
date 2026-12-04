export type Limit = { percent: number; resetsAt?: string }

export type Gauges = {
  context?: number
  fiveHour?: Limit
  sevenDay?: Limit
  cacheExpiresAt?: number
  cacheTtl?: '5m' | '1h'
  recacheTokens?: number
  /** Share of the last main turn's input read from the cache, 0 to 100. */
  lastHitPercent?: number
}

declare module 'claude-code' {
  interface PluginState {
    'prompt-bar': {
      gauges: Gauges
      now: number
      busy: 'sharpen' | 'elevate' | null
      undoText: string | null
    }
  }
}
