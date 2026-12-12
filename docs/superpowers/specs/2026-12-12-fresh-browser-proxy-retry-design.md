# Desain pengambilan video dengan browser baru, CLIProxy, dan retry

Tanggal: 12 Desember 2026 (WIB).
Status: disetujui pengguna pada 12 Desember 2026 melalui jawaban "sudah sesuai"; siap menjadi dasar rencana implementasi.
Ruang lingkup saat ini: investigasi dan desain, kemudian rencana implementasi.


## Perubahan pengguna saat implementasi — 12 Desember 2026

Pengguna menambahkan pemisahan autentikasi/pembuatan link dan unduhan file utama, lalu menegaskan tujuan unduhan langsung adalah **VPS tanpa proxy**. Instruksi ini menggantikan ketentuan sebelumnya yang mewajibkan proxy yang sama untuk transfer file utama.

Pengguna juga secara eksplisit mengizinkan uji/build terisolasi melalui `ssh pos-vps` setelah pembersihan disk. Ini menggantikan larangan build di VPS untuk pengujian tersebut; layanan produksi, database, volume, serta batas resource tetap dijaga. Tidak ada izin deploy atau pengulangan job produksi.

- Setiap video/percobaan tetap memulai browser bersih dan lease CLIProxy baru untuk akses sumber, metadata, dan resolusi link.
- Setelah URL media serta header yang diperlukan diperoleh, tutup browser dan relay proxy sebelum mentransfer audio/video. Transfer utama menggunakan koneksi langsung VPS dengan proxy dinonaktifkan secara eksplisit.
- URL bertanda tangan/header hanya berada dalam konteks privat percobaan; tidak disimpan ke job, log, atau respons UI. Hanya artefak handoff privat yang diperlukan boleh bertahan melewati penutupan profil, lalu dibuang pada akhir percobaan.
- Retry tetap tiga percobaan total dengan jeda 60/300 detik: browser/lease baru → resolusi URL baru → tutup proxy → transfer langsung baru. Fallback tidak boleh diam-diam memindahkan transfer utama kembali ke proxy.
- Kelayakan pindah IP harus diuji dengan media nyata. Status 403 pada koneksi langsung dicatat apa adanya; keberhasilan ekstraksi link tidak membuktikan transfer berhasil. Jika provider mengikat URL ke IP pembuatnya, laporkan batas dan evaluasi jalur resolusi yang tetap memenuhi unduhan langsung.
- Infrastruktur helper yang sudah dibuat tetap relevan; kontrak provider/supervisor/handler/verifier harus memisahkan fase resolusi dari fase transfer sebelum integrasi pipeline.

## Tujuan dan keputusan pengguna

Pengguna meminta pemeriksaan kegagalan pada tahap **Ambil video** dan rencana perbaikan. Setelah membahas pemulihan, pengguna memilih **browser dan proxy baru sejak awal setiap video**, lalu menambahkan **retry fallback**.

Hasil yang diinginkan: setiap pengambilan video dari sumber eksternal memiliki sesi browser bersih dan sesi CLIProxy sendiri sejak percobaan pertama. Jika pengambilan gagal karena masalah sementara, sistem mencoba kembali dengan pasangan browser dan proxy baru, dalam proyek yang sama.

Browser untuk pekerjaan ini berjalan di VPS. Otomasi browser memakai Chrome DevTools MCP, sesuai batasan pengguna. Pemeriksaan maupun implementasi tidak bergantung pada browser pribadi, profil desktop, atau mouse pengguna.

Angka batas retry, batas resource, struktur modul, dan perilaku tombol pemulihan di bawah adalah usulan teknis Codex untuk ditinjau, bukan preferensi yang sudah dinyatakan pengguna.

## Bukti dari sistem yang berjalan

Pemeriksaan dilakukan terhadap commit lokal dan image produksi `293775bfbf8adf47a22ff0238ce0242ca943783d`.

- Video YouTube terkait: `srREmJr8BwI`.
- Job ingest dibuat sekitar 12.36 WIB dan berakhir sekitar 12.44 WIB pada 12 Desember 2026. Status akhirnya `dead`, `attempts=3`, `max_attempts=3`, `progress=5`, `error_code=SOURCE_BLOCKED`.
- Pesan operator: `ERROR: unable to download video data: HTTP Error 403: Forbidden`.
- Pada ketiga percobaan, probe metadata berhasil. Pengambilan caption keluar dengan kode 1, kemudian `download_audio` gagal. Log caption hanya mencatat `UNAVAILABLE`; penyebab caption yang lebih rinci tidak tersedia.
- Worker sudah memiliki HTTP/HTTPS proxy CLIProxy, yt-dlp `2026.7.4`, yt-dlp-ejs `0.8.0`, Deno `2.9.4`, dan plugin bgutil `1.3.2`. Masalah ini tidak dapat dijelaskan sebagai proxy atau JavaScript runtime yang belum dipasang.
- Fallback transkrip di `handlers/ingest.py` hanya dipanggil ketika probe metadata gagal. Kegagalan audio sesudah metadata berhasil tidak melewati jalur tersebut. Cobalt tidak dikonfigurasi di produksi.
- Antrean sudah memiliki retry setelah 60 dan 300 detik, tetapi belum membuat sesi browser/proxy baru untuk tiap percobaan.
- UI tetap menampilkan **Pipeline aktif** dan **Coba lagi beberapa menit lagi** setelah job berhenti. Endpoint status belum mengirim jumlah percobaan atau waktu retry berikutnya.
- Canary yang ada memeriksa metadata dari GitHub runner; ia belum membuktikan unduhan media melalui rute CLIProxy produksi.
- VPS memiliki RAM 4 GiB. Selama pemeriksaan, disk sempat mencapai 100%; pengukuran berikutnya menunjukkan sekitar 991 MiB kosong. Kapasitas harus diukur kembali sebelum perubahan runtime diaktifkan.

HTTP 403 sudah terbukti. Penyebab lebih dalam—misalnya identitas jaringan, sesi/token media, atau perilaku extractor—belum terbukti. Browser dan proxy baru adalah strategi yang dipilih pengguna; keberhasilannya harus diuji, bukan diasumsikan.

## Pendekatan yang dipertimbangkan

| Pendekatan | Konsekuensi | Keputusan |
| --- | --- | --- |
| Browser dan proxy baru hanya setelah unduhan diblokir | Menekan tambahan waktu, RAM, dan trafik pada jalur normal | Direkomendasikan semula, tetapi tidak dipilih pengguna |
| Browser dan proxy baru sejak awal setiap video, dengan sesi baru lagi saat retry | Isolasi berlaku sejak awal; menambah biaya startup dan penggunaan resource untuk setiap pengambilan | **Dipilih pengguna**, ditambah retry fallback |

Mengulang downloader dengan konfigurasi sesi yang sama tidak memenuhi kebutuhan ini.

## Cakupan dan batas

- Berlaku pada pengambilan sumber eksternal yang didukung proyek, termasuk ingest dan pengambilan segmen video berikutnya. Jangan memperluas daftar platform atau format yang didukung dalam perubahan ini.
- Cache sumber dan segmen yang sudah valid tetap dapat dipakai. Browser baru diperlukan ketika benar-benar mengakses sumber eksternal, bukan ketika membaca hasil yang sudah tersimpan.
- Setiap percobaan untuk satu video memiliki profil browser dan lease proxy sendiri. Beberapa segmen dari video yang sama boleh memakai sesi percobaan yang sama selama lease masih valid.
- Tahap berikutnya yang berjalan setelah sesi ditutup membuat sesi baru. URL media bertanda tangan, cookie, dan token lama tidak dibawa ke sesi baru.
- Proyek, kepemilikan sumber, provenance, BYOK, dan hasil yang sudah selesai dipertahankan. Tidak ada video atau transkrip fixture sebagai pengganti keberhasilan produksi.
- Perubahan ini tidak menambahkan akun YouTube, layanan pengunduh berbayar, provider proxy lain, pembelian paket, atau mekanisme penyelesaian challenge secara otomatis.

## Arsitektur yang diusulkan

### Pengelola sesi di worker

Tambahkan pengelola sesi yang mengembalikan konteks eksplisit per percobaan. Konteks berisi identitas percobaan, endpoint relay lokal, profil browser sementara, cookie/UA yang diperlukan, masa berlaku lease, serta handle proses untuk cleanup. Rahasia tidak masuk ke payload job, respons API, atau log.

Usulan kemasan: helper Node dan runtime browser di image worker yang sudah ada. Python tetap mengatur antrean, yt-dlp, FFmpeg, dan storage. Helper berkomunikasi dengan Chrome DevTools MCP melalui stdio. Pilihan ini menjaga deployment pada sembilan image yang sudah ada; tidak menambah layanan publik.

Paket MCP dan browser dipin pada versi yang telah diuji bersama dalam image. Instalasi dilakukan saat build di GitHub runner, bukan pada startup VPS. CLI MCP yang diperiksa menyediakan opsi headless, executable, profil sementara, dan proxy server; kompatibilitas image Linux tetap harus diuji.

Konteks sesi diteruskan ke probe, caption, transcript fallback, audio, dan pengambilan segmen. Hindari pengubahan `os.environ` global untuk mengganti proxy: gunakan environment/argumen khusus subprocess dan klien khusus percobaan. Akses database/storage internal tetap menggunakan konfigurasi internal yang sesuai.

Relay loopback worker tidak dapat dipakai sebagai `127.0.0.1` dari container adapter/bgutil lain. Pilihan awal untuk metadata adalah klien `youtubei.js` per percobaan di helper worker. Provider token yang tetap berjalan pada service terpisah harus menerima lease upstream yang sama melalui kontrak per-request yang terverifikasi, bukan endpoint loopback worker. Jika kontrak itu tidak didukung, gunakan provider lokal dalam sesi setelah uji kelayakan; jangan mengandalkan proxy global service tersebut. Pengujian identitas mencakup jalur provider ini.

### Lease CLIProxy dan konsistensi identitas

Dokumentasi CLIProxy membedakan **Sticky IP** yang mempertahankan IP untuk durasi tertentu dan **Rotating IP** yang mengganti IP per request. Karena metadata dan media perlu memakai identitas yang konsisten, gunakan lease sticky baru per percobaan, bukan rotasi pada setiap request. Dokumentasi menyebut durasi sticky hingga 120 menit. [CLIProxy account mode](https://help.cliproxy.com/traffic/using-setup)

- Bentuk lease harus mengikuti koneksi yang benar-benar didukung akun pengguna. Periksa generator/configuration akun; jangan menebak format username atau mengasumsikan paket aktif mendukung semua mode.
- Browser dan downloader menggunakan lease yang sama. Proxy terautentikasi dapat diberikan melalui relay HTTP CONNECT lokal agar kredensial upstream tidak ditaruh pada command line browser.
- Relay hanya tersedia bagi proses percobaan yang bersangkutan, mengikat loopback, dan berhenti bersama sesi. Implementasi relay serta mekanisme pemberian rahasia lewat stdin/file privat dipilih pada tahap implementasi dan diuji.
- Verifikasi IP keluar sebelum mengakses sumber. Lease baru harus menghasilkan IP yang berbeda dari percobaan sebelumnya untuk job tersebut dan lease video terakhir pada worker. Bukti pembanding berupa fingerprint privat yang tetap tersedia setelah worker restart; alamat/kredensial tidak dikirim ke UI.
- Jika lease mengembalikan IP yang sama atau IP berubah di tengah bootstrap, minta pengganti secara terbatas: maksimum dua alokasi lease dalam satu percobaan antrean. Jika tetap tidak memenuhi syarat, laporkan kegagalan proxy; jangan menganggap rotasi berhasil.
- Setelah lease habis atau koneksi berubah identitas, buang cookie/token/URL media sesi tersebut dan jadwalkan percobaan baru.

Dokumentasi yt-dlp menjelaskan bahwa banyak sumber mengharuskan pengambilan media memakai IP, cookie, dan header yang sesuai dengan ekstraksi URL. Ini mendukung desain satu identitas per percobaan, tetapi bukan bukti bahwa kasus ini disebabkan oleh IP yang berubah. [yt-dlp FAQ](https://github.com/yt-dlp/yt-dlp/wiki/FAQ)

### Siklus satu percobaan

1. Klaim job yang sudah ada dan periksa cache, validitas sumber, serta kepemilikannya.
2. Periksa kapasitas, alokasikan lease baru, verifikasi egress, lalu buka proses browser dengan profil kosong melalui MCP.
3. Buka URL sumber yang telah dinormalisasi; tunggu hasil bootstrap secara terbatas. Ambil hanya konteks sesi yang diperlukan dari profil sementara itu.
4. Jalankan probe dan pengambilan caption/audio/media dengan konteks yang sama. Ekstraksi URL media diulang dalam sesi ini, bukan menggunakan URL dari sesi sebelumnya.
5. Verifikasi berkas/hasil yang dibutuhkan, simpan melalui mekanisme storage yang sudah ada, lalu lanjutkan antrean hanya sekali.
6. Pada sukses, kegagalan, timeout, atau pembatalan: hentikan browser, MCP, relay, dan subprocess turunannya; hapus profil, cookie, token, serta berkas sementara milik percobaan.

Kirim heartbeat selama startup browser dan pengambilan media agar reaper tidak menganggap worker hilang ketika pekerjaan masih berlangsung.

## Retry dan fallback

### Satu pemilik retry

Antrean tetap menjadi pemilik retry. Usulan batas: **tiga percobaan total**, termasuk percobaan pertama; jeda awal tetap 60 dan 300 detik agar sesuai sistem sekarang. Setiap percobaan membuat browser dan lease baru.

Fallback provider tidak boleh memanggil ulang handler atau membuat rangkaian retry baru. Retry internal yt-dlp/HTTP/FFmpeg harus dinonaktifkan atau dibatasi secara eksplisit dalam anggaran percobaan yang sama; jangan membiarkan tiga lapisan masing-masing mencoba tiga kali.

| Keadaan | Perilaku |
| --- | --- |
| HTTP 403 sumber, 429, timeout, koneksi terputus, atau browser crash | Tutup sesi; antrekan percobaan berikutnya dengan browser dan lease baru jika anggaran masih tersedia |
| Retry-After dari upstream | Hormati waktu yang diminta; jangan mencoba lebih cepat daripada batas provider |
| Proxy 407/kredensial tidak valid | Hentikan dan tampilkan kegagalan konfigurasi, tanpa rotasi berulang |
| Sumber privat, dihapus, age/geo restricted, URL invalid/unsupported | Hentikan sesuai klasifikasi sumber; jangan memakai retry untuk mengubah pembatasan akses |
| Disk/memori tidak cukup | Jangan meluncurkan browser; catat sebab kapasitas, bukan `SOURCE_BLOCKED` |
| Ekstraksi/signature/token gagal | Catat sebagai masalah extractor/token yang terpisah dari penolakan HTTP; percobaan tetap terbatas, dan hasilnya tidak diklaim sebagai proxy rusak |
| Batas percobaan tercapai | Status terminal yang jujur, tanpa menjadwalkan pekerjaan diam-diam |

### Fallback di dalam percobaan

- Pertahankan caption-first. Jika caption tidak tersedia atau gagal, coba penyedia transkrip yang sudah ada dengan konteks sesi yang sama, lalu audio untuk transkripsi lokal bila diperlukan.
- Tutup celah saat metadata berhasil tetapi audio kemudian diblokir: fallback transkrip tetap dapat dicoba secara terbatas apabila belum dicoba pada percobaan tersebut. Hasil harus lolos validasi durasi/timestamp/coverage dan disimpan dengan provenance yang benar.
- Fallback metadata `youtubei.js` tidak boleh memakai singleton sesi global yang berbeda dari browser percobaan. Adaptasikan dengan konteks per percobaan sebelum dipakai pada jalur baru; jangan mengirimkannya lewat proxy global lama secara diam-diam.
- Integrasi PO token/bgutil harus membuktikan dukungan konteks yang diperlukan dalam percobaan tersebut. Jika token yang dibutuhkan tidak dapat dibuat dengan identitas yang benar, hasilnya kegagalan token yang dapat didiagnosis, bukan keberhasilan metadata semu.
- Ketersediaan transkrip tidak membuktikan video dapat diunduh. Preview/export baru dianggap siap setelah media nyata berhasil diambil dan divalidasi. Pengambilan segmen berikutnya menggunakan pengelola sesi dan anggaran retry yang sama.
- Batch thumbnail mempertahankan hasil yang sudah sukses. Kegagalan transport sementara pada item yang belum selesai harus dapat dijadwalkan ulang secara terbatas; jangan menelan semua kegagalan lalu melaporkan seluruh tahap siap.

## Data, idempotensi, dan UI

Pertahankan status antrean `queued/running/done/failed/dead` dan penghitung `attempts/max_attempts`. Tambahkan metadata eksekusi JSON yang terstruktur untuk fase, kategori penyebab, waktu fase, dan fingerprint egress privat. Tidak ada browser profile, cookie, token, signed URL, atau kredensial di database.

Endpoint status hanya mengeluarkan field aman: status, progress, attempts, max_attempts, run_after, fase publik, kode error, dan apakah retry manual tersedia. Fingerprint/proxy/session internals tidak ikut terserialisasi.

Perubahan perilaku UI yang diusulkan:

- Saat mempersiapkan sesi, tampilkan **Menyiapkan video**; rincian proxy/browser bukan bagian alur pengguna.
- Saat menunggu retry, tampilkan **Mencoba ulang (2/3)** serta waktu percobaan berikutnya.
- Setelah batas retry sementara, tampilkan **Proses terhenti** dengan pesan yang sesuai dan tindakan **Coba lagi**. Untuk penyebab permanen/konfigurasi, tampilkan tindakan sumber/pengaturan yang sesuai, bukan tombol retry otomatis yang tidak dapat memperbaiki penyebabnya. Hilangkan klaim bahwa proses masih aktif atau akan pulih hanya dengan menunggu.
- Tombol tersebut membuat satu job pengganti dalam proyek yang sama dengan anggaran baru, setelah pemeriksaan kepemilikan dan status terminal. Klik ganda mengembalikan job aktif yang sama. Riwayat job lama tidak dihapus/reset.
- Jika proses sudah berhasil atau tahap berikutnya sudah aktif, permintaan retry lama tidak mengulangi transkripsi/analisis atau biaya yang sudah terjadi.

Enqueue tahap berikutnya dan pencatatan keberhasilan harus dibuat atomik/idempoten. Worker crash setelah menyimpan hasil atau sesudah enqueue tidak boleh menghasilkan dua job berikutnya untuk tahap yang sama. Mekanisme kunci/indeks dipilih saat rencana implementasi, dengan tes crash-window yang nyata.

## Resource dan operasi

Usulan awal untuk VPS ini: satu sesi browser aktif pada worker; browser ditutup sebelum Whisper/analisis lokal dijalankan. Batas bootstrap 120 detik, heartbeat paling lambat setiap 15 detik, dan timeout media tetap eksplisit dengan deadline yang lebih pendek daripada masa berlaku lease.

Profil/cache browser memiliki kuota dan direktori sementara khusus. Batas byte staging ditentukan dari ukuran media yang didukung, bukan dibiarkan tumbuh tanpa batas. Cleanup harus mencakup keadaan proses dibunuh; startup hanya membersihkan direktori milik percobaan yang terbukti tidak aktif.

Sebelum rollout, hitung kebutuhan pull/unpack image, staging media, profil browser, dan ruang cadangan. Usulan lantai awal adalah 3 GiB kosong untuk memulai rollout, lalu disesuaikan dengan ukuran image/hasil pengujian; sisakan setidaknya 1 GiB cadangan saat operasi. Jika kebutuhan terukur lebih besar, pakai angka yang lebih besar. Pembersihan menyasar cache/image/temp yang terverifikasi tidak terpakai, tanpa menghapus volume database/media atau workload lain.

Browser disiapkan dalam image CI. Endpoint HTTPS dan IP/port yang sudah ada tetap menjadi endpoint aplikasi. Tidak ada pembukaan port debugging publik.

## Observabilitas

Gunakan event terstruktur: persiapan sesi, lease terverifikasi, browser siap, fase pengambilan, fallback yang dipakai, retry terjadwal, hasil final, dan cleanup. Hubungkan dengan job/project/attempt dan durasi.

Simpan status HTTP asli terpisah dari exit code subprocess. Catat kategori penyebab aman agar kegagalan caption berikutnya tidak hanya terlihat sebagai `UNAVAILABLE`. Rahasia, cookie, signed media URL, header autentikasi, dan raw stderr yang belum disanitasi dilarang masuk log.

## Verifikasi yang menentukan keberhasilan

1. **Kelayakan runtime:** dari image calon rilis, buktikan MCP dapat membuka browser bersih melalui lease akun CLIProxy yang nyata; buktikan browser/downloader berbagi IP dan pergantian percobaan menghasilkan IP baru. Jika ini tidak didukung akun/runtime, hentikan implementasi jalur yang bergantung padanya dan laporkan batas tepatnya.
2. **Regresi kasus utama:** unduh audio dan satu segmen video yang dapat didekode dari `srREmJr8BwI` melalui runtime dan rute proxy tersebut. Keberhasilan metadata saja tidak cukup. Jika videonya tidak lagi tersedia, catat itu dan gunakan sumber pengganti yang benar-benar sebanding tanpa menyatakan kasus awal sudah terverifikasi.
3. **Integrasi terkendali:** simulasikan metadata sukses + media 403 pada percobaan pertama, lalu media sukses pada sesi kedua. Buktikan profil/lease berbeda, hasil masuk proyek yang sama, dan tahap berikutnya hanya dibuat sekali.
4. **Kegagalan permanen:** 403 terus-menerus berhenti tepat pada batas; 407/private/unsupported tidak menyebabkan loop; kegagalan extractor tidak dilabel sebagai masalah IP tanpa bukti.
5. **Fallback:** caption tidak tersedia, transkrip tersedia/tidak valid, audio diblokir, dan segmen tetap diblokir menghasilkan status/provenance yang benar. Tidak ada fixture dianggap media nyata.
6. **Lifecycle dan kapasitas:** timeout, crash, pembatalan, kehabisan disk, serta worker restart tidak meninggalkan browser/relay/profil atau job duplikat. Ukur puncak RAM, disk, durasi, dan trafik.
7. **UI/API:** status retry/terminal konsisten, countdown benar, retry manual diperiksa kepemilikannya, klik ganda tidak menggandakan job, dan respons/log tidak membocorkan konteks sesi.
8. **CI/CD:** pemeriksaan deterministik berjalan di CI; image tetap dibangun dari SHA yang lolos tes di GitHub. Smoke test media dengan kredensial produksi dijalankan secara terbatas melalui runtime yang benar, terpisah dari unit test dan tidak menjadi retry internet tanpa batas.

Rencana rollout setelah implementasi: migrasi additive, deploy image hasil CI setelah otorisasi, satu pekerjaan verifikasi yang disetujui, lalu pengamatan hasil/media/resource. Rollback memakai image terakhir yang diketahui baik tanpa menghapus data. Tidak ada deploy atau pengulangan job pengguna sebagai bagian dari tahap desain ini.

## Yang diserahkan kepada implementer

- Versi pasti paket MCP, browser, relay, dan extractor ditentukan dari uji kompatibilitas. Jangan mengubah pin yt-dlp hanya karena ada versi lebih baru tanpa mereproduksi dan memverifikasi kasusnya.
- Detail transport helper, skema metadata eksekusi, constraint idempotensi, dan cara integrasi provider dipilih mengikuti kontrak di atas.
- Label/spacing UI dapat mengikuti komponen yang ada; tidak diperlukan redesign halaman.
- Anggaran resource dan TTL lease disesuaikan hasil pengukuran dalam batas produk dan kapasitas VPS, lalu dicatat dalam konfigurasi.

## Pemeriksaan kelengkapan desain

Pemeriksaan dilakukan sendiri menggunakan checklist builder; ini bukan review independen. Hal yang harus dibuktikan melalui eksperimen sudah ditempatkan sebagai gerbang kelayakan: kemampuan lease akun, konsistensi identitas provider/token, serta browser Linux melalui MCP. Batas retry, cakupan cache/segmen, lifecycle, status terminal, dan aturan idempotensi ditetapkan sebagai usulan konkret untuk ditinjau pengguna.

Persetujuan dokumen ini menjadi dasar menyusun rencana implementasi rinci dengan skill writing-plans; bukan perintah untuk langsung mengubah atau menerapkan produk.
