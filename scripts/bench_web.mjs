/**
 * Benchmark performa dashboard mangrove (Benchmark A).
 *
 * Mengukur, untuk tiap skenario:
 *  - muat  : waktu dari aksi (ganti tahun/cakupan/provinsi) sampai data peta
 *            selesai di-parse & dimuat ke source MapLibre (termasuk unduh)
 *  - render: waktu dari data siap sampai beberapa frame pertama tergambar
 *  - FPS   : jumlah frame selama animasi geser peta 3 detik
 *  - memori: usedJSHeapSize setelah data dimuat
 *  - jaringan: ukuran transfer & ukuran terurai berkas GeoJSON
 *
 * Pemakaian (dari root proyek):
 *   npm --prefix web run build
 *   npm --prefix web run preview -- --port 4173   (terminal lain)
 *   node scripts/bench_web.mjs --url http://localhost:4173 --runs 3
 *   node scripts/bench_web.mjs --url http://localhost:4173 --runs 1 --headed
 *
 * Opsi: --runs <n> (default 3), --out <berkas.md> (default docs/benchmark-web.md),
 *       --headed (jalankan dengan jendela + GPU; angka FPS lebih representatif)
 *
 * Catatan: Chromium headless memakai SwiftShader (render perangkat lunak), jadi
 * angka FPS di sini lebih rendah dari browser biasa. Yang dibandingkan adalah
 * selisih antar skenario pada mesin & konfigurasi yang sama.
 */
import { execSync } from "node:child_process";
import { createRequire } from "node:module";
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

const require = createRequire(import.meta.url);

function muatPlaywright() {
  try {
    return require("playwright");
  } catch {
    const root = execSync("npm root -g", { encoding: "utf8" }).trim();
    return require(`${root}/@playwright/cli/node_modules/playwright`);
  }
}

function argumen() {
  const a = process.argv.slice(2);
  const ambil = (nama, bawaan) => {
    const i = a.indexOf(nama);
    return i >= 0 && a[i + 1] ? a[i + 1] : bawaan;
  };
  return {
    url: ambil("--url", "http://localhost:4173"),
    runs: Number(ambil("--runs", "3")),
    out: ambil("--out", "docs/benchmark-web.md"),
    headed: a.includes("--headed"),
  };
}

const SKENARIO = [
  { id: "awal-idn-2024", label: "Muat awal halaman (Indonesia 2024)", tipe: "awal" },
  { id: "idn-2020", label: "Ganti tahun → Indonesia 2020", tipe: "tahun", tahun: 2020 },
  { id: "idn-2025", label: "Ganti tahun → Indonesia 2025", tipe: "tahun", tahun: 2025 },
  { id: "java-2024", label: "Ganti cakupan → Pulau Jawa 2024", tipe: "cakupan", tahun: 2024 },
  { id: "java-2020", label: "Ganti tahun di Jawa → 2020", tipe: "tahun-jawa", tahun: 2020 },
  { id: "cari-provinsi", label: "Cari provinsi (ketik \"sula\")", tipe: "cari" },
  { id: "filter-provinsi", label: "Filter provinsi (Sulawesi Selatan)", tipe: "filter" },
];

const median = (xs) => {
  const a = [...xs].sort((x, y) => x - y);
  const t = Math.floor(a.length / 2);
  return a.length % 2 ? a[t] : (a[t - 1] + a[t]) / 2;
};

/** Pasang pengukur di halaman, mulai menghitung dari sekarang. */
async function pasangUkur(page) {
  await page.evaluate(() => {
    const src = window.__map.getSource("mangrove");
    window.__benchData = {
      t0: performance.now(),
      awal: src?._data?.geojson?.features?.length ?? 0,
      muat: null,
      render: null,
    };
  });
}

async function tungguData(page) {
  await page.waitForFunction(
    () => {
      const s = window.__map?.getSource("mangrove");
      return (s?._data?.geojson?.features?.length ?? 0) > 0;
    },
    null,
    { timeout: 300000 },
  );
}

async function tungguUkur(page) {
  // Jumlah fitur berubah = data tahun/cakupan/provinsi baru sudah di-parse
  // dan masuk ke source (ini yang menentukan waktu "muat" sebenarnya).
  await page.waitForFunction(
    () => {
      const b = window.__benchData;
      if (!b || b.muat !== null) return true;
      const s = window.__map?.getSource("mangrove");
      const n = s?._data?.geojson?.features?.length ?? 0;
      if (n > 0 && n !== b.awal) {
        b.muat = performance.now();
        let k = 0;
        const tick = () => {
          k += 1;
          if (k < 4) requestAnimationFrame(tick);
          else b.render = performance.now();
        };
        requestAnimationFrame(tick);
      }
      return false;
    },
    null,
    { timeout: 300000 },
  );
  await page.waitForFunction(() => window.__benchData?.render !== null, null, {
    timeout: 60000,
  });
  return page.evaluate(() => {
    const b = window.__benchData;
    return {
      muat_ms: b.muat - b.t0,
      render_ms: b.render - b.muat,
      total_ms: b.render - b.t0,
    };
  });
}

async function tungguSumber(page) {
  await tungguData(page);
  await page.waitForFunction(() => window.__map?.loaded?.() === true, null, {
    timeout: 300000,
  });
}

async function ukurFps(page) {
  return page.evaluate(async () => {
    const map = window.__map;
    const t0 = performance.now();
    let frame = 0;
    map.easeTo({ center: [120.5, -4.5], zoom: 5.2, duration: 3000 });
    await new Promise((selesai) => {
      const tick = () => {
        frame += 1;
        if (performance.now() - t0 < 3000) requestAnimationFrame(tick);
        else selesai();
      };
      requestAnimationFrame(tick);
    });
    return frame / ((performance.now() - t0) / 1000);
  });
}

async function ukurMemori(page) {
  return page.evaluate(() => {
    const m = performance.memory;
    return m ? m.usedJSHeapSize / 1048576 : null;
  });
}

async function ukurJaringan(page, pola) {
  return page.evaluate((cari) => {
    const e = performance
      .getEntriesByType("resource")
      .filter((r) => r.name.includes(cari))
      .pop();
    if (!e) return null;
    return {
      durasi_ms: e.duration,
      transfer_mb: e.transferSize / 1e6,
      terurai_mb: e.decodedBodySize / 1e6,
    };
  }, pola);
}

async function ukurAwal(page, url) {
  const t = Date.now();
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 120000 });
  await page.waitForFunction(() => window.__map != null, null, { timeout: 120000 });
  await tungguSumber(page);
  const hasil = await page.evaluate(() => {
    const nav = performance.getEntriesByType("navigation")[0];
    const cat = performance.getEntriesByType("paint").find((p) => p.name === "first-contentful-paint");
    return {
      siap_peta_ms: performance.now(),
      fcp_ms: cat ? cat.startTime : null,
      dcl_ms: nav ? nav.domContentLoadedEventEnd : null,
      load_ms: nav ? nav.loadEventEnd : null,
    };
  });
  return { ...hasil, muat_ms: hasil.siap_peta_ms, render_ms: 0, total_ms: Date.now() - t };
}

async function ukurCari(page) {
  const t0 = await page.evaluate(() => performance.now());
  // Tombol pemilih provinsi (satu-satunya dengan aria-haspopup listbox).
  await page.locator('button[aria-haspopup="listbox"]').click();
  await page.getByRole("textbox", { name: "Cari provinsi" }).fill("sula");
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll('[role="option"]')].some((el) =>
        el.textContent?.includes("Sulawesi Selatan"),
      ),
    null,
    { timeout: 20000 },
  );
  const selesai = await page.evaluate(() => performance.now());
  return selesai - t0;
}

async function ukurFilter(page) {
  await pasangUkur(page);
  await page.getByRole("option", { name: /Sulawesi Selatan/ }).click();
  return tungguUkur(page);
}

async function jalankanSkenario(browser, url, skenario) {
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const page = await ctx.newPage();
  try {
    let hasil = {};
    if (skenario.tipe === "awal") {
      hasil = await ukurAwal(page, url);
    } else {
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 120000 });
      await page.waitForFunction(() => window.__map != null, null, { timeout: 120000 });
      await tungguSumber(page);
      await page.waitForTimeout(1500);

      if (skenario.tipe === "tahun") {
        await pasangUkur(page);
        await page.getByLabel("Tahun").selectOption(String(skenario.tahun));
        hasil = await tungguUkur(page);
      } else if (skenario.tipe === "cakupan") {
        // Ukur aksi ganti cakupan itu sendiri (data Jawa langsung dimuat).
        await pasangUkur(page);
        await page.getByRole("button", { name: "Pulau Jawa" }).click();
        hasil = await tungguUkur(page);
      } else if (skenario.tipe === "tahun-jawa") {
        await page.getByRole("button", { name: "Pulau Jawa" }).click();
        await tungguData(page);
        await page.waitForTimeout(1500);
        await pasangUkur(page);
        await page.getByLabel("Tahun").selectOption(String(skenario.tahun));
        hasil = await tungguUkur(page);
      } else if (skenario.tipe === "cari") {
        hasil = { muat_ms: await ukurCari(page), render_ms: 0, total_ms: 0 };
        hasil.total_ms = hasil.muat_ms;
      } else if (skenario.tipe === "filter") {
        await ukurCari(page);
        hasil = await ukurFilter(page);
      }
    }

    const fps = await ukurFps(page);
    const memori = await ukurMemori(page);
    const pola =
      skenario.tipe === "cakupan"
        ? `java_mangrove_${skenario.tahun}.geojson`
        : skenario.tipe === "tahun"
          ? `idn_mangrove_${skenario.tahun}.geojson`
          : skenario.tipe === "tahun-jawa"
            ? `java_mangrove_${skenario.tahun}.geojson`
            : skenario.tipe === "awal"
              ? "idn_mangrove_2024.geojson"
              : null;
    const jaringan = pola ? await ukurJaringan(page, pola) : null;
    return { ...hasil, fps, memori_mb: memori, jaringan };
  } finally {
    await ctx.close();
  }
}

function tabel(hasilPerSkenario, runs, mode) {
  const baris = ["| Skenario | Muat (ms) | Render (ms) | Total (ms) | FPS | Memori (MB) | Transfer (MB) | Terurai (MB) |", "|---|---:|---:|---:|---:|---:|---:|---:|"];
  for (const s of SKENARIO) {
    const r = hasilPerSkenario[s.id] ?? [];
    if (!r.length) continue;
    const m = (k) => median(r.map((x) => x[k]).filter((v) => typeof v === "number"));
    const j = r.map((x) => x.jaringan).filter(Boolean);
    const jm = (k) => (j.length ? median(j.map((x) => x[k])) : null);
    const f = (v, d = 0) => (v == null ? "—" : v.toFixed(d));
    baris.push(
      `| ${s.label} | ${f(m("muat_ms"))} | ${f(m("render_ms"))} | ${f(m("total_ms"))} | ${f(m("fps"), 1)} | ${f(m("memori_mb"), 0)} | ${f(jm("transfer_mb"), 1)} | ${f(jm("terurai_mb"), 1)} |`,
    );
  }
  baris.push(
    "",
    `Median dari ${runs} run. FPS diukur saat animasi geser peta 3 detik (${
      mode === "headed" ? "Chromium headed, GPU nyata" : "Chromium headless, SwiftShader"
    }).`,
  );
  return baris.join("\n");
}

async function main() {
  const { url, runs, out, headed } = argumen();
  const { chromium } = muatPlaywright();
  const semua = {};
  const gagal = [];
  for (let i = 0; i < runs; i += 1) {
    // Browser baru per run: menghindari penumpukan memori yang membuat run
    // berikutnya kehabisan heap / lambat (pernah terjadi pada run ke-3).
    const browser = await chromium.launch({ headless: !headed });
    console.log(`\n=== Run ${i + 1}/${runs} ===`);
    try {
      for (const s of SKENARIO) {
        const t = Date.now();
        try {
          const hasil = await jalankanSkenario(browser, url, s);
          semua[s.id] = [...(semua[s.id] ?? []), hasil];
          const detik = ((Date.now() - t) / 1000).toFixed(1);
          console.log(
            `  ${s.label.padEnd(48)} muat ${hasil.muat_ms.toFixed(0).padStart(6)} ms | render ${hasil.render_ms.toFixed(0).padStart(4)} ms | fps ${hasil.fps.toFixed(1)} | ${detik}s`,
          );
        } catch (e) {
          // Satu skenario gagal tidak membatalkan seluruh run.
          gagal.push(`${s.id} (run ${i + 1}): ${e.message.split("\n")[0]}`);
          console.log(`  ${s.label.padEnd(48)} GAGAL: ${e.message.split("\n")[0]}`);
        }
      }
    } finally {
      await browser.close();
    }
  }

  const mode = headed ? "headed" : "headless";

  const isi = [
    `# Benchmark performa dashboard mangrove`,
    "",
    `- Tanggal: ${new Date().toISOString().slice(0, 10)}`,
    `- URL: ${url}`,
    `- Run: ${runs}`,
    `- Mode: ${headed ? "headed (GPU nyata, jendela browser terbuka)" : "headless (SwiftShader, tanpa GPU)"}`,
    `- Mesin: ${process.platform} ${process.arch}, Node ${process.version}`,
    "",
    "## Hasil",
    "",
    tabel(semua, runs, mode),
    "",
    "## Catatan",
    "",
    "- *Muat* = aksi → data GeoJSON selesai diunduh, di-parse, dan masuk source MapLibre.",
    "- *Render* = data siap → 4 frame pertama tergambar.",
    "- FCP/DCL/Load hanya diukur pada skenario muat awal.",
    "- Angka FPS headless memakai SwiftShader; gunakan untuk perbandingan relatif, bukan angka absolut.",
    "- Untuk angka FPS yang bisa dipakai presentasi, jalankan dengan `--headed` (memakai GPU).",
    "",
    ...(gagal.length ? ["## Skenario gagal", "", ...gagal.map((g) => `- ${g}`), ""] : []),
    "## Data mentah",
    "",
    "```json",
    JSON.stringify(semua, null, 2),
    "```",
  ].join("\n");

  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, isi, "utf8");
  console.log(`\n${tabel(semua, runs, mode)}\n`);
  console.log(`Laporan disimpan: ${out}`);
}

await main();
