# Mangrove Dashboard

Dashboard peta interaktif untuk memantau perubahan tutupan mangrove dan mengestimasi potensi *blue carbon* di **Pulau Jawa** (6 provinsi: Banten, DKI Jakarta, Jawa Barat, Jawa Tengah, DI Yogyakarta, dan Jawa Timur) pada tahun **2020–2025** (6 tahun data GMW).

> **Catatan:** Data GeoJSON hasil olahan sudah ikut tersimpan di repo (`web/public/data/`), jadi setelah *clone* kamu bisa langsung menjalankan webnya tanpa perlu mengunduh data mentah ber-gigabyte atau menjalankan Python terlebih dahulu.

---

## Kegunaan & Fitur Utama

Dashboard ini dirancang untuk melihat sebaran mangrove per klaster (bukan cuma angka tabel) dan membaca dampaknya terhadap cadangan karbon:

- **Pantau perubahan antar tahun 2020–2025** — pilih tahun lewat dropdown, lalu bandingkan luas tutupan, jumlah klaster, dan selisih perubahan (+3.340,87 ha / +11,52% di Pulau Jawa antara 2020 dan 2024).
- **Filter per provinsi & ranking kabupaten** — lihat ringkasan KPI (luas, cadangan karbon, serapan tahunan, jumlah klaster) serta daftar **8 kabupaten/kota penyimpan karbon terbesar**; saat provinsi dipilih, peta otomatis *zoom* ke wilayahnya.
- **Inspeksi per klaster di peta** — klik klaster mangrove mana saja untuk melihat ID klaster, lokasi kabupaten/provinsi, luas (ha), estimasi cadangan karbon (tCO₂e), serapan tahunan, dan status indikatif (*Konservasi* / *Prioritas Restorasi*).
- **3 mode peta dasar & 3 layer tanpa API key** — ganti basemap (**Gelap**, **Satelit**, **Topografi**) dan nyalakan/matikan layer **Klaster mangrove**, **Gradasi karbon**, serta **Batas kabupaten**.

---

## Cara Menjalankan Dashboard (Jalur Cepat)

Cukup butuh **Node.js** (teruji di v24) dan **pnpm** (10.x). Tidak perlu Python dan tidak perlu API key.

```powershell
git clone https://github.com/Jugeres/Mangrove-Dashboard.git
cd Mangrove-Dashboard/web
pnpm install
pnpm dev
```

Setelah server jalan, buka **`http://localhost:3000/`** di browser.

Perintah web lainnya (dari folder `web/`):

```powershell
pnpm build     # cek TypeScript (tsc -b) dan build produksi ke web/dist/
pnpm preview   # pratinjau hasil build produksi
```

> **Catatan Windows / PowerShell:** jika baru saja memindahkan folder proyek dan muncul error `Cannot find module ...\vite.config.js` atau `vite.js`, hapus `web/node_modules/` lalu jalankan ulang `pnpm install`.

---

## Membangun Ulang Data dari Nol (Pipeline Python — Opsional)

Kalau kamu ingin memverifikasi ulang perhitungannya, mengubah filter ukuran klaster/faktor karbon, atau menarik ulang data mentah GMW & GADM dari sumber asli, jalankan pipeline ETL-nya dengan **Python 3.12+**.

### 1. Pasang dependency Python

Dari **root repo**:

```powershell
python -m pip install -r requirements.txt
```

*(Opsional: jika ingin terisolasi dari proyek Python lain, buat virtual environment dulu dengan `python -m venv .venv` sebelum meng-install.)*

### 2. Unduh data mentah (~1,0 GB unduhan / ~5,2 GB setelah ekstrak)

```powershell
python -m scripts.download_raw_data
```

Skrip ini otomatis mengunduh:
- **Global Mangrove Watch (GMW) v4.1.12** tahun 2020–2025 dari Zenodo
- **Batas administrasi GADM 4.1 level 2** (kabupaten/kota Indonesia) dari UC Davis

Hasilnya disimpan di `data/raw/` (folder ini diabaikan Git karena tiap file `.gpkg` ~800 MB, melebihi batas ukuran file GitHub). Skrip aman dijalankan ulang karena file yang sudah lengkap akan dilewati.

### 3. Olah data menjadi GeoJSON dashboard

```powershell
python -m scripts.build_inventory_data
```

Skrip ini memotong data ke Pulau Jawa (plus prototipe DKI Jakarta), menghitung luas akurat di proyeksi *equal-area* **EPSG:6933**, mengelompokkan poligon yang saling terhubung menjadi klaster (minimal **0,09 ha**), lalu menimpa berkas di `web/public/data/`:
- `java_mangrove_<tahun>.geojson` untuk **2020–2025**
- `java_batas_provinsi.geojson` & `java_summary.json`
- `dki_mangrove_<tahun>.geojson` (2020–2025), `dki_summary.json`

Butuh tahun tertentu saja (uji cepat):

```powershell
python -m scripts.build_inventory_data 2021        # hanya 2021
python -m scripts.build_inventory_data --out data/uji   # tulis ke folder lain
```

Output terverifikasi saat ini (Pulau Jawa):

| Tahun | Klaster | Luas (ha) | Karbon biomassa (MtCO₂e) |
|-------|--------:|----------:|-------------------------:|
| 2020  | 7.476   | 28.990,04 | 20,987 |
| 2021  | 7.996   | 29.857,61 | 21,615 |
| 2022  | 8.277   | 30.314,53 | 21,946 |
| 2023  | 8.548   | 30.892,60 | 22,365 |
| 2024  | 8.952   | 32.330,91 | 23,406 |
| 2025  | 12.033  | 34.807,02 | 25,198 |

Tren naik konsisten setiap tahun; lompatan 2024→2025 (klaster +3.081) perlu dicek sebelum dipakai untuk klaim kebijakan, karena bisa dipengaruhi pembaruan mosaik GMW tahun tersebut.

---

## Metodologi Singkat & Batasan Data

Agar angka di dashboard tidak disalahartikan saat dipakai presentasi atau analisis lanjut:

- **Sumber tunggal:** Semua tahun memakai **GMW v4.1.12** (resolusi 30 m, lisensi CC BY 4.0) agar perbandingan antar tahun konsisten.
- **Estimasi karbon bersifat indikatif:** Memakai faktor default rata-rata **6 plot lapangan di Pulau Jawa** (Teluk Jakarta & Bekasi), yaitu **197,44 tC/ha** (**723,95 tCO₂e/ha**) dan serapan **8,0 tCO₂e/ha/tahun**. Perhitungan baru mencakup **biomassa atas permukaan**; karbon akar dan *Soil Organic Carbon* (SOC) belum dihitung.
- **Status klaster:** Label *Konservasi / Prioritas Restorasi* diturunkan dari tren perubahan luas kabupaten antara 2020 dan 2024, bukan hasil survei kondisi vegetasi di lapangan.
- **Batas wilayah:** Masih memakai **GADM 4.1 level 2** untuk kebutuhan prototipe (untuk pelaporan resmi perlu diganti batas resmi BIG).

---

## Struktur Repo & Tech Stack

```text
Mangrove-Dashboard/
├── data/raw/                  # data mentah GMW & GADM (otomatis dibuat skrip, di-ignore Git)
├── scripts/
│   ├── download_raw_data.py   # unduh GMW 2020–2025 & GADM ke data/raw/
│   └── build_inventory_data.py# olah data spasial + estimasi blue carbon ke GeoJSON
├── web/
│   ├── public/data/           # GeoJSON & ringkasan JSON siap pakai
│   └── src/
│       ├── App.tsx            # UI dashboard, peta MapLibre, filter, dan popup klaster
│       └── index.css          # styling tema gelap & popup
└── requirements.txt           # dependency Python (geopandas, shapely, pyogrio, pyproj, requests)
```

**Frontend:** React 19 · TypeScript · Vite 7 · Tailwind CSS 4 · MapLibre GL 5 (basemap gelap dari tile OSM yang digelapkan via *paint property*, satelit dari Esri World Imagery).
