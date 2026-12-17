# Pemulihan pratinjau YouTube di Riwayat

17 Desember 2026. Pengguna memilih perbaikan worker Coolify yang ada. Desain ini menunggu persetujuan sebelum implementasi.

## Tujuan

Pulihkan pratinjau dari analisis YouTube yang sudah tersimpan. Pada revisi produksi `49db64c`, video uji `CdZccrrQiCA` menghasilkan 10 kandidat dan belum memiliki segmen siap putar. Pemeriksaan terbaru berhenti saat verifikasi proxy, sementara pemeriksaan terpisah mendapatkan dua respons CONNECT 200. Uji sebelumnya juga mengukur Chrome dan proses ekstraksi melewati batas memori internal saat berjalan bersamaan. Di lingkungan terisolasi, pemutaran, penyimpanan edit, dan pemulihan segmen kedaluwarsa sudah berhasil setelah worker membuat media.

## Pendekatan

- **Perbaiki worker Coolify yang ada.** Ini pilihan pengguna. Pulihkan pengambilan untuk tautan, proyek, dan kandidat yang sudah ada dengan memperbaiki siklus hidup Chrome serta penanganan kegagalan proxy. Keberhasilan pengambilan bergantung pada akses ke media sumber.
- **Unggah salinan MP4 ke proyek.** Jalur ini memungkinkan pemilik melanjutkan dari file asli saat sumber menolak akses. Jalur tersebut memerlukan penyesuaian unggahan, penyimpanan, dan pencocokan timeline.

## Perilaku worker

1. Beri satu tahap persiapan sumber batas 120 detik dan maksimal dua alokasi sesi CLIProxy. Hitung alokasi yang gagal pada pemeriksaan awal serta sesi yang gagal setelah Chrome dibuka dalam batas yang sama. Jika pemeriksaan proxy sementara gagal atau identitas egress berubah, gunakan sisa alokasi hanya setelah relay dan proses milik sesi pertama selesai dibersihkan dan waktu masih cukup. Catat setiap identitas yang terverifikasi melalui mekanisme privat yang ada sebelum mengakses sumber. Gunakan profil Chrome baru saat membuka sesi browser berikutnya.
2. Ambil cookie dan user agent melalui Chrome DevTools MCP, lalu tutup Chrome dan MCP sebelum menjalankan ekstraktor. Gunakan relay terverifikasi yang sama selama ekstraksi. Setelah URL dan header media didapat, tutup relay dan ambil segmen langsung dari VPS. Jalankan proses dengan batas 2 GiB per kontainer dan satu sesi browser aktif per worker.
3. Teruskan tahap kegagalan, kategori, dan kode HTTP yang tersedia ke log terstruktur bersama ID job dan nomor percobaan. Catat asal respons HTTP dan pertahankan penyebab penghentian oleh pengawas, seperti timeout atau batas memori. Gangguan sementara memakai antrean yang ada dengan maksimal tiga percobaan, jeda 60 dan 300 detik, serta `Retry-After` yang lebih panjang. Kegagalan autentikasi atau konfigurasi proxy dan sumber yang dinyatakan tidak tersedia mengikuti status akhir yang sudah ada. Log dan respons publik hanya membawa metadata yang diizinkan. Kredensial, cookie, fingerprint, dan URL media bertanda tangan hanya digunakan dalam konteks privat yang membutuhkannya.

## Verifikasi dan rilis

- Uji kegagalan proxy sementara sebelum dan sesudah Chrome dibuka, batas dua alokasi, pembatalan, dan cleanup. Uji bahwa Chrome sudah berhenti saat ekstraktor mulai, relay masih bisa dipakai oleh ekstraktor, dan relay sudah berhenti saat transfer langsung dimulai. Periksa log terhadap rincian sensitif dan pastikan kegagalan berakhir dalam batas waktu.
- Jalankan fixture Linux dengan Chrome dan FFmpeg dari image calon rilis. Gunakan image yang sama untuk mengambil dan mendekode rentang kandidat asli `1532–1608` detik dari `CdZccrrQiCA` di kontainer uji terisolasi pada jaringan produksi. Simpan hasil verifikasi media, penggunaan resource, dan bukti cleanup sebelum mengajukan rilis.
- Setelah otorisasi rilis dan CI/CD Coolify lulus, siapkan ulang pratinjau lewat proyek yang sama dan pastikan aksi berulang memakai satu job aktif. Di Chrome, putar pratinjau, ubah zoom, simpan, lalu buka klip yang sama dari **Editor Tersimpan**. Cocokkan ID klip dan zoom setelah memuat ulang halaman. Pastikan **Riwayat Analisis** menampilkan 10 kandidat asli.

[Operasi sesi sumber](../../operations/browser-source-sessions.md) · [Desain pengambilan sumber](2026-12-12-fresh-browser-proxy-retry-design.md)
