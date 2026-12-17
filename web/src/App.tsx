import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import maplibregl, { type GeoJSONSource, type StyleSpecification } from "maplibre-gl";
import type * as GeoJSON from "geojson";

type Tahun = 2020 | 2021 | 2022 | 2023 | 2024 | 2025;
type Basemap = "atlas" | "satelit" | "topografi";
type Tema = "terang" | "gelap";
type LayerKey = "mangrove" | "karbon" | "batas" | "klaster";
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
  top8_kabupaten?: {
    kabupaten: string;
    provinsi: string;
    luas_ha: number;
    cadangan_karbon_tco2e?: number;
  }[];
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
  wilayah?: string;
  cluster?: number;
  siluet_k?: number;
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
  lngLat: [number, number];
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
  wilayah: string;
  semua: string;
  pusat: [number, number];
  zoom: number;
  minZoom: number;
};

const CAKUPAN: Record<Cakupan, CakupanInfo> = {
  idn: {
    judul: "Inventori Mangrove",
    wilayah: "Indonesia",
    semua: "Seluruh Indonesia",
    pusat: [118, -2.2],
    zoom: 4.6,
    minZoom: 3,
  },
  java: {
    judul: "Inventori Mangrove",
    wilayah: "Pulau Jawa",
    semua: "Seluruh Pulau Jawa",
    pusat: [112.7, -7.3],
    zoom: 6,
    minZoom: 5,
  },
};

const TAHUN: Tahun[] = [2020, 2021, 2022, 2023, 2024, 2025];
const BASEMAP: Opsi<Basemap>[] = [
  { nilai: "atlas", label: "Atlas" },
  { nilai: "satelit", label: "Satelit" },
  { nilai: "topografi", label: "Topografi" },
];
const CAKUPAN_OPSI: Opsi<Cakupan>[] = [
  { nilai: "idn", label: "Indonesia" },
  { nilai: "java", label: "Pulau Jawa" },
];
const EMPTY: FC = { type: "FeatureCollection", features: [] };

// Palet peta per tema. Atlas digambar sebagai vektor: laut = kanvas, daratan =
// poligon provinsi, garis = batas. Gratikul memberi kesan peta cetak.
const PETA = {
  terang: {
    kanvas: "#cfddd6",
    daratan: "#f5f0de",
    garisDaratan: "#a6b6a4",
    garisOpasitas: 0.85,
    gratikul: "#a6b6a4",
    gratikulOpasitas: 0.45,
    mangrove: "#1d5a45",
    mangroveOpasitas: 0.8,
    mangroveGaris: "#2f6f57",
    batas: "#a6b6a4",
    karbon: [0, "#b7cbbf", 8000, "#54876f", 60000, "#12402f"],
  },
  gelap: {
    kanvas: "#09130f",
    daratan: "#253830",
    garisDaratan: "#3c5044",
    garisOpasitas: 0.9,
    gratikul: "#1c2c25",
    gratikulOpasitas: 0.9,
    mangrove: "#5cb392",
    mangroveOpasitas: 0.82,
    mangroveGaris: "#7fd1b2",
    batas: "#3c5044",
    karbon: [0, "#1b3a2d", 8000, "#3e7d66", 60000, "#a7f0d2"],
  },
} as const;

// Warna preview klaster provinsi (output Random Forest): dua kelompok hasil
// clustering (0 dan 1). Warna ketiga untuk nilai tak dikenal.
const CLUSTER_PETA: Record<Tema, [string, string, string]> = {
  terang: ["#3f7f66", "#c08a45", "#7a8f85"],
  gelap: ["#4e9c7c", "#d1a066", "#5f7a6e"],
};

const LAUT: { nama: string; koord: [number, number] }[] = [
  { nama: "Laut China Selatan", koord: [108.5, 13.4] },
  { nama: "Samudra Hindia", koord: [101, -14.6] },
  { nama: "Laut Jawa", koord: [112.5, -4.6] },
  { nama: "Laut Arafura", koord: [134, -8.4] },
];

function gratikul(): GeoJSON.FeatureCollection {
  const fitur: GeoJSON.Feature[] = [];
  for (let lon = 90; lon <= 150; lon += 10) {
    fitur.push({
      type: "Feature",
      properties: {},
      geometry: {
        type: "LineString",
        coordinates: [
          [lon, -20],
          [lon, 15],
        ],
      },
    });
  }
  for (let lat = -15; lat <= 10; lat += 5) {
    fitur.push({
      type: "Feature",
      properties: {},
      geometry: {
        type: "LineString",
        coordinates: [
          [90, lat],
          [150, lat],
        ],
      },
    });
  }
  return { type: "FeatureCollection", features: fitur };
}

// Peta dasar atlas digambar sendiri dari poligon provinsi (tanpa raster, tanpa
// kunci API): laut = latar kanvas, daratan = poligon, garis = batas provinsi.
// Topografi memakai raster OSM apa adanya, satelit memakai citra Esri.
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
    gratikul: { type: "geojson", data: gratikul() },
  },
  layers: [
    {
      id: "kanvas",
      type: "background",
      paint: { "background-color": PETA.terang.kanvas },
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
    {
      id: "gratikul",
      type: "line",
      source: "gratikul",
      paint: {
        "line-color": PETA.terang.gratikul,
        "line-opacity": PETA.terang.gratikulOpasitas,
        "line-width": 1,
      },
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
  return [
    [minX, minY],
    [maxX, maxY],
  ];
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

const fmt = (n: number, digits = 2) =>
  new Intl.NumberFormat("id-ID", { maximumFractionDigits: digits }).format(n);

const fmt2 = (n: number) =>
  new Intl.NumberFormat("id-ID", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(n);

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

const koordinatTeks = ([lon, lat]: [number, number]) =>
  `${fmt(Math.abs(lon), 2)}° ${lon >= 0 ? "BT" : "BB"}, ${fmt(Math.abs(lat), 2)}° ${
    lat >= 0 ? "LU" : "LS"
  }`;

export default function App() {
  const wadahPeta = useRef<HTMLDivElement | null>(null);
  const peta = useRef<maplibregl.Map | null>(null);
  const popup = useRef<maplibregl.Popup | null>(null);
  const popupEl = useRef<HTMLDivElement | null>(null);
  const labelLaut = useRef<maplibregl.Marker[]>([]);
  const dimuat = useRef<Set<string>>(new Set());

  const [tahun, setTahun] = useState<Tahun>(2024);
  const [cakupan, setCakupan] = useState<Cakupan>("idn");
  const [provinsi, setProvinsi] = useState("");
  const [basemap, setBasemap] = useState<Basemap>("atlas");
  const [tema, setTema] = useState<Tema>(() =>
    localStorage.getItem("mangrove-tema") === "gelap" ? "gelap" : "terang",
  );
  const [layer, setLayer] = useState<Record<LayerKey, boolean>>({
    mangrove: true,
    karbon: false,
    batas: true,
    klaster: false,
  });
  const [summary, setSummary] = useState<Summary | null>(null);
  const [batas, setBatas] = useState<FC>(EMPTY);
  const [data, setData] = useState<Record<string, FC | null>>({});
  const [klasterProvinsi, setKlasterProvinsi] = useState<FC | null>(null);
  const [memuatKlaster, setMemuatKlaster] = useState(false);
  const [petaSiap, setPetaSiap] = useState(false);
  const [ringkasSiap, setRingkasSiap] = useState(false);
  const [memuatKunci, setMemuatKunci] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [klik, setKlik] = useState<Klik | null>(null);
  const [skala, setSkala] = useState({ lebar: 77, label: "500 km" });

  useEffect(() => {
    localStorage.setItem("mangrove-tema", tema);
  }, [tema]);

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

    // Hook untuk skrip benchmark (scripts/bench_web.mjs): ukur waktu render,
    // FPS, dan kesiapan sumber data tanpa mengubah perilaku aplikasi.
    (window as unknown as { __map?: maplibregl.Map }).__map = map;

    const elemenPopup = document.createElement("div");
    popupEl.current = elemenPopup;
    popup.current = new maplibregl.Popup({
      closeButton: false,
      closeOnClick: false,
      offset: 22,
      maxWidth: "286px",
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
        lngLat: [e.lngLat.lng, e.lngLat.lat],
      });
      popup.current?.setLngLat(e.lngLat).addTo(map);
    };

    map.on("load", () => {
      map.addSource("batas", { type: "geojson", data: EMPTY });
      // Daratan atlas: poligon provinsi sebagai bidang, batas sebagai garis tipis.
      map.addLayer({
        id: "daratan-fill",
        type: "fill",
        source: "batas",
        paint: {
          "fill-color": PETA.terang.daratan,
        },
      });

      // Preview klaster provinsi (Random Forest): choropleth di atas daratan,
      // di bawah layer mangrove.
      map.addSource("klaster-provinsi", { type: "geojson", data: EMPTY });
      map.addLayer({
        id: "klaster-provinsi-fill",
        type: "fill",
        source: "klaster-provinsi",
        layout: { visibility: "none" },
        paint: {
          "fill-color": [
            "match",
            ["get", "cluster"],
            0,
            CLUSTER_PETA.terang[0],
            1,
            CLUSTER_PETA.terang[1],
            CLUSTER_PETA.terang[2],
          ],
          "fill-opacity": 0.42,
        },
      });

      map.addSource("mangrove", { type: "geojson", data: EMPTY });
      map.addLayer({
        id: "mangrove-fill",
        type: "fill",
        source: "mangrove",
        paint: {
          "fill-color": PETA.terang.mangrove,
          "fill-opacity": PETA.terang.mangroveOpasitas,
        },
      });
      map.addLayer({
        id: "mangrove-karbon",
        type: "fill",
        source: "mangrove",
        layout: { visibility: "none" },
        paint: {
          "fill-color": [
            "interpolate",
            ["linear"],
            ["get", "karbon_biomassa_tco2e"],
            ...PETA.terang.karbon,
          ] as never,
          "fill-opacity": 0.82,
        },
      });
      map.addLayer({
        id: "mangrove-line",
        type: "line",
        source: "mangrove",
        paint: {
          "line-color": PETA.terang.mangroveGaris,
          "line-opacity": 0.45,
          "line-width": 0.6,
        },
      });
      // Garis batas provinsi digambar di atas semua layer supaya tepi daratan
      // tetap terbaca sebagai garis pantai tipis.
      map.addLayer({
        id: "batas-line",
        type: "line",
        source: "batas",
        layout: { "line-join": "round" },
        paint: {
          "line-color": PETA.terang.batas,
          "line-opacity": PETA.terang.garisOpasitas,
          "line-width": 0.8,
        },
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

      for (const l of LAUT) {
        const el = document.createElement("div");
        el.className = "laut-nama";
        el.textContent = l.nama;
        labelLaut.current.push(
          new maplibregl.Marker({ element: el, anchor: "center" })
            .setLngLat(l.koord)
            .addTo(map),
        );
      }

      setPetaSiap(true);
    });

    peta.current = map;
    return () => {
      popup.current?.remove();
      popup.current = null;
      popupEl.current = null;
      labelLaut.current = [];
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
  // satu file bisa ~48 MB, jadi hanya satu tahun per cakupan disimpan di memori.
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
        padding: { left: 400, right: 350, top: 48, bottom: 150 },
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

  // Preview klaster provinsi (output Random Forest, 34 provinsi). Dimuat sekali
  // saat pertama kali diaktifkan agar tidak membebani pemuatan awal.
  useEffect(() => {
    if (!layer.klaster || klasterProvinsi || memuatKlaster) return;
    setMemuatKlaster(true);
    ambilJson<FC>("/data/mvp_cluster_provinsi.geojson")
      .then(setKlasterProvinsi)
      .catch(() => setKlasterProvinsi(EMPTY))
      .finally(() => setMemuatKlaster(false));
  }, [layer.klaster, klasterProvinsi, memuatKlaster]);

  useEffect(() => {
    if (!petaSiap) return;
    (peta.current?.getSource("klaster-provinsi") as GeoJSONSource | undefined)?.setData(
      klasterProvinsi ?? EMPTY,
    );
  }, [klasterProvinsi, petaSiap]);

  // Tema + peta dasar: warna kanvas, daratan, gratikul, dan layer data.
  useEffect(() => {
    if (!petaSiap) return;
    const m = peta.current;
    if (!m) return;
    const w = PETA[tema];
    m.setPaintProperty("kanvas", "background-color", w.kanvas);
    m.setPaintProperty("daratan-fill", "fill-color", w.daratan);
    m.setPaintProperty("gratikul", "line-color", w.gratikul);
    m.setPaintProperty("gratikul", "line-opacity", w.gratikulOpasitas);
    m.setPaintProperty("mangrove-fill", "fill-color", w.mangrove);
    m.setPaintProperty("mangrove-fill", "fill-opacity", w.mangroveOpasitas);
    m.setPaintProperty("mangrove-line", "line-color", w.mangroveGaris);
    m.setPaintProperty("batas-line", "line-color", w.batas);
    m.setPaintProperty("batas-line", "line-opacity", w.garisOpasitas);
    m.setPaintProperty("mangrove-karbon", "fill-color", [
      "interpolate",
      ["linear"],
      ["get", "karbon_biomassa_tco2e"],
      ...w.karbon,
    ] as never);

    const c = CLUSTER_PETA[tema];
    m.setPaintProperty("klaster-provinsi-fill", "fill-color", [
      "match",
      ["get", "cluster"],
      0,
      c[0],
      1,
      c[1],
      c[2],
    ]);

    const petaDasar = (id: string, aktif: boolean) =>
      m.setLayoutProperty(id, "visibility", aktif ? "visible" : "none");
    petaDasar("base_topografi", basemap === "topografi");
    petaDasar("base_satelit", basemap === "satelit");
    petaDasar("daratan-fill", basemap === "atlas");
    petaDasar("gratikul", basemap === "atlas");
  }, [tema, basemap, petaSiap]);

  useEffect(() => {
    if (!petaSiap) return;
    const m = peta.current;
    if (!m) return;
    const atur = () => {
      const tampil = basemap === "atlas" && m.getZoom() < 7;
      for (const mk of labelLaut.current) {
        mk.getElement().style.opacity = tampil ? "0.9" : "0";
      }
    };
    atur();
    m.on("zoom", atur);
    return () => {
      m.off("zoom", atur);
    };
  }, [basemap, petaSiap]);

  useEffect(() => {
    if (!petaSiap) return;
    const m = peta.current;
    if (!m) return;
    const hitung = () => {
      const c = m.getCenter();
      const meterPerPx =
        (156543.03392 * Math.cos((c.lat * Math.PI) / 180)) / Math.pow(2, m.getZoom());
      const target = meterPerPx * 106;
      const pilihan = [10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 2500, 5000];
      let pilih = pilihan[0];
      for (const p of pilihan) if (p * 1000 <= target) pilih = p;
      const meter = pilih * 1000;
      setSkala({
        lebar: Math.max(42, Math.min(106, Math.round(meter / meterPerPx))),
        label: pilih >= 1 ? `${fmt(pilih, 0)} km` : `${fmt(meter, 0)} m`,
      });
    };
    hitung();
    m.on("move", hitung);
    return () => {
      m.off("move", hitung);
    };
  }, [petaSiap]);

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
    nyala("klaster-provinsi-fill", layer.klaster);
  }, [layer, petaSiap]);

  const faktorSerapan = summary?.karbon.faktor_serapan_tCO2e_per_ha_tahun ?? 0;
  const faktorKarbon = summary?.karbon.faktor_biomassa_tCO2e_per_ha ?? 0;
  const fitur = useMemo(() => saringProvinsi(geojson, provinsi), [geojson, provinsi]);
  const stat = useMemo(() => ringkas(fitur, faktorSerapan), [fitur, faktorSerapan]);
  const ringkasTahun = summary?.tahun?.[String(tahun)];

  // Angka panel memakai ringkasan pipeline (seluruh klaster), bukan hanya yang digambar.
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
  const titikDigambar = ringkasTahun?.peta?.klaster_ditampilkan ?? fitur.length;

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

  const seriTahun = useMemo(
    () =>
      TAHUN.map((t) => {
        const r = summary?.tahun?.[String(t)];
        const luas = r
          ? provinsi
            ? r.luas_per_provinsi_ha?.[provinsi] ?? 0
            : r.luas_total_ha ?? 0
          : 0;
        return { tahun: t, luas };
      }),
    [summary, provinsi],
  );

  const top8 = useMemo(() => {
    if (!provinsi && ringkasTahun?.top8_kabupaten?.length) {
      return ringkasTahun.top8_kabupaten.map((k) => ({
        nama: k.kabupaten,
        karbon: k.cadangan_karbon_tco2e ?? k.luas_ha * faktorKarbon,
      }));
    }
    return Object.entries(stat.perKab)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([nama, ha]) => ({ nama, karbon: ha * faktorKarbon }));
  }, [provinsi, ringkasTahun, stat.perKab, faktorKarbon]);

  const top8Karbon = top8.reduce((s, k) => s + k.karbon, 0);
  const bagianTop8 = karbonTampil ? (top8Karbon / karbonTampil) * 100 : 0;
  const maksTop = top8.length ? top8[0].karbon : 1;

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

  const info = CAKUPAN[cakupan];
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
    <div
      data-tema={tema}
      className="absolute inset-0 overflow-hidden"
      style={{ background: "var(--laut)" }}
    >
      <div
        ref={wadahPeta}
        className="absolute inset-0"
        style={{ position: "absolute", inset: 0 }}
        aria-label={`Peta sebaran mangrove ${info.semua}`}
      />

      {/* Sheet kiri: identitas, angka utama, kontrol. */}
      <aside className="sheet sheet-scroll absolute bottom-5 left-5 top-5 z-20 flex w-[336px] flex-col overflow-y-auto px-5 py-3.5">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <Mark />
            <div>
              <p className="tinta text-[15px] font-semibold leading-tight">
                {info.judul}
              </p>
              <p className="label mt-1">
                Blue carbon {info.wilayah}, {rentangTahun(summary?.sumber.tahun)}
              </p>
            </div>
          </div>
          <TemaToggle tema={tema} onUbah={setTema} />
        </div>

        <div className="garis my-[18px]" />

        <div>
          <p className="label">Luas mangrove, {tahun} (ha)</p>
          <p className="angka-hero tinta mt-1">{n(fmt(luasTampil, 0))}</p>
          {delta ? (
            <p
              className="mt-2 text-[10.5px]"
              style={{ color: delta.luas < 0 ? "var(--merah)" : "var(--mangrove)" }}
            >
              {tanda(delta.luas, 0)} ha dibanding 2020 ({tanda(delta.persen, 2)} %)
            </p>
          ) : (
            <p className="meta mt-2">
              {ringkasSiap ? "Pembanding antar tahun belum tersedia" : "Memuat pembanding…"}
            </p>
          )}
        </div>

        <div className="mt-3.5">
          <p className="label">Luas tutupan per tahun (juta ha)</p>
          <Sparkline
            seri={seriTahun}
            aktif={tahun}
            tersedia={tahunTersedia}
            onPilih={gantiTahun}
          />
        </div>

        <div className="mt-1">
          <Readout
            label="Cadangan karbon"
            sub="biomassa atas permukaan"
            nilai={n(`${fmt2(karbonTampil / 1e6)} MtCO₂e`)}
          />
          <div className="garis" />
          <Readout
            label="Serapan tahunan"
            sub={`${fmt(faktorSerapan, 1)} tCO₂e per ha per tahun`}
            nilai={n(`${fmt2((luasTampil * faktorSerapan) / 1e6)} MtCO₂e`)}
          />
          <div className="garis" />
          <Readout
            label="Klaster terdeteksi"
            sub={`${fmt(titikDigambar, 0)} titik digambar di peta ini`}
            nilai={n(fmt(provinsi ? fitur.length : klasterTotal, 0))}
          />
        </div>

        <div className="mt-3.5">
          <p className="label">Cakupan</p>
          <div
            className="mt-2 flex gap-6 border-b"
            style={{ borderColor: "var(--garis)" }}
            role="tablist"
            aria-label="Cakupan wilayah"
          >
            {CAKUPAN_OPSI.map((o) => (
              <button
                key={o.nilai}
                role="tab"
                aria-selected={cakupan === o.nilai}
                onClick={() => gantiCakupan(o.nilai)}
                className={`tab ${cakupan === o.nilai ? "tab-aktif" : ""}`}
              >
                {o.label}
              </button>
            ))}
          </div>
        </div>

        <div className="mt-3.5">
          <p className="label mb-2">Provinsi</p>
          <ProvinsiPicker
            opsi={daftarProvinsi}
            nilai={provinsi}
            semua={info.semua}
            onPilih={gantiProvinsi}
          />
        </div>

        <div className="mt-3.5">
          <p className="label mb-2">Peta dasar</p>
          <div className="flex gap-2.5">
            {BASEMAP.map((o) => (
              <button
                key={o.nilai}
                onClick={() => setBasemap(o.nilai)}
                aria-pressed={basemap === o.nilai}
                className="flex flex-col items-start gap-1.5"
              >
                <span
                  className={`swatch-peta ${basemap === o.nilai ? "swatch-aktif" : ""}`}
                >
                  <SwatchPeta jenis={o.nilai} />
                </span>
                <span
                  className={`text-[9px] ${
                    basemap === o.nilai ? "tinta font-medium" : "redup"
                  }`}
                >
                  {o.label}
                </span>
              </button>
            ))}
          </div>
        </div>

        <div className="garis my-2.5" />

        <div>
          <p className="label mb-1">Layer</p>
          <Cek
            label="Klaster mangrove"
            aktif={layer.mangrove}
            onUbah={(v) => setLayer((s) => ({ ...s, mangrove: v }))}
          />
          <Cek
            label="Batas provinsi"
            aktif={layer.batas}
            onUbah={(v) => setLayer((s) => ({ ...s, batas: v }))}
          />
          <Cek
            label="Gradasi cadangan karbon"
            aktif={layer.karbon}
            onUbah={(v) => setLayer((s) => ({ ...s, karbon: v }))}
          />
          <Cek
            label="Klaster provinsi (RF)"
            aktif={layer.klaster}
            onUbah={(v) => setLayer((s) => ({ ...s, klaster: v }))}
          />
        </div>

        <div className="garis my-2.5" />

        <details className="grup-sumber">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 py-1 text-[10.5px] font-medium tinta-2">
            Sumber &amp; batasan data
            <span className="panah-sumber samar text-[12px] leading-none">›</span>
          </summary>
          <div className="meta mt-2 space-y-1.5">
            <p>
              {summary?.sumber.dataset ?? "Global Mangrove Watch (GMW) v4.1.12"} ·{" "}
              {rentangTahun(summary?.sumber.tahun)} · Zenodo 21346457 · CC BY 4.0
            </p>
            <p>Citra 30 m · batas GADM 4.1 level 2 · luas EPSG:6933.</p>
            <p>
              &quot;Luas mangrove&quot; = tutupan satelit GMW, bukan luas administrasi.
              Klaster = komponen poligon terhubung, minimum 0,09 ha.
            </p>
            {cakupan === "idn" && (
              <p>
                Peta menampilkan klaster ≥ 1 ha (geometri disederhanakan); statistik
                dihitung dari seluruh klaster.
              </p>
            )}
            <p>
              Karbon = luas × {fmt(faktorKarbon, 2)} tCO₂e/ha; serapan = luas ×{" "}
              {fmt(faktorSerapan, 1)} tCO₂e/ha/tahun (faktor default). Biomassa atas
              permukaan saja; akar dan SOC tidak termasuk.
            </p>
            <p className="amber">Seluruh angka indikatif, belum divalidasi lapangan.</p>
            <p>
              Layer preview klaster provinsi (Random Forest): 34 provinsi, belum
              mencakup 4 DOB Papua. Warna = kelompok cluster (0/1), siluet k ≈ 0,435.
            </p>
          </div>
        </details>
      </aside>

      {/* Sheet kanan: ledger karbon per kabupaten. */}
      <aside className="sheet absolute right-5 top-[22px] z-20 hidden w-[300px] px-5 py-[18px] xl:block">
        <div className="flex items-baseline justify-between gap-2">
          <h2 className="tinta text-[11.5px] font-semibold">
            Cadangan karbon per kabupaten
          </h2>
          <span className="meta">MtCO₂e</span>
        </div>
        <p className="label mt-1">
          8 kabupaten teratas, {tahun}
          {provinsi ? ` · ${provinsi}` : ""}
        </p>

        <div className="garis my-2.5" />

        <div className="flex items-baseline justify-between">
          <span className="meta">Kabupaten</span>
          <span className="meta">{tahun}</span>
        </div>

        <div className="mt-1">
          {top8.map((k, i) => (
            <div key={k.nama} className="pt-2">
              <div className="flex items-baseline justify-between gap-2">
                <span className="truncate text-[10.5px] tinta" title={k.nama}>
                  {k.nama}
                </span>
                <span className="shrink-0 font-mono text-[10px] tinta-2 tabular-nums">
                  {fmt2(k.karbon / 1e6)}
                </span>
              </div>
              <div
                className="mt-1.5 h-[3px] w-full"
                style={{ background: "var(--trek)", borderRadius: 2 }}
              >
                <div
                  className="h-full"
                  style={{
                    width: `${Math.max(2, (k.karbon / maksTop) * 100)}%`,
                    background: i === 0 ? "var(--mangrove)" : "var(--mangrove-2)",
                    borderRadius: 2,
                  }}
                />
              </div>
            </div>
          ))}
          {!top8.length && (
            <p className="meta mt-2">
              {memuat ? "Memuat data…" : "Belum ada data untuk tahun ini"}
            </p>
          )}
        </div>

        <div className="garis my-2.5" />
        <p className="meta">
          8 kabupaten ini {fmt(bagianTop8, 0)} % dari total{" "}
          {provinsi ? provinsi : "nasional"}
        </p>
        <p className="meta mt-1">
          Faktor {fmt(faktorKarbon, 2)} tCO₂e per ha, biomassa saja
        </p>

        <div className="garis my-2.5" />
        <div className="flex items-baseline justify-between gap-3">
          <span className="label">Perubahan 2020 → 2024</span>
          {delta ? (
            <span
              className="text-[13px] font-semibold tabular-nums"
              style={{ color: delta.luas < 0 ? "var(--merah)" : "var(--mangrove)" }}
            >
              {tanda(delta.luas, 0)} <span className="text-[9px] redup">ha</span>
            </span>
          ) : (
            <span className="meta">Memuat…</span>
          )}
        </div>
        {delta && (
          <p className="meta mt-1 text-right">
            {tanda(delta.persen, 2)} % · {tanda(delta.karbon / 1e6, 3)} MtCO₂e
          </p>
        )}
      </aside>

      {/* Legenda + peringatan validasi. */}
      <div className="pointer-events-none absolute bottom-5 left-[380px] z-20 flex flex-wrap items-end gap-3">
        <div className="kartu pointer-events-auto flex flex-wrap items-center gap-x-5 gap-y-1.5 px-3.5 py-2.5">
          <span className="legenda-item">
            <span
              className="h-3 w-3"
              style={{ background: "var(--mangrove)", borderRadius: 2 }}
            />
            Tutupan mangrove, GMW {tahun}
          </span>
          {layer.karbon && layer.mangrove && (
            <span className="legenda-item">
              <span
                className="h-3 w-3"
                style={{
                  background:
                    "linear-gradient(90deg, var(--mangrove-2), var(--mangrove))",
                  borderRadius: 2,
                }}
              />
              Makin tua, makin besar cadangannya
            </span>
          )}
          {layer.batas && (
            <span className="legenda-item">
              <span
                className="w-4"
                style={{ borderTop: "1px solid var(--samar)" }}
              />
              Batas provinsi
            </span>
          )}
          {layer.klaster && (
            <span className="legenda-item">
              <span className="flex gap-1">
                <span
                  className="h-3 w-3"
                  style={{ background: CLUSTER_PETA[tema][0], borderRadius: 2 }}
                />
                <span
                  className="h-3 w-3"
                  style={{ background: CLUSTER_PETA[tema][1], borderRadius: 2 }}
                />
              </span>
              Klaster provinsi (RF)
            </span>
          )}
        </div>
        <div className="kartu pointer-events-auto flex items-center gap-2.5 px-3.5 py-2">
          <svg width="12" height="11" viewBox="0 0 12 11" aria-hidden="true">
            <path
              d="M6 0.6 L11.2 10.2 L0.8 10.2 Z"
              fill="none"
              stroke="var(--merah)"
              strokeWidth="1.1"
              strokeLinejoin="round"
            />
          </svg>
          <span className="text-[9px] leading-[1.35] amber">
            Angka indikatif,
            <br />
            belum divalidasi lapangan
          </span>
        </div>
      </div>

      {/* Skala + zoom. */}
      <div className="absolute bottom-[56px] right-5 z-20">
        <div className="skala-bar" style={{ width: skala.lebar }}>
          <div style={{ width: "50%", background: "var(--tinta-2)" }} />
          <div
            style={{ width: "50%", background: "var(--tinta-2)", opacity: 0.35 }}
          />
        </div>
        <div
          className="mt-1 flex items-baseline justify-between"
          style={{ width: skala.lebar, color: "var(--redup)", fontSize: 8 }}
        >
          <span>0</span>
          <span>{skala.label}</span>
        </div>
      </div>

      <p className="pointer-events-none absolute bottom-[28px] right-5 z-20 text-right font-mono text-[8.5px] samar">
        GMW v4.1.12 · batas GADM 4.1 · luas EPSG:6933
      </p>

      <div className="kartu absolute bottom-[104px] right-5 z-20 overflow-hidden">
        <button
          type="button"
          className="zoom-tombol"
          onClick={() => peta.current?.zoomIn()}
          aria-label="Perbesar peta"
        >
          +
        </button>
        <div className="garis mx-2" />
        <button
          type="button"
          className="zoom-tombol"
          onClick={() => peta.current?.zoomOut()}
          aria-label="Perkecil peta"
        >
          −
        </button>
      </div>

      {memuat && (
        <div className="kartu absolute bottom-[120px] left-1/2 z-30 -translate-x-1/2 px-4 py-2 text-[11px] tinta-2">
          {cakupan === "idn"
            ? "Memuat data inventori nasional (±48 MB)…"
            : "Memuat data inventori…"}
        </div>
      )}
      {!memuat && !adaData && (
        <div
          className="kartu absolute bottom-[120px] left-1/2 z-30 -translate-x-1/2 px-4 py-2 text-[11px] amber"
          style={{ borderColor: "var(--amber)" }}
        >
          Data GMW tahun {tahun} belum tersedia — pilih tahun lain.
        </div>
      )}
      {!memuat && adaData && provinsi && !fitur.length && (
        <div className="kartu absolute bottom-[120px] left-1/2 z-30 -translate-x-1/2 px-4 py-2 text-[11px] tinta-2">
          Tidak ada klaster mangrove GMW di {provinsi} pada {tahun}.
        </div>
      )}
      {error && (
        <div
          className="kartu absolute bottom-[120px] left-1/2 z-30 flex max-w-lg -translate-x-1/2 items-start gap-3 px-4 py-2 text-[11px] leading-relaxed"
          style={{ borderColor: "var(--amber)", color: "var(--amber)" }}
        >
          <span>{error}</span>
          <button
            onClick={() => setError(null)}
            aria-label="Tutup peringatan"
            className="shrink-0 text-[14px] leading-none"
          >
            ×
          </button>
        </div>
      )}

      {popupEl.current && klik && (
        <DetailCard
          klik={klik}
          tahun={tahun}
          onTutup={tutupDetail}
          onFokus={() =>
            peta.current?.flyTo({
              center: klik.lngLat,
              zoom: Math.max(peta.current.getZoom(), 11),
              duration: 700,
            })
          }
          target={popupEl.current}
        />
      )}
    </div>
  );
}

function Mark() {
  return (
    <span
      className="relative flex h-[22px] w-[22px] flex-none items-center justify-center"
      style={{ background: "var(--mangrove)", borderRadius: 6 }}
      aria-hidden="true"
    >
      <span
        className="absolute"
        style={{ left: 5, top: 10, width: 2, height: 8, background: "var(--aktif-teks)" }}
      />
      <span
        className="absolute"
        style={{ left: 10, top: 5, width: 2, height: 13, background: "var(--aktif-teks)" }}
      />
      <span
        className="absolute"
        style={{ left: 15, top: 8, width: 2, height: 10, background: "var(--aktif-teks)" }}
      />
    </span>
  );
}

function TemaToggle({ tema, onUbah }: { tema: Tema; onUbah: (t: Tema) => void }) {
  return (
    <div className="medan flex flex-none p-[2px]" role="group" aria-label="Tema tampilan">
      {(["terang", "gelap"] as Tema[]).map((t) => (
        <button
          key={t}
          type="button"
          onClick={() => onUbah(t)}
          aria-pressed={tema === t}
          className="rounded-[6px] px-1.5 py-[3px] text-[9px] leading-none transition-colors"
          style={
            tema === t
              ? { background: "var(--mangrove)", color: "var(--aktif-teks)" }
              : { color: "var(--redup)" }
          }
        >
          {t === "terang" ? "Terang" : "Gelap"}
        </button>
      ))}
    </div>
  );
}

function Sparkline({
  seri,
  aktif,
  tersedia,
  onPilih,
}: {
  seri: { tahun: Tahun; luas: number }[];
  aktif: Tahun;
  tersedia: Set<Tahun> | null;
  onPilih: (t: Tahun) => void;
}) {
  const W = 296;
  const H = 56;
  const ada = seri.filter((s) => s.luas > 0);
  const min = ada.length ? Math.min(...ada.map((s) => s.luas)) : 0;
  const max = ada.length ? Math.max(...ada.map((s) => s.luas)) : 1;
  const span = max - min || 1;
  const px = (i: number) => 6 + (i * (W - 12)) / Math.max(1, seri.length - 1);
  const py = (v: number) => H - 6 - ((v - min) / span) * (H - 16);
  const d = seri
    .map((s, i) => `${i === 0 ? "M" : "L"}${px(i).toFixed(1)} ${py(s.luas || min).toFixed(1)}`)
    .join(" ");

  return (
    <div className="mt-2">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        width="100%"
        height={H}
        role="img"
        aria-label={`Luas mangrove ${fmt(min / 1e6, 2)} sampai ${fmt(max / 1e6, 2)} juta hektare`}
      >
        <line x1="0" y1={H - 1} x2={W} y2={H - 1} stroke="var(--garis)" />
        {ada.length >= 2 && (
          <path
            d={d}
            fill="none"
            stroke="var(--mangrove)"
            strokeWidth="1.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}
        {seri.map((s, i) =>
          s.tahun === aktif ? (
            <circle
              key={s.tahun}
              cx={px(i)}
              cy={py(s.luas || min)}
              r="5.5"
              fill="var(--kertas)"
              stroke="var(--mangrove)"
              strokeWidth="2"
            />
          ) : (
            <circle
              key={s.tahun}
              cx={px(i)}
              cy={py(s.luas || min)}
              r="2"
              fill="var(--mangrove)"
              opacity={s.luas ? 0.55 : 0.25}
            />
          ),
        )}
      </svg>
      <div className="mt-1 flex items-baseline justify-between">
        {seri.map((s) => {
          const bisa = tersedia ? tersedia.has(s.tahun) : true;
          return (
            <button
              key={s.tahun}
              type="button"
              onClick={() => bisa && onPilih(s.tahun)}
              disabled={!bisa}
              aria-pressed={s.tahun === aktif}
              className={`text-[9px] tabular-nums transition-colors ${
                s.tahun === aktif ? "tinta font-semibold" : "redup"
              }`}
              style={!bisa ? { opacity: 0.4 } : undefined}
              title={bisa ? `Tampilkan data ${s.tahun}` : `Data ${s.tahun} belum ada`}
            >
              {s.tahun}
            </button>
          );
        })}
      </div>
      <p className="meta mt-1.5">
        Rentang {fmt(min / 1e6, 2)}–{fmt(max / 1e6, 2)} juta ha. Klik tahun untuk
        mengganti.
      </p>
    </div>
  );
}

function Readout({
  label,
  sub,
  nilai,
}: {
  label: string;
  sub: string;
  nilai: string;
}) {
  return (
    <div className="flex items-start justify-between gap-3 py-2">
      <div className="min-w-0">
        <p className="text-[10.5px] tinta-2">{label}</p>
        <p className="meta mt-0.5">{sub}</p>
      </div>
      <p className="shrink-0 whitespace-nowrap text-[13px] font-semibold tinta tabular-nums">
        {nilai}
      </p>
    </div>
  );
}

function Cek({
  label,
  aktif,
  onUbah,
}: {
  label: string;
  aktif: boolean;
  onUbah: (nilai: boolean) => void;
}) {
  return (
    <label className={`cek ${aktif ? "cek-aktif" : ""}`}>
      <input
        type="checkbox"
        checked={aktif}
        onChange={(e) => onUbah(e.target.checked)}
        className="sr-only"
      />
      <span className="cek-kotak" aria-hidden="true">
        {aktif && (
          <svg width="7" height="5" viewBox="0 0 7 5">
            <path
              d="M0 2.6 L2.6 5 L7 0.4"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        )}
      </span>
      {label}
    </label>
  );
}

function SwatchPeta({ jenis }: { jenis: Basemap }) {
  if (jenis === "satelit") {
    return (
      <svg width="88" height="40" viewBox="0 0 88 40" aria-hidden="true">
        <rect width="88" height="40" fill="#2c4550" />
        <ellipse cx="30" cy="22" rx="26" ry="11" fill="#5a7040" opacity="0.9" />
        <ellipse cx="56" cy="26" rx="24" ry="10" fill="#43583a" opacity="0.85" />
        <ellipse cx="22" cy="34" rx="34" ry="8" fill="#22383f" opacity="0.8" />
      </svg>
    );
  }
  if (jenis === "topografi") {
    return (
      <svg width="88" height="40" viewBox="0 0 88 40" aria-hidden="true">
        <rect width="88" height="40" fill="var(--kertas-2)" />
        {[8, 15, 22, 29].map((t, i) => (
          <path
            key={t}
            d={`M2 ${32 - i} C18 ${24 + i} 40 ${34 - i} 86 ${26 - i}`}
            fill="none"
            stroke="var(--garis-kuat)"
            strokeWidth="0.9"
          />
        ))}
        <path d="M52 30 C60 24 72 34 86 26 L86 40 L52 40 Z" fill="var(--mangrove)" opacity="0.55" />
      </svg>
    );
  }
  return (
    <svg width="88" height="40" viewBox="0 0 88 40" aria-hidden="true">
      <rect width="88" height="40" fill="var(--laut)" />
      <path
        d="M0 26 C12 18 26 30 40 22 C54 14 68 24 88 16 L88 40 L0 40 Z"
        fill="var(--daratan)"
        stroke="var(--garis-kuat)"
        strokeWidth="1"
      />
      <path
        d="M8 24 C16 20 24 26 32 22"
        fill="none"
        stroke="var(--mangrove)"
        strokeWidth="1.4"
        opacity="0.75"
      />
      <path
        d="M54 19 C62 16 70 21 78 17"
        fill="none"
        stroke="var(--mangrove)"
        strokeWidth="1.4"
        opacity="0.75"
      />
    </svg>
  );
}

function DetailCard({
  klik,
  tahun,
  onTutup,
  onFokus,
  target,
}: {
  klik: Klik;
  tahun: Tahun;
  onTutup: () => void;
  onFokus: () => void;
  target: HTMLDivElement;
}) {
  return createPortal(
    <div className="kartu w-[270px] p-3.5">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="tinta text-[11.5px] font-semibold">Detail klaster</p>
          <p className="mt-0.5 font-mono text-[9px] samar">{klik.id}</p>
        </div>
        <button
          onClick={onTutup}
          aria-label="Tutup detail klaster"
          className="redup text-[15px] leading-none hover:opacity-70"
        >
          ×
        </button>
      </div>

      <p className="mt-2.5 text-[26px] font-medium leading-none tinta tabular-nums">
        {fmt(klik.luas, 3)}{" "}
        <span className="text-[11px] font-normal redup">ha</span>
      </p>
      <p className="meta mt-1.5">luas klaster, GMW {tahun}</p>

      <div className="garis my-2.5" />

      <div className="grid grid-cols-2 gap-x-3 gap-y-2.5">
        <FieldDetail label="Kabupaten" nilai={klik.kabupaten} />
        <FieldDetail label="Provinsi" nilai={klik.provinsi} />
        <FieldDetail label="Status" nilai={klik.status} />
        <FieldDetail label="Tahun" nilai={String(tahun)} />
      </div>

      <div className="garis my-2.5" />

      <p className="label">Cadangan karbon</p>
      <p className="mt-0.5 text-[16px] font-semibold tinta tabular-nums">
        {fmt(klik.karbon, 0)} tCO₂e
      </p>
      <p className="label mt-2">Serapan tahunan</p>
      <p className="mt-0.5 text-[11px] tinta-2 tabular-nums">
        {fmt(klik.serapan, 2)} tCO₂e per tahun
      </p>

      <div className="garis my-2.5" />
      <p className="font-mono text-[8.5px] samar">{koordinatTeks(klik.lngLat)}</p>

      <button
        type="button"
        onClick={onFokus}
        className="mt-2.5 w-full rounded-[8px] px-3 py-2 text-[10.5px] font-medium transition-colors"
        style={{ border: "1px solid var(--mangrove)", color: "var(--mangrove)" }}
      >
        Fokuskan peta ke klaster
      </button>

      <p className="meta mt-2.5">
        Karbon = estimasi faktor default, bukan pengukuran per klaster. Status mengikuti
        perubahan luas kabupaten, bukan kondisi lapangan.
      </p>
    </div>,
    target,
  );
}

function FieldDetail({ label, nilai }: { label: string; nilai: string }) {
  return (
    <div className="min-w-0">
      <p className="meta">{label}</p>
      <p className="mt-0.5 truncate text-[10px] tinta" title={nilai}>
        {nilai}
      </p>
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

  // Panel dirender lewat portal agar tidak terpotong oleh sheet yang bisa di-scroll.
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
        o.nama.toLowerCase().includes(q) || o.ibu_kota.toLowerCase().includes(q),
    );
  }, [opsi, cari]);

  const pilih = (nama: string) => {
    onPilih(nama);
    setBuka(false);
    setCari("");
  };

  const kelasOpsi = (aktif: boolean) =>
    `flex w-full items-baseline justify-between gap-2 px-2.5 py-1.5 text-left text-[11.5px] transition-colors ${
      aktif ? "tinta font-medium" : "tinta-2"
    }`;

  return (
    <div className="relative" ref={wadah}>
      <button
        ref={tombol}
        type="button"
        onClick={() => setBuka((b) => !b)}
        aria-expanded={buka}
        aria-haspopup="listbox"
        className="medan flex w-full items-center gap-2 px-2.5 py-2 text-left"
      >
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <circle cx="4" cy="4" r="3.2" fill="none" stroke="var(--redup)" strokeWidth="1.2" />
          <path d="M6.4 6.4 L9 9" stroke="var(--redup)" strokeWidth="1.2" strokeLinecap="round" />
        </svg>
        <span className="min-w-0 flex-1 truncate text-[11px] tinta-2">
          {nilai || semua}
        </span>
        <svg width="8" height="5" viewBox="0 0 8 5" aria-hidden="true">
          <path
            d="M0.6 0.6 L4 4 L7.4 0.6"
            fill="none"
            stroke="var(--redup)"
            strokeWidth="1.3"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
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
            className="kartu z-50 overflow-hidden"
          >
            <div className="p-1.5" style={{ borderBottom: "1px solid var(--garis)" }}>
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
                className="medan w-full px-2 py-1 text-[11.5px] tinta outline-none placeholder:opacity-60"
              />
            </div>
            <ul className="py-1" role="listbox">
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
                    style={
                      nilai === o.nama ? { background: "var(--trek)" } : undefined
                    }
                  >
                    <span className="truncate">{o.nama}</span>
                    {o.ibu_kota && (
                      <span className="shrink-0 text-[9.5px] samar">{o.ibu_kota}</span>
                    )}
                  </button>
                </li>
              ))}
              {!hasil.length && (
                <li className="px-2.5 py-1.5 text-[11px] redup">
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
