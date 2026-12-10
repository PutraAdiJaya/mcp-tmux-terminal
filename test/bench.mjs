// Benchmark penghematan token: format respons lama (v1, JSON) vs format baru (v2, teks polos).
// Input: fixture output mentah yang SAMA untuk keduanya. v2 memakai renderRun() yang sama persis dengan server.mjs.
// Estimasi token = ceil(char / 4) (kasar; tokenizer asli bisa berbeda, rasio penghematannya yang bermakna).
import { renderRun } from "../format.mjs";

// --- format v1 (lama): JSON berindentasi + output mentah (hanya \r dan spasi akhir dibuang), batas 20000 char ---
function v1(raw, { exitCode = 0, timedOut = false } = {}) {
  const out = raw.replace(/\r/g, "").replace(/[ \t]+$/gm, "").replace(/\n+$/, "");
  const tail = out.length > 20000 ? `[...dipotong ${out.length - 20000} karakter di awal...]\n` + out.slice(-20000) : out;
  return JSON.stringify(
    { session: "mcp-main", session_created: false, finished: !timedOut, exit_code: timedOut ? null : exitCode, timed_out: timedOut, output: tail },
    null, 2
  );
}
const v2 = (raw, o = {}) =>
  renderRun(raw, { exitCode: o.exitCode ?? 0, timedOut: !!o.timedOut, maxChars: 6000, timeoutSec: 60, session: "mcp-main" });

// --- fixture (sintetis, meniru bentuk output nyata; tidak berisi data host sungguhan) ---
const E = "\x1b";
const lines = (n, f) => Array.from({ length: n }, (_, i) => f(i + 1));
const fixtures = [
  { name: "perintah pendek (hostname)", raw: "BUILD-HOST-01\n" },
  {
    name: "tabel df/free (sudah rapat)",
    raw: [
      "Filesystem      Size  Used Avail Use% Mounted on",
      "/dev/sda1        40G   29G  9.3G  76% /",
      "/dev/sda15      124M  8.9M  115M   8% /boot/efi",
      "               total        used        free      shared  buff/cache   available",
      "Mem:           7.8Gi       1.0Gi       3.6Gi        31Mi       3.5Gi       6.7Gi",
    ].join("\n"),
  },
  {
    name: "ssh -v (path Windows, ~60 baris)",
    raw: lines(60, (i) => `debug1: C:\\Users\\someone\\.ssh\\config line ${i}: Applying options for host-${i % 5}   `).join("\n"),
  },
  {
    name: "npm install (ANSI + spinner berulang)",
    raw: [
      ...lines(40, () => `${E}[2K${E}[1G${E}[36m⠋${E}[0m reify:lodash: timing reifyNode:node_modules/lodash Completed in 12ms`),
      `${E}[32madded 214 packages${E}[0m in 9s`,
      "", "", "", "", "42 packages are looking for funding", "  run `npm fund` for details", "",
    ].join("\n"),
  },
  {
    name: "log build panjang (400 baris, banyak kosong)",
    raw: lines(400, (i) => `[${String(i).padStart(3, "0")}] compiling module-${i % 7}.c ... ok     ${i % 4 === 0 ? "\n\n" : ""}`).join("\n"),
  },
  {
    name: "polling berulang (waiting..., 120x)",
    raw: [...lines(120, () => "waiting for service to become ready..."), "service ready"].join("\n"),
  },
  {
    name: "gagal (exit 1) + stack trace",
    raw: ["Error: connect ECONNREFUSED 10.0.0.5:5432", ...lines(25, (i) => `    at Module.fn${i} (C:\\app\\node_modules\\pkg\\lib\\x.js:${i}:13)`)].join("\n"),
    opt: { exitCode: 1 },
  },
];

const tok = (s) => Math.ceil(s.length / 4);
const pct = (a, b) => (a === 0 ? 0 : ((a - b) / a) * 100);
let t1 = 0, t2 = 0, c1 = 0, c2 = 0;
const rows = [];
for (const f of fixtures) {
  const a = v1(f.raw, f.opt), b = v2(f.raw, f.opt);
  c1 += a.length; c2 += b.length; t1 += tok(a); t2 += tok(b);
  rows.push(`| ${f.name} | ${a.length} | ${b.length} | ${tok(a)} | ${tok(b)} | ${pct(a.length, b.length).toFixed(0)}% |`);
}
console.log("| Skenario | v1 char | v2 char | v1 ~token | v2 ~token | Hemat |");
console.log("|---|---:|---:|---:|---:|---:|");
console.log(rows.join("\n"));
console.log(`| **Total** | **${c1}** | **${c2}** | **${t1}** | **${t2}** | **${pct(c1, c2).toFixed(0)}%** |`);

// Jaminan minimum: v2 tidak boleh lebih besar dari v1 pada skenario mana pun.
let bad = 0;
for (const f of fixtures) if (v2(f.raw, f.opt).length > v1(f.raw, f.opt).length) { console.error(`REGRESI: ${f.name}`); bad++; }
process.exit(bad ? 1 : 0);
