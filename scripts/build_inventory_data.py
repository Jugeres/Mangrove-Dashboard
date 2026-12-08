#!/usr/bin/env python
"""Bangun data inventori mangrove untuk dashboard (DKI + Pulau Jawa).

Input data mentah disimpan di folder repo ini (diabaikan oleh Git):
  - data/raw/_gmw_v4112_2020.gpkg
  - data/raw/_gmw_v4112_2024.gpkg
  - data/raw/_gadm/gadm41_IDN_2.json

Kalau belum ada, jalankan: python -m scripts.download_raw_data

Output DKI (MVP lama, dipertahankan):
  - web/public/data/dki_mangrove_2020.geojson
  - web/public/data/dki_mangrove_2024.geojson
  - web/public/data/dki_summary.json

Output Pulau Jawa (6 provinsi):
  - web/public/data/java_mangrove_2020.geojson
  - web/public/data/java_mangrove_2024.geojson
  - web/public/data/java_batas_provinsi.geojson
  - web/public/data/java_summary.json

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
import warnings
from pathlib import Path

import geopandas as gpd
from shapely.geometry import shape

warnings.filterwarnings("ignore", message="GeoSeries.notna", category=UserWarning)

ROOT = Path(__file__).resolve().parents[1]
# Data mentah (GMW/GADM) kini disimpan di dalam repo dashboard agar pipeline
# bisa dijalankan dari hasil clone GitHub. Folder ini diabaikan oleh Git.
VALIDASI = ROOT / "data" / "raw"
OUT = ROOT / "web" / "public" / "data"

BBOX = (106.2, -6.8, 107.3, -5.8)          # DKI Jakarta + sekitarnya
BBOX_JAWA = (105.0, -9.0, 114.6, -5.7)     # 6 provinsi Jawa + laut sekitar
MIN_CLUSTER_HA = 0.09                      # ~1 piksel GMW 30 m x 30 m
TAHUN = (2020, 2024)

# NAME_1 di GADM 4.1 -> (nama tampilan, kode klaster)
PROVINSI_JAWA = {
    "Banten": ("Banten", "BTN"),
    "JakartaRaya": ("DKI Jakarta", "DKI"),
    "JawaBarat": ("Jawa Barat", "JBR"),
    "JawaTengah": ("Jawa Tengah", "JTG"),
    "Yogyakarta": ("DI Yogyakarta", "DIY"),
    "JawaTimur": ("Jawa Timur", "JTM"),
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


def jalankan_dki() -> None:
    """MVP lama: DKI Jakarta, dipertahankan agar referensi existing tidak rusak."""
    kab = batas_dki()
    prov = kab.geometry.union_all()
    prov_eq = gpd.GeoSeries([prov], crs=4326).to_crs(6933).iloc[0]
    kab_eq = kab.to_crs(6933)

    ringkasan = {"sumber": SUMBER, "wilayah": "DKI Jakarta", "tahun": {}}
    for tahun in TAHUN:
        mg_eq = baca_gmw(tahun, BBOX)
        gdf = klaster_dki(mg_eq, prov_eq, kab_eq, kab, tahun)
        gdf.to_file(OUT / f"dki_mangrove_{tahun}.geojson", driver="GeoJSON")
        stat = ringkas(gdf, "kabupaten")
        stat["luas_kepulauan_seribu_ha"] = round(
            float(stat["luas_per_kabupaten_ha"].get("Kepulauan Seribu", 0)), 2
        )
        ringkasan["tahun"][str(tahun)] = stat
        print(f"[ok] dki_mangrove_{tahun}.geojson: {len(gdf)} klaster, {stat['luas_total_ha']:,.2f} ha")

    a = ringkasan["tahun"]["2020"]["luas_total_ha"]
    b = ringkasan["tahun"]["2024"]["luas_total_ha"]
    ringkasan["perubahan_2020_2024"] = {
        "luas_ha": round(b - a, 2),
        "persen": round((b - a) / a * 100, 2) if a else None,
        "catatan": "Satu sumber yang sama untuk kedua tahun (GMW v4.1.12)",
    }
    ringkasan["pembanding_resmi"] = {
        "PMN_2024_DKI_eksisting_ha": 608,
        "PMN_2024_DKI_potensi_ha": 39,
        "sumber": "Kepmenhut No. 594/2025 Lampiran II",
        "url": "https://sigap.kehutanan.go.id/sigap-admin-2026/files/pages/keputusan-menteri-kehutanan-ri-nomor-594-tahun-2025-peta-mangrove-nasional-tahun-2024.pdf",
        "catatan": "Ditampilkan terpisah; tidak digabung dengan angka GMW",
    }
    tulis_ringkasan(OUT / "dki_summary.json", ringkasan)


def jalankan_java() -> None:
    """Pulau Jawa: 6 provinsi + metrik Blue Carbon."""
    kab = batas_java()
    kab_eq = kab.to_crs(6933)
    print("Provinsi:", ", ".join(sorted(kab["provinsi"].unique())))

    # Batas provinsi untuk layer administrasi & fitBounds di peta.
    batas_prov = (
        kab.dissolve(by="provinsi", as_index=False)
        .assign(kode=lambda d: d["provinsi"].map(
            {v[0]: v[1] for v in PROVINSI_JAWA.values()}
        ))
        [["provinsi", "kode", "geometry"]]
    )
    batas_prov.to_file(OUT / "java_batas_provinsi.geojson", driver="GeoJSON")
    print(f"[ok] java_batas_provinsi.geojson: {len(batas_prov)} provinsi")

    gdf_tahun: dict[int, gpd.GeoDataFrame] = {}
    ringkasan = {
        "sumber": SUMBER,
        "wilayah": "Pulau Jawa",
        "provinsi": sorted(kab["provinsi"].unique().tolist()),
        "karbon": KARBON_SUMBER,
        "tahun": {},
    }

    for tahun in TAHUN:
        mg_eq = baca_gmw(tahun, BBOX_JAWA)
        gdf = klaster_java(mg_eq, kab, kab_eq, tahun)
        gdf_tahun[tahun] = gdf
        gdf.to_file(OUT / f"java_mangrove_{tahun}.geojson", driver="GeoJSON")
        ringkasan["tahun"][str(tahun)] = ringkas(gdf, "kabupaten")
        stat = ringkasan["tahun"][str(tahun)]
        print(
            f"[ok] java_mangrove_{tahun}.geojson: {len(gdf)} klaster | "
            f"{stat['luas_total_ha']:,.2f} ha | "
            f"{stat['cadangan_karbon_biomassa_tco2e'] / 1e6:,.3f} MtCO2e"
        )

    # Status klaster: turunan dari perubahan luas kabupaten 2020 -> 2024.
    # Ini heuristik perubahan luas, BUKAN data kondisi lapangan.
    per_kab = {
        tahun: ringkasan["tahun"][str(tahun)]["luas_per_kabupaten_ha"]
        for tahun in TAHUN
    }
    semua_kab = set(per_kab[2020]) | set(per_kab[2024])
    status_kab = {
        nama: ("Prioritas Restorasi"
               if per_kab[2024].get(nama, 0) < per_kab[2020].get(nama, 0)
               else "Konservasi")
        for nama in semua_kab
    }
    for tahun in TAHUN:
        gdf = gdf_tahun[tahun]
        gdf["status"] = gdf["kabupaten"].map(status_kab).fillna("Konservasi")
        gdf.to_file(OUT / f"java_mangrove_{tahun}.geojson", driver="GeoJSON")

    a = ringkasan["tahun"]["2020"]
    b = ringkasan["tahun"]["2024"]
    d_luas = b["luas_total_ha"] - a["luas_total_ha"]
    d_karbon = b["cadangan_karbon_biomassa_tco2e"] - a["cadangan_karbon_biomassa_tco2e"]
    ringkasan["perubahan_2020_2024"] = {
        "luas_ha": round(d_luas, 2),
        "luas_persen": round(d_luas / a["luas_total_ha"] * 100, 2) if a["luas_total_ha"] else None,
        "karbon_biomassa_tco2e": round(d_karbon, 2),
        "catatan": (
            "Satu sumber yang sama (GMW v4.1.12). Status klaster turunan dari "
            "perubahan luas kabupaten, bukan penilaian kondisi lapangan."
        ),
    }
    ringkasan["pembanding_resmi"] = {
        "PMN_2024_Indonesia_ha": 3_440_464,
        "sumber": "Kepmenhut No. 594/2025 Lampiran II",
        "url": "https://sigap.kehutanan.go.id/sigap-admin-2026/files/pages/keputusan-menteri-kehutanan-ri-nomor-594-tahun-2025-peta-mangrove-nasional-tahun-2024.pdf",
        "catatan": (
            "Angka nasional, ditampilkan terpisah; tidak digabung dengan angka GMW "
            "dan bukan angka Pulau Jawa."
        ),
    }
    tulis_ringkasan(OUT / "java_summary.json", ringkasan)

    print("\n[faktor karbon]")
    print(f"  biomassa   : {FAKTOR_T_C_HA} tC/ha -> {FAKTOR_T_CO2E_HA} tCO2e/ha")
    print(f"  serapan    : {SERAPAN_T_CO2E_HA_TAHUN} tCO2e/ha/tahun")
    print("  SOC        : # TODO VERIFIKASI (tidak dihitung)")


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    jalankan_dki()
    print()
    jalankan_java()


if __name__ == "__main__":
    main()
