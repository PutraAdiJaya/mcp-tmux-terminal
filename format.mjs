// Pembersih & pemotong output (inti optimasi token). Dipakai server.mjs dan test/bench.mjs.
const ANSI = /\x1b\[[0-9;?]*[ -\/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;

// Buang ANSI, spasi akhir baris, penanda internal; lipat baris identik berurutan dan baris kosong beruntun.
export function clean(str) {
  const s = str.replace(ANSI, "").replace(/[ \t]+$/gm, "").replace(/^__MCP_.*\n?/gm, "");
  const out = [];
  let prev = null, n = 0;
  const flush = () => { if (prev !== null) out.push(n > 2 ? `${prev}  (x${n})` : Array(n).fill(prev).join("\n")); };
  for (const line of s.split("\n")) {
    if (line === prev && line.trim() !== "") n++;
    else { flush(); prev = line; n = 1; }
  }
  flush();
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

// Potong bagian tengah: sedikit awal (konteks) + banyak akhir (error biasanya di akhir).
export function squeeze(str, max) {
  if (str.length <= max) return str;
  const head = Math.floor(max * 0.2), tl = max - head;
  return `${str.slice(0, head)}\n[...${str.length - max} char dipotong...]\n${str.slice(-tl)}`;
}

export const fmt = (str, max) => squeeze(clean(str), max);

// Bentuk respons akhir tmux_run: output polos; gagal -> [exit N]; timeout -> [timeout ...].
export function renderRun(rawOut, { exitCode, timedOut, maxChars, timeoutSec, session }) {
  const out = fmt(rawOut, maxChars);
  if (timedOut) return `${out}\n[timeout ${timeoutSec}s, masih jalan di ${session}]`.trim();
  if (exitCode === 0) return out || "ok";
  return `${out}\n[exit ${exitCode}]`.trim();
}
