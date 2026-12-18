# Penghitungan memori sesi sumber Klipmatic

18 Desember 2026. Pengguna memilih pengukuran PSS pada worker Coolify yang ada. Detail desain ini diajukan untuk persetujuan.

## Tujuan

Video baru harus bisa melewati **Ambil video** ketika worker memiliki kapasitas. Pada rilis `a1d0276`, worker menghentikan persiapan Chrome dengan alasan `MEMORY_LIMIT`. Puncak penggunaan kontainer saat itu 1,09 GiB dari batas 2 GiB dan penghitung OOM tetap nol. Dalam uji terisolasi dengan image yang sama, 13 proses berbagi halaman yang sama. Penjumlahan RSS mencapai 1,76 GiB, pengukuran PSS proses mencapai 137 MiB, dan puncak kontainer mencapai 156 MiB. Pemeriksaan RSS menghentikan sesi tersebut.

Ruang lingkupnya pengukuran memori, keputusan antrean, log, dan verifikasi pada worker sumber. Terapkan perlindungan ini pada jalur analisis baru dan penyiapan pratinjau yang memakai supervisor sesi sumber yang sama.

## Pendekatan

1. **PSS per sesi dan cgroup per kontainer.** Ukur bagian memori yang dipakai setiap proses milik sesi. Biaya pembacaan PSS perlu diukur pada Chrome yang dipakai di produksi. Ini pilihan pengguna karena langsung memperbaiki penghitungan memori dan dapat diterapkan di worker Coolify yang ada.
2. **Cgroup saja.** Pengukurannya sederhana. Nilai total mencakup worker, job lain, dan cache sehingga atribusi penggunaan ke satu sesi memerlukan isolasi tambahan.
3. **Worker browser khusus per slot.** Batas kontainer dapat diterapkan per slot dan kapasitas dapat ditambah per replika. Pendekatan ini membutuhkan RAM dan perubahan pengelolaan deploy yang lebih besar.

## Perilaku worker

- **Sebelum mulai.** Gunakan ruang yang tersedia pada host dan cgroup untuk pemeriksaan awal. Sediakan minimal 950 MiB dan ruang disk yang dipersyaratkan oleh sesi. Balikkan klaim yang kehilangan kapasitas sebelum bootstrap ke antrean tanpa menghabiskan percobaan. Pengguna melihat **Menunggu giliran** dan jumlah slot aktual. Setelah lima menit, alur antrean menampilkan batas waktu dan **Coba lagi**. Batas paralel global tiga job per fitur berlaku bersama kapasitas aktual worker.
- **Saat sesi berjalan.** Jumlahkan nilai `Pss` dari `/proc/<pid>/smaps_rollup` untuk proses yang dimiliki sesi. PSS membagi halaman bersama sesuai jumlah pemakainya. Cocokkan identitas proses sebelum dan sesudah pembacaan agar proses yang berakhir atau PID yang dipakai ulang dapat dikeluarkan dari sampel. Gunakan 1,5 GiB sebagai batas PSS per sesi dan 2 GiB sebagai batas keras Docker. Lanjutkan pengecekan disk, ukuran profil, ukuran staging, tenggat, dan heartbeat setiap sesi.
- **Pembacaan terputus.** Jika salah satu proses hidup gagal diukur, tandai sampel sebagai parsial dan ukur lagi pada pemeriksaan berikutnya. Batas keras kontainer melindungi worker selama pengukuran ulang. Usulan saya adalah menghentikan sesi setelah tiga sampel parsial berturut-turut. Catat kegagalan pengukuran secara terpisah dan perlakukan sebagai gangguan sementara. Gunakan antrean yang sudah ada, dengan paling banyak tiga percobaan dan jeda 60 serta 300 detik. Uji akses pengukuran Chrome dan MCP pada image kandidat dengan pengetatan izin produksi.
- **Batas sesi benar-benar terlewati.** Hentikan proses milik sesi lewat mekanisme cleanup yang sudah ada, simpan status gagal dengan alasan MEMORY_LIMIT, dan lepaskan slot setelah cleanup terkonfirmasi. Job yang gagal dapat dicoba lagi melalui aksi yang berlaku untuk tahap itu. Gangguan pengukuran, kapasitas antrean, dan batas sesi mempunyai alasan yang dapat dibedakan.
- **Log operator.** Pada kegagalan, catat ID job, jenis job, tahap, nomor percobaan, alasan, PSS dan ambang sesi dalam byte. Ikutkan penggunaan dan batas cgroup saat terbaca. Catat keadaan sampel parsial saat berubah agar frekuensi log tetap rendah. Gunakan allowlist log untuk nilai numerik dan enum.

## Verifikasi

1. Jalankan ulang skenario memori bersama di worker Linux. Sesi berjalan ketika RSS gabungan melewati 1,5 GiB dan PSS terukur berada di bawahnya.
2. Gunakan alokasi privat di kontainer uji dengan ambang sesi yang diturunkan. Pastikan supervisor menghentikan sesi dengan MEMORY_LIMIT, semua proses miliknya berhenti, dan job berikutnya dapat berjalan. Uji juga PID yang keluar atau dipakai ulang dan pembacaan yang gagal beberapa kali.
3. Uji kapasitas sebelum klaim dan setelah klaim sebelum bootstrap. Pastikan pengembalian job ke antrean memulihkan jatah percobaan seperti sebelum klaim, slot sesuai kondisi worker, **Coba lagi** memakai alur antrean yang ada, dan dua permintaan ulang menghasilkan satu pengganti aktif.
4. Jalankan Chrome dan MCP dari image kandidat dengan profil, batas kontainer, dan izin produksi. Pastikan sampel PSS tersedia dan biaya sampling muat dalam tenggat serta interval heartbeat yang berlaku.
5. Di staging terisolasi, analisis tautan YouTube yang baru untuk lingkungan tersebut. Verifikasi **Ambil video** berjalan lewat Chrome, dilanjutkan transkripsi dan pencarian highlight hingga kandidat muncul di **Riwayat Analisis**. Putar satu kandidat untuk memastikan jalur pratinjau ikut berjalan. Simpan bukti log dan cleanup untuk image yang sama.
6. Push dan deploy produksi melalui CI/CD Coolify memerlukan persetujuan eksplisit. Setelah rilis, cek kesehatan worker dan konfirmasi satu ingest baru lewat alur normal.

[Dokumentasi memori Chromium](https://chromium.googlesource.com/chromium/src/+/HEAD/docs/memory/key_concepts.md) · [Dokumentasi Linux proc](https://www.kernel.org/doc/html/latest/filesystems/proc.html) · [Dokumentasi Linux cgroup v2](https://www.kernel.org/doc/html/latest/admin-guide/cgroup-v2.html) · [Panduan operasi sesi sumber](../../operations/browser-source-sessions.md)
