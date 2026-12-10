// Validasi performa: pakai MCP (tmux_run) vs TANPA MCP (execFile powershell langsung).
// Mengukur 4 hal pada mesin yang menjalankannya: latensi per panggilan, ukuran output (token),
// biaya setup berulang vs sesi persisten, dan ketahanan state. Hasil dicetak sebagai tabel markdown.
// Jalankan: npm run perf   (Windows + psmux/tmux, shell PowerShell)
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { performance } from "node:perf_hooks";

const SERVER = fileURLToPath(new URL("../server.mjs", import.meta.url));
const S = "perf-" + randomBytes(3).toString("hex");
const N = Number(process.env.PERF_N || 10);
const SETUP_SEC = 1; // simulasi setup mahal (modul, login, koneksi) yang diulang tiap panggilan tanpa sesi persisten
const tok = (s) => Math.ceil(s.length / 4);
const ms = (x) => Math.round(x);
const pct = (a, p) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor((p / 100) * a.length))];
const med = (a) => pct(a, 50);

const direct = (cmd) =>
  new Promise((res) => {
    const t = performance.now();
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", cmd], { maxBuffer: 1 << 26, windowsHide: true },
      (err, stdout, stderr) => res({ text: String(stdout) + String(stderr), ms: performance.now() - t, code: err?.code ?? 0 }));
  });

const c = new Client({ name: "perf", version: "1" });
await c.connect(new StdioClientTransport({ command: process.execPath, args: [SERVER] }));
const mcp = async (command, extra = {}) => {
  const t = performance.now();
  const r = await c.callTool({ name: "tmux_run", arguments: { session: S, command, ...extra } }, undefined, { timeout: 120000 });
  return { text: r.content[0].text, ms: performance.now() - t };
};

const rows = {};
try {
  await mcp("'warmup'"); // buat sesi + pemanasan; tidak dihitung

  // 1. Latensi perintah pendek
  const d1 = [], m1 = [];
  for (let i = 0; i < N; i++) { d1.push((await direct("'halo'")).ms); m1.push((await mcp("'halo'")).ms); }
  rows.latency = { d: d1, m: m1 };

  // 2. Ukuran output pada keluaran berisik (yang dibaca model = biaya token)
  const noisy = "1..300 | % { 'waiting...' }; 1..80 | % { \"line $_ \" + ('x' * 30) }; \"$([char]27)[32mdone$([char]27)[0m\"";
  const d2 = await direct(noisy), m2 = await mcp(noisy);
  rows.size = { d: d2.text.length, m: m2.text.length };

  // 3. Alur kerja 5 langkah yang butuh setup mahal
  //    Tanpa MCP: tiap langkah proses baru -> setup diulang. Dengan MCP: setup sekali di sesi, langkah berikut memakai ulang.
  const setup = `Start-Sleep ${SETUP_SEC}; $global:ctx = 'siap'`;
  let t = performance.now();
  for (let i = 0; i < 5; i++) await direct(`${setup}; "langkah ${i}: $ctx"`);
  const d3 = performance.now() - t;
  t = performance.now();
  await mcp(setup);
  for (let i = 0; i < 5; i++) await mcp(`"langkah ${i}: $ctx"`);
  const m3 = performance.now() - t;
  rows.workflow = { d: d3, m: m3 };

  // 4. Ketahanan state: variabel dan cwd harus tetap ada di panggilan berikutnya
  await mcp("$env:PERF_VAR='tetap'; Set-Location $env:TEMP");
  const dv = await direct("\"$env:PERF_VAR|$((Get-Location).Path)\"");
  const mv = await mcp("\"$env:PERF_VAR|$((Get-Location).Path)\"");
  rows.state = { d: dv.text.trim(), m: mv.text.trim() };
} finally {
  try { await c.callTool({ name: "tmux_kill_session", arguments: { session: S } }); } catch {}
  try { await c.close(); } catch {}
}

const L = rows.latency, W = rows.workflow, Z = rows.size;
const stateOk = (s) => s.startsWith("tetap|");
console.log(`Hasil (N=${N}, setup simulasi=${SETUP_SEC}s, node ${process.version}, ${process.platform})\n`);
console.log("| Pengujian | Tanpa MCP (shell langsung) | Dengan MCP (tmux_run) | Selisih |");
console.log("|---|---:|---:|---:|");
console.log(`| Latensi perintah pendek, median | ${ms(med(L.d))} ms | ${ms(med(L.m))} ms | ${(med(L.m) / med(L.d)).toFixed(2)}x |`);
console.log(`| Latensi perintah pendek, p95 | ${ms(pct(L.d, 95))} ms | ${ms(pct(L.m, 95))} ms | ${(pct(L.m, 95) / pct(L.d, 95)).toFixed(2)}x |`);
console.log(`| Output berisik (char / ~token) | ${Z.d} / ${tok("x".repeat(Z.d))} | ${Z.m} / ${tok("x".repeat(Z.m))} | -${Math.round((1 - Z.m / Z.d) * 100)}% |`);
console.log(`| Alur 5 langkah dengan setup ${SETUP_SEC}s | ${(W.d / 1000).toFixed(1)} s | ${(W.m / 1000).toFixed(1)} s | ${(W.m / W.d).toFixed(2)}x |`);
console.log(`| State (variabel + cwd) bertahan | ${stateOk(rows.state.d) ? "ya" : "tidak"} | ${stateOk(rows.state.m) ? "ya" : "tidak"} | - |`);
process.exit(stateOk(rows.state.m) && !stateOk(rows.state.d) ? 0 : 1);
