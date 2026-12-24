import type { ErrorCode } from '@klipmatic/shared'

const MESSAGES: Record<ErrorCode, string> = {
  SOURCE_UNSUPPORTED:
    'Tempel satu link video dari YouTube, TikTok, Instagram, Facebook, X, Vimeo, atau Google Drive.',
  SOURCE_BLOCKED: 'Platform menolak akses ke video ini.',
  SOURCE_UNAVAILABLE:
    'Video tidak dapat diakses. Pastikan videonya masih ada dan tidak disetel privat.',
  SOURCE_GEOBLOCKED: 'Video ini dibatasi untuk wilayah tertentu sehingga tidak bisa kami proses.',
  SOURCE_AGE_RESTRICTED: 'Video ini punya batasan usia dan tidak bisa kami proses.',
  SOURCE_TOO_LONG: 'Durasi video melebihi batas maksimum 4 jam.',
  TRANSCRIBE_FAILED: 'Transkripsi video belum berhasil.',
  BYOK_INVALID: 'API key kamu ditolak provider. Periksa kembali di halaman Pengaturan.',
  LLM_BAD_OUTPUT:
    'AI memberi jawaban yang tidak bisa kami baca. Coba pilih model lain di Pengaturan.',
  NO_HIGHLIGHTS: 'Belum ada bagian transkrip yang cukup panjang untuk dijadikan klip.',
  WORKER_LOST: 'Proses terputus sebelum selesai.',
  QUEUE_WAIT_TIMEOUT: 'Waktu tunggu antrean habis.',
  JOB_EXECUTION_TIMEOUT: 'Waktu pemrosesan habis.',
  INTERNAL: 'Terjadi kesalahan di sistem kami.',
}

const FALLBACK = 'Terjadi kesalahan yang tidak dikenali. Coba lagi beberapa saat lagi.'

export function messageFor(code: ErrorCode): string {
  return MESSAGES[code] ?? FALLBACK
}
