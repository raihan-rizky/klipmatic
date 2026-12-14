const fields = new Set([
  'job_id', 'job_type', 'project_id', 'worker_id', 'attempt', 'phase', 'status', 'reason',
  'duration_ms', 'queue_wait_ms', 'timeout_sec', 'wait_minute', 'feature_limit', 'available_slots',
  'active_count', 'retry_at', 'error_code', 'error_class',
])

export function writeWorkerEvent(
  service: 'render-worker' | 'renderer', level: 'INFO' | 'WARN' | 'ERROR', event: string,
  values: Record<string, unknown> = {},
): void {
  const safe = Object.fromEntries(Object.entries(values).filter(([key, value]) =>
    fields.has(key) && ((typeof value === 'number' && Number.isFinite(value)) ||
      (typeof value === 'string' && /^[A-Za-z0-9_.:+-]{1,128}$/.test(value))),
  ))
  const line = JSON.stringify({ timestamp: new Date().toISOString(), service, level, event, ...safe }) + '\n'
  const output = level === 'INFO' ? process.stdout : process.stderr
  output.write(line)
}
