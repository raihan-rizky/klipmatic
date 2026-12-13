# Fresh Browser, CLIProxy, and Retry Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Setiap pengambilan video eksternal memakai browser bersih dan sesi CLIProxy baru sejak awal, dengan fallback dan retry terbatas dalam proyek yang sama.

**Architecture:** Worker Python memiliki satu pengelola sesi per percobaan. Helper Node menjalankan Chrome DevTools MCP dan relay proxy lokal; downloader/provider menerima konteks sesi yang sama secara eksplisit. PostgreSQL tetap menjadi pemilik retry dan kelanjutan pipeline, sedangkan API/UI hanya menerima status yang aman.

**Tech Stack:** Python 3.12, psycopg/PostgreSQL, yt-dlp/FFmpeg, Node/Chrome DevTools MCP, Next.js/React, Bun/Vitest, pytest, Docker/GitHub Actions/Coolify. Versi browser, Node, MCP, dan relay dikunci berdasarkan hasil Task 1; tidak memakai instalasi `latest` saat runtime.

**Spec:** [Desain yang disetujui](../specs/2026-12-12-fresh-browser-proxy-retry-design.md).


## Execution amendment — direct VPS media handoff (12 December 2026)

User instruction during Task 1: proxy is for source access and link generation; main-file download must use **the VPS connection without a proxy**. This amendment overrides the original same-proxy media-transfer requirements below. Native execution and all retry/fencing/privacy/resource constraints remain.

The user also explicitly authorized isolated testing/building on `ssh pos-vps` after disk cleanup, overriding the development-host-only build restriction below. Preserve production workloads, databases and volumes; enforce resource guards. This authorization does not include deployment or production job replay. Task 1's measured capability report documents the tested dependency-reuse parent and the remaining clean-CI-build requirement.

Task 1 verifier must resolve a private media URL with the source session, close browser/relay, then probe media directly. Task 3 must distinguish extraction lifetime from private transfer data. Task 4 must provide a private direct-media handoff (URLs, required headers, expiry) and explicit proxy-free HTTP/FFmpeg subprocess configuration; never re-extract silently during direct transfer. Tasks 5/6 must resolve required media before closing the session, then transfer/render with the same bounded attempt budget. Task 8 must test zero bulk-media requests through the proxy, source-session closure before direct transfer, 403 after IP change, and fresh extraction on each retry. No silent full-file proxy fallback. The feasibility gate must report actual direct-media behavior, not infer it from successful metadata.

## Global Constraints

- Pada 12 Desember 2026 pengguna menyetujui desain dengan browser dan proxy baru **sejak awal setiap video** serta **retry fallback**. Laporan verifikasi ada di akhir rencana.
- **Tiga percobaan total**, termasuk percobaan pertama; jeda awal **60 dan 300 detik**. Hormati `Retry-After` yang lebih lama. Setiap percobaan memiliki browser/lease baru.
- Maksimum **dua alokasi lease dalam satu percobaan antrean**; IP harus berbeda dari percobaan sebelumnya dan lease video terakhir pada worker. IP tetap konsisten selama satu percobaan.
- **Satu sesi browser aktif pada worker**; batas bootstrap **120 detik**, heartbeat paling lambat setiap **15 detik**. Tutup browser sebelum Whisper/analisis lokal.
- Deadline media lebih pendek daripada sisa TTL lease. Dokumentasi provider menyebut sticky hingga **120 menit**; kemampuan akun harus dibuktikan sebelum dipakai.
- Lantai rollout **3 GiB kosong**, atau kebutuhan pull/unpack/staging terukur bila lebih besar; cadangan operasi sedikitnya **1 GiB**. Kuota profil/staging/RAM ditetapkan dari pengukuran Task 1 dan diberlakukan Task 3.
- Semua otomasi browser melalui **Chrome DevTools MCP** pada browser VPS/test yang terisolasi; tidak mengendalikan mouse atau memakai profil browser pribadi.
- Cache yang valid tetap dipakai. Segmen pada sesi yang berakhir harus diekstrak ulang dengan sesi baru; signed URL/cookie/token tidak berpindah sesi.
- Tidak memakai fixture produksi, akun YouTube tambahan, provider berbayar baru, atau pembelian paket. CLIProxy tetap menjadi provider proxy.
- Build image di lingkungan Linux pengembangan/CI, **bukan VPS produksi**. Instalasi dependency tidak dilakukan saat worker startup. Sembilan image dan alur deploy berbasis tested SHA yang ada tetap menjadi dasar.
- Jangan push/deploy atau mengulang job produksi sebagai bagian dari penulisan rencana. Saat eksekusi, tindakan tersebut mengikuti otorisasi pengguna yang berlaku.
- Baseline perencanaan `0386f12` sudah mencakup merge Hyperframes. Pertahankan `worker_id`/`attempt` fencing, supported job types, index Hyperframes, dan `projects.kind='clipper'` pada jalur baru ini.
- Tes database memakai PostgreSQL **disposable**: fixture Python menghapus schema; jangan mengarahkannya ke database produksi. Set `TEST_DATABASE_URL` dan `DATABASE_URL` ke instance tes sebelum menjalankan suite.

## Review Focus

1. Worker kehilangan lease setelah menyimpan hasil: worker lama tidak boleh membuat kelanjutan ganda atau mengubah hasil worker baru — Task 2/5.
2. IP/TTL berubah setelah metadata sukses: media tidak boleh memakai cookie/token/URL sesi lama, dan browser tidak boleh terus memutar video di latar — Task 1/3/4.
3. Profil sementara berisi symlink atau PID sudah dipakai proses lain: cleanup hanya menyentuh direktori/proses percobaan yang benar — Task 3.
4. Batch preview sebagian sukses lalu 403: hasil sukses bertahan, hanya item yang belum siap dicoba ulang, dan UI tidak reload tanpa akhir — Task 6/7.
5. Klik retry ganda, tab lama, atau proyek pengguna lain/Hyperframes: satu job pengganti untuk proyek yang tepat; tidak ada pengulangan biaya tahap yang sudah selesai — Task 7.

## Peta file dan tanggung jawab

| Unit | File yang dibuat/diubah | Tanggung jawab |
| --- | --- | --- |
| Helper browser | Baru: `apps/downloader/browser-runtime/{package.json,package-lock.json,runtime-lock.json,runner.mjs,proxy.mjs,browser.mjs,verify.mjs}` dan `test/{proxy,browser,protocol}.test.mjs`; ubah `apps/downloader/Dockerfile` | Lease akun, relay, MCP, profil/cookie sementara, protokol IPC, kemasan teruji |
| Retry dan transaksi | Baru: `apps/downloader/app/{retry_policy,pipeline_queue,job_execution}.py`; ubah `errors.py`, `queue.py`, `worker.py` | Keputusan retry, metadata aman, riwayat egress privat, kelanjutan atomik |
| Skema | Baru: `packages/db/migrations/0007_browser_retry.sql`; ubah `packages/db/src/schema.ts`, `packages/db/migrate.sh`, `docker-compose.dev.yml`, `apps/downloader/tests/conftest.py` | State additive dan constraint deduplikasi; semua jalur setup DB menerapkan migrasi |
| Pengelola sesi | Baru: `apps/downloader/app/{browser_protocol,source_session,session_resources}.py` | IPC Python, konteks per percobaan, deadline, heartbeat, cleanup |
| Provider | Ubah `apps/downloader/app/ytdlp.py`, `subprocesses.py`, `providers/{youtube_captions,youtube_transcript_api,youtube_adapter}.py` | Proxy/cookie/UA/token konsisten dan klasifikasi kegagalan |
| Pipeline | Ubah `apps/downloader/app/handlers/{ingest,transcribe,analyze,prepare_thumbnails,fetch_segments,render_previews}.py` | Fallback, cache, kelanjutan tunggal, retry media sesudah ingest |
| API/UI | Baru: `apps/web/lib/projectJobs.ts`, `apps/web/app/api/projects/[id]/retry/route.ts`; ubah route `job`, `JobProgress.tsx`, `jobProgressLabel.ts`, `lib/errorMessages.ts` | Status/countdown aman dan retry manual yang diperiksa kepemilikannya |
| Integrasi/operasi | Baru: `apps/downloader/scripts/verify_source_download.py`, `docs/operations/browser-source-sessions.md`; ubah `apps/downloader/scripts/canary.py`, `.github/workflows/{ci,nightly}.yml`, `docker-compose.production.yml`, `.env.example` | Tes image, konfigurasi runtime, canary media, capacity gate, rollout/rollback |

Nomor migrasi 0007 tersedia pada baseline ini. Jika eksekusi dimulai setelah migrasi lain ditambahkan, gunakan nomor berikutnya dan sesuaikan seluruh referensi dalam perubahan yang sama; jangan menimpa migrasi yang ada. `migrate-production.sh` dan helper tes TypeScript sudah menemukan file migrasi secara dinamis; pertahankan mekanisme itu dan uji upgrade sebenarnya.

## Urutan dan konvensi

Kerjakan Task 1–8 berurutan. Task 1 adalah gerbang kelayakan; Task 2/3 memberi kontrak untuk Task 4–7; Task 8 memverifikasi gabungannya. Ini satu perubahan pipeline yang saling bergantung, bukan delapan proyek terpisah.

Perintah Bun dijalankan dari root repo. Perintah `uv run --locked pytest ...` dijalankan dari `apps/downloader` dengan environment dev yang sudah disinkronkan. Node helper mempunyai lockfile sendiri dan tidak masuk workspace Vitest. Jangan memakai `uv run` tanpa `--no-sync` di container produksi.

Setiap task mempunyai satu siklus tes gagal → implementasi → tes lulus → commit hanya path task tersebut. Contoh tes di bawah menentukan nama dan assertion; buat fixture/stub lokal sesuai setup yang disebutkan, tanpa mengakses YouTube pada tes deterministik.

---

### Task 1: Buktikan dan kemas runtime browser dengan lease CLIProxy

**Files:** file `browser-runtime` dan Dockerfile pada peta; buat `docs/superpowers/verification/2026-12-12-browser-runtime-capability.md`. Tidak mengubah handler ingest pada task ini.

**Interfaces:**
- `proxy.mjs`: `allocateLease(config, { excludedEgress, maxAllocations: 2 }) -> Promise<ProxyLease>`; `ProxyLease` memiliki fingerprint, expiresAt, endpoint relay loopback, dan `close()`; rahasia upstream hanya ada dalam memori/config privat.
- `browser.mjs`: `startSession(input: StartInput) -> Promise<BrowserHandle>`; `StartInput={jobId,attempt,workerId,url,excludedEgress:string[],profileDir,deadlineEpochMs}`; `BrowserHandle={ready:SessionReady, metadata(url):Promise<MetadataResult>, close():Promise<void>}`. `MetadataResult={title,channel,duration_sec,availability,thumbnail_url,provider:'youtubei.js'}`; durasi/availability tidak dibuat-buat jika sumber tidak memberikannya.
- `SessionReady={proxyUrl,cookieFile,userAgent,egressFingerprint,expiresAt,extractorArgs:string[]}`. Endpoint/cookie path/token hanya IPC privat. `runner.mjs` menerima JSON Lines `{id,action:'start'|'metadata'|'close',payload}` dan membalas `{id,result}` atau `{id,error:{category,httpStatus}}`. Saat lease terverifikasi, kirim event privat `{id,event:'lease_verified',data:{egressFingerprint}}` sebelum bootstrap, sehingga fingerprint tetap tercatat jika browser kemudian crash. Diagnostics stdout tidak dicampur dengan protokol dan isi pesan privat tidak diteruskan mentah ke logger.

- [x] **Step 1 — Tulis tes Node yang gagal.** Gunakan HTTP origin/proxy lokal dengan identitas egress terkontrol serta MCP client stub. Nama/assertion inti:
  ```js
  // fresh_lease_and_profile_per_attempt
  assert.notEqual(second.ready.egressFingerprint, first.ready.egressFingerprint);
  assert.notEqual(secondProfileDir, firstProfileDir);
  // repeated_exit_ip_exhausts_two_allocations
  assert.equal(allocations, 2);
  assert.equal(failure.category, 'PROXY_UNAVAILABLE');
  // close_releases_browser_relay_and_cookie_file
  assert.equal(browserAlive || relayAlive || cookieFileExists, false);
  // protocol_redacts_upstream_credentials_on_failure
  assert.equal(stdout.includes(proxyPassword) || stderr.includes(proxyPassword), false);
  ```
  Tambahkan tes proxy 407 berhenti, header Proxy-Authorization tidak sampai ke origin, token/context tidak digunakan lintas sesi, dan media pada halaman dipause setelah bootstrap agar tidak menghabiskan trafik tanpa kebutuhan downloader.
- [x] **Step 2 — Jalankan RED.** `node --test apps/downloader/browser-runtime/test/*.test.mjs`; harus gagal karena modul/kontrak belum tersedia, bukan karena tes memanggil layanan eksternal.
- [x] **Step 3 — Implementasikan helper dan lakukan pembuktian konfigurasi.** Periksa generator koneksi akun lewat MCP Chrome DevTools. Bentuk config privat `CLIPROXY_SESSION_CONFIG_FILE` dengan host/port, template username yang terverifikasi, password, TTL, dan kunci fingerprint; `{session}` adalah marker konfigurasi aplikasi yang ditempatkan pada format provider yang sudah dibuktikan. Jangan menebak suffix kredensial. Gunakan relay teruji yang dipin, bound loopback, serta MCP stdio untuk browser headless dengan `--userDataDir` direktori unik dan `--proxyServer` relay; nonaktifkan usage statistics/CrUX. Ambil cookie hanya dari profil sementara tersebut, bukan profil default mesin. Kunci Node/browser/MCP/relay beserta checksum browser di `runtime-lock.json` dan lockfile paket. Setelah lockfile terbentuk, verifikasi instalasi helper dengan `npm ci --prefix apps/downloader/browser-runtime`; binary/helper juga dipasang dalam image saat build. Bootstrap harus membuktikan browser dan downloader memiliki IP yang sama; cocokkan IP dengan daftar exclude, tutup kandidat gagal sebelum lease berikutnya, dan batasi startup keseluruhan 120 detik.
- [x] **Step 4 — Jalankan GREEN.** Ulangi `node --test apps/downloader/browser-runtime/test/*.test.mjs`; seluruh tes helper harus lulus.
- [x] **Step 5 — Buktikan image Linux.** Build dengan `docker build -f apps/downloader/Dockerfile -t klipmatic-browser-runtime:check .` pada mesin Linux dengan kapasitas cukup. Di image itu, jalankan `node /work/apps/downloader/browser-runtime/verify.mjs --mode local`; exit 0 berarti browser MCP benar-benar diluncurkan, cookie/egress sesuai, dan proses/file dibersihkan. Ini harus menguji hak akses dan konfigurasi sandbox pada runtime target, bukan hanya keberadaan executable.
- [x] **Step 6 — Buktikan akun dan jalur media.** Pada image teruji, mode `--mode cliproxy --source-url https://www.youtube.com/watch?v=srREmJr8BwI` memakai config privat melalui environment/mount, tidak password pada argumen. Verifier memeriksa dua sesi dengan IP berbeda dan mencoba mengambil maksimum 64 KiB data media melalui yt-dlp/HTTP dengan cookie/UA/proxy sesi itu; signed URL tetap privat. Laporan memuat versi exact, mekanisme cookie/token, puncak RSS/profile/staging, serta budget Task 3. Bila akun/MCP tidak mendukung kontrak, hentikan task yang bergantung padanya. Bila sesi terbukti benar tetapi media masih 403, simpan kegagalan itu dan selesaikan pembandingan extractor/token pada Task 4 sebelum Task 5; jangan mengklaim browser baru sudah memperbaiki sumber.
- [x] **Step 7 — Commit terarah.** Commit helper, packaging, dan laporan kemampuan yang benar-benar terukur: `feat: add isolated browser runtime with verified proxy leases`. Config privat, cookie, screenshot akun, dan kredensial tidak ikut commit.

### Task 2: Tambahkan state privat, kebijakan retry, dan kelanjutan atomik

**Files:** skema/retry/transaksi pada peta; buat `apps/downloader/tests/{test_retry_policy,test_pipeline_queue,test_job_execution}.py` dan `packages/db/test/browserRetrySchema.test.ts`; perluas `test_queue.py`, `test_worker.py`, `test_reaper.py`.

**Interfaces:**
- `JobError` mempertahankan tiga argumen lama; tambah keyword `reason:str|None`, `http_status:int|None`, `retry_after:datetime|None`. Pesan error baru harus aman untuk penyimpanan, bukan raw stderr/signed URL. Definisikan `StaleAttempt(RuntimeError)` di `errors.py`; worker menangkapnya sebagai pekerjaan yang sudah kehilangan lease, tanpa menyelesaikan/menjadwalkan ulang job milik worker baru.
- `retry_policy.py`: `retry_decision(attempt:int, max_attempts:int, *, terminal:bool, now:datetime, retry_after:datetime|None=None) -> RetryDecision`; hasil `status`, `run_after`, `next_attempt`.
- `pipeline_queue.py`: `finish_pipeline_job(conn, job:Job, *, next_type:str|None=None, next_payload:dict|None=None) -> str|None`; transaksi memeriksa `(id,worker_id,attempt,status)` lalu menyelesaikan parent dan menyisipkan paling banyak satu child.
- `job_execution.py`: `record_phase(conn,job,phase,*,reason=None,http_status=None)->None`, `record_egress(conn,job,fingerprint:str)->None`, `excluded_egress(conn,job)->tuple[str,...]`. Penulisan dari lease worker lama melempar `StaleAttempt`, bukan menimpa worker baru.

- [x] **Step 1 — Tulis tes gagal dengan DB disposable dan waktu tetap.**
  ```python
  # test_three_attempt_budget_and_retry_after
  assert [retry_decision(i, 3, terminal=False, now=now).status for i in (1, 2, 3)] == ['queued', 'queued', 'dead']
  assert (retry_decision(1, 3, terminal=False, now=now).run_after - now).total_seconds() == 60
  assert (retry_decision(2, 3, terminal=False, now=now).run_after - now).total_seconds() == 300
  assert retry_decision(1, 3, terminal=False, now=now, retry_after=now+timedelta(seconds=900)).run_after == now+timedelta(seconds=900)
  # test_concurrent_completion_creates_one_child
  assert len(child_ids) == 1
  # test_reclaimed_job_rejects_old_worker_completion
  assert new_owner_status == 'running' and child_count == 0
  ```
  Schema test membuktikan authenticated user tidak dapat membaca tabel egress meskipun helper tes memberi GRANT generik; job publik tidak menyimpan fingerprint/cookie. Tes crash sebelum commit menghasilkan nol child, sesudah commit tepat satu. Tes Hyperframes yang ada tetap dijalankan.
- [x] **Step 2 — Jalankan RED.** `uv run --locked pytest tests/test_retry_policy.py tests/test_pipeline_queue.py tests/test_job_execution.py -q`; `bun run test packages/db/test/browserRetrySchema.test.ts`; expected FAIL pada kontrak/kolom baru.
- [x] **Step 3 — Implementasikan migrasi additive dan kebijakan.** Tambahkan `jobs.execution_meta jsonb not null default '{}'` hanya untuk phase/reason/status HTTP/timestamp aman; `continuation_of uuid` dan `retry_of uuid` nullable mengacu ke jobs, masing-masing index unik `(continuation_of,type)` dan `(retry_of)` ketika non-null. Simpan fingerprint dalam **tabel terpisah** `download_session_state(job_id PK,worker_id,fingerprints jsonb,updated_at)` dengan RLS tanpa policy browser, di luar publication Realtime, tanpa grant authenticated. Maksimum enam fingerprint per job (dua alokasi × tiga percobaan); query riwayat job dan lease terakhir worker tetap bekerja setelah restart. Ini diperlukan karena `jobs` memakai replica identity full dan GRANT SELECT. Tambahkan migrasi ke setup Python, script migrasi dev, dan entrypoint inline Compose dev; uji produksi memakai runner migrasi yang sudah ada. Terapkan `retry_decision` dalam `fail_job` dengan keyword opsional baru, memakai waktu UTC database dan guard yang sudah ada. Pertahankan settlement Hyperframes dan supported types. `finish_pipeline_job` memakai row lock/unique constraint; pemanggilan ulang setelah selesai mengembalikan child yang sama dan tidak membuat child baru.
- [x] **Step 4 — Jalankan GREEN.** Ulangi tes focused, lalu `uv run --locked pytest tests/test_queue.py tests/test_worker.py tests/test_reaper.py tests/test_hyperframes_checkpoints.py -q`. Uji upgrade DB berisi migrasi 0000–0006 lalu jalankan actual `migrate-production.sh` dua kali: data/account/project lama tetap ada, 0007 tercatat sekali, dan RLS privat tetap efektif.
- [x] **Step 5 — Commit terarah.** `feat: persist source attempts and deduplicate pipeline continuation`.

### Task 3: Awasi lifecycle sesi, heartbeat, dan resource di Python

**Files:** buat `app/{browser_protocol,source_session,session_resources}.py`, `tests/{test_browser_protocol,test_source_session,test_session_resources,browser_fakes}.py`; ubah `app/observability.py` untuk field/event aman yang dibutuhkan.

**Interfaces:**
- `browser_protocol.py` mendefinisikan `SessionRequest(job_id,attempt,worker_id,url,excluded_egress)`, `SessionReady` sesuai Task 1, `BrowserRunner.start(request,profile_dir,*,timeout_sec:int,on_event:Callable[[str,dict],None])->BrowserHandle`, serta handle `ready`, `metadata(url)->dict`, `close()->None`. `worker_id` harus nonkosong dan attempt dimulai dari 1. IPC event fingerprint diterima melalui on_event, dipersistenkan lewat callback Task 2, dan tidak masuk status publik.
- `source_session.py`: context manager `source_session(request:SessionRequest, *, runner:BrowserRunner, limits:SessionLimits, heartbeat:Callable[[],None], observe:Callable[[str,dict],None]) -> Iterator[DownloadContext]`.
- `DownloadContext` menyediakan `proxy_url`, `cookie_file`, `user_agent`, `egress_fingerprint`, `expires_at`, `extractor_args`, `metadata_fetch(url)->dict`; field sensitif dikecualikan dari repr/serialization/log.
- `session_resources.py`: `SessionLimits` memuat angka spec dan budget terukur Task 1; `ensure_capacity(limits)->None`, `cleanup_owned_session(root:Path,manifest:SessionManifest)->None`. Test doubles di `browser_fakes.py` meniru BrowserRunner/BrowserHandle, merekam request/close, dan dapat memicu timeout/crash/clock advance.

- [x] **Step 1 — Tulis tes gagal.**
  ```python
  # test_heartbeat_during_bootstrap_and_media
  assert max(gaps_between_heartbeats) <= 15
  # test_bootstrap_deadline_closes_every_owned_process
  assert elapsed_seconds <= 120 and fake_runner.all_closed
  # test_one_browser_slot_and_cleanup_on_exception
  assert max_active_sessions == 1 and not session_dir.exists()
  # test_cleanup_rejects_symlink_escape_and_reused_pid
  assert unrelated_file.exists() and unrelated_process_alive
  ```
  Tambahkan test fingerprint exclude tersedia setelah proses supervisor dibuat ulang, TTL habis membatalkan subprocess, stale heartbeat menghentikan kerja lama, browser tertutup sebelum STT, dan resource reserve 1 GiB dilanggar menghasilkan `RESOURCE_LIMIT` sebelum browser diluncurkan.
- [x] **Step 2 — Jalankan RED.** `uv run --locked pytest tests/test_browser_protocol.py tests/test_source_session.py tests/test_session_resources.py -q`.
- [x] **Step 3 — Implementasikan supervisor.** Gunakan helper Task 1 lewat stdin/stdout privat dan context manager `finally`. Gunakan monotonic deadline, heartbeat dengan koneksi khusus (tidak membagikan transaksi koneksi handler lintas thread), satu semaphore sesi worker, process group milik percobaan, dan manifest PID + waktu mulai untuk cleanup. Bootstrap 120 detik termasuk alokasi lease; deadline download `min(existing_operation_timeout, remaining_lease_seconds - 60)` dengan margin 60 detik sebagai keputusan implementasi. Tolak sisa TTL nonpositif. Pantau budget staging/profile/RSS Task 1 dan cadangan disk selama unduhan. Startup membersihkan hanya manifest sesi yang tidak aktif di root sesi terkonfigurasi setelah pemeriksaan canonical path/identitas proses; tidak menjalankan penghapusan cache global. `observe` memanggil record Task 2 untuk phase/egress; callback yang gagal karena fencing membatalkan sesi.
- [x] **Step 4 — Jalankan GREEN.** Ulangi tes focused lalu `uv run --locked pytest tests/test_observability.py tests/test_observability_integration.py -q`; output PASS, tanpa password, cookie, proxy URI berautentikasi, atau signed URL pada log/protocol diagnostics.
- [x] **Step 5 — Commit terarah.** `feat: supervise per-attempt browser sessions and cleanup`.

### Task 4: Terapkan identitas sesi yang sama pada semua provider media

**Files:** `app/ytdlp.py`, `app/subprocesses.py`, `app/providers/{youtube_captions,youtube_transcript_api,youtube_adapter}.py`; helper `browser-runtime/browser.mjs` untuk metadata per sesi; tes `test_ytdlp.py`, `test_youtube_captions.py`, `test_youtube_transcript_api.py`, serta baru `test_source_provider_context.py`.

**Interfaces:**
- Tambahkan keyword wajib `session:DownloadContext` pada `probe`, `probe_with_fallback`, `download_section` dan provider caption/transcript/metadata untuk jalur worker; sesuaikan caller tes/canary pada Task 5/6/8. Signature audio: `download_audio(url:str,dest:Path,on_progress:Callable[[int],None],*,session:DownloadContext,limit_sec:float|None=None)->Path`; default None mengambil audio lengkap, sedangkan verifier memakai batas pendek. Pastikan setiap provider hanya menerima konteks sesi yang belum kedaluwarsa.
- `run_command(args, *, tool, operation, timeout_sec, env:Mapping[str,str]|None=None)` tetap kompatibel dengan caller non-network.
- `classify_ytdlp_error(stderr:str)->JobError` memakai `reason/http_status/retry_after` Task 2; helper `provider_env(base:Mapping[str,str],session:DownloadContext)->dict[str,str]` tidak memutasi environment global.

- [x] **Step 1 — Tulis tes gagal.** Pada stub HTTP origin/proxy yang merekam identitas, bukan mock yang hanya memeriksa string argumen:
  ```python
  # test_metadata_caption_audio_section_share_identity
  assert set(seen_egress) == {session.egress_fingerprint}
  assert set(seen_user_agents) == {session.user_agent}
  assert all(cookie_matches_session for cookie_matches_session in seen_cookie_checks)
  # test_proxy_auth_and_extractor_failures_are_not_source_blocked
  assert classify_ytdlp_error('HTTP Error 407: Proxy Authentication Required').reason == 'PROXY_AUTH'
  assert classify_ytdlp_error('Unable to extract player response').reason == 'EXTRACTOR'
  # test_environment_is_not_mutated
  assert dict(os.environ) == before
  ```
  Tambahkan media 403 sesudah metadata 200, 429 dengan delta/date Retry-After, private/age/geo, serta format watch/shorts/youtu.be yang sudah didukung. Buktikan retry internal tidak menggandakan jumlah percobaan antrean.
- [x] **Step 2 — Jalankan RED.** `uv run --locked pytest tests/test_source_provider_context.py tests/test_ytdlp.py tests/test_youtube_captions.py tests/test_youtube_transcript_api.py -q`.
- [x] **Step 3 — Implementasikan context threading dan klasifikasi.** Proxy relay, cookie file, UA, extractor args, dan timeout sesi berlaku pada metadata/caption/audio/section serta FFmpeg yang mengambil media. Nonaktifkan nested extractor/download/fragment retries yang akan melampaui anggaran; verifikasi opsi pada versi yt-dlp terpin. Drain stdout dan stderr subprocess secara bersamaan agar pipa penuh tidak membuat timeout semu. Caption mendapat extractor args yang saat ini tidak diteruskan. Transcript API memakai HTTP session khusus percobaan, timeout, cookie/UA, dan proxy yang sama. Metadata fallback memanggil `session.metadata_fetch`, bukan singleton adapter global. Integrasi PO/bgutil mengikuti mekanisme yang lulus Task 1; service terpisah memakai lease upstream per request, bukan alamat loopback worker. Bila tidak dapat menjaga konteks, gagal dengan kategori `EXTRACTOR`, jangan fallback ke sesi global. Mapping: sumber 403/429 → `SOURCE_BLOCKED` dengan reason `SOURCE_HTTP`/`RATE_LIMIT`; 407 → `INTERNAL/PROXY_AUTH` terminal; runtime/capacity → kategori sendiri; pembatasan sumber mempertahankan kode terminal yang ada. Raw stderr hanya menjadi input classifier dan tidak disimpan ke DB/log.
- [x] **Step 4 — Jalankan GREEN.** Ulangi focused tests, tes helper Node yang berubah, dan `uv run --locked pytest tests/test_observability.py -q`. Bila Task 1 mencatat media masih 403, ulangi probe terbatas dengan konteks lengkap dan perbandingan konfigurasi extractor/token yang terkontrol; perubahan pin hanya boleh dipilih setelah bukti kasus sebelum/sesudah. Task 5 menunggu jalur media yang layak; hasil stub saja tidak membuktikan akses YouTube.
- [x] **Step 5 — Commit terarah.** `fix: bind media providers to the active browser proxy session`.

### Task 5: Hubungkan sesi sejak awal dan fallback ingest dengan kelanjutan tunggal

**Files:** `app/handlers/{ingest,transcribe,analyze}.py`; perluas `tests/test_ingest.py`, `tests/test_transcribe_handler.py`, `tests/test_analyze_handler.py`; buat `tests/test_ingest_retry.py`.

**Interfaces:**
- `handle_ingest(conn,job,*,session_factory=source_session,...) -> None` mempertahankan dependency injection yang ada; callable provider menerima keyword `session` Task 4.
- Buat request dari job dan `excluded_egress` Task 2, serta callbacks record/heartbeat berpagar. Semua akhir sukses pipeline memakai `finish_pipeline_job` Task 2 dengan tipe/payload tahap berikutnya yang saat ini digunakan.

- [x] **Step 1 — Tulis tes gagal.** Gunakan DB disposable, browser fakes Task 3, storage stub yang menyimpan bytes, dan provider stub dengan skenario eksplisit:
  ```python
  # test_audio_403_then_fresh_session_success_same_project
  assert claimed_attempts == [1, 2]
  assert len(set(browser_profiles)) == len(set(egress_fingerprints)) == 2
  assert result_project_id == original_project_id and transcribe_job_count == 1
  # test_ready_source_after_crash_skips_network_and_enqueues_once
  assert browser_start_count == 0 and transcribe_job_count == 1
  # test_caption_then_transcript_then_audio_fallback
  assert called_providers == ['caption', 'transcript', 'audio']
  ```
  Tambahkan valid transcript menghentikan audio, transcript invalid meneruskan audio, audio 403 tidak mengulang provider yang sudah dicoba dalam attempt yang sama, metadata unavailable terminal tidak ditutupi fallback, dan fixture tetap false. Source unlisted tetap privat; metadata fallback tidak menebak public/durasi 60 detik.
- [x] **Step 2 — Jalankan RED.** `uv run --locked pytest tests/test_ingest_retry.py tests/test_ingest.py -q`.
- [x] **Step 3 — Implementasikan flow.** Validasi ownership/cache sebelum membuka browser. Cache sumber siap yang menunjuk source sendiri juga harus memulihkan crash tanpa unduh ulang. Untuk cache miss, buka sesi sebelum probe pertama; urutan caption → transcript → audio dicoba paling banyak sekali per provider/attempt dan tetap di satu sesi. Validasi transcript dengan durasi/timing/coverage yang tersedia; simpan provenance dan metadata sebenarnya. Tutup sesi sebelum enqueue/STT. Akhiri ingest/transcribe/analyze memakai kelanjutan atomik; hilangkan `enqueue` terpisah pada jalur sukses tersebut. Source yang gagal sementara tidak menjadi cache siap. Bawa semua error ke pemilik retry antrean, tanpa recursive handler atau nested job baru. Sesuaikan fixture handler yang dahulu membentuk Job tanpa worker_id agar membuat dan mengklaim job tes sungguhan; jangan melemahkan fencing produksi demi fixture lama.
- [x] **Step 4 — Jalankan GREEN.** Ulangi tes ingest dan `uv run --locked pytest tests/test_transcribe_handler.py tests/test_analyze_handler.py tests/test_pipeline_queue.py -q`. Crash sebelum/sesudah finalisasi menghasilkan paling banyak satu kelanjutan dan tidak mengulang biaya yang hasilnya sudah valid.
- [x] **Step 5 — Commit terarah.** `fix: recover blocked ingestion with fresh sessions and bounded fallback`.

### Task 6: Terapkan sesi dan retry pada segmen, thumbnail, dan preview

**Files:** `app/handlers/{fetch_segments,prepare_thumbnails,render_previews}.py`; tes `test_fetch_segments.py`, `test_prepare_thumbnails.py`, `test_render_previews.py`.

**Interfaces:** handler mempertahankan signature publik dan menambah `session_factory` seperti Task 5; semua `download_section(url,start,end,dest,*,session)` memakai Task 4. Satu sesi dipakai per attempt/video batch; cache siap tidak membuka sesi.

- [x] **Step 1 — Tulis tes gagal.**
  ```python
  # test_partial_batch_retry_preserves_completed_candidate
  assert ready_candidate_download_calls == 1
  assert failed_candidate_attempts == 2
  assert ready_candidate_storage_key_after == ready_candidate_storage_key_before
  # test_later_segment_uses_new_session_not_ingest_signed_url
  assert segment_profile != ingest_profile and old_signed_url_use_count == 0
  # test_persistent_media_block_does_not_report_ready_preview
  assert job_status == 'dead' and blocked_candidate_status == 'failed'
  ```
  Tambahkan semua item cached, TTL habis di tengah batch, stale worker saat upload selesai, dan rentang waktu invalid tidak membuka browser. Simulasikan sumber yang transkripnya tersedia tetapi media tetap 403.
- [x] **Step 2 — Jalankan RED.** `uv run --locked pytest tests/test_fetch_segments.py tests/test_prepare_thumbnails.py tests/test_render_previews.py -q`.
- [x] **Step 3 — Implementasikan resume batch.** Lewati item dengan hasil ready yang masih valid, simpan keberhasilan per item secara idempoten dan berpagar, serta kumpulkan kegagalan. Setelah item lain selesai, lempar satu error retryable apabila ada kegagalan sementara; pada attempt berikutnya hanya kerjakan item yang belum siap. Kegagalan permanen tetap tercatat dan tidak memicu rotasi berulang. Batas akhir retry meninggalkan status item yang jujur. Jangan menghapus key hasil sukses ketika memulai ulang batch. Gunakan dua fase: ambil rentang yang belum tersedia dalam satu sesi, tutup browser, lalu render/crop/STT file lokal dan hapus staging yang sudah selesai. Periksa kebutuhan staging sebelum membuka sesi dan pantau selama download; jika quota tidak cukup, laporkan RESOURCE_LIMIT, jangan membuat sub-batch dengan lease tambahan yang melewati anggaran. Klaim siap hanya setelah file nyata lolos pemeriksaan format/durasi dan berhasil disimpan.
- [x] **Step 4 — Jalankan GREEN.** Ulangi tiga suite dan tes lifecycle; pastikan return handler tidak membuat worker menandai batch yang masih memiliki kegagalan sebagai sukses penuh.
- [x] **Step 5 — Commit terarah.** `fix: resume media batches without losing completed previews`.

### Task 7: Tampilkan status retry yang jujur dan sediakan pemulihan manual

**Files:** API/UI pada peta; buat `apps/web/test/{projectJobRoutes,projectJobRetry}.test.ts`, `apps/web/test/JobProgress.test.tsx`; perluas `apps/web/test/jobProgress.test.ts`. Tes transaksi memakai helper DB yang sudah ada, tes route mengikuti pola mock auth proyek.

**Interfaces:**
- `projectJobs.ts`: `getProjectJob(sql,userId:string,projectId:string): Promise<PublicJob|null>` dan `retryProjectJob(sql,userId:string,projectId:string,failedJobId:string): Promise<{jobId:string,created:boolean}>`.
- `PublicJob` mempertahankan field lama dan menambah `attempts,max_attempts,run_after,phase,reason,can_retry`; response GET menyertakan `server_time` UTC untuk countdown yang tidak bergantung pada jam klien.
- `progressLabel(job:JobState, nowMs:number=Date.now()):string`; field baru JobState bersifat opsional untuk caller lama: `attempts`, `maxAttempts`, `runAfter`, `phase`, `reason`, `canRetry`. Komponen memetakan snake_case API ke camelCase internal secara eksplisit.
- `POST /api/projects/[id]/retry` menerima `{jobId:string}` saja. Payload/type/owner job baru disalin di server dari job sah, tidak diterima dari klien. Return 201 untuk dibuat, 200 untuk job pengganti aktif yang sudah ada; 401 tanpa auth, 404 proyek bukan milik user/tipe bukan clipper, 409 job bukan terminal retryable atau tahap sudah maju.

- [x] **Step 1 — Tulis tes gagal.**
  ```ts
  // retry_double_click_creates_one_replacement
  expect(new Set(responses.map(r => r.jobId)).size).toBe(1);
  expect(replacementCount).toBe(1);
  // foreign_project_and_hyperframes_cannot_be_retried_here
  expect(foreignResponse.status).toBe(404);
  expect(hyperframeResponse.status).toBe(404);
  // dead_job_does_not_promise_automatic_recovery
  expect(screen.getByText('Proses terhenti')).toBeTruthy();
  expect(screen.queryByText('Pipeline aktif')).toBeNull();
  expect(reload).not.toHaveBeenCalled();
  ```
  Tambahkan old-tab retry setelah analyze selesai, count 2/3 dan run_after 60/300 detik, clock skew klien, 401, kategori terminal, dan serialization yang mengecualikan execution metadata privat, error_msg, cookie, credential, serta signed URL. Uji job lama `dead/SOURCE_BLOCKED` dengan execution_meta kosong: can_retry tetap true berdasarkan kode stabil, sehingga proyek pada screenshot dapat dipulihkan setelah update. Metadata kosong bukan alasan mengizinkan retry untuk semua kegagalan INTERNAL.
- [x] **Step 2 — Jalankan RED.** `bun run test apps/web/test/projectJobRoutes.test.ts apps/web/test/projectJobRetry.test.ts apps/web/test/jobProgress.test.ts apps/web/test/JobProgress.test.tsx`.
- [x] **Step 3 — Implementasikan transaksi/API/copy.** Lock project dan failed job dalam transaksi; periksa `user_id`, `kind='clipper'`, tipe pipeline, status, kategori, dan kemajuan job lebih baru. Gunakan unique `retry_of`; lookup replacement sebelum membuat baru. Replacement memiliki attempts 0/max 3, proyek/source yang sama, dan history parent utuh. API tidak SELECT `*`. UI menampilkan **Menyiapkan video**, **Mencoba ulang (2/3)** dengan countdown, serta **Proses terhenti** dan **Coba lagi** untuk transient exhausted. Disable tombol saat POST; permanent/config failure mendapat tindakan sumber/pengaturan yang sesuai. Hentikan polling pada terminal, reload sukses maksimal sekali; hapus reload otomatis pada `prepare_thumbnails failed/dead`. Error sementara hanya menjanjikan retry jika ada run_after dan anggaran tersisa. `progressLabel` menerima parameter waktu tersuntik untuk tes; pertahankan kompatibilitas caller lama lewat field opsional/default.
- [x] **Step 4 — Jalankan GREEN.** Ulangi tes focused dan `bun run typecheck`. React test memakai jsdom sesuai pola repo. Verifikasi visual fungsional melalui MCP pada app pengembangan: menunggu retry, sukses, dan terminal tampil sesuai status server; tidak perlu redesign halaman.
- [x] **Step 5 — Commit terarah.** `feat: expose bounded retry progress and safe project recovery`.

### Task 8: Verifikasi gabungan, integrasikan CI, dan siapkan rollout

**Files:** konfigurasi/operasi pada peta dan `apps/downloader/Dockerfile` untuk menyertakan skrip verifier pada image; buat `apps/downloader/tests/test_browser_retry_integration.py`, perluas `test_canary.py`, `test_compose_worker_config.py`, `test_worker_image.py`; report hasil di `docs/superpowers/verification/2026-12-12-browser-proxy-retry.md`.

**Interfaces:**
- `scripts/verify_source_download.py`: CLI `--url URL --report PATH --audio-seconds N --segment-seconds N`; memakai source_session/provider produksi dengan callback observasi tersanitasi, tanpa mengubah job pengguna. Exit 0 hanya jika audio/segmen dapat didekode dan lifecycle ditutup; report memuat revision, provider, attempt count, status HTTP/kategori, hash media, durasi, resource peak, dan cleanup result, tanpa session secrets.
- Konfigurasi produksi mengaktifkan mode sesi selalu untuk media dan mount config privat read-only pada path `CLIPROXY_SESSION_CONFIG_FILE`. Nilai batas berasal dari spec + budget Task 1; validasi saat startup sebelum mengklaim job network.

- [x] **Step 1 — Tulis tes integrasi gagal.** Dengan PostgreSQL/storage disposable dan origin/proxy lokal, simulasikan metadata 200 → audio 403 → sesi kedua/media berhasil. Assert job/proyek sama, dua identitas berbeda, child tunggal, cleanup tuntas. Tambahkan 403 terus-menerus tepat tiga attempt, proxy 407 satu attempt, lease kedaluwarsa, dan reclaim worker. Canary media harus gagal bila probe berhasil tetapi download 403; mode metadata-only tetap dibedakan. Tes image benar-benar menyalakan MCP melalui proxy lokal dan mengambil fixture media yang diberi label test, bukan hanya mencari string Dockerfile.
- [x] **Step 2 — Jalankan RED.** `uv run --locked pytest tests/test_browser_retry_integration.py tests/test_canary.py -q`; jalankan image smoke baru pada Linux. Expected FAIL untuk perilaku gabungan/kemasan yang belum terhubung, bukan karena akses internet acak.
- [x] **Step 3 — Integrasikan konfigurasi, CI, dan runbook.** Tambahkan `npm ci --prefix apps/downloader/browser-runtime`, tes Node helper, dan smoke image deterministik ke CI; jangan menaruh kredensial produksi pada PR. Canary media adalah verifier yang dijalankan operator dalam worker image melalui koneksi SSH yang sudah sah, memakai rute CLIProxy deployment dan satu percobaan per invocation. Tidak perlu membuka SSH key deployment untuk perintah arbitrer. Nightly GitHub tetap diberi label uji metadata/extractor, bukan kesehatan media produksi; caller probe di skrip canary memakai sesi dengan credential test yang sah atau melaporkan konfigurasi belum tersedia, tanpa fallback ke IP runner. Jadwal produksi tambahan bukan syarat task ini. Canary tidak otomatis mengubah pin atau membeli resource. Dokumentasikan runtime pins, pemasangan secret tanpa log, kuota, capacity check, cleanup direktori terverifikasi, health/egress/media check, dan rollback image+config. Production tetap menjalankan `uv run --no-sync`; build menggunakan GitHub/mesin Linux yang memadai. Endpoint aplikasi yang sudah ada tidak diubah; tidak ada port debugging publik.
- [x] **Step 4 — Jalankan GREEN dan validasi sesuai otorisasi.**
  - Dari `apps/downloader`: `uv run --locked pytest -q`; catat semua failure dan bedakan baseline dari regresi, tanpa menyatakan suite lulus dari rerun parsial.
  - Root: `node --test apps/downloader/browser-runtime/test/*.test.mjs`; `bun run test`; `bun run --cwd=apps/youtube-adapter test`; `bun run typecheck`; `bun run build` pada Linux; `uv run --no-project --with pyyaml==6.0.4 python -m unittest discover -s .github/tests -v`.
  - Ulangi actual DB upgrade dan smoke image. Periksa `git diff --check`, lint Python pada file yang diubah, dan laporan resource.
  - Jalankan verifier pada `https://www.youtube.com/watch?v=srREmJr8BwI` dengan rute CLIProxy/runtime calon rilis: audio 5 detik dan video 1 detik harus dapat didekode. Batas pendek membatasi output; ukur trafik sebenarnya karena protokol sumber dapat mengunduh lebih banyak. Jika video tidak tersedia, catat batas verifikasi dan gunakan sumber pembanding tanpa mengklaim kasus awal lulus.
  - Verifikasi ingest dan transkripsi lokal pada proyek tes setelah kapasitas/rute tersedia. Analisis AI hanya diuji dengan BYOK yang memang disediakan untuk pekerjaan ini; jangan meminjam kredensial lain. Jika BYOK belum tersedia, laporkan batas itu terpisah dari keberhasilan perbaikan media.
  - Rollout memerlukan otorisasi yang berlaku: ukur disk aktual; pastikan `free >= max(3 GiB, measured pull/unpack + staging + reserve)` dan reserve operasi >=1 GiB. Buat migrasi additive, gunakan image SHA yang lulus CI, jalankan satu flow verifikasi yang disetujui, periksa media/status/resource, dan rollback bila kriteria gagal. Jangan membangun image atau menghapus volume/workload lain untuk memaksa cukup disk.
- [x] **Step 5 — Commit terarah.** `test: verify browser proxy retry flow and production readiness`. Commit hanya konfigurasi, kode tes, runbook, dan bukti yang tersanitasi; push/deploy bukan konsekuensi otomatis dari commit ini.

## Penyelesaian dan handoff

Implementasi selesai ketika semua task mempunyai hasil verifikasi nyata, kasus 403 diuji pada media, retry berhenti tepat pada anggaran, sesi selalu bersih sejak pengambilan pertama, dan tidak ada kebocoran/duplikasi atau sisa browser. Keberhasilan metadata, render fixture, atau health endpoint saja tidak memenuhi kriteria ini.

Delapan tahap selesai di branch lokal `codex/fresh-browser-proxy-retry`. Tiga uji terkontrol pada video asli menghasilkan dua penolakan HTTP 403 dan satu keberhasilan dekode sampel audio dan video. Verifikasi image terakhir menggunakan fixture offline. Rincian pengujian, keputusan implementasi, dan batas verifikasi tersedia di [laporan akhir](../verification/2026-12-12-browser-proxy-retry.md). Rollout memerlukan persetujuan terpisah dan pemeriksaan yang tercantum dalam [panduan operasi](../../operations/browser-source-sessions.md).
