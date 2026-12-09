# Progres Mangrove Dashboard — 9 Desember 2026

## Ringkasan
Selesai menangani 3 hal utama: (1) desain + implementasi UI panel kontrol yang bisa menyusut + dropdown tahun 2020–2025, (2) pemrosesan data GMW 2020–2025 jadi GeoJSON per tahun, (3) dokumentasi README diperbarui.

## 1. Desain FigCraft (desktop)
- Panah collapse/expand (`‹` / `›`) pada header panel "Kontrol Peta"
- Ganti segmented tombol tahun jadi `<select>` dropdown 6 opsi (2020–2025)
- Tambah varian panel menyusut (collapsed, lebar ~64 px)
- Ekspor: `docs/design/desktop-1440.png` dan `docs/design/desktop-collapsed.png`

## 2. Implementasi UI (`web/src/App.tsx`)
- Tipe `Tahun` diperluas: `2020 | 2021 | 2022 | 2023 | 2024 | 2025`
- Tahun jadi dropdown; tahun tanpa data diberi label `(belum ada data)`, peta kosong + notifikasi
- Panel kiri bisa menyusut jadi tombol `›`, `max-h` + scroll agar legenda bawah kiri tidak tertutup
- Panel kanan ("Cadangan karbon per kabupaten") juga bisa menyusut/buka
- **Lazy-load**: hanya muat GeoJSON tahun yang dipilih (cache per tahun); 2020 & 2024 dimuat latar belakang untuk panel perbandingan
- Label sumber: `2020–2025`; KPI menampilkan `—` saat data belum ada

## 3. Pipeline data 6 tahun
- `scripts/build_inventory_data.py`: dukung 2020–2025, satu baca `.gpkg` per tahun dipakai untuk DKI + Jawa; CLI `python -m scripts.build_inventory_data 2021` dan `--out <dir>`
- `scripts/download_raw_data.py`: semua URL Zenodo 2020–2025 dicek HTTP 200
- Regression check: file 2020 & 2024 byte-identik dengan versi lama (angka tidak bergeser)

## 4. Data output (`web/public/data/`)
Baru: `java_mangrove_{2021,2022,2023,2025}.geojson` dan `dki_mangrove_{2021,2022,2023,2025}.geojson`  
Diperbarui: `dki_summary.json`, `java_summary.json`  
2020 & 2024 tidak berubah.

### Hasil Pulau Jawa
| Tahun | Klaster | Luas (ha) | Karbon (MtCO₂e) |
|---|---:|---:|---:|
| 2020 | 7.476 | 28.990,04 | 20,987 |
| 2021 | 7.996 | 29.857,61 | 21,615 |
| 2022 | 8.277 | 30.314,53 | 21,946 |
| 2023 | 8.548 | 30.892,60 | 22,365 |
| 2024 | 8.952 | 32.330,91 | 23,406 |
| 2025 | 12.033 | 34.807,02 | 25,198 |

Catatan: lonjakan 2024→2025 (klaster +3.081) perlu dicek sebelum dipakai klaim kebijakan (sudah dicatat di README).

## 5. `README.md`
- Judul & fitur diperluas ke 2020–2025
- Tabel statistik 6 tahun
- Perintah uji per tahun, ukuran unduhan diperbarui
- Sumber ditampilkan sebagai `2020–2025`

## 6. Verifikasi
- `npx tsc --noEmit`: 0 error
- `pnpm run build`: sukses
- Browser (playwright-cli): semua tahun tampil benar, lazy load hanya ambil 2020 + 2024 saat awal, collapse/expand berfungsi, 0 console error

## 7. Commit
- `66b7d29` — UI: panel kontrol & analitik bisa menyusut + dropdown tahun 2020–2025
- `bc6159b` — Data: olah GMW 2020–2025 jadi GeoJSON per tahun
- `17ffbf9` — UI: lazy-load data per tahun + label sumber 2020–2025

## Sisa untuk sesi berikutnya
- Implementasi **mobile** (desain mobile sudah ada di FigCraft frame id 190)
- Verifikasi lonjakan data 2024→2025

## Catatan lingkungan
- Dev server berjalan di `http://localhost:3001` (sesi ini)
- Jendela browser dibiarkan terbuka untuk verifikasi langsung
