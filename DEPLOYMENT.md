# Deploy FG Store di Coolify

## 1. Build dan database

Pilih **Dockerfile** sebagai build pack. Aplikasi akan menjalankan migration PostgreSQL saat start.
Siapkan PostgreSQL di Coolify lalu isi `DATABASE_URL` dengan connection URL internal dari database tersebut.

## 2. Environment wajib

```dotenv
DATABASE_URL=postgresql://...
SESSION_SECRET=<random-string-minimum-32-characters>
INVENTORY_ENCRYPTION_KEY=<base64-encoded-32-byte-key>
ADMIN_EMAIL=owner@domainkamu.com
ADMIN_PASSWORD=<password-admin-kuat>
ADMIN_NAME=FG Store Owner
STORE_WHATSAPP=628xxxxxxxxxx
COOKIE_SECURE=true
PAYMENT_PROVIDER=klikqris
ALLOW_MOCK_PAY=false
AUTO_SEED_CATALOG=true
SEED_DEMO_DATA=false
APP_BASE_URL=https://store.fgdev.tech
PUBLIC_BASE_URL=https://store.fgdev.tech
EMAIL_PROVIDER=resend
RESEND_API_KEY=<runtime-secret-dari-resend>
EMAIL_FROM=FG Store <orders@mail.fgdev.tech>
EMAIL_REPLY_TO=support@fgdev.tech
CHECKOUT_RATE_LIMIT_WINDOW_SECONDS=600
CHECKOUT_RATE_LIMIT_IP_MAX=12
CHECKOUT_RATE_LIMIT_PHONE_MAX=5
```

`AUTO_SEED_CATALOG=true` memastikan katalog awal ChatGPT Plus, Notion Mandarin Starter, E-book Web Design Dasar, dan Prompt Pack Produktif tersedia secara idempotent. Seed ini tidak menimpa perubahan produk yang sudah dikelola admin. `SEED_DEMO_DATA` wajib tetap `false` (atau tidak diisi) di Coolify; URL/stok contoh serta data pembeli dan transaksi palsu hanya ditujukan untuk Docker lokal.

Generate nilai aman, jangan menggunakan contoh `.env.example` di production:

```bash
openssl rand -base64 32
```

Gunakan satu hasil untuk `INVENTORY_ENCRYPTION_KEY`, lalu hasil lain untuk `SESSION_SECRET`.

## 3. Deploy KlikQRIS Pulse Sandbox

1. Push perubahan ke branch uji. Buat aplikasi **Dockerfile** di Coolify dari branch itu, dengan domain HTTPS khusus sandbox yang diarahkan ke port internal `3000`. Sediakan PostgreSQL terpisah untuk sandbox agar transaksi simulasi dan stok uji terisolasi dari toko produksi.
2. Isi variabel wajib dari bagian 2 memakai nilai khusus sandbox. Di **Environment Variables** tandai kredensial sebagai runtime. Salin API key dan ID merchant dari **Pulse Mode → Sandbox → Dokumentasi API**. Gunakan API key Sandbox baru jika key lama sudah terlihat di dokumen atau tangkapan layar.

   ```dotenv
   APP_BASE_URL=https://sandbox-store.example.com
   PUBLIC_BASE_URL=https://sandbox-store.example.com
   PAYMENT_PROVIDER=klikqris
   KLIKQRIS_MODE=PULSE
   KLIKQRIS_ENV=sandbox
   KLIKQRIS_API_KEY=<api-key-pulse-sandbox>
   KLIKQRIS_MERCHANT_ID=<id-merchant-pulse-sandbox>
   ALLOW_MOCK_PAY=false
   SEED_DEMO_DATA=false
   EMAIL_PROVIDER=disabled
   ```

3. Deploy dan buka `https://sandbox-store.example.com/api/health`. Pastikan respons HTTP 200 dan `status` bernilai `ok`. Gunakan health check bawaan Dockerfile atau konfigurasi Coolify yang memeriksa path tersebut. Ganti domain contoh di semua langkah.
4. Pastikan KlikQRIS dapat mengakses `https://sandbox-store.example.com/api/webhooks/klikqris` melalui HTTPS tanpa login, challenge, atau pengalihan. Saat checkout, aplikasi mengirim URL ini sebagai `callback_url` bersama `order_id`, `amount`, `id_merchant`, dan `keterangan` ke `POST https://klikqris.com/api/pulse/sandbox/create`. Pulse memakai callback per transaksi.

Checkout dilindungi oleh UUID idempotensi unik di PostgreSQL. Klik ganda atau retry dengan kunci yang sama mengembalikan order yang sudah ada dan tidak membuat tagihan provider kedua. Rate limit checkout juga disimpan dengan UPSERT atomik di PostgreSQL, sehingga tetap konsisten ketika beberapa instance aplikasi berjalan sekaligus.

## 4. Selesaikan dan verifikasi misi Sandbox

1. Buka **Aktivasi Mode Live** di dashboard KlikQRIS. Jika KYC dan Direct Link sudah centang, lanjutkan ke **Buka Simulasi**. Jika transaksi Direct Link yang sudah dibuat masih `PENDING`, pilih transaksi itu dan simulasikan `PAID` untuk menyelesaikan misi pembayaran Tahap 1.
2. Di FG Store sandbox, buka `/admin/login`, lalu publish produk uji dengan varian **MANUAL_WHATSAPP** seharga Rp1.000–Rp10.000.000. Lakukan checkout dari storefront. Klik **Salin ID** di bagian **ID transaksi Sandbox** dan pastikan gambar QR, total tagihan, dan status menunggu pembayaran muncul. Checkout ini membuat transaksi dari API dan mengisi misi **Buat 1 Transaksi via API Pulse Sandbox**.
3. Di **Pulse → Sandbox → Simulasi Pembayaran**, pilih transaksi dengan nomor `FGS-…` tadi. Ubah status ke **PAID** dengan opsi kirim webhook aktif. Gunakan tombol **Uji Webhook** jika itu yang membuka halaman simulasi. Tutup halaman pesanan selama simulasi pertama agar pengecekan berkala dari browser tidak mendahului webhook.
4. Periksa hasil pengiriman di KlikQRIS dan cari log `KlikQRIS webhook accepted (HTTP 200)` dengan nomor order yang sama di **Runtime Logs** Coolify. Buka kembali halaman pesanan. Pastikan status berubah menjadi terverifikasi dan tombol WhatsApp aktif. Untuk varian otomatis dengan stok/data uji, cek bahwa akses tersedia sekali.
5. Jika dashboard bisa mengirim ulang callback yang sama, kirim ulang. Respons tetap HTTP 200 dan pengiriman pesanan tidak terduplikasi. Kembali ke **Aktivasi Mode Live** dan cek bahwa Tahap 1 dan kedua misi Tahap 2 sudah selesai.

Pulse memverifikasi signature yang disimpan dari respons create, nomor order, nominal awal, dan total. Untuk status akhir dari webhook, aplikasi mencocokkannya dengan API status KlikQRIS sebelum mengubah pesanan. Jika status provider belum terkonfirmasi atau pengecekan gagal, webhook merespons HTTP 503 supaya pengiriman bisa dicoba lagi. HTTP 400 menunjukkan payload bermasalah, misalnya referensi yang tidak dibuat oleh checkout FG Store, signature salah, atau nominal berbeda. Untuk timeout atau respons dari proxy, periksa domain HTTPS, akses publik, dan Runtime Logs.

Untuk menguji fallback secara terpisah, buat checkout kedua, simulasikan `PAID` dengan pengiriman webhook nonaktif jika opsi tersedia, lalu biarkan halaman pesanan terbuka. Pesanan pending bisa diperiksa melalui `GET /api/pulse/sandbox/status/{order_id}` paling sering setiap 30 detik per tagihan. Status yang berubah lewat fallback membuktikan rekonsiliasi, sedangkan misi webhook dikonfirmasi lewat laporan KlikQRIS dan log webhook.

## 5. Aktifkan Pulse Live

1. Setelah Tahap 2 selesai, buka dokumentasi **Pulse Live**. Cocokkan kontrak create, status, dan callback dengan Sandbox. Salin **Base URL Live**, API key Live, dan ID merchant Live dari dashboard. Lampiran Sandbox hanya mencantumkan Base URL Sandbox.
2. Selesaikan tagihan lama yang masih terbuka sebelum mengalihkan toko produksi. Di resource produksi, pertahankan domain, PostgreSQL, dan secret aplikasi produksi, lalu ubah variabel pembayaran berikut.

   ```dotenv
   PAYMENT_PROVIDER=klikqris
   KLIKQRIS_MODE=PULSE
   KLIKQRIS_ENV=production
   KLIKQRIS_PULSE_LIVE_BASE_URL=<base-url-pulse-live-dari-dashboard>
   KLIKQRIS_API_KEY=<api-key-pulse-live>
   KLIKQRIS_MERCHANT_ID=<id-merchant-pulse-live>
   ```

3. Redeploy resource produksi dan cek `/api/health`. Lakukan satu transaksi Live bernilai kecil yang kamu otorisasi, lalu konfirmasi HTTP 200 serta status dan pengiriman pesanan. Simpan resource Sandbox untuk pengujian berikutnya.

## 6. Email transaksi

Cloudflare Email Routing dipakai untuk menerima balasan seperti `support@fgdev.tech`, bukan sebagai pengirim email transaksi. Untuk pengiriman order, konfigurasi paling sederhana adalah Resend API melalui HTTPS. Ikuti panduan lengkap di [`EMAIL-SETUP.md`](./EMAIL-SETUP.md).

## Mode fulfilment

- `MANUAL_WHATSAPP`: setelah status `PAID`, tombol WhatsApp admin aktif untuk pengiriman manual.
- `SINGLE_SHARED`: satu URL atau kode bersama dikirim otomatis ke seluruh pembeli yang sudah `PAID`.
- `UNIQUE_POOL`: setiap baris URL/kode dipakai sekali. Stok dikunci ketika checkout dibuat dan ditandai terkirim sesudah callback sukses.
