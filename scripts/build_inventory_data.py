#!/usr/bin/env python
"""Bangun data inventori mangrove untuk dashboard (DKI + Pulau Jawa).

Input data mentah disimpan di folder repo ini (diabaikan oleh Git):
  - data/raw/_gmw_v4112_2020.gpkg ... _gmw_v4112_2025.gpkg
  - data/raw/_gadm/gadm41_IDN_2.json

Kalau belum ada, jalankan: python -m scripts.download_raw_data

Cara menjalankan:
  python -m scripts.build_inventory_data          # semua tahun 2020-2025
  python -m scripts.build_inventory_data 2021     # hanya tahun tertentu (uji cepat)
  python -m scripts.build_inventory_data --out <dir>   # tulis ke folder lain

Output DKI (MVP lama, dipertahankan):
  - web/public/data/dki_mangrove_<tahun>.geojson  (2020-2025)
  - web/public/data/dki_summary.json

Output Pulau Jawa (6 provinsi):
  - web/public/data/java_mangrove_<tahun>.geojson  (2020-2025)
  - web/public/data/java_batas_provinsi.geojson
  - web/public/data/java_summary.json

Output seluruh Indonesia (38 provinsi, termasuk 4 pemekaran Papua):
  - web/public/data/idn_mangrove_<tahun>.geojson  (2020-2025)
  - web/public/data/idn_batas_provinsi.geojson
  - web/public/data/idn_summary.json
  File peta IDN diringkas agar layak dimuat browser: hanya klaster
  >= MIN_TAMPIL_IDN_HA, geometri disederhanakan adaptif, presisi 4 desimal.
  Statistik (luas/karbon) TETAP dihitung dari seluruh klaster.

Aturan yang dipakai (../Project Mangrove/WHITE_PAPER.md), ringkasannya ada di README.md:
  - satu sumber untuk semua tahun: GMW v4.1.12
  - luas dihitung di EPSG:6933 (equal-area), bukan EPSG:4326
  - klaster = komponen poligon yang terhubung (connected component)
  - poligon lebih kecil dari MIN_CLUSTER_HA dibuang sebagai noise
  - batas wilayah: GADM 4.1 level 2, including Kepulauan Seribu
  - densitas karbon = rata-rata 6 plot studi lapangan di Jawa (biomassa,
    belum termasuk SOC). SOC sengaja tidak dihitung karena belum terverifikasi.
"""

from __future__ import annotations

import json
import re
import sys
import warnings
from pathlib import Path

import geopandas as gpd
import numpy as np
from shapely.geometry import shape

warnings.filterwarnings("ignore", message="GeoSeries.notna", category=UserWarning)

ROOT = Path(__file__).resolve().parents[1]
# Data mentah (GMW/GADM) kini disimpan di dalam repo dashboard agar pipeline
# bisa dijalankan dari hasil clone GitHub. Folder ini diabaikan oleh Git.
VALIDASI = ROOT / "data" / "raw"
OUT = ROOT / "web" / "public" / "data"

BBOX = (106.2, -6.8, 107.3, -5.8)          # DKI Jakarta + sekitarnya
# 6 provinsi Jawa + laut sekitar. Batas timur harus mencakup Kepulauan Kangean
# dan Masalembu (Sumenep, Jawa Timur) sampai ~116,6 E; pemotongan tetap per
# provinsi, jadi bbox lebar tidak menarik mangrove Sumatra/Bali.
BBOX_JAWA = (104.5, -9.2, 116.8, -5.0)
BBOX_IDN = (94.9, -11.1, 141.1, 6.1)       # seluruh Indonesia + laut sekitar
MIN_CLUSTER_HA = 0.09                      # ~1 piksel GMW 30 m x 30 m
TAHUN = (2020, 2021, 2022, 2023, 2024, 2025)

# --- Pengaturan file peta seluruh Indonesia ---
# Klaster di bawah ambang ini tidak ditulis ke GeoJSON peta (di bawah 2 piksel
# pada zoom nasional). Statistik tetap dihitung dari SELURUH klaster.
MIN_TAMPIL_IDN_HA = 1.0
# Presisi koordinat 4 desimal (~11 m) sudah memadai untuk sumber 30 m;
# presisi lebih tinggi hanya menambah ukuran file tanpa manfaat visual.
PRESISI_IDN = 4
# Toleransi simplifikasi adaptif (meter) mengikuti ukuran tiap klaster.
SIMPLIFY_IDN_M = (10.0, 100.0)

# NAME_1 di GADM 4.1 -> (nama tampilan, kode klaster)
PROVINSI_JAWA = {
    "Banten": ("Banten", "BTN"),
    "JakartaRaya": ("DKI Jakarta", "DKI"),
    "JawaBarat": ("Jawa Barat", "JBR"),
    "JawaTengah": ("Jawa Tengah", "JTG"),
    "Yogyakarta": ("Daerah Istimewa Yogyakarta", "DIY"),
    "JawaTimur": ("Jawa Timur", "JTM"),
}

# NAME_1 GADM 4.1 (34 provinsi) -> (nama tampilan, ibu kota, kode klaster).
# GADM 4.1 terbit 2022 sehingga belum memisahkan 4 provinsi Papua baru
# (lihat PEMEKARAN_PAPUA); Papua/Papua Barat di sini = wilayah sisanya.
PROVINSI_IDN = {
    "Aceh": ("Nanggroe Aceh Darussalam", "Banda Aceh", "ACH"),
    "SumateraUtara": ("Sumatera Utara", "Medan", "SUMUT"),
    "SumateraBarat": ("Sumatera Barat", "Padang", "SUMBAR"),
    "Riau": ("Riau", "Pekanbaru", "RIAU"),
    "KepulauanRiau": ("Kepulauan Riau", "Tanjung Pinang", "KEPRI"),
    "Jambi": ("Jambi", "Jambi", "JAMBI"),
    "SumateraSelatan": ("Sumatera Selatan", "Palembang", "SUMSEL"),
    "BangkaBelitung": ("Bangka Belitung", "Pangkal Pinang", "BABEL"),
    "Bengkulu": ("Bengkulu", "Bengkulu", "BENGKULU"),
    "Lampung": ("Lampung", "Bandar Lampung", "LAMPUNG"),
    "Banten": ("Banten", "Serang", "BTN"),
    "JakartaRaya": ("DKI Jakarta", "Jakarta", "DKI"),
    "JawaBarat": ("Jawa Barat", "Bandung", "JBR"),
    "JawaTengah": ("Jawa Tengah", "Semarang", "JTG"),
    "Yogyakarta": ("Daerah Istimewa Yogyakarta", "Yogyakarta", "DIY"),
    "JawaTimur": ("Jawa Timur", "Surabaya", "JTM"),
    "Bali": ("Bali", "Denpasar", "BALI"),
    "NusaTenggaraBarat": ("Nusa Tenggara Barat", "Mataram", "NTB"),
    "NusaTenggaraTimur": ("Nusa Tenggara Timur", "Kupang", "NTT"),
    "KalimantanBarat": ("Kalimantan Barat", "Pontianak", "KALBAR"),
    "KalimantanTengah": ("Kalimantan Tengah", "Palangkaraya", "KALTENG"),
    "KalimantanSelatan": ("Kalimantan Selatan", "Banjarbaru", "KALSEL"),
    "KalimantanTimur": ("Kalimantan Timur", "Samarinda", "KALTIM"),
    "KalimantanUtara": ("Kalimantan Utara", "Tanjung Selor", "KALTARA"),
    "SulawesiUtara": ("Sulawesi Utara", "Manado", "SULUT"),
    "Gorontalo": ("Gorontalo", "Gorontalo", "GORONTALO"),
    "SulawesiTengah": ("Sulawesi Tengah", "Palu", "SULTENG"),
    "SulawesiBarat": ("Sulawesi Barat", "Mamuju", "SULBAR"),
    "SulawesiSelatan": ("Sulawesi Selatan", "Makassar", "SULSEL"),
    "SulawesiTenggara": ("Sulawesi Tenggara", "Kendari", "SULTRA"),
    "Maluku": ("Maluku", "Ambon", "MALUKU"),
    "MalukuUtara": ("Maluku Utara", "Sofifi", "MALUT"),
    "PapuaBarat": ("Papua Barat", "Manokwari", "PABAR"),
    "Papua": ("Papua", "Jayapura", "PAPUA"),
}

# 4 provinsi Papua hasil pemekaran 2022 dibentuk dari gabungan kabupaten
# GADM level-2 (data batas asli GADM, bukan karangan). Nama kabupaten
# memakai NAME_2 GADM apa adanya.
PEMEKARAN_PAPUA = {
    "Papua Selatan": {
        "induk": "Papua",
        "ibu_kota": "Merauke",
        "kode": "PAPSEL",
        "kabupaten": {"Merauke", "Asmat", "Mappi", "BovenDigoel"},
    },
    "Papua Tengah": {
        "induk": "Papua",
        "ibu_kota": "Nabire",
        "kode": "PAPTENG",
        "kabupaten": {
            "Nabire", "Paniai", "Mimika", "Dogiyai", "Deiyai",
            "IntanJaya", "Puncak", "PuncakJaya",
        },
    },
    "Papua Pegunungan": {
        "induk": "Papua",
        "ibu_kota": "Jayawijaya",
        "kode": "PAPEG",
        "kabupaten": {
            "Jayawijaya", "PegununganBintang", "Tolikara", "Yahukimo",
            "MamberamoTengah", "LannyJaya", "Nduga", "Yalimo",
        },
    },
    "Papua Barat Daya": {
        "induk": "PapuaBarat",
        "ibu_kota": "Sorong",
        "kode": "PABARDAYA",
        "kabupaten": {
            "KotaSorong", "Sorong", "SorongSelatan", "RajaAmpat",
            "Tambrauw", "Maybrat",
        },
    },
}

# Kabupaten -> provinsi baru (hanya untuk 4 provinsi pemekaran).
KAB_PEMEKARAN = {
    kab: prov
    for prov, info in PEMEKARAN_PAPUA.items()
    for kab in info["kabupaten"]
}

SUMBER = {
    "dataset": "Global Mangrove Watch (GMW) v4.1.12",
    "versi": "4.1.12",
    "tahun": list(TAHUN),
    "resolusi": "30 m",
    "lisensi": "CC BY 4.0",
    "url": "https://zenodo.org/records/21346457",
    "batas_wilayah": "GADM 4.1 level 2 (kabupaten/kota)",
    "proyeksi_luas": "EPSG:6933 (equal-area)",
    "definisi_klaster": (
        f"Komponen poligon yang terhubung; luas minimal {MIN_CLUSTER_HA} ha"
    ),
}

# Faktor karbon biomassa dari 6 plot lapangan publishes di Pulau Jawa.
# Angka di bawah dibaca langsung dari PDF lokal (lihat KARBON_SUMBER).
PLOT_T_C_HA = {
    "Teluk Jakarta (Dawi et al. 2025)": [262.59, 193.25, 96.17, 171.73],
    "Bekasi (Purwangka et al. 2026)": [256.75, 204.15],
}
FAKTOR_T_C_HA = round(
    sum(v for values in PLOT_T_C_HA.values() for v in values)
    / sum(len(values) for values in PLOT_T_C_HA.values()),
    2,
)
FAKTOR_T_CO2E_HA = round(FAKTOR_T_C_HA * 44 / 12, 2)
SERAPAN_T_CO2E_HA_TAHUN = 8.0  # Murray et al. 2011, dikutip Dawi et al. 2025

KARBON_SUMBER = {
    "status": (
        "Estimasi dengan faktor default (biomassa atas permukaan; "
        "akar dan SOC tidak termasuk)"
    ),
    "kolam": "Biomassa atas permukaan saja; akar (belowground) dan SOC tidak termasuk",
    "serapan_referensi": "Murray et al. 2011, dikutip Dawi et al. 2025",
    "catatan": (
        "Faktor diterapkan seragam pada luas tutupan, bukan hasil pengukuran "
        "per klaster. Angka bersifat indikatif dan belum divalidasi lapangan."
    ),
    "faktor_biomassa_tC_per_ha": FAKTOR_T_C_HA,
    "faktor_biomassa_tCO2e_per_ha": FAKTOR_T_CO2E_HA,
    "faktor_serapan_tCO2e_per_ha_tahun": SERAPAN_T_CO2E_HA_TAHUN,
    "konversi_c_ke_co2e": "44/12",
    "jumlah_plot": sum(len(v) for v in PLOT_T_C_HA.values()),
    "plot_tC_per_ha": PLOT_T_C_HA,
    "referensi": [
        {
            "judul": "Potensi Karbon Biru (Blue Carbon) Ekosistem Mangrove di Teluk Jakarta untuk Mitigasi Perubahan Iklim",
            "penulis": "Dawi, M.R.S., Sulistiono, Kamal, M.M. (2025)",
            "publikasi": "ILMU KELAUTAN: Indonesian Journal of Marine Sciences 30(3):475-484",
            "file": "Potensi Karbon Biru Ekosistem Mangrove di Teluk Jakarta.pdf",
        },
        {
            "judul": "Estimasi Stok Karbon Biomassa Atas Permukaan pada Ekosistem Mangrove di Kawasan Pusat Restorasi dan Pembelajaran Mangrove Segarajaya, Tarumajaya, Kabupaten Bekasi",
            "penulis": "Purwangka, F. et al. (2026)",
            "publikasi": "Buletin Oseanografi Marina 15(3):425-436",
            "file": "81642-299513-1-PB.pdf",
        },
    ],
    "soc": {
        "status": "Belum diverifikasi; tidak dihitung (# TODO VERIFIKASI)",
        "catatan": (
            "Kedua studi di atas mengukur karbon biomassa (di atas permukaan). "
            "Komponen Soil Organic Carbon (SOC) belum memiliki faktor terverifikasi "
            "di proyek ini, sehingga tidak dimasukkan ke total cadangan karbon."
        ),
    },
}


def daftar_provinsi_idn() -> list[tuple[str, str, str]]:
    """(nama, ibu kota, kode) untuk 34 provinsi GADM + 4 pemekaran Papua."""
    hasil = list(PROVINSI_IDN.values())
    hasil += [
        (nama, info["ibu_kota"], info["kode"])
        for nama, info in PEMEKARAN_PAPUA.items()
    ]
    return sorted(hasil)


def nama_rapi(nama: str) -> str:
    """GADM menulis 'JakartaUtara'; tampilkan sebagai 'Jakarta Utara'."""
    return re.sub(r"(?<=[a-z])(?=[A-Z])", " ", nama).strip()


def batas_java() -> gpd.GeoDataFrame:
    """Batas kabupaten/kota untuk 6 provinsi di Pulau Jawa."""
    path = VALIDASI / "_gadm" / "gadm41_IDN_2.json"
    if not path.exists():
        raise SystemExit(
            f"Batas GADM belum ada: {path}\n"
            "Jalankan: python -m scripts.download_raw_data"
        )
    gj = json.loads(path.read_text(encoding="utf8"))
    baris = []
    for f in gj["features"]:
        p = f["properties"]
        if p.get("NAME_1") not in PROVINSI_JAWA:
            continue
        provinsi, kode = PROVINSI_JAWA[p["NAME_1"]]
        baris.append(
            {
                "provinsi": provinsi,
                "kode": kode,
                "kabupaten": nama_rapi(p["NAME_2"]),
                "geometry": shape(f["geometry"]),
            }
        )
    return gpd.GeoDataFrame(baris, crs="EPSG:4326")


def batas_dki() -> gpd.GeoDataFrame:
    """Batas kabupaten/kota DKI Jakarta, termasuk Kepulauan Seribu."""
    path = VALIDASI / "_gadm" / "gadm41_IDN_2.json"
    if not path.exists():
        raise SystemExit(
            f"Batas GADM belum ada: {path}\n"
            "Jalankan: python -m scripts.download_raw_data"
        )
    gj = json.loads(path.read_text(encoding="utf8"))
    feats = [
        f for f in gj["features"]
        if f["properties"].get("NAME_1") == "JakartaRaya"
    ]
    return gpd.GeoDataFrame(
        {"kabupaten": [nama_rapi(f["properties"]["NAME_2"]) for f in feats]},
        geometry=[shape(f["geometry"]) for f in feats],
        crs="EPSG:4326",
    )


def batas_idn() -> gpd.GeoDataFrame:
    """Batas kabupaten/kota seluruh Indonesia, termasuk 4 provinsi Papua baru."""
    path = VALIDASI / "_gadm" / "gadm41_IDN_2.json"
    if not path.exists():
        raise SystemExit(
            f"Batas GADM belum ada: {path}\n"
            "Jalankan: python -m scripts.download_raw_data"
        )
    gj = json.loads(path.read_text(encoding="utf8"))
    baris = []
    for f in gj["features"]:
        p = f["properties"]
        name1 = p.get("NAME_1")
        if name1 not in PROVINSI_IDN:
            continue
        name2 = p["NAME_2"]
        provinsi, _, kode = PROVINSI_IDN[name1]
        # Kabupaten yang termasuk provinsi pemekaran dipindah ke induk barunya.
        prov_baru = KAB_PEMEKARAN.get(name2)
        if prov_baru and PEMEKARAN_PAPUA[prov_baru]["induk"] == name1:
            provinsi = prov_baru
            kode = PEMEKARAN_PAPUA[prov_baru]["kode"]
        baris.append(
            {
                "provinsi": provinsi,
                "kode": kode,
                "kabupaten": nama_rapi(name2),
                "geometry": shape(f["geometry"]),
            }
        )
    return gpd.GeoDataFrame(baris, crs="EPSG:4326")


def baca_gmw(tahun: int, bbox) -> gpd.GeoDataFrame:
    path = VALIDASI / f"_gmw_v4112_{tahun}.gpkg"
    if not path.exists():
        raise SystemExit(
            f"Poligon GMW {tahun} belum ada: {path}\n"
            "Jalankan: python -m scripts.download_raw_data"
        )
    mg = gpd.read_file(path, bbox=bbox, where="cntry_iso3 = 'IDN'", engine="pyogrio")
    return mg.to_crs(6933)


def komponen(geom_eq, minimum_ha: float = MIN_CLUSTER_HA):
    """Pecah geometri hasil intersection menjadi poligon komponen terhubung."""
    gabungan = geom_eq.union_all()
    geometris = list(gabungan.geoms) if hasattr(gabungan, "geoms") else [gabungan]
    return [
        g for g in geometris
        if g.geom_type == "Polygon" and g.area / 10_000 >= minimum_ha
    ]


def klaster_dki(mg_eq, prov_eq, kab_eq, kab, tahun: int) -> gpd.GeoDataFrame:
    """Potong GMW dengan batas DKI dan pecah jadi komponen terhubung."""
    potongan = mg_eq.geometry.intersection(prov_eq)
    potongan = potongan[~potongan.is_empty & potongan.notna()]
    layers = komponen(potongan)

    baris = []
    for urut, poly in enumerate(sorted(layers, key=lambda g: -g.area), start=1):
        tops = kab_eq.geometry.intersection(poly).area
        kabupaten = kab.iloc[tops.idxmax()]["kabupaten"] if len(tops) else "Tidak diketahui"
        baris.append(
            {
                "cluster_id": f"DKI-{tahun}-{urut:03d}",
                "tahun": tahun,
                "area_ha": round(poly.area / 10_000, 3),
                "kabupaten": kabupaten,
                "source": SUMBER["dataset"],
            }
        )
    return gpd.GeoDataFrame(baris, geometry=layers, crs="EPSG:6933").to_crs("EPSG:4326")


def klaster_java(mg_eq, kab, kab_eq, tahun: int) -> gpd.GeoDataFrame:
    """Potong GMW per provinsi Jawa, lalu pecah jadi komponen terhubung."""
    baris: list[dict] = []
    layers = []

    for provinsi, kode in PROVINSI_JAWA.values():
        kab_prov = kab_eq[kab_eq["provinsi"] == provinsi]
        if kab_prov.empty:
            continue
        prov_eq = kab_prov.geometry.union_all()
        potongan = mg_eq.geometry.intersection(prov_eq)
        potongan = potongan[~potongan.is_empty & potongan.notna()]
        poligon = komponen(potongan)

        for urut, poly in enumerate(sorted(poligon, key=lambda g: -g.area), start=1):
            luas = poly.area / 10_000
            tops = kab_eq.geometry.intersection(poly).area
            kabupaten = kab.iloc[tops.idxmax()]["kabupaten"] if len(tops) else "Tidak diketahui"
            baris.append(
                {
                    "cluster_id": f"{kode}-{tahun}-{urut:03d}",
                    "tahun": tahun,
                    "provinsi": provinsi,
                    "kabupaten": kabupaten,
                    "area_ha": round(luas, 3),
                    "karbon_biomassa_tco2e": round(luas * FAKTOR_T_CO2E_HA, 2),
                    "densitas_tco2e_per_ha": FAKTOR_T_CO2E_HA,
                    "serapan_tahunan_tco2e": round(luas * SERAPAN_T_CO2E_HA_TAHUN, 2),
                    "sumber_karbon": (
                        "estimasi faktor default; biomassa atas permukaan; "
                        "akar/SOC tidak termasuk"
                    ),
                    "source": SUMBER["dataset"],
                }
            )
            layers.append(poly)

    return gpd.GeoDataFrame(baris, geometry=layers, crs="EPSG:6933").to_crs("EPSG:4326")


def klaster_idn(
    mg_eq: gpd.GeoDataFrame,
    kab: gpd.GeoDataFrame,
    kab_eq: gpd.GeoDataFrame,
    tahun: int,
) -> gpd.GeoDataFrame:
    """Potong GMW seluruh Indonesia per provinsi, lalu pecah jadi komponen.

    Memakai spatial index agar tiap provinsi hanya memproses poligon yang
    berpotongan (bukan seluruh 224 ribu poligon per provinsi).
    """
    sidx = mg_eq.sindex
    baris: list[dict] = []
    layers = []
    kode_prov = (
        kab.drop_duplicates("provinsi").set_index("provinsi")["kode"].to_dict()
    )

    for provinsi in sorted(kab["provinsi"].unique()):
        kab_prov = kab_eq[kab_eq["provinsi"] == provinsi]
        if kab_prov.empty:
            continue
        prov_eq = kab_prov.geometry.union_all()
        calon = sidx.query(prov_eq, predicate="intersects")
        if len(calon) == 0:
            continue
        subset = mg_eq.iloc[calon]
        potongan = subset.geometry.intersection(prov_eq)
        potongan = potongan[~potongan.is_empty & potongan.notna()]
        poligon = komponen(potongan)
        if not poligon:
            continue

        kode = kode_prov.get(provinsi, "IDN")
        for urut, poly in enumerate(sorted(poligon, key=lambda g: -g.area), start=1):
            luas = poly.area / 10_000
            tops = kab_prov.geometry.intersection(poly).area
            kabupaten = "Tidak diketahui"
            if len(tops) and tops.notna().any():
                kabupaten = kab_prov.loc[tops.idxmax(), "kabupaten"]
            baris.append(
                {
                    "cluster_id": f"{kode}-{tahun}-{urut:03d}",
                    "tahun": tahun,
                    "provinsi": provinsi,
                    "kabupaten": kabupaten,
                    "area_ha": round(luas, 3),
                    "karbon_biomassa_tco2e": round(luas * FAKTOR_T_CO2E_HA, 2),
                    "densitas_tco2e_per_ha": FAKTOR_T_CO2E_HA,
                    "serapan_tahunan_tco2e": round(luas * SERAPAN_T_CO2E_HA_TAHUN, 2),
                    "sumber_karbon": (
                        "estimasi faktor default; biomassa atas permukaan; "
                        "akar/SOC tidak termasuk"
                    ),
                    "source": SUMBER["dataset"],
                }
            )
            layers.append(poly)

    return gpd.GeoDataFrame(baris, geometry=layers, crs="EPSG:6933").to_crs("EPSG:4326")


def siapkan_peta_idn(gdf_eq: gpd.GeoDataFrame) -> gpd.GeoDataFrame:
    """Siapkan geometri untuk file peta: buang klaster kecil, sederhanakan.

    `gdf_eq` harus dalam EPSG:6933 (satuan meter). Luas & karbon TIDAK diubah —
    nilai `area_ha` tetap dari geometri asli sebelum disederhanakan.
    """
    peta = gdf_eq[gdf_eq["area_ha"] >= MIN_TAMPIL_IDN_HA].copy()
    if peta.empty:
        return gdf_eq.iloc[0:0].to_crs("EPSG:4326")

    luas_m2 = peta.geometry.area.to_numpy()
    toleransi = np.clip(
        np.sqrt(luas_m2) / 8.0, SIMPLIFY_IDN_M[0], SIMPLIFY_IDN_M[1]
    )
    peta["geometry"] = peta.geometry.simplify(toleransi, preserve_topology=True)
    return peta.to_crs("EPSG:4326")


KOLOM_PETA_IDN = [
    "cluster_id",
    "tahun",
    "provinsi",
    "kabupaten",
    "area_ha",
    "karbon_biomassa_tco2e",
    "serapan_tahunan_tco2e",
    # status baru ada setelah tahap terapkan_status; penulis menyaring kolom
    # yang belum ada, jadi aman diletakkan di sini.
    "status",
]


def tulis_geojson_idn(gdf: gpd.GeoDataFrame, path: Path) -> None:
    """Tulis GeoJSON peta dengan presisi koordinat terkendali."""
    kolom = [k for k in KOLOM_PETA_IDN if k in gdf.columns] + ["geometry"]
    gdf[kolom].to_file(
        path,
        driver="GeoJSON",
        engine="pyogrio",
        layer_options={"COORDINATE_PRECISION": PRESISI_IDN},
    )


def ringkas(gdf: gpd.GeoDataFrame, kolom_kab: str) -> dict:
    """Agregat statistik untuk satu tahun."""
    total = float(gdf["area_ha"].sum())
    per_kab = (
        gdf.groupby(kolom_kab)["area_ha"].sum().round(2).sort_values(ascending=False).to_dict()
    )
    hasil = {
        "luas_total_ha": round(total, 2),
        "jumlah_klaster": int(len(gdf)),
        "luas_per_kabupaten_ha": per_kab,
    }
    # Field karbon hanya untuk data Jawa. DKI sengaja tidak memakai faktor
    # karbon dari plot Jawa, jadi jangan tulis angka 0 yang menyesatkan.
    if "karbon_biomassa_tco2e" in gdf:
        karbon = float(gdf["karbon_biomassa_tco2e"].sum())
        hasil["cadangan_karbon_biomassa_tco2e"] = round(karbon, 2)
        hasil["serapan_tahunan_tco2e"] = round(total * SERAPAN_T_CO2E_HA_TAHUN, 2)
    if "provinsi" in gdf:
        per_prov = (
            gdf.groupby("provinsi")["area_ha"].sum().round(2).sort_values(ascending=False).to_dict()
        )
        hasil["luas_per_provinsi_ha"] = per_prov
        karbon_prov = (
            gdf.groupby("provinsi")["karbon_biomassa_tco2e"]
            .sum().round(2).sort_values(ascending=False).to_dict()
        )
        hasil["karbon_per_provinsi_tco2e"] = karbon_prov
        kab_prov = gdf.drop_duplicates(kolom_kab).set_index(kolom_kab)["provinsi"].to_dict()
        top = []
        for nama, ha in list(per_kab.items())[:8]:
            top.append(
                {
                    "kabupaten": nama,
                    "provinsi": kab_prov.get(nama, "-"),
                    "luas_ha": ha,
                    "cadangan_karbon_tco2e": round(ha * FAKTOR_T_CO2E_HA, 2),
                }
            )
        hasil["top8_kabupaten"] = top
    return hasil


def tulis_ringkasan(path: Path, isi: dict) -> None:
    path.write_text(json.dumps(isi, indent=2, ensure_ascii=False), encoding="utf8")
    print(f"[ok] {path.name}")


def proses_dki(
    mg_eq: gpd.GeoDataFrame,
    prov_eq,
    kab_eq: gpd.GeoDataFrame,
    kab: gpd.GeoDataFrame,
    tahun: int,
) -> dict:
    """Proses satu tahun untuk DKI Jakarta, tulis GeoJSON, kembalikan statistik."""
    gdf = klaster_dki(mg_eq, prov_eq, kab_eq, kab, tahun)
    gdf.to_file(OUT / f"dki_mangrove_{tahun}.geojson", driver="GeoJSON")
    stat = ringkas(gdf, "kabupaten")
    stat["luas_kepulauan_seribu_ha"] = round(
        float(stat["luas_per_kabupaten_ha"].get("Kepulauan Seribu", 0)), 2
    )
    print(
        f"[ok] dki_mangrove_{tahun}.geojson: {len(gdf)} klaster, "
        f"{stat['luas_total_ha']:,.2f} ha"
    )
    return stat


def proses_java(
    mg_eq: gpd.GeoDataFrame,
    kab: gpd.GeoDataFrame,
    kab_eq: gpd.GeoDataFrame,
    tahun: int,
) -> dict:
    """Proses satu tahun untuk Pulau Jawa, tulis GeoJSON, kembalikan statistik."""
    gdf = klaster_java(mg_eq, kab, kab_eq, tahun)
    gdf.to_file(OUT / f"java_mangrove_{tahun}.geojson", driver="GeoJSON")
    stat = ringkas(gdf, "kabupaten")
    print(
        f"[ok] java_mangrove_{tahun}.geojson: {len(gdf)} klaster | "
        f"{stat['luas_total_ha']:,.2f} ha | "
        f"{stat['cadangan_karbon_biomassa_tco2e'] / 1e6:,.3f} MtCO2e"
    )
    return stat


def proses_idn(
    mg_eq: gpd.GeoDataFrame,
    kab: gpd.GeoDataFrame,
    kab_eq: gpd.GeoDataFrame,
    tahun: int,
) -> dict:
    """Proses satu tahun untuk seluruh Indonesia, tulis GeoJSON, kembalikan statistik."""
    gdf = klaster_idn(mg_eq, kab, kab_eq, tahun)
    # Statistik dari SELURUH klaster (akurat, tidak terpengaruh ambang peta).
    stat = ringkas(gdf, "kabupaten")

    peta = siapkan_peta_idn(gdf.to_crs(6933))
    path = OUT / f"idn_mangrove_{tahun}.geojson"
    tulis_geojson_idn(peta, path)
    size_mb = path.stat().st_size / 1e6

    stat["peta"] = {
        "ambang_klaster_ha": MIN_TAMPIL_IDN_HA,
        "klaster_ditampilkan": int(len(peta)),
        "presisi_koordinat_desimal": PRESISI_IDN,
        "simplifikasi_meter": list(SIMPLIFY_IDN_M),
        "catatan": (
            "Peta hanya menampilkan klaster >= ambang; statistik di atas "
            "dihitung dari seluruh klaster."
        ),
    }
    print(
        f"[ok] {path.name}: {len(gdf):,} klaster total | "
        f"{len(peta):,} di peta (>= {MIN_TAMPIL_IDN_HA} ha)\n"
        f"     {stat['luas_total_ha']:,.2f} ha | "
        f"{stat['cadangan_karbon_biomassa_tco2e'] / 1e6:,.3f} MtCO2e | "
        f"{size_mb:,.1f} MB"
    )
    del gdf, peta
    return stat


def terapkan_status(
    tahun_list: tuple[int, ...], ringkasan: dict, prefix: str
) -> None:
    """Label status klaster per kabupaten (heuristik perubahan 2020 -> 2024).

    Ini turunan dari perubahan luas kabupaten, BUKAN penilaian kondisi lapangan.
    Dilewati bila data 2020 dan 2024 tidak keduanya diproses.
    """
    tahun_tersedia = {int(t) for t in ringkasan["tahun"]}
    if not {2020, 2024} <= tahun_tersedia:
        print("[lewati] status klaster butuh data 2020 & 2024")
        return
    per_kab = {
        t: ringkasan["tahun"][str(t)]["luas_per_kabupaten_ha"] for t in (2020, 2024)
    }
    semua_kab = set(per_kab[2020]) | set(per_kab[2024])
    status_kab = {
        nama: (
            "Prioritas Restorasi"
            if per_kab[2024].get(nama, 0) < per_kab[2020].get(nama, 0)
            else "Konservasi"
        )
        for nama in semua_kab
    }
    for tahun in tahun_list:
        path = OUT / f"{prefix}_mangrove_{tahun}.geojson"
        gdf = gpd.read_file(path, engine="pyogrio")
        gdf["status"] = gdf["kabupaten"].map(status_kab).fillna("Konservasi")
        if prefix == "idn":
            # Tulis ulang dengan presisi & kolom yang sama agar file tidak membengkak.
            tulis_geojson_idn(gdf, path)
        else:
            gdf.to_file(path, driver="GeoJSON")
        del gdf
    print(f"[ok] status klaster {prefix} diterapkan ke {len(tahun_list)} tahun")


def argumen() -> tuple[tuple[int, ...], Path]:
    """Baca argumen CLI: daftar tahun (opsional) dan --out <dir> (opsional)."""
    tahun: list[int] = []
    out = OUT
    args = sys.argv[1:]
    i = 0
    while i < len(args):
        if args[i] == "--out" and i + 1 < len(args):
            out = Path(args[i + 1]).resolve()
            i += 2
            continue
        if args[i].isdigit():
            tahun.append(int(args[i]))
        i += 1
    dipilih = tuple(tahun) if tahun else TAHUN
    tidak_dikenal = [t for t in dipilih if t not in TAHUN]
    if tidak_dikenal:
        raise SystemExit(
            f"Tahun tidak dikenal: {tidak_dikenal}. Pilihan: {list(TAHUN)}"
        )
    return dipilih, out


def main() -> None:
    global OUT
    tahun_list, out = argumen()
    OUT = out
    OUT.mkdir(parents=True, exist_ok=True)
    print(f"Tahun diproses: {', '.join(map(str, tahun_list))}")

    # --- Batas wilayah (sekali saja) ---
    kab_dki = batas_dki()
    prov_dki = kab_dki.geometry.union_all()
    prov_dki_eq = gpd.GeoSeries([prov_dki], crs=4326).to_crs(6933).iloc[0]
    kab_dki_eq = kab_dki.to_crs(6933)

    kab_java = batas_java()
    kab_java_eq = kab_java.to_crs(6933)
    print("Provinsi:", ", ".join(sorted(kab_java["provinsi"].unique())))

    # Batas provinsi untuk layer administrasi & fitBounds di peta.
    batas_prov = (
        kab_java.dissolve(by="provinsi", as_index=False)
        .assign(kode=lambda d: d["provinsi"].map(
            {v[0]: v[1] for v in PROVINSI_JAWA.values()}
        ))
        [["provinsi", "kode", "geometry"]]
    )
    batas_prov.to_file(OUT / "java_batas_provinsi.geojson", driver="GeoJSON")
    print(f"[ok] java_batas_provinsi.geojson: {len(batas_prov)} provinsi")

    # --- Batas seluruh Indonesia (38 provinsi, termasuk 4 pemekaran Papua) ---
    kab_idn = batas_idn()
    kab_idn_eq = kab_idn.to_crs(6933)
    kode_idn = (
        kab_idn.drop_duplicates("provinsi").set_index("provinsi")["kode"].to_dict()
    )
    batas_prov_idn = (
        kab_idn.dissolve(by="provinsi", as_index=False)
        .assign(kode=lambda d: d["provinsi"].map(kode_idn))
        [["provinsi", "kode", "geometry"]]
    )
    batas_prov_idn.to_file(
        OUT / "idn_batas_provinsi.geojson",
        driver="GeoJSON",
        engine="pyogrio",
        layer_options={"COORDINATE_PRECISION": PRESISI_IDN},
    )
    print(f"[ok] idn_batas_provinsi.geojson: {len(batas_prov_idn)} provinsi")

    sumber = {**SUMBER, "tahun": list(tahun_list)}
    ringkasan_dki: dict = {"sumber": sumber, "wilayah": "DKI Jakarta", "tahun": {}}
    ringkasan_java: dict = {
        "sumber": sumber,
        "wilayah": "Pulau Jawa",
        "provinsi": sorted(kab_java["provinsi"].unique().tolist()),
        "karbon": KARBON_SUMBER,
        "tahun": {},
    }
    ringkasan_idn: dict = {
        "sumber": sumber,
        "wilayah": "Seluruh Indonesia",
        "provinsi": sorted(kab_idn["provinsi"].unique().tolist()),
        "provinsi_detail": [
            {"nama": nama, "ibu_kota": ibu_kota, "kode": kode}
            for nama, ibu_kota, kode in daftar_provinsi_idn()
        ],
        "karbon": KARBON_SUMBER,
        "tahun": {},
    }

    for tahun in tahun_list:
        # Satu pembacaan GPKG per tahun, dipakai ulang untuk DKI dan Jawa.
        mg_java = baca_gmw(tahun, BBOX_JAWA)
        ringkasan_dki["tahun"][str(tahun)] = proses_dki(
            mg_java, prov_dki_eq, kab_dki_eq, kab_dki, tahun
        )
        ringkasan_java["tahun"][str(tahun)] = proses_java(
            mg_java, kab_java, kab_java_eq, tahun
        )
        del mg_java

        # Pembacaan terpisah untuk seluruh Indonesia (cakupan lebih luas).
        mg_idn = baca_gmw(tahun, BBOX_IDN)
        ringkasan_idn["tahun"][str(tahun)] = proses_idn(
            mg_idn, kab_idn, kab_idn_eq, tahun
        )
        del mg_idn

    terapkan_status(tahun_list, ringkasan_java, "java")
    terapkan_status(tahun_list, ringkasan_idn, "idn")

    # --- Ringkasan DKI Jakarta ---
    if {"2020", "2024"} <= set(ringkasan_dki["tahun"]):
        a = ringkasan_dki["tahun"]["2020"]["luas_total_ha"]
        b = ringkasan_dki["tahun"]["2024"]["luas_total_ha"]
        ringkasan_dki["perubahan_2020_2024"] = {
            "luas_ha": round(b - a, 2),
            "persen": round((b - a) / a * 100, 2) if a else None,
            "catatan": "Satu sumber yang sama untuk kedua tahun (GMW v4.1.12)",
        }
    ringkasan_dki["pembanding_resmi"] = {
        "PMN_2024_DKI_eksisting_ha": 608,
        "PMN_2024_DKI_potensi_ha": 39,
        "sumber": "Kepmenhut No. 594/2025 Lampiran II",
        "url": "https://sigap.kehutanan.go.id/sigap-admin-2026/files/pages/keputusan-menteri-kehutanan-ri-nomor-594-tahun-2025-peta-mangrove-nasional-tahun-2024.pdf",
        "catatan": "Ditampilkan terpisah; tidak digabung dengan angka GMW",
    }
    tulis_ringkasan(OUT / "dki_summary.json", ringkasan_dki)

    # --- Ringkasan Pulau Jawa ---
    if {"2020", "2024"} <= set(ringkasan_java["tahun"]):
        a = ringkasan_java["tahun"]["2020"]
        b = ringkasan_java["tahun"]["2024"]
        d_luas = b["luas_total_ha"] - a["luas_total_ha"]
        d_karbon = (
            b["cadangan_karbon_biomassa_tco2e"] - a["cadangan_karbon_biomassa_tco2e"]
        )
        ringkasan_java["perubahan_2020_2024"] = {
            "luas_ha": round(d_luas, 2),
            "luas_persen": round(d_luas / a["luas_total_ha"] * 100, 2)
            if a["luas_total_ha"]
            else None,
            "karbon_biomassa_tco2e": round(d_karbon, 2),
            "catatan": (
                "Satu sumber yang sama (GMW v4.1.12). Status klaster turunan dari "
                "perubahan luas kabupaten, bukan penilaian kondisi lapangan."
            ),
        }
    ringkasan_java["pembanding_resmi"] = {
        "PMN_2024_Indonesia_ha": 3_440_464,
        "sumber": "Kepmenhut No. 594/2025 Lampiran II",
        "url": "https://sigap.kehutanan.go.id/sigap-admin-2026/files/pages/keputusan-menteri-kehutanan-ri-nomor-594-tahun-2025-peta-mangrove-nasional-tahun-2024.pdf",
        "catatan": (
            "Angka nasional, ditampilkan terpisah; tidak digabung dengan angka GMW "
            "dan bukan angka Pulau Jawa."
        ),
    }
    tulis_ringkasan(OUT / "java_summary.json", ringkasan_java)

    # --- Ringkasan Seluruh Indonesia ---
    if {"2020", "2024"} <= set(ringkasan_idn["tahun"]):
        a = ringkasan_idn["tahun"]["2020"]
        b = ringkasan_idn["tahun"]["2024"]
        d_luas = b["luas_total_ha"] - a["luas_total_ha"]
        d_karbon = (
            b["cadangan_karbon_biomassa_tco2e"] - a["cadangan_karbon_biomassa_tco2e"]
        )
        ringkasan_idn["perubahan_2020_2024"] = {
            "luas_ha": round(d_luas, 2),
            "luas_persen": round(d_luas / a["luas_total_ha"] * 100, 2)
            if a["luas_total_ha"]
            else None,
            "karbon_biomassa_tco2e": round(d_karbon, 2),
            "catatan": (
                "Satu sumber yang sama (GMW v4.1.12). Status klaster turunan dari "
                "perubahan luas kabupaten, bukan penilaian kondisi lapangan."
            ),
        }
    ringkasan_idn["pembanding_resmi"] = {
        "PMN_2024_Indonesia_ha": 3_440_464,
        "sumber": "Kepmenhut No. 594/2025 Lampiran II",
        "url": "https://sigap.kehutanan.go.id/sigap-admin-2026/files/pages/keputusan-menteri-kehutanan-ri-nomor-594-tahun-2025-peta-mangrove-nasional-tahun-2024.pdf",
        "catatan": (
            "Angka nasional, ditampilkan terpisah; tidak digabung dengan angka GMW."
        ),
    }
    tulis_ringkasan(OUT / "idn_summary.json", ringkasan_idn)

    print("\n[faktor karbon]")
    print(f"  biomassa   : {FAKTOR_T_C_HA} tC/ha -> {FAKTOR_T_CO2E_HA} tCO2e/ha")
    print(f"  serapan    : {SERAPAN_T_CO2E_HA_TAHUN} tCO2e/ha/tahun")
    print("  SOC        : # TODO VERIFIKASI (tidak dihitung)")


if __name__ == "__main__":
    main()
