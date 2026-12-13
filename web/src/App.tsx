import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import maplibregl, { type GeoJSONSource, type StyleSpecification } from "maplibre-gl";
import type * as GeoJSON from "geojson";

type Tahun = 2020 | 2021 | 2022 | 2023 | 2024 | 2025;
type Basemap = "gelap" | "satelit" | "topografi";
type LayerKey = "mangrove" | "karbon" | "batas";
type Cakupan = "java" | "idn";

type Sumber = {
  dataset: string;
  versi?: string;
  tahun?: number[];
  resolusi: string;
  lisensi: string;
  url: string;
  batas_wilayah: string;
  proyeksi_luas: string;
  definisi_klaster: string;
};

type Karbon = {
  status: string;
  faktor_biomassa_tC_per_ha: number;
  faktor_biomassa_tCO2e_per_ha: number;
  faktor_serapan_tCO2e_per_ha_tahun: number;
  jumlah_plot: number;
  soc: { status: string; catatan: string };
};

type ProvinsiInfo = { nama: string; ibu_kota: string; kode: string };

type TahunRingkas = {
  luas_total_ha?: number;
  jumlah_klaster?: number;
  luas_per_kabupaten_ha?: Record<string, number>;
  cadangan_karbon_biomassa_tco2e?: number;
  serapan_tahunan_tco2e?: number;
  luas_per_provinsi_ha?: Record<string, number>;
  karbon_per_provinsi_tco2e?: Record<string, number>;
  top8_kabupaten?: { kabupaten: string; provinsi: string; luas_ha: number }[];
  peta?: { ambang_klaster_ha?: number; klaster_ditampilkan?: number };
};

type Summary = {
  sumber: Sumber;
  wilayah: string;
  provinsi: string[];
  provinsi_detail?: ProvinsiInfo[];
  karbon: Karbon;
  tahun?: Record<string, TahunRingkas>;
};

type Props = {
  cluster_id?: string;
  tahun?: number;
  provinsi?: string;
  kabupaten?: string;
  area_ha?: number;
  karbon_biomassa_tco2e?: number;
  densitas_tco2e_per_ha?: number;
  serapan_tahunan_tco2e?: number;
  status?: string;
  source?: string;
};

type FC = GeoJSON.FeatureCollection<GeoJSON.Geometry, Props>;
type Klik = {
  id: string;
  provinsi: string;
  kabupaten: string;
  luas: number;
  karbon: number;
  serapan: number;
  status: string;
};
type Ringkasan = {
  luas: number;
  karbon: number;
  serapan: number;
  klaster: number;
  perKab: Record<string, number>;
};
type Opsi<T extends string | number> = { nilai: T; label: string };

type CakupanInfo = {
  judul: string;
  subjudul: string;
  semua: string;
  pusat: [number, number];
  zoom: number;
  minZoom: number;
  catatanKlaster: string;
};

const CAKUPAN: Record<Cakupan, CakupanInfo> = {
  idn: {
    judul: "Mangrove Indonesia",
    subjudul: "Inventori tutupan dan blue carbon di 38 provinsi",
    semua: "Seluruh Indonesia",
    pusat: [118, -2.2],
    zoom: 4.6,
    minZoom: 3,
    catatanKlaster:
      "Poligon terhubung · statistik dari semua klaster (min. 0,09 ha), peta menampilkan klaster ≥ 1 ha",
  },
  java: {
    judul: "Mangrove Jawa",
    subjudul: "Inventori tutupan dan blue carbon di 6 provinsi",
    semua: "Seluruh Pulau Jawa",
    pusat: [112.7, -7.3],
    zoom: 6,
    minZoom: 5,
    catatanKlaster: "Poligon terhubung · min. 0,09 ha",
  },
};

const TAHUN: Tahun[] = [2020, 2021, 2022, 2023, 2024, 2025];
const BASEMAP: Opsi<Basemap>[] = [
  { nilai: "gelap", label: "Gelap" },
  { nilai: "satelit", label: "Satelit" },
  { nilai: "topografi", label: "Topografi" },
];
const CAKUPAN_OPSI: Opsi<Cakupan>[] = [
  { nilai: "idn", label: "Indonesia" },
  { nilai: "java", label: "Pulau Jawa" },
];
const EMPTY: FC = { type: "FeatureCollection", features: [] };

const MERAH = "#E4573D";
const MERAH_GELAP = "#8F2D20";
const MERAH_TERANG = "#FF8A6E";

const fmt = (n: number, digits = 2) =>
  new Intl.NumberFormat("id-ID", { maximumFractionDigits: digits }).format(n);

const tanda = (n: number, digits = 2) =>
  `${n > 0 ? "+" : n < 0 ? "−" : ""}${fmt(Math.abs(n), digits)}`;

// 2020-2025 -> "2020–2025"; tahun terpisah -> "2020, 2024".
const rentangTahun = (tahun?: number[]) => {
  if (!tahun?.length) return "2020–2025";
  const urut = [...tahun].sort((a, b) => a - b);
  const berurutan = urut.every((t, i) => i === 0 || t === urut[i - 1] + 1);
  return berurutan && urut.length > 1
    ? `${urut[0]}–${urut[urut.length - 1]}`
    : urut.join(", ");
};

// Peta dasar gelap memakai tile OSM yang digelapkan lewat paint property MapLibre.
// Tidak ada API key, tidak ada layanan berlangganan.
const STYLE: StyleSpecification = {
  version: 8,
  sources: {
    osm: {
      type: "raster",
      tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
      tileSize: 256,
      attribution: "© OpenStreetMap contributors",
    },
    satelit: {
      type: "raster",
      tiles: [
        "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
      ],
      tileSize: 256,
      attribution: "Tiles © Esri, Maxar, Earthstar Geographics",
    },
  },
  layers: [
    {
      id: "base_gelap",
      type: "raster",
      source: "osm",
      paint: {
        "raster-brightness-max": 0.4,
        "raster-saturation": -0.85,
        "raster-contrast": 0.16,
      },
    },
    {
      id: "base_topografi",
      type: "raster",
      source: "osm",
      layout: { visibility: "none" },
    },
    {
      id: "base_satelit",
      type: "raster",
      source: "satelit",
      layout: { visibility: "none" },
    },
  ],
};

async function ambilJson<T>(url: string): Promise<T> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url} (HTTP ${r.status})`);
  try {
    return (await r.json()) as T;
  } catch {
    // Server statis mengembalikan index.html untuk berkas yang belum ada.
    throw new Error(
      `Berkas ${url} belum tersedia atau bukan JSON. Jalankan pipeline data terlebih dahulu.`,
    );
  }
}

function extent(fc: FC): [[number, number], [number, number]] | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const telusuri = (koor: unknown): void => {
    if (!Array.isArray(koor)) return;
    if (typeof koor[0] === "number" && typeof koor[1] === "number") {
      const x = koor[0] as number;
      const y = koor[1] as number;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
      return;
    }
    for (const anak of koor) telusuri(anak);
  };
  for (const f of fc.features) {
    telusuri((f.geometry as { coordinates?: unknown } | undefined)?.coordinates);
  }
  if (!Number.isFinite(minX)) return null;
  return [[minX, minY], [maxX, maxY]];
}

function saringProvinsi(fc: FC | null, provinsi: string): FC["features"] {
  const fitur = fc?.features ?? [];
  return provinsi
    ? fitur.filter(
        (f: GeoJSON.Feature<GeoJSON.Geometry, Props>) =>
          String(f.properties?.provinsi) === provinsi,
      )
    : fitur;
}

function ringkas(features: FC["features"], faktorSerapan: number): Ringkasan {
  let luas = 0;
  let karbon = 0;
  const perKab: Record<string, number> = {};
  for (const f of features) {
    const p = f.properties ?? {};
    const a = Number(p.area_ha) || 0;
    luas += a;
    karbon += Number(p.karbon_biomassa_tco2e) || 0;
    const kab = String(p.kabupaten ?? "Tidak diketahui");
    perKab[kab] = (perKab[kab] ?? 0) + a;
  }
  return {
    luas,
    karbon,
    serapan: luas * faktorSerapan,
    klaster: features.length,
    perKab,
  };
}

export default function App() {
  const wadahPeta = useRef<HTMLDivElement | null>(null);
  const peta = useRef<maplibregl.Map | null>(null);
  const popup = useRef<maplibregl.Popup | null>(null);
  const popupEl = useRef<HTMLDivElement | null>(null);
  const dimuat = useRef<Set<string>>(new Set());

  const [tahun, setTahun] = useState<Tahun>(2024);
  const [cakupan, setCakupan] = useState<Cakupan>("idn");
  const [provinsi, setProvinsi] = useState("");
  const [basemap, setBasemap] = useState<Basemap>("gelap");
  const [layer, setLayer] = useState<Record<LayerKey, boolean>>({
    mangrove: true,
    karbon: false,
    batas: false,
  });
  const [summary, setSummary] = useState<Summary | null>(null);
  const [batas, setBatas] = useState<FC>(EMPTY);
  const [data, setData] = useState<Record<string, FC | null>>({});
  const [petaSiap, setPetaSiap] = useState(false);
  const [ringkasSiap, setRingkasSiap] = useState(false);
  const [memuatKunci, setMemuatKunci] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [klik, setKlik] = useState<Klik | null>(null);
  const [terlipat, setTerlipat] = useState(false);
  const [terlipatKanan, setTerlipatKanan] = useState(false);

  useEffect(() => {
    if (!wadahPeta.current || peta.current) return;
    const awal = CAKUPAN.idn;
    const map = new maplibregl.Map({
      container: wadahPeta.current,
      style: STYLE,
      center: awal.pusat,
      zoom: awal.zoom,
      minZoom: awal.minZoom,
      maxZoom: 16,
    });
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "bottom-right");

    // Hook untuk skrip benchmark (scripts/bench_web.mjs): ukur waktu render,
    // FPS, dan kesiapan sumber data tanpa mengubah perilaku aplikasi.
    (window as unknown as { __map?: maplibregl.Map }).__map = map;

    const elemenPopup = document.createElement("div");
    popupEl.current = elemenPopup;
    popup.current = new maplibregl.Popup({
      closeButton: false,
      closeOnClick: false,
      offset: 18,
      maxWidth: "300px",
      className: "klaster-popup",
    }).setDOMContent(elemenPopup);

    const bukaDetail = (
      e: maplibregl.MapMouseEvent & { features?: maplibregl.GeoJSONFeature[] },
    ) => {
      const p = e.features?.[0]?.properties;
      if (!p) return;
      setKlik({
        id: String(p.cluster_id ?? "-"),
        provinsi: String(p.provinsi ?? "-"),
        kabupaten: String(p.kabupaten ?? "-"),
        luas: Number(p.area_ha ?? 0),
        karbon: Number(p.karbon_biomassa_tco2e ?? 0),
        serapan: Number(p.serapan_tahunan_tco2e ?? 0),
        status: String(p.status ?? "Konservasi"),
      });
      popup.current?.setLngLat(e.lngLat).addTo(map);
    };

    map.on("load", () => {
      map.addSource("batas", { type: "geojson", data: EMPTY });
      map.addLayer({
        id: "batas-line",
        type: "line",
        source: "batas",
        paint: {
          "line-color": "#D8E3DD",
          "line-opacity": 0.45,
          "line-width": 1,
          "line-dasharray": [2, 2],
        },
      });

      map.addSource("mangrove", { type: "geojson", data: EMPTY });
      map.addLayer({
        id: "mangrove-fill",
        type: "fill",
        source: "mangrove",
        paint: { "fill-color": MERAH, "fill-opacity": 0.72 },
      });
      map.addLayer({
        id: "mangrove-karbon",
        type: "fill",
        source: "mangrove",
        layout: { visibility: "none" },
        paint: {
          "fill-color": [
            "interpolate", ["linear"], ["get", "karbon_biomassa_tco2e"],
            0, MERAH_GELAP,
            8_000, MERAH,
            60_000, MERAH_TERANG,
          ] as never,
          "fill-opacity": 0.78,
        },
      });
      map.addLayer({
        id: "mangrove-line",
        type: "line",
        source: "mangrove",
        paint: { "line-color": MERAH_TERANG, "line-opacity": 0.4, "line-width": 0.6 },
      });

      for (const id of ["mangrove-fill", "mangrove-karbon"]) {
        map.on("click", id, bukaDetail);
        map.on("mouseenter", id, () => {
          map.getCanvas().style.cursor = "pointer";
        });
        map.on("mouseleave", id, () => {
          map.getCanvas().style.cursor = "";
        });
      }
      setPetaSiap(true);
    });

    peta.current = map;
    return () => {
      popup.current?.remove();
      popup.current = null;
      popupEl.current = null;
      map.remove();
      peta.current = null;
    };
  }, []);

  useEffect(() => {
    let batal = false;
    setRingkasSiap(false);
    setSummary(null);
    setBatas(EMPTY);
    const muat = async () => {
      try {
        const [s, b] = await Promise.all([
          ambilJson<Summary>(`/data/${cakupan}_summary.json`),
          ambilJson<FC>(`/data/${cakupan}_batas_provinsi.geojson`),
        ]);
        if (batal) return;
        setSummary(s);
        setBatas(b);
        setError(null);
      } catch (e: unknown) {
        if (!batal) setError(String(e));
      } finally {
        if (!batal) setRingkasSiap(true);
      }
    };
    void muat();
    return () => {
      batal = true;
    };
  }, [cakupan]);

  // Muat data tahun terpilih sesuai permintaan (lazy). Untuk cakupan Indonesia
  // satu file bisa ~44 MB, jadi hanya satu tahun per cakupan disimpan di memori.
  useEffect(() => {
    const kunci = `${cakupan}:${tahun}`;
    for (const k of [...dimuat.current]) {
      if (k.startsWith(`${cakupan}:`) && k !== kunci) dimuat.current.delete(k);
    }
    setData((d) => {
      const sisa: Record<string, FC | null> = {};
      for (const [k, v] of Object.entries(d)) {
        if (!k.startsWith(`${cakupan}:`) || k === kunci) sisa[k] = v;
      }
      return sisa;
    });

    if (dimuat.current.has(kunci)) return;
    dimuat.current.add(kunci);
    setMemuatKunci(kunci);
    ambilJson<FC>(`/data/${cakupan}_mangrove_${tahun}.geojson`)
      .then((fc) => setData((d) => ({ ...d, [kunci]: fc })))
      .catch(() => setData((d) => ({ ...d, [kunci]: null })))
      .finally(() => setMemuatKunci((cur) => (cur === kunci ? null : cur)));
  }, [cakupan, tahun]);

  const kunciData = `${cakupan}:${tahun}`;
  const geojson = data[kunciData];

  useEffect(() => {
    if (!petaSiap || !batas.features.length) return;
    const m = peta.current;
    if (!m) return;
    (m.getSource("batas") as GeoJSONSource | undefined)?.setData(batas);
    const pilihan: FC = provinsi
      ? {
          type: "FeatureCollection",
          features: batas.features.filter(
            (f: GeoJSON.Feature<GeoJSON.Geometry, Props>) =>
              String(f.properties?.provinsi) === provinsi,
          ),
        }
      : batas;
    const b = extent(pilihan);
    if (b) {
      m.fitBounds(b, {
        padding: { left: 310, right: 330, top: 150, bottom: 70 },
        duration: 800,
        maxZoom: 11,
      });
    }
  }, [batas, provinsi, petaSiap]);

  useEffect(() => {
    if (!petaSiap) return;
    const tampil = saringProvinsi(geojson, provinsi);
    (peta.current?.getSource("mangrove") as GeoJSONSource | undefined)?.setData({
      type: "FeatureCollection",
      features: tampil,
    } as FC);
  }, [geojson, provinsi, petaSiap]);

  useEffect(() => {
    if (!petaSiap) return;
    const m = peta.current;
    if (!m) return;
    for (const k of ["gelap", "satelit", "topografi"] as Basemap[]) {
      m.setLayoutProperty(`base_${k}`, "visibility", k === basemap ? "visible" : "none");
    }
  }, [basemap, petaSiap]);

  useEffect(() => {
    if (!petaSiap) return;
    const m = peta.current;
    if (!m) return;
    const nyala = (id: string, aktif: boolean) =>
      m.setLayoutProperty(id, "visibility", aktif ? "visible" : "none");
    nyala("mangrove-fill", layer.mangrove && !layer.karbon);
    nyala("mangrove-karbon", layer.mangrove && layer.karbon);
    nyala("mangrove-line", layer.mangrove);
    nyala("batas-line", layer.batas);
  }, [layer, petaSiap]);

  const faktorSerapan = summary?.karbon.faktor_serapan_tCO2e_per_ha_tahun ?? 0;
  const fitur = useMemo(() => saringProvinsi(geojson, provinsi), [geojson, provinsi]);
  const stat = useMemo(() => ringkas(fitur, faktorSerapan), [fitur, faktorSerapan]);
  const ringkasTahun = summary?.tahun?.[String(tahun)];

  // KPI memakai ringkasan pipeline (seluruh klaster), bukan hanya yang digambar.
  const luasTampil = useMemo(() => {
    if (!ringkasTahun) return stat.luas;
    if (provinsi) return ringkasTahun.luas_per_provinsi_ha?.[provinsi] ?? 0;
    return ringkasTahun.luas_total_ha ?? stat.luas;
  }, [ringkasTahun, provinsi, stat.luas]);

  const karbonTampil = useMemo(() => {
    if (!ringkasTahun) return stat.karbon;
    if (provinsi) return ringkasTahun.karbon_per_provinsi_tco2e?.[provinsi] ?? 0;
    return ringkasTahun.cadangan_karbon_biomassa_tco2e ?? stat.karbon;
  }, [ringkasTahun, provinsi, stat.karbon]);

  const klasterTotal = ringkasTahun?.jumlah_klaster ?? stat.klaster;

  const delta = useMemo(() => {
    const a = summary?.tahun?.["2020"];
    const b = summary?.tahun?.["2024"];
    if (!a || !b) return null;
    const luas = (t: TahunRingkas) =>
      provinsi ? t.luas_per_provinsi_ha?.[provinsi] ?? 0 : t.luas_total_ha ?? 0;
    const karbon = (t: TahunRingkas) =>
      provinsi
        ? t.karbon_per_provinsi_tco2e?.[provinsi] ?? 0
        : t.cadangan_karbon_biomassa_tco2e ?? 0;
    const la = luas(a);
    const lb = luas(b);
    return {
      luas: lb - la,
      persen: la ? ((lb - la) / la) * 100 : 0,
      karbon: karbon(b) - karbon(a),
    };
  }, [summary, provinsi]);

  const top8 = useMemo<[string, number][]>(() => {
    if (!provinsi && ringkasTahun?.top8_kabupaten?.length) {
      return ringkasTahun.top8_kabupaten.map((k) => [k.kabupaten, k.luas_ha]);
    }
    return Object.entries(stat.perKab)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8);
  }, [provinsi, ringkasTahun, stat.perKab]);

  const daftarProvinsi = useMemo<ProvinsiInfo[]>(() => {
    if (summary?.provinsi_detail?.length) return summary.provinsi_detail;
    if (summary?.provinsi?.length) {
      return summary.provinsi.map((nama) => ({ nama, ibu_kota: "", kode: "" }));
    }
    // Ringkasan belum tersedia: ambil daftar provinsi dari data peta yang sudah ada.
    const nama = new Set<string>();
    for (const f of geojson?.features ?? []) {
      const p = f.properties?.provinsi;
      if (p) nama.add(String(p));
    }
    return [...nama]
      .sort((a, b) => a.localeCompare(b, "id"))
      .map((n) => ({ nama: n, ibu_kota: "", kode: "" }));
  }, [summary, geojson]);

  const maksTop = top8.length ? top8[0][1] : 1;
  const info = CAKUPAN[cakupan];
  const wilayahAktif = provinsi || info.semua;
  const adaData = Boolean(geojson);
  const memuat = !ringkasSiap || memuatKunci === kunciData;
  const tahunTersedia = useMemo(
    () =>
      summary?.tahun
        ? new Set(Object.keys(summary.tahun).map((k) => Number(k) as Tahun))
        : null,
    [summary],
  );
  const n = (v: string) => (adaData ? v : "—");

  const tutupDetail = () => {
    popup.current?.remove();
    setKlik(null);
  };
  const gantiTahun = (y: Tahun) => {
    tutupDetail();
    setTahun(y);
  };
  const gantiProvinsi = (p: string) => {
    tutupDetail();
    setProvinsi(p);
  };
  const gantiCakupan = (c: Cakupan) => {
    tutupDetail();
    setProvinsi("");
    setCakupan(c);
    peta.current?.setMinZoom(CAKUPAN[c].minZoom);
  };

  return (
    <div className="relative h-full w-full overflow-hidden bg-[#0B1311] text-[#E9F0EC]">
      <div
        ref={wadahPeta}
        className="absolute inset-0"
        style={{ position: "absolute", inset: 0 }}
        aria-label={`Peta sebaran mangrove ${info.semua}`}
      />

      <header className="absolute inset-x-0 top-0 z-20 flex h-[56px] items-center justify-between border-b border-[#27342F] bg-[#0E1715] px-5">
        <div className="flex items-baseline gap-3">
          <h1 className="font-display text-[15px] font-semibold tracking-[-0.01em] text-[#F4F8F5]">
            {info.judul}
          </h1>
          <span className="text-[11px] text-[#8FA49B]">{info.subjudul}</span>
        </div>
        <div className="flex items-center gap-4 text-[11px] text-[#8FA49B]">
          <span className="hidden md:inline">
            {summary?.sumber.dataset ?? "Memuat sumber data"}
          </span>
          <a
            href={summary?.sumber.url ?? "https://zenodo.org/records/21346457"}
            target="_blank"
            rel="noreferrer"
            className="text-[#D6A64A] hover:underline"
          >
            Sumber data
          </a>
        </div>
      </header>

      <section className="absolute inset-x-0 top-[56px] z-20 grid grid-cols-2 border-b border-[#27342F] bg-[#121C19] md:grid-cols-4">
        <Kpi
          label="Luas mangrove"
          nilai={n(fmt(luasTampil))}
          satuan="ha"
          sub={ringkasTahun ? wilayahAktif : `${wilayahAktif} · perkiraan dari peta`}
        />
        <Kpi
          label="Estimasi cadangan karbon"
          nilai={n(fmt(karbonTampil / 1e6, 3))}
          satuan="MtCO₂e"
          sub="Faktor default · biomassa saja"
          aksen
        />
        <Kpi
          label="Serapan tahunan"
          nilai={n(fmt((luasTampil * faktorSerapan) / 1e3, 1))}
          satuan="ktCO₂e"
          sub={`Faktor default ${fmt(faktorSerapan, 1)} tCO₂e/ha/thn`}
        />
        <Kpi
          label="Klaster"
          nilai={n(fmt(provinsi ? fitur.length : klasterTotal, 0))}
          satuan=""
          sub={
            cakupan === "idn"
              ? provinsi
                ? "Klaster ≥ 1 ha di peta · luas dari semua klaster"
                : `${fmt(fitur.length, 0)} digambar di peta (≥ 1 ha)`
              : info.catatanKlaster
          }
        />
      </section>

      {terlipat ? (
        <button
          onClick={() => setTerlipat(false)}
          aria-label="Buka panel kontrol"
          className="absolute left-4 top-[132px] z-20 flex h-10 w-10 items-center justify-center rounded-md border border-[#2C3B35] bg-[#121E1B] text-[16px] text-[#C6D5CE] shadow-lg shadow-black/30 hover:bg-[#17251F]"
        >
          ›
        </button>
      ) : (
      <aside className="absolute left-4 top-[132px] z-20 max-h-[calc(100vh-210px)] w-[272px] overflow-y-auto rounded-md border border-[#2C3B35] bg-[#121E1B] p-4 shadow-lg shadow-black/30">
        <div className="mb-3 flex items-center justify-between">
          <span className="text-[12px] font-semibold text-[#F4F8F5]">Kontrol Peta</span>
          <button
            onClick={() => setTerlipat(true)}
            aria-label="Susutkan panel kontrol"
            className="flex h-6 w-6 items-center justify-center rounded border border-[#35453F] bg-[#0C1513] text-[13px] text-[#8FA49B] hover:text-[#E9F0EC]"
          >
            ‹
          </button>
        </div>
        <div className="mt-1.5">
          <span className="block text-[11px] text-[#8FA49B]">Cakupan</span>
          <Segmented opsi={CAKUPAN_OPSI} nilai={cakupan} onPilih={gantiCakupan} />
        </div>

        <div className="mt-4">
          <label className="block text-[11px] text-[#8FA49B]" htmlFor="tahun">
            Tahun
          </label>
          <select
            id="tahun"
            value={tahun}
            onChange={(e) => gantiTahun(Number(e.target.value) as Tahun)}
            className="mt-1.5 w-full rounded border border-[#35453F] bg-[#0C1513] px-2.5 py-1.5 text-[12px] text-[#EFF4F1] outline-none focus:border-[#E4573D]"
          >
            {TAHUN.map((y) => {
              const ada = tahunTersedia ? tahunTersedia.has(y) : true;
              return (
                <option key={y} value={y}>
                  {ada ? String(y) : `${y} (belum ada data)`}
                </option>
              );
            })}
          </select>
        </div>

        <div className="mt-4">
          <span className="block text-[11px] text-[#8FA49B]">Provinsi</span>
          <ProvinsiPicker
            opsi={daftarProvinsi}
            nilai={provinsi}
            semua={info.semua}
            onPilih={gantiProvinsi}
          />
        </div>

        <div className="mt-4">
          <span className="block text-[11px] text-[#8FA49B]">Peta dasar</span>
          <Segmented
            opsi={BASEMAP}
            nilai={basemap}
            onPilih={setBasemap}
          />
        </div>

        <div className="mt-4 border-t border-[#27342F] pt-3">
          <span className="block text-[11px] text-[#8FA49B]">Layer</span>
          <Pilihan
            label="Klaster mangrove"
            aktif={layer.mangrove}
            onUbah={(v) => setLayer((s) => ({ ...s, mangrove: v }))}
          />
          <Pilihan
            label="Gradasi karbon"
            aktif={layer.karbon}
            onUbah={(v) => setLayer((s) => ({ ...s, karbon: v }))}
          />
          <Pilihan
            label="Batas provinsi"
            aktif={layer.batas}
            onUbah={(v) => setLayer((s) => ({ ...s, batas: v }))}
          />
        </div>

        <div className="mt-3 space-y-1 border-t border-[#27342F] pt-3 text-[10px] leading-[1.5] text-[#7E928A]">
          <p className="font-medium text-[#A9BDB4]">Sumber &amp; batasan data</p>
          <p>
            {summary?.sumber.dataset ?? "Global Mangrove Watch (GMW) v4.1.12"} ·{" "}
            {rentangTahun(summary?.sumber.tahun)}
          </p>
          <p>Zenodo 21346457 · CC BY 4.0 · citra 30 m · batas GADM 4.1 level 2</p>
          <p>
            &quot;Luas mangrove&quot; = tutupan satelit GMW di EPSG:6933,
            bukan luas administrasi.
          </p>
          <p>Klaster = komponen poligon terhubung, minimum 0,09 ha (tanpa buffer).</p>
          {cakupan === "idn" && (
            <p>
              Peta menampilkan klaster ≥ 1 ha (geometri disederhanakan); statistik
              di atas tetap dihitung dari seluruh klaster.
            </p>
          )}
          <p>
            Karbon = luas × {fmt(summary?.karbon.faktor_biomassa_tCO2e_per_ha ?? 0, 2)}{" "}
            tCO₂e/ha; serapan = luas × {fmt(faktorSerapan, 1)} tCO₂e/ha/tahun (faktor default).
          </p>
          <p>Biomassa atas permukaan saja; akar dan SOC tidak termasuk (SOC belum diverifikasi).</p>
          <p className="text-[#D6A64A]">Seluruh angka indikatif, belum divalidasi lapangan.</p>
        </div>
      </aside>
      )}

      {terlipatKanan ? (
        <button
          onClick={() => setTerlipatKanan(false)}
          aria-label="Buka panel analitik"
          className="absolute right-4 top-[132px] z-20 hidden h-10 w-10 items-center justify-center rounded-md border border-[#2C3B35] bg-[#121E1B] text-[16px] text-[#C6D5CE] shadow-lg shadow-black/30 hover:bg-[#17251F] xl:flex"
        >
          ‹
        </button>
      ) : (
      <aside className="absolute right-4 top-[132px] z-20 hidden max-h-[calc(100vh-210px)] w-[296px] overflow-y-auto rounded-md border border-[#2C3B35] bg-[#121E1B] p-4 shadow-lg shadow-black/30 xl:block">
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-[12px] font-semibold text-[#F4F8F5]">
            Cadangan karbon per kabupaten
          </h2>
          <button
            onClick={() => setTerlipatKanan(true)}
            aria-label="Susutkan panel analitik"
            className="flex h-6 w-6 items-center justify-center rounded border border-[#35453F] bg-[#0C1513] text-[13px] text-[#8FA49B] hover:text-[#E9F0EC]"
          >
            ›
          </button>
        </div>
        <div className="mt-3 space-y-2.5">
          {top8.map(([nama, ha]) => (
            <div key={nama}>
              <div className="flex items-baseline justify-between gap-2 text-[11px]">
                <span className="truncate text-[#C6D5CE]" title={nama}>
                  {nama}
                </span>
                <span className="shrink-0 font-mono text-[10px] text-[#D6A64A]">
                  {fmt((ha * (summary?.karbon.faktor_biomassa_tCO2e_per_ha ?? 0)) / 1e6, 3)} Mt
                </span>
              </div>
              <div className="mt-1 h-[3px] w-full bg-[#22312C]">
                <div
                  className="h-full bg-[#E4573D]"
                  style={{ width: `${Math.max(2, (ha / maksTop) * 100)}%` }}
                />
              </div>
            </div>
          ))}
          {!top8.length && (
            <p className="text-[11px] text-[#8FA49B]">
              {memuat ? "Memuat data…" : "Belum ada data untuk tahun ini"}
            </p>
          )}
        </div>

        <div className="mt-5 border-t border-[#27342F] pt-4">
          <h2 className="text-[12px] font-semibold text-[#F4F8F5]">
            Perubahan 2020 ke 2024
          </h2>
          {delta ? (
            <div className="mt-2">
              <p className="font-mono text-[19px] text-[#F4F8F5]">
                {tanda(delta.luas)} <span className="text-[11px] text-[#8FA49B]">ha</span>
              </p>
              <p className="mt-0.5 font-mono text-[11px] text-[#8FA49B]">
                {tanda(delta.persen)}%, {tanda(delta.karbon / 1e6, 3)} MtCO₂e
              </p>
            </div>
          ) : (
            <p className="mt-2 text-[11px] text-[#8FA49B]">
              {ringkasSiap ? "Belum tersedia untuk cakupan ini" : "Memuat…"}
            </p>
          )}
        </div>
      </aside>
      )}

      <div className="absolute bottom-4 left-4 z-20 rounded border border-[#2C3B35] bg-[#121E1B] px-3 py-2 text-[11px] text-[#C6D5CE] shadow-lg shadow-black/30">
        <div className="flex items-center gap-2">
          <span className="h-2.5 w-2.5 rounded-sm bg-[#E4573D]" />
          Tutupan satelit GMW {tahun} (indikatif)
        </div>
        {layer.karbon && (
          <div className="mt-1 flex items-center gap-2">
            <span className="h-2.5 w-2.5 rounded-sm bg-[#8F2D20]" />
            Makin terang, makin besar cadangannya
          </div>
        )}
        {layer.batas && (
          <div className="mt-1 flex items-center gap-2">
            <span className="w-2.5 border-t border-dashed border-[#D8E3DD]" />
            Batas provinsi
          </div>
        )}
      </div>

      {memuat && (
        <div className="absolute left-1/2 top-1/2 z-30 -translate-x-1/2 -translate-y-1/2 rounded border border-[#2C3B35] bg-[#121E1B] px-4 py-2 text-[12px] text-[#C6D5CE]">
          {cakupan === "idn"
            ? "Memuat data inventori nasional (±44 MB)…"
            : "Memuat data inventori…"}
        </div>
      )}
      {!memuat && !adaData && (
        <div className="absolute bottom-4 left-1/2 z-30 -translate-x-1/2 rounded border border-[#D6A64A] bg-[#241C0E] px-4 py-2 text-[12px] text-[#F3D9A4]">
          Data GMW tahun {tahun} belum tersedia — pilih tahun lain.
        </div>
      )}
      {!memuat && adaData && provinsi && !fitur.length && (
        <div className="absolute bottom-4 left-1/2 z-30 -translate-x-1/2 rounded border border-[#2C3B35] bg-[#121E1B] px-4 py-2 text-[12px] text-[#C6D5CE]">
          Tidak ada klaster mangrove GMW di {provinsi} pada {tahun}.
        </div>
      )}
      {error && (
        <div className="absolute bottom-4 left-1/2 z-30 flex max-w-lg -translate-x-1/2 items-start gap-3 rounded border border-[#D6A64A] bg-[#241C0E] px-4 py-2 text-[11px] leading-relaxed text-[#F3D9A4] shadow-lg shadow-black/40">
          <span>{error}</span>
          <button
            onClick={() => setError(null)}
            aria-label="Tutup peringatan"
            className="shrink-0 text-[14px] leading-none text-[#D6A64A] hover:text-[#F3D9A4]"
          >
            ×
          </button>
        </div>
      )}

      {popupEl.current && klik && (
        <DetailCard
          klik={klik}
          sumberUrl={summary?.sumber.url ?? "https://zenodo.org/records/21346457"}
          onTutup={tutupDetail}
          target={popupEl.current}
        />
      )}
    </div>
  );
}

function DetailCard({
  klik,
  sumberUrl,
  onTutup,
  target,
}: {
  klik: Klik;
  sumberUrl: string;
  onTutup: () => void;
  target: HTMLDivElement;
}) {
  return createPortal(
    <div className="w-[268px] rounded-md border border-[#394A43] bg-[#121E1B] p-3 shadow-xl shadow-black/50">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="text-[12px] font-semibold text-[#F4F8F5]">Detail klaster</h3>
          <p className="mt-0.5 font-mono text-[10px] text-[#E4573D]">{klik.id}</p>
        </div>
        <button
          onClick={onTutup}
          className="text-[16px] leading-none text-[#8FA49B] hover:text-[#F4F8F5]"
          aria-label="Tutup detail klaster"
        >
          ×
        </button>
      </div>
      <div className="mt-2.5 space-y-1.5 text-[11px]">
        <Baris label="Lokasi" nilai={`${klik.kabupaten}, ${klik.provinsi}`} />
        <Baris label="Luas" nilai={`${fmt(klik.luas)} ha`} />
        <Baris label="Cadangan karbon" nilai={`${fmt(klik.karbon)} tCO₂e`} />
        <Baris label="Serapan per tahun" nilai={`${fmt(klik.serapan, 1)} tCO₂e`} />
      </div>
      <div className="mt-3 flex items-center justify-between border-t border-[#27342F] pt-2 text-[10px]">
        <span className="text-[#8FA49B]">{klik.status}</span>
        <a href={sumberUrl} target="_blank" rel="noreferrer" className="text-[#D6A64A] hover:underline">
          Sumber data
        </a>
      </div>
      <p className="mt-2 text-[9px] leading-relaxed text-[#72867E]">
        Karbon = estimasi faktor default, bukan pengukuran per klaster. Status
        mengikuti perubahan luas kabupaten, bukan kondisi lapangan.
      </p>
    </div>,
    target,
  );
}

function Baris({ label, nilai }: { label: string; nilai: string }) {
  return (
    <div className="flex justify-between gap-2">
      <span className="shrink-0 text-[#8FA49B]">{label}</span>
      <span className="truncate text-right text-[#E9F0EC]" title={nilai}>
        {nilai}
      </span>
    </div>
  );
}

function ProvinsiPicker({
  opsi,
  nilai,
  semua,
  onPilih,
}: {
  opsi: ProvinsiInfo[];
  nilai: string;
  semua: string;
  onPilih: (nama: string) => void;
}) {
  const [buka, setBuka] = useState(false);
  const [cari, setCari] = useState("");
  const [pos, setPos] = useState<{ left: number; top: number; width: number } | null>(
    null,
  );
  const wadah = useRef<HTMLDivElement | null>(null);
  const panel = useRef<HTMLDivElement | null>(null);
  const tombol = useRef<HTMLButtonElement | null>(null);

  // Panel dirender lewat portal agar tidak terpotong oleh panel yang bisa di-scroll.
  useEffect(() => {
    if (!buka) return;
    const tempatkan = () => {
      const r = tombol.current?.getBoundingClientRect();
      if (!r) return;
      const tinggi = 300;
      const bawah = r.bottom + 4;
      const top =
        bawah + tinggi > window.innerHeight ? Math.max(8, r.top - tinggi - 4) : bawah;
      setPos({ left: r.left, top, width: r.width });
    };
    tempatkan();
    const tutup = (e: MouseEvent) => {
      const t = e.target as Node;
      if (wadah.current?.contains(t) || panel.current?.contains(t)) return;
      setBuka(false);
    };
    window.addEventListener("scroll", tempatkan, true);
    window.addEventListener("resize", tempatkan);
    document.addEventListener("mousedown", tutup);
    return () => {
      window.removeEventListener("scroll", tempatkan, true);
      window.removeEventListener("resize", tempatkan);
      document.removeEventListener("mousedown", tutup);
    };
  }, [buka]);

  const hasil = useMemo(() => {
    const q = cari.trim().toLowerCase();
    if (!q) return opsi;
    return opsi.filter(
      (o) =>
        o.nama.toLowerCase().includes(q) ||
        o.ibu_kota.toLowerCase().includes(q),
    );
  }, [opsi, cari]);

  const pilih = (nama: string) => {
    onPilih(nama);
    setBuka(false);
    setCari("");
  };

  const kelasOpsi = (aktif: boolean) =>
    `flex w-full items-baseline justify-between gap-2 px-2 py-1.5 text-left text-[12px] transition-colors ${
      aktif ? "bg-[#1B2A25] text-[#F4F8F5]" : "text-[#C6D5CE] hover:bg-[#17251F]"
    }`;

  return (
    <div className="relative mt-1.5" ref={wadah}>
      <button
        ref={tombol}
        type="button"
        onClick={() => setBuka((b) => !b)}
        aria-expanded={buka}
        aria-haspopup="listbox"
        className="flex w-full items-center justify-between gap-2 rounded border border-[#35453F] bg-[#0C1513] px-2.5 py-1.5 text-left text-[12px] text-[#EFF4F1] hover:border-[#4A5C55]"
      >
        <span className="truncate">{nilai || semua}</span>
        <span className="shrink-0 text-[9px] text-[#8FA49B]">{buka ? "▲" : "▼"}</span>
      </button>

      {buka &&
        pos &&
        createPortal(
          <div
            ref={panel}
            style={{
              position: "fixed",
              left: pos.left,
              top: pos.top,
              width: pos.width,
            }}
            className="z-50 overflow-hidden rounded border border-[#35453F] bg-[#0C1513] shadow-xl shadow-black/60"
          >
            <div className="border-b border-[#27342F] p-1.5">
              <input
                autoFocus
                value={cari}
                onChange={(e) => setCari(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") setBuka(false);
                  if (e.key === "Enter" && hasil.length) pilih(hasil[0].nama);
                }}
                placeholder={`Cari provinsi (${opsi.length})`}
                aria-label="Cari provinsi"
                className="w-full rounded-sm border border-[#35453F] bg-[#121E1B] px-2 py-1 text-[12px] text-[#EFF4F1] outline-none placeholder:text-[#6C8078] focus:border-[#E4573D]"
              />
            </div>
            <ul className="max-h-[240px] overflow-y-auto py-1" role="listbox">
              <li>
                <button type="button" onClick={() => pilih("")} className={kelasOpsi(!nilai)}>
                  <span className="truncate">{semua}</span>
                </button>
              </li>
              {hasil.map((o) => (
                <li key={o.nama}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={nilai === o.nama}
                    onClick={() => pilih(o.nama)}
                    className={kelasOpsi(nilai === o.nama)}
                  >
                    <span className="truncate">{o.nama}</span>
                    {o.ibu_kota && (
                      <span className="shrink-0 text-[10px] text-[#72867E]">
                        {o.ibu_kota}
                      </span>
                    )}
                  </button>
                </li>
              ))}
              {!hasil.length && (
                <li className="px-2 py-1.5 text-[11px] text-[#8FA49B]">
                  Provinsi tidak ditemukan
                </li>
              )}
            </ul>
          </div>,
          document.body,
        )}
    </div>
  );
}

function Kpi({
  label,
  nilai,
  satuan,
  sub,
  aksen = false,
}: {
  label: string;
  nilai: string;
  satuan: string;
  sub: string;
  aksen?: boolean;
}) {
  return (
    <div className="border-r border-[#27342F] px-4 py-2.5 last:border-r-0">
      <p className="text-[10px] text-[#8FA49B]">{label}</p>
      <p className="mt-0.5 whitespace-nowrap font-mono text-[18px] tabular-nums text-[#F4F8F5]">
        <span className={aksen ? "text-[#D6A64A]" : undefined}>{nilai}</span>
        {satuan && <span className="ml-1 text-[10px] text-[#8FA49B]">{satuan}</span>}
      </p>
      <p className="truncate text-[9px] text-[#72867E]" title={sub}>
        {sub}
      </p>
    </div>
  );
}

function Segmented<T extends string | number>({
  opsi,
  nilai,
  onPilih,
}: {
  opsi: Opsi<T>[];
  nilai: T;
  onPilih: (n: T) => void;
}) {
  return (
    <div className="mt-1.5 flex gap-0.5 rounded border border-[#35453F] bg-[#0C1513] p-0.5">
      {opsi.map((o) => (
        <button
          key={o.nilai}
          onClick={() => onPilih(o.nilai)}
          aria-pressed={nilai === o.nilai}
          className={`flex-1 rounded-sm px-1.5 py-1 text-[11px] transition-colors ${
            nilai === o.nilai
              ? "bg-[#E4573D] font-medium text-white"
              : "text-[#8FA49B] hover:text-[#E9F0EC]"
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function Pilihan({
  label,
  aktif,
  onUbah,
}: {
  label: string;
  aktif: boolean;
  onUbah: (nilai: boolean) => void;
}) {
  return (
    <label className="flex cursor-pointer items-center gap-2 py-1 text-[12px] text-[#C6D5CE]">
      <input
        type="checkbox"
        checked={aktif}
        onChange={(e) => onUbah(e.target.checked)}
        className="h-3.5 w-3.5 rounded-sm border-[#35453F] accent-[#E4573D]"
      />
      {label}
    </label>
  );
}
