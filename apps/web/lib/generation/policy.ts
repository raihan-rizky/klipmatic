export const durations = [10, 15, 30] as const
type Duration = typeof durations[number]

export const permissions = {
  personalKeys: 'Generasi dengan API key pribadi',
  access: 'Akses editor', generate: 'Generasi video', edit: 'Edit dengan prompt',
  manual: 'Edit manual', preview: 'Pratinjau', export: 'Ekspor MP4',
  history: 'Riwayat tersimpan', download: 'Unduh video',
}

export const tierFields = {
  videos: ['Video per bulan', 1, 100000],
  tokens: ['Token edit per video', 1, 1000000000],
  prompt: ['Karakter prompt video', 1, 4000],
  layerPrompt: ['Karakter prompt lapisan', 1, 4000],
  images: ['Gambar referensi', 1, 5],
  imageMiB: ['MiB per gambar', 1, 10],
} as const

export const sharedFields = {
  cap: ['Video per bulan', 1, 100000],
  threshold: ['Peringatan pada video ke', 1, 100000],
  resetDay: ['Tanggal reset', 1, 28],
} as const
export const timeoutFields = {
  generationTimeoutMinutes: ['Percobaan generasi (menit)', 1, 120],
  providerIdleTimeoutMinutes: ['Tanpa data dari model (menit)', 1, 120],
  providerResponseTimeoutMinutes: ['Total per respons model (menit)', 1, 120],
} as const
export const resources = {
  oneTimeMinutes: ['Masa berlaku key sekali pakai (menit)', 1, 120],
  projectMiB: ['MiB per proyek', 1, 300],
  userMiB: ['MiB per pengguna', 1, 1000000],
  sharedMiB: ['MiB seluruh pengguna', 1, 1000000],
  burst: ['Permintaan AI per pengguna per menit', 1, 120],
  networkBurst: ['Permintaan AI per jaringan per menit', 1, 600],
  signupBurst: ['Pendaftaran per jaringan per menit', 1, 60],
  concurrency: ['Pekerjaan AI bersamaan', 1, 3],
  warmup: ['Pratinjau yang disiapkan', 0, 10],
} as const
export const costs = {
  vps: ['VPS (Rp)', 0, 1000000000],
  ai: ['Langganan AI (Rp)', 0, 1000000000],
  proxy: ['Proksi (Rp)', 0, 1000000000],
  included: ['Video dalam langganan', 1, 100000],
  seconds: ['Durasi acuan (detik)', 1, 3600],
} as const
const numbers = { ...sharedFields, ...timeoutFields, ...resources, ...costs }
export type Tier = Record<keyof typeof permissions, boolean> & Record<keyof typeof tierFields, number> & {
  duration: Duration
  durations: Duration[]
  edits: number | null
}
export type Settings = Record<keyof typeof numbers, number> & {
  guest: Tier
  registered: Tier
  zone: string
  openai_compat: boolean
  gemini: boolean
  anthropic_compat: boolean
  alerts: boolean
  generate: boolean
  edit: boolean
}
export type OperatorState = {
  personalVideos: number
  personalCalls: number
  personalTokens: number
  personalEstimated: number
  personalRefused: number
  operatorVideos: number
  version: number
  updated: string
  ends: string
  settings: Settings
  completed: number
  held: number
  calls: number
  edits: number
  tokens: number
  estimated: number
  refused: number
  proxyBytes: number
  storage: number
  workers: number
  enabled: boolean
  history: { version: number; changed: string; before: Settings; after: Settings }[]
  alerts: { id: string; period: string; completed: number; threshold: number; cap: number }[]
}

type Fields = Record<string, readonly [string, number, number]>
function checkFields(value: unknown, fields: Fields, flags: string[], extra: string[]) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'Format pengaturan tidak valid.'
  const input = value as Record<string, unknown>
  const keys = [...Object.keys(fields), ...flags, ...extra]
  if (Object.keys(input).length !== keys.length || keys.some(key => !Object.hasOwn(input, key)) ||
      flags.some(key => typeof input[key] !== 'boolean')) return 'Periksa nama dan jenis pengaturan.'
  for (const [key, [name, min, max]] of Object.entries(fields)) {
    const n = input[key]
    if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < min || n > max) return name + ' harus antara ' + min + ' dan ' + max + '.'
  }
}

export function policyError(value: unknown): string | undefined {
  const invalid = checkFields(value, numbers, ['alerts', 'generate', 'edit', 'openai_compat', 'gemini', 'anthropic_compat'], ['zone', 'guest', 'registered'])
  if (invalid) return invalid
  const data = value as Settings
  if (data.alerts && data.threshold > data.cap) return 'Peringatan harus dalam batas bulanan.'
  if (data.providerIdleTimeoutMinutes > data.providerResponseTimeoutMinutes ||
      data.providerResponseTimeoutMinutes > data.generationTimeoutMinutes) {
    return 'Batas tanpa data tidak boleh melebihi batas respons model. Batas respons tidak boleh melebihi batas generasi.'
  }
  if (data.projectMiB > data.userMiB || data.userMiB > data.sharedMiB) return 'Batas proyek, pengguna, dan total harus berurutan.'
  if (typeof data.zone !== 'string' || !/^(UTC|[A-Za-z_]+(?:\/[A-Za-z_+0-9-]+)+)$/.test(data.zone)) return 'Zona waktu tidak valid.'
  try { new Intl.DateTimeFormat('id', { timeZone: data.zone }) }
  catch { return 'Zona waktu tidak dikenal.' }
  for (const tier of [data.guest, data.registered]) {
    const problem = checkFields(tier, tierFields, Object.keys(permissions), ['duration', 'durations', 'edits'])
    if (problem) return problem
    if (tier.edits !== null && (!Number.isSafeInteger(tier.edits) || tier.edits < 1 || tier.edits > 1000000)) return 'Periksa jumlah edit per video.'
    if (!Array.isArray(tier.durations) || new Set(tier.durations).size !== tier.durations.length ||
        !tier.durations.includes(tier.duration) || !tier.durations.every(n => durations.includes(n))) return 'Aktifkan durasi awal yang dipilih.'
  }
}
