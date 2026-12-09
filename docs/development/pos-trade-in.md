# Tukar Tambah POS

Tukar Tambah adalah pelunasan penjualan menggunakan nominal barang tukaran. Harga jual, diskon item, dan total penjualan tetap dihitung oleh pricing POS. Nilai Tukar Tambah disimpan sebagai baris `payments` dengan metode `trade_in`.

## Alur kasir

1. Pilih pelanggan terdaftar dan masukkan barang baru ke CART.
2. Buka pembayaran, pilih Tukar Tambah, dan masukkan nominal barang tukaran.
3. Jika nilai barang lebih rendah dari sisa belanja, lunasi sisanya melalui Cash, EDC, atau Transfer. Jika lebih tinggi, POS menampilkan selisih yang dibayar tunai kepada pelanggan.
4. Selesaikan transaksi setelah tagihan lunas. Jika saldo kas di sistem kurang, kasir tetap bisa menyelesaikan checkout dan mencatat tambahan uang fisik lewat Kas Masuk pada shift yang sama.

Tukar Tambah tidak memerlukan preset akun atau terminal. Bagian untuk melunasi belanja dibatasi oleh sisa tagihan belanja setelah penggunaan saldo. Dana Titip baru dibayar melalui Cash, EDC, atau Transfer. Penerimaan dan pemrosesan fisik barang lama dilakukan secara manual.

## Nota dan customer portal

Untuk penjualan Rp5.000.000 dengan Tukar Tambah Rp2.000.000 dan Cash Rp3.000.000:

- kolom HARGA menampilkan harga dasar masing-masing item;
- Total Pembayaran dan TOTAL ITEM menampilkan total penjualan Rp5.000.000;
- CART, detail transaksi internal, dan customer portal menampilkan nominal Tukar Tambah Rp2.000.000 serta Cash Rp3.000.000.

Aturan total Nota berlaku pada full design, full design front only, serta overlay, termasuk jika pelanggan juga menggunakan saldo Dana Titip. Format QR dan akses portal tidak berubah. Portal hanya membuka transaksi pelanggan yang sesuai dengan sesi pelanggan yang sudah diverifikasi; rincian pelunasan tidak memuat catatan internal atau data rekening/terminal.

Jika nilai Tukar Tambah Rp1.495.003 dan sisa belanja Rp1.149.500, pembayaran yang diakui sebesar Rp1.149.500 dan kas keluar sebesar Rp345.503. Nota desain penuh dan riwayat melalui QR menampilkan selisih tunai.

## Kas, laporan, dan koreksi

Pembayaran Cash menambah kas shift. Selisih Tukar Tambah yang dibayar tunai tercatat sebagai pengeluaran kas. Saldo kas menurut sistem dapat menjadi negatif sampai tambahan kas dicatat. Laporan Closing menampilkan nilai penuh barang tukaran pada barang masuk. Laporan pemasukan bank mencatat EDC dan Transfer.

Void dan refund mencatat pembalikan per metode asli. Petugas harus menerima kembali selisih tunai dari pelanggan dan mengonfirmasinya sebelum mengoreksi transaksi. Sistem mencatat pengembalian itu sebagai pemasukan kas di shift register yang sedang aktif. Pengembalian fisik barang tukaran dilakukan secara manual.

## Database dan validasi

Migration `0031_pos_trade_in` hanya menambahkan nilai enum `payment_method.trade_in`. Tabel pembayaran, nominal, metadata, serta hubungan dengan penjualan menggunakan struktur yang sudah ada. Tidak ada reset database atau perubahan data transaksi lama.

Jalankan migration pada environment tujuan sebelum memakai aplikasi yang telah diperbarui, menggunakan prosedur backup dan deployment project. Untuk lokal: `npm run db:deploy -- --env-file .env`.

Validasi terkait:

- `npm run check:pos-stage-1c`
- `npm run check:pos-financials`
- `npm run check:receipt-pdf`
- `npm run check:current-business`
- `npm run test:financial:local`
