#!/usr/bin/env python
"""Unduh data mentah GMW/GADM ke `data/raw/` di repo dashboard.

Dijalankan dari root repo:

    python -m scripts.download_raw_data

Berkas yang sudah lengkap akan dilewati, sehingga aman dijalankan ulang.
Setelah selesai, jalankan `python -m scripts.build_inventory_data`.

Sumber (diverifikasi 20 November 2026):
  - GMW v4.1.12, Zenodo record 21346457, lisensi CC BY 4.0
  - GADM 4.1 level 2 Indonesia, UC Davis, penggunaan akademik/non-komersial
Rincian URL dan lisensi: `../Project Mangrove/validasi/data/BACA_INI.md`.
"""

from __future__ import annotations

import gzip
import shutil
import zipfile
from pathlib import Path

import requests

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "data" / "raw"

# (nama arsip, URL, hasil akhir di RAW, jenis, ukuran minimum hasil dalam MB)
# Ukuran minimum diambil dari berkas lokal yang sudah terverifikasi, supaya
# berkas terpotong tidak dianggap selesai.
DOWNLOADS = [
    (
        "_gmw_v4112_2020.gpkg.gz",
        "https://zenodo.org/records/21346457/files/"
        "gmw_v4112_2020_mng_ext_cntry_info_vec.gpkg.gz?download=1",
        "_gmw_v4112_2020.gpkg",
        "gzip",
        700,
    ),
    (
        "_gmw_v4112_2024.gpkg.gz",
        "https://zenodo.org/records/21346457/files/"
        "gmw_v4112_2024_mng_ext_cntry_info_vec.gpkg.gz?download=1",
        "_gmw_v4112_2024.gpkg",
        "gzip",
        700,
    ),
    (
        "_gadm41_IDN_2.json.zip",
        "https://geodata.ucdavis.edu/gadm/gadm4.1/json/gadm41_IDN_2.json.zip",
        "_gadm/gadm41_IDN_2.json",
        "zip",
        1,
    ),
]

NAMA_DALAM_ZIP = "gadm41_IDN_2.json"


def lengkap(path: Path, min_mb: float) -> bool:
    return path.exists() and path.stat().st_size >= min_mb * 1_000_000


def unduh(arsip: Path, url: str) -> None:
    tmp = arsip.with_suffix(arsip.suffix + ".part")
    print(f"[unduh] {arsip.name} <- {url}")
    with requests.get(url, stream=True, timeout=900) as r:
        r.raise_for_status()
        total = int(r.headers.get("content-length") or 0)
        selesai = 0
        with tmp.open("wb") as f:
            for potong in r.iter_content(1 << 20):
                f.write(potong)
                selesai += len(potong)
                if total:
                    print(f"\r  {selesai / 1e6:8.1f} / {total / 1e6:8.1f} MB", end="")
        print(f"\r  selesai {selesai / 1e6:.1f} MB" + " " * 20)
    tmp.replace(arsip)


def ekstrak(arsip: Path, akhir: Path, jenis: str, min_mb: float) -> None:
    tmp = akhir.with_suffix(akhir.suffix + ".tmp")
    tmp.parent.mkdir(parents=True, exist_ok=True)
    print(f"[ekstrak] {arsip.name} -> {akhir.relative_to(RAW)}")
    if jenis == "gzip":
        with gzip.open(arsip, "rb") as fin, tmp.open("wb") as fout:
            shutil.copyfileobj(fin, fout, length=1 << 22)
    else:
        with zipfile.ZipFile(arsip) as z, z.open(NAMA_DALAM_ZIP) as fin, tmp.open("wb") as fout:
            shutil.copyfileobj(fin, fout, length=1 << 22)

    if not lengkap(tmp, min_mb):
        tmp.unlink(missing_ok=True)
        raise SystemExit(f"Hasil ekstraksi {akhir.name} terlalu kecil; unduhan mungkin gagal.")

    tmp.replace(akhir)
    # Arsip sudah tidak dipakai pipeline; hapus untuk menghemat ruang.
    arsip.unlink(missing_ok=True)


def main() -> None:
    RAW.mkdir(parents=True, exist_ok=True)
    print(f"Folder data mentah: {RAW}\n")
    for nama, url, keluaran, jenis, min_mb in DOWNLOADS:
        akhir = RAW / keluaran
        if lengkap(akhir, min_mb):
            print(f"[skip] {keluaran} ({akhir.stat().st_size / 1e6:.1f} MB)")
            continue
        arsip = RAW / nama
        if not (arsip.exists() and arsip.stat().st_size > 1000):
            unduh(arsip, url)
        ekstrak(arsip, akhir, jenis, min_mb)

    print("\nSelesai. Jalankan: python -m scripts.build_inventory_data")


if __name__ == "__main__":
    main()
