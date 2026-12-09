import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import maplibregl, { type GeoJSONSource, type StyleSpecification } from "maplibre-gl";
import type * as GeoJSON from "geojson";

type Tahun = 2020 | 2021 | 2022 | 2023 | 2024 | 2025;
type Basemap = "gelap" | "satelit" | "topografi";
type LayerKey = "mangrove" | "karbon" | "batas";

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

type Summary = {
  sumber: Sumber;
  wilayah: string;
  provinsi: string[];
  karbon: Karbon;
  tahun?: Record<string, unknown>;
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

const TAHUN: Tahun[] = [2020, 2021, 2022, 2023, 2024, 2025];
const BASEMAP: Opsi<Basemap>[] = [
  { nilai: "gelap", label: "Gelap" },
  { nilai: "satelit", label: "Satelit" },
  { nilai: "topografi", label: "Topografi" },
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
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.json() as Promise<T>;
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
  const dimuat = useRef<Set<Tahun>>(new Set());

  const [tahun, setTahun] = useState<Tahun>(2024);
  const [provinsi, setProvinsi] = useState("");
  const [basemap, setBasemap] = useState<Basemap>("gelap");
  const [layer, setLayer] = useState<Record<LayerKey, boolean>>({
    mangrove: true,
    karbon: false,
    batas: false,
  });
  const [summary, setSummary] = useState<Summary | null>(null);
  const [batas, setBatas] = useState<FC>(EMPTY);
  const [data, setData] = useState<Record<Tahun, FC | null>>({
    2020: null,
    2021: null,
    2022: null,
    2023: null,
    2024: null,
    2025: null,
  });
  const [petaSiap, setPetaSiap] = useState(false);
  const [ringkasSiap, setRingkasSiap] = useState(false);
  const [memuatTahun, setMemuatTahun] = useState<Tahun | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [klik, setKlik] = useState<Klik | null>(null);
  const [terlipat, setTerlipat] = useState(false);
  const [terlipatKanan, setTerlipatKanan] = useState(false);

  useEffect(() => {
    if (!wadahPeta.current || peta.current) return;
    const map = new maplibregl.Map({
      container: wadahPeta.current,
      style: STYLE,
      center: [112.7, -7.3],
      zoom: 6,
      minZoom: 5,
      maxZoom: 16,
    });
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "bottom-right");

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
    const muat = async () => {
      try {
        const [s, b] = await Promise.all([
          ambilJson<Summary>("/data/java_summary.json"),
          ambilJson<FC>("/data/java_batas_provinsi.geojson"),
        ]);
        if (batal) return;
        setSummary(s);
        setBatas(b);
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
  }, []);

  // Muat data tahun terpilih sesuai permintaan (lazy), lalu simpan di cache.
  // Dengan 6 tahun (~10 MB/tahun), memuat semuanya di awal terlalu berat.
  useEffect(() => {
    if (dimuat.current.has(tahun)) return;
    dimuat.current.add(tahun);
    setMemuatTahun(tahun);
    ambilJson<FC>(`/data/java_mangrove_${tahun}.geojson`)
      .then((fc) => setData((d) => ({ ...d, [tahun]: fc })))
      .catch(() => setData((d) => ({ ...d, [tahun]: null })))
      .finally(() => setMemuatTahun((cur) => (cur === tahun ? null : cur)));
  }, [tahun]);

  // Baseline pembanding panel "Perubahan 2020 ke 2024" dimuat di belakang layar.
  useEffect(() => {
    for (const y of [2020, 2024] as Tahun[]) {
      if (dimuat.current.has(y)) continue;
      dimuat.current.add(y);
      ambilJson<FC>(`/data/java_mangrove_${y}.geojson`)
        .then((fc) => setData((d) => ({ ...d, [y]: fc })))
        .catch(() => setData((d) => ({ ...d, [y]: null })));
    }
  }, []);

  const geojson = data[tahun];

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
    (peta.current?.getSource("mangrove") as GeoJSONSource | undefined)?.setData(
      geojson ?? EMPTY,
    );
  }, [geojson, petaSiap]);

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
  const pilih = (fc: FC | null) =>
    (fc?.features ?? []).filter(
      (f: GeoJSON.Feature<GeoJSON.Geometry, Props>) =>
        !provinsi || String(f.properties?.provinsi) === provinsi,
    );
  const fitur = useMemo(() => pilih(geojson), [geojson, provinsi]);
  const stat = useMemo(() => ringkas(fitur, faktorSerapan), [fitur, faktorSerapan]);
  const delta = useMemo(() => {
    if (!data[2020] || !data[2024]) return null;
    const a = ringkas(pilih(data[2020]), faktorSerapan);
    const b = ringkas(pilih(data[2024]), faktorSerapan);
    return {
      luas: b.luas - a.luas,
      persen: a.luas ? ((b.luas - a.luas) / a.luas) * 100 : 0,
      karbon: b.karbon - a.karbon,
    };
  }, [data, provinsi, faktorSerapan]);

  const top8 = useMemo(
    () => Object.entries(stat.perKab).sort((a, b) => b[1] - a[1]).slice(0, 8),
    [stat.perKab],
  );
  const maksTop = top8.length ? top8[0][1] : 1;
  const wilayahAktif = provinsi || "Seluruh Pulau Jawa";
  const adaData = Boolean(data[tahun]);
  const memuat = !ringkasSiap || memuatTahun === tahun;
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

  return (
    <div className="relative h-full w-full overflow-hidden bg-[#0B1311] text-[#E9F0EC]">
      <div
        ref={wadahPeta}
        className="absolute inset-0"
        style={{ position: "absolute", inset: 0 }}
        aria-label="Peta sebaran mangrove Pulau Jawa"
      />

      <header className="absolute inset-x-0 top-0 z-20 flex h-[56px] items-center justify-between border-b border-[#27342F] bg-[#0E1715] px-5">
        <div className="flex items-baseline gap-3">
          <h1 className="font-display text-[15px] font-semibold tracking-[-0.01em] text-[#F4F8F5]">
            Mangrove Jawa
          </h1>
          <span className="text-[11px] text-[#8FA49B]">
            Inventori tutupan dan blue carbon di 6 provinsi
          </span>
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
        <Kpi label="Luas mangrove" nilai={n(fmt(stat.luas))} satuan="ha" sub={wilayahAktif} />
        <Kpi
          label="Estimasi cadangan karbon"
          nilai={n(fmt(stat.karbon / 1e6, 3))}
          satuan="MtCO₂e"
          sub="Faktor default · biomassa saja"
          aksen
        />
        <Kpi
          label="Serapan tahunan"
          nilai={n(fmt(stat.serapan / 1e3, 1))}
          satuan="ktCO₂e"
          sub={`Faktor default ${fmt(faktorSerapan, 1)} tCO₂e/ha/thn`}
        />
        <Kpi
          label="Klaster"
          nilai={n(fmt(stat.klaster, 0))}
          satuan=""
          sub="Poligon terhubung · min. 0,09 ha"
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
        <label className="block text-[11px] text-[#8FA49B]" htmlFor="provinsi">
          Provinsi
        </label>
        <select
          id="provinsi"
          value={provinsi}
          onChange={(e) => gantiProvinsi(e.target.value)}
          className="mt-1.5 w-full rounded border border-[#35453F] bg-[#0C1513] px-2.5 py-1.5 text-[12px] text-[#EFF4F1] outline-none focus:border-[#E4573D]"
        >
          <option value="">Seluruh Pulau Jawa</option>
          {(summary?.provinsi ?? []).map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>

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
            label="Batas kabupaten"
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
            <p className="mt-2 text-[11px] text-[#8FA49B]">Memuat…</p>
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
            Batas kabupaten
          </div>
        )}
      </div>

      {memuat && (
        <div className="absolute left-1/2 top-1/2 z-30 -translate-x-1/2 -translate-y-1/2 rounded border border-[#2C3B35] bg-[#121E1B] px-4 py-2 text-[12px] text-[#C6D5CE]">
          Memuat data inventori…
        </div>
      )}
      {!memuat && !adaData && (
        <div className="absolute bottom-4 left-1/2 z-30 -translate-x-1/2 rounded border border-[#D6A64A] bg-[#241C0E] px-4 py-2 text-[12px] text-[#F3D9A4]">
          Data GMW tahun {tahun} belum tersedia — pilih tahun lain.
        </div>
      )}
      {error && (
        <div className="absolute left-1/2 top-1/2 z-30 max-w-md -translate-x-1/2 -translate-y-1/2 rounded border border-[#E4573D] bg-[#2A1512] px-4 py-2 text-[12px] text-[#FFD9D1]">
          Gagal memuat data: {error}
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
