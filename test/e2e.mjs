// Tes end-to-end: menjalankan server.mjs sungguhan lewat client MCP dan tmux sungguhan (Windows/psmux, shell PowerShell).
// Memakai sesi bernama acak berawalan mcp-e2e-; semua dibersihkan di akhir.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";

const SERVER = fileURLToPath(new URL("../server.mjs", import.meta.url));
const S = "e2e-" + randomBytes(3).toString("hex");
let pass = 0, failCount = 0;

async function connect() {
  const c = new Client({ name: "e2e", version: "1" });
  await c.connect(new StdioClientTransport({ command: process.execPath, args: [SERVER] }));
  return c;
}
const call = async (c, name, args) => {
  const r = await c.callTool({ name, arguments: args }, undefined, { timeout: 40000 });
  return { text: r.content[0].text, isError: !!r.isError };
};
const ok = (name, cond, detail = "") => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : "  -> " + detail}`);
  cond ? pass++ : failCount++;
};
const run = (c, command, extra = {}) => call(c, "tmux_run", { session: S, command, ...extra });

let c = await connect();
try {
  let r = await run(c, "'halo'");
  ok("respons teks polos (bukan JSON)", r.text === "halo", JSON.stringify(r.text));

  r = await run(c, "1..6 | % { 'baris sama' }; ''; ''; ''; ''; \"$([char]27)[31mmerah$([char]27)[0m\"; 'akhir'");
  ok("baris identik dilipat (x6)", r.text.includes("baris sama  (x6)"), r.text);
  ok("ANSI dibuang", !r.text.includes("\x1b") && r.text.includes("merah"), JSON.stringify(r.text));
  ok("baris kosong beruntun dilipat", !/\n\n\n/.test(r.text), JSON.stringify(r.text));
  ok("penanda internal tidak bocor", !r.text.includes("__MCP_"), r.text);

  r = await run(c, "cmd /c exit 7");
  ok("exit code gagal -> [exit 7]", r.text === "[exit 7]", JSON.stringify(r.text));

  r = await run(c, 'cmd /c "echo out & exit 3"');
  ok("output + exit code digabung", /out/.test(r.text) && /\[exit 3\]$/.test(r.text), JSON.stringify(r.text));

  r = await run(c, "1..400 | % { \"line $_ \" + ('x' * 20) }", { max_chars: 600 });
  ok("pemotongan: ukuran terbatas", r.text.length < 800, `len=${r.text.length}`);
  ok("pemotongan: ada penanda & ekor utuh", /char dipotong/.test(r.text) && r.text.includes("line 400 "), r.text.slice(-120));

  r = await run(c, "Start-Sleep 8", { timeout_sec: 2 });
  ok("timeout -> [timeout 2s ...]", r.text.includes("[timeout 2s"), JSON.stringify(r.text));
  await call(c, "tmux_send_keys", { session: S, keys: ["C-c"], lines: 0 });
  r = await run(c, "'pulih'");
  ok("pulih setelah C-c", r.text === "pulih", JSON.stringify(r.text));

  await run(c, "$env:E2E_VAR='tetap-ada'; Set-Location $env:TEMP");
  await c.close();
  c = await connect(); // proses MCP BARU, sesi tmux yang sama
  r = await run(c, "\"$env:E2E_VAR|$((Get-Location).Path)\"");
  ok("sesi bertahan antar proses MCP (env + cwd)", r.text.startsWith("tetap-ada|") && /Temp/i.test(r.text), JSON.stringify(r.text));

  r = await call(c, "tmux_list_sessions", {});
  ok("list menandai sesi MCP", r.text.split("\n").some((l) => l === `* mcp-${S}`), r.text);

  r = await call(c, "tmux_kill_session", { session: S });
  ok("kill sesi terverifikasi", r.text === `killed: mcp-${S}`, r.text);
  r = await call(c, "tmux_list_sessions", {});
  ok("sesi benar-benar hilang", !r.text.includes(`mcp-${S}`), r.text);

  r = await call(c, "tmux_kill_session", { session: "tidak-ada-" + S });
  ok("kill sesi tak ada -> error", r.isError, r.text);
} catch (e) {
  console.error("ERROR:", e.message);
  failCount++;
} finally {
  try { await call(c, "tmux_kill_session", { session: S }); } catch {}
  try { await c.close(); } catch {}
}
console.log(`\n${pass} lulus, ${failCount} gagal`);
process.exit(failCount ? 1 : 0);
