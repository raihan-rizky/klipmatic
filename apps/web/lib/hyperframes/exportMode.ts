export type HyperframeExportMode = 'legacy' | 'browser' | 'paused'

export function hyperframeExportMode(): HyperframeExportMode {
  const mode = process.env.HYPERFRAMES_EXPORT_MODE ?? 'browser'
  return mode === 'legacy' || mode === 'browser' ? mode : 'paused'
}
