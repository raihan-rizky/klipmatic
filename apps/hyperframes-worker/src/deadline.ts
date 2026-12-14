export class JobExecutionTimeout extends Error {
  readonly code = 'JOB_EXECUTION_TIMEOUT'
}

export class RenderCleanupError extends Error {
  readonly code = 'RENDER_CLEANUP_TIMEOUT'
}

export async function runRenderAttempt<T>(
  budgetMs: number, work: (signal: AbortSignal) => Promise<T>, cancellation?: AbortSignal,
): Promise<T> {
  const deadline = new AbortController()
  const signal = cancellation ? AbortSignal.any([deadline.signal, cancellation]) : deadline.signal
  signal.throwIfAborted()
  if (budgetMs <= 0) throw new JobExecutionTimeout('The render attempt deadline elapsed.')

  const timeout = setTimeout(() => deadline.abort(new JobExecutionTimeout('The render attempt deadline elapsed.')), budgetMs)
  let onAbort: () => void = () => {}
  let cleanupTimer: ReturnType<typeof setTimeout> | undefined
  const interrupted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
  })
  const running = Promise.resolve().then(() => {
    signal.throwIfAborted()
    return work(signal)
  })
  try {
    return await Promise.race([running, interrupted])
  } catch (error) {
    if (!signal.aborted) throw error
    await Promise.race([
      running.catch(() => undefined),
      new Promise<never>((_, reject) => {
        cleanupTimer = setTimeout(() => reject(new RenderCleanupError('Render cancellation did not settle.')), 15_000)
      }),
    ])
    throw signal.reason
  } finally {
    clearTimeout(timeout)
    clearTimeout(cleanupTimer)
    signal.removeEventListener('abort', onAbort)
  }
}
