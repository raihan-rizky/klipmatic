export interface FrameThrottle {
  request(): void
  force(): void
  cancel(): void
}

export function createFrameThrottle(
  draw: () => void,
  options?: {
    minIntervalMs?: number
    now?: () => number
    schedule?: (callback: () => void, delayMs: number) => () => void
  },
): FrameThrottle {
  const minIntervalMs = options?.minIntervalMs ?? 33
  const now = options?.now ?? (() => performance.now())
  const schedule = options?.schedule ??
    ((callback: () => void, delayMs: number) => {
      const handle = setTimeout(callback, delayMs)
      return () => clearTimeout(handle)
    })
  let lastDrawAt: number | null = null
  let cancelPending: (() => void) | null = null

  const clearPending = () => {
    cancelPending?.()
    cancelPending = null
  }

  return {
    request() {
      const time = now()
      if (lastDrawAt === null || time - lastDrawAt >= minIntervalMs) {
        clearPending()
        lastDrawAt = time
        draw()
        return
      }
      if (cancelPending !== null) return
      const remaining = lastDrawAt + minIntervalMs - time
      cancelPending = schedule(() => {
        cancelPending = null
        lastDrawAt = now()
        draw()
      }, remaining)
    },
    force() {
      clearPending()
      lastDrawAt = now()
      draw()
    },
    cancel() {
      clearPending()
    },
  }
}
