# Klipmatic

Klipmatic mengubah video panjang menjadi kandidat klip pendek dengan
caption/transkripsi bertimestamp dan analisis LLM. Status development saat
ini sudah sampai akhir P2: alur URL → ingest → transcribe → analyze →
candidate → editor browser → export MP4 tersedia.

Untuk YouTube, pipeline memakai strategi hybrid: caption Indonesia dicoba
lebih dulu dan divalidasi berdasarkan jumlah kata serta coverage durasi.
Kalau layak, audio penuh tidak perlu diunduh dan biaya transkripsi menjadi
nol. DeepInfra/Groq otomatis menjadi fallback; keduanya tetap menjadi jalur
utama untuk TikTok dan Google Drive.

Provider sumber YouTube berjalan berurutan: `yt-dlp` tetap utama dan memakai
`bgutil-ytdlp-pot-provider` lokal bila tersedia; `youtubei.js` adalah adapter
metadata opsional; Cobalt self-hosted menjadi fallback media kedua. Cobalt
public tidak dipakai. Bila semua provider upstream gagal dan
`GUEST_FALLBACK_ON_SOURCE_BLOCKED=true`, worker boleh memakai fixture lokal
untuk smoke test saja. Fixture disimpan dengan `sources.provider=guest_fixture`
dan `sources.is_fixture=true`; fixture tidak pernah dipromosikan sebagai
sumber publik atau diklaim sebagai video asli.

P2 editor sudah memakai timeline multi-track dengan trim, split, auto-ripple,
layer video/audio/caption, undo/redo selama tab aktif, serta autosave. Preview
9:16, crop/focus wajah opsional, caption karaoke, dan export MP4 H.264/AAC
membaca edit spec timeline yang sama. Candidate segment tetap menjadi batas
source fase ini; upload media, transitions, dan effects belum tersedia.

Preview dapat dipakai pada browser modern. Export MP4 membutuhkan WebCodecs
`VideoEncoder` dan, bila audio aktif, `AudioEncoder`; Chrome atau Edge terbaru
tetap menjadi target utama. Device tanpa encoder yang kompatibel masih dapat
preview dan menyimpan edit, tetapi cloud-render fallback baru masuk P5.

Bila caption YouTube hanya mempunyai timestamp estimasi, worker
men-transcribe ulang **segment terpilih saja** sebelum editor membacanya.
DeepInfra dicoba lebih dulu dan Groq menjadi fallback. Kalau keduanya belum
dikonfigurasi atau sedang gagal, editor tetap terbuka memakai caption estimasi;
segment video tidak ikut gagal.

Untuk analisis highlight selama development, `NEBIUS_API_KEY` menjadi default
operator sementara melalui endpoint OpenAI-compatible Nebius. Selama env ini
terisi, worker mendahulukannya atas BYOK user; kosongkan untuk kembali ke key
terenkripsi dari halaman Settings.

## Prasyarat

- Bun 1.3+
- Docker Desktop
- Python 3.11+ dan [uv](https://docs.astral.sh/uv/)
- FFmpeg dan yt-dlp untuk menjalankan worker langsung di host
- Project Supabase untuk auth dan Realtime
- Bucket Cloudflare R2, atau MinIO lokal

## Setup lokal

```powershell
Copy-Item .env.example .env
bun install
bun run db:up
```

Isi minimal konfigurasi Supabase dan `BYOK_MASTER_KEY` di `.env`. Untuk
menjalankan pipeline AI sungguhan, isi juga key provider transkripsi. Nilai
`BYOK_MASTER_KEY` harus berupa 32 byte dalam base64.

Aktifkan lifecycle dan CORS bucket agar editor browser dapat membaca signed
segment tanpa mengekspos credential:

```powershell
Set-Location apps/downloader
uv run python -m scripts.r2_lifecycle
Set-Location ../..
```

Jalankan web:

```powershell
bun run dev
```

Jalankan worker dari terminal lain:

```powershell
Set-Location apps/downloader
uv sync
uv run --env-file ../../.env python -m app.worker
```

Web tersedia di `http://localhost:3000`, PostgreSQL di port `55432`, dan
console MinIO di `http://localhost:9001`.

## Dev web dan GitNexus

Branch `dev` membangun image web untuk [Klipmatic Dev](https://klipmatic-dev.abyte.my.id/).
Konfigurasi VPS ada di [panduan deployment dev](deploy/README.md#dev-web-di-dahono).

GitNexus membuat indeks kode lokal untuk navigasi simbol dan analisis dampak
perubahan. Jalankan dengan Node.js 22.18+ pada seri 22 atau Node.js 24.11+.

```powershell
bun run gitnexus:index
bun run gitnexus:status
```

Jalankan ulang indeks setelah pindah commit. Konfigurasi MCP GitNexus ada di
`.codex/config.toml` dan dimuat saat Codex membuka checkout ini sebagai project
tepercaya. Indeks tersimpan di `.gitnexus/` pada tiap checkout.

## Default proxy CLIProxy

Isi `HTTP_PROXY` dan `HTTPS_PROXY` di `.env` dengan URL HTTP dari dashboard
[CLIProxy Using Set-Up](https://dash.cliproxy.com/cli/traffic-use), dalam format
`http://USERNAME:PASSWORD@HOST:PORT`. URL-encode username dan password bila
mengandung karakter khusus. `.env` diabaikan Git; credential tidak boleh
disimpan di `.env.example` atau variabel `NEXT_PUBLIC_*`.

Worker memakai konfigurasi ini untuk yt-dlp (metadata, audio, segmen, caption),
YouTube Transcript API, dan request HTTP keluar lainnya. Docker Compose juga
meneruskannya ke web, Cobalt, dan youtube-adapter. `NO_PROXY` menjaga koneksi ke
localhost, database, MinIO, serta layanan internal tetap langsung. Saat
menjalankan worker di host, gunakan perintah `uv run --env-file` di atas.

Setelah mengubah `.env`, jalankan ulang worker host atau recreate container:

```powershell
docker compose -f docker-compose.dev.yml up -d --build web worker youtube-adapter cobalt
```

Kosongkan kedua variabel proxy untuk kembali ke koneksi langsung. Penggunaan
proxy mengikuti kuota trafik akun CLIProxy; cache dan caption-first tetap aktif.

## Structured logging

`LOG_FORMAT=pretty` enak dibaca saat development, sedangkan `json` cocok untuk
log collector di production. `LOG_LEVEL` menerima `DEBUG`, `INFO`, `WARNING`,
`ERROR`, atau `CRITICAL`.

Contoh menjalankan web dengan JSON log:

```powershell
$env:LOG_FORMAT='json'
$env:LOG_LEVEL='INFO'
bun run dev
```

Pantau worker container:

```powershell
docker compose -f docker-compose.dev.yml logs -f worker
```

Web memakai `x-request-id` sebagai correlation ID dan mengembalikannya di
response. Worker memakai `job_id`, jadi satu job bisa diikuti dari claim,
handler, progress, sampai selesai/retry/gagal. Progress hanya dicatat saat
melewati milestone 0%, 25%, 50%, 75%, dan 100% supaya log tetap signal-rich.

Log sengaja tidak menyimpan raw content, URL, command/argument subprocess,
stdout, stderr, SQL, maupun credential. Contohnya, error database dicatat
sebagai `error_class=PostgresError error_code=42703`, bukan query dan parameter.

## Quality checks

```powershell
bun run test
bun run --cwd=apps/youtube-adapter test
bun run typecheck
bun run build
Set-Location apps/downloader
uv run pytest -v
```

CI menjalankan keempat check tersebut. Tes storage Python aktif ketika
`R2_ENDPOINT` tersedia; workflow CI standar tidak menyalakan MinIO.

## Verifikasi E2E

Dengan PostgreSQL, MinIO, FFmpeg, dan yt-dlp aktif:

```powershell
Set-Location apps/downloader
uv run python -m scripts.e2e_ingest
uv run python -m scripts.e2e_pipeline
```

`e2e_pipeline` memakai transcription dan output LLM palsu agar tidak
mengeluarkan biaya, tetapi ingest, FFmpeg, storage, queue, database, dan cache
tetap nyata. Sebelum P1 ditutup, jalankan `scripts/spike_transcription.py`
dengan key DeepInfra dan Groq serta validasi kualitas pada video Indonesia
nyata seperti yang dijelaskan di `docs/adr/0001-transcription-provider.md`.
