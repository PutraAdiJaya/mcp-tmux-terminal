#!/usr/bin/env node
// MCP server: semua aksi terminal / SSH dijalankan LEWAT tmux (psmux / tmux di Windows).
// Tidak ada jalur eksekusi lain: setiap perintah dikirim ke pane tmux, outputnya dibaca via capture-pane.
// Target desain: hemat token -> respons teks polos, tanpa JSON, ANSI/baris kosong/duplikat dibuang, output dipotong.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { execFile, execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { fmt, renderRun } from "./format.mjs";

const TMUX = process.env.TMUX_BIN || "tmux";

// Deteksi keberadaan binary tmux/psmux saat startup.
try {
  execFileSync(TMUX, ["-V"], { windowsHide: true, timeout: 3000 });
} catch {
  process.stderr.write(
    `[mcp-tmux-terminal] ERROR: '${TMUX}' tidak ditemukan atau tidak bisa dijalankan.\n` +
    `  Windows : install psmux -> https://github.com/nicowillis/psmux, pastikan ada di PATH,\n` +
    `            atau set env TMUX_BIN ke path lengkap binary-nya.\n` +
    `  Linux/macOS: install tmux lewat package manager (apt install tmux / brew install tmux).\n`
  );
  process.exit(1);
}
const PREFIX = "mcp-"; // kill hanya boleh pada sesi ber-prefix ini
const LOG_DIR = process.env.MCP_TMUX_LOG_DIR || join(homedir(), ".mcp-tmux-terminal");
const LOG_FILE = join(LOG_DIR, "audit.jsonl");
const MAX_SESSIONS = Math.max(1, parseInt(process.env.MCP_MAX_SESSIONS ?? "20", 10));
const IDLE_MINUTES = Math.max(0, parseInt(process.env.MCP_IDLE_MINUTES ?? "60", 10));
const DEFAULT_TIMEOUT_SEC = Math.min(3600, Math.max(1, parseInt(process.env.MCP_DEFAULT_TIMEOUT_SEC ?? "120", 10)));
const TMUX_EXEC_TIMEOUT_MS = Math.min(120000, Math.max(5000, parseInt(process.env.MCP_TMUX_EXEC_TIMEOUT_MS ?? "60000", 10)));
try { mkdirSync(LOG_DIR, { recursive: true }); } catch {}

// Audit async: tulis ke antrian dan flush tanpa blokir event loop.
let _auditQueue = "";
let _auditTimer = null;
const _flushAudit = () => {
  if (!_auditQueue) return;
  const chunk = _auditQueue;
  _auditQueue = "";
  _auditTimer = null;
  import("node:fs").then(({ appendFile }) => appendFile(LOG_FILE, chunk, () => {}));
};
const audit = (tool, data) => {
  try {
    _auditQueue += JSON.stringify({ t: new Date().toISOString(), tool, ...data }) + "\n";
    if (!_auditTimer) _auditTimer = setImmediate(_flushAudit);
  } catch {}
};

// ---------- tmux primitives (execFile tanpa shell => tidak ada injection lewat argumen) ----------
// Perintah kontrol (has-session, send-keys, kill-session, new-session) tidak butuh buffer besar.
// Hanya capture-pane yang perlu 32 MB karena bisa bawa ribuan baris output.
const CTRL_BUF = 64 * 1024;        // 64 KB untuk perintah kontrol
const CAP_BUF  = 32 * 1024 * 1024; // 32 MB untuk capture-pane
const tmux = (args, { allowFail = false } = {}) =>
  new Promise((resolve, reject) => {
    const maxBuffer = args[0] === "capture-pane" ? CAP_BUF : CTRL_BUF;
    execFile(TMUX, args, { windowsHide: true, maxBuffer, timeout: TMUX_EXEC_TIMEOUT_MS }, (err, stdout, stderr) => {
      if (err && !allowFail) return reject(new Error(`tmux ${args.join(" ")} gagal: ${(stderr || err.message).trim()}`));
      resolve({ code: err ? (err.code ?? 1) : 0, stdout: stdout ?? "", stderr: stderr ?? "" });
    });
  });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sname = (n) => (n.startsWith(PREFIX) ? n : PREFIX + n);
const nameSchema = z.string().regex(/^[A-Za-z0-9_.-]{1,40}$/);
const hasSession = async (s) => (await tmux(["has-session", "-t", `=${s}`], { allowFail: true })).code === 0;

// Kembalikan array { name, activitySec } untuk semua sesi ber-prefix MCP.
// activitySec = detik sejak aktivitas terakhir (dari #{session_activity} epoch tmux).
async function listMcpSessions() {
  const r = await tmux(
    ["list-sessions", "-F", "#{session_name}|#{session_activity}"],
    { allowFail: true }
  );
  if (!r.stdout.trim()) return [];
  const now = Math.floor(Date.now() / 1000);
  return r.stdout
    .split("\n")
    .map((l) => l.replace(/\r/g, "").trim())
    .filter(Boolean)
    .map((l) => {
      const [name, actStr] = l.split("|");
      const act = parseInt(actStr ?? "0", 10);
      // act === 0 berarti tmux tidak melaporkan activity (psmux lama / server baru).
      // Perlakukan sebagai idle sangat lama (7 hari) agar cleanup tetap bisa menjangkaunya.
      const activitySec = isNaN(act) || act === 0 ? 7 * 24 * 3600 : now - act;
      return { name, activitySec };
    })
    .filter(({ name }) => name.startsWith(PREFIX));
}

// Kill satu sesi by name (workaround psmux: coba '=' prefix lalu nama polos).
async function killSessionByName(s) {
  for (const target of [`=${s}`, s]) {
    await tmux(["kill-session", "-t", target], { allowFail: true });
    if (!(await hasSession(s))) return true;
  }
  return false;
}

// Hapus sesi MCP yang idle > IDLE_MINUTES. Kembalikan daftar nama yang berhasil di-kill.
async function cleanupIdleSessions() {
  if (IDLE_MINUTES === 0) return []; // fitur dimatikan
  const sessions = await listMcpSessions();
  const idleThresholdSec = IDLE_MINUTES * 60;
  const killed = [];
  for (const { name, activitySec } of sessions) {
    if (activitySec > idleThresholdSec) {
      const ok = await killSessionByName(name);
      if (ok) killed.push(name);
    }
  }
  return killed;
}

async function ensureSession(s, cwd) {
  // Satu call list-sessions menggantikan has-session + list-sessions terpisah (hemat 1 round trip).
  const existing = await listMcpSessions();
  const alreadyExists = existing.some(({ name }) => name === s);
  if (alreadyExists) return false;

  // Cleanup idle dulu sebelum menghitung kuota.
  // Jalankan di background (tidak await) agar tidak memperlambat pembuatan sesi.
  // Kuota dihitung dari snapshot yang ada sekarang; cleanup hanya berdampak ke panggilan berikutnya.
  const idleThresholdSec = IDLE_MINUTES * 60;
  if (IDLE_MINUTES > 0) {
    const toKill = existing.filter(({ activitySec }) => activitySec > idleThresholdSec);
    // Paralel — semua kill jalan bersamaan.
    Promise.all(toKill.map(({ name }) => killSessionByName(name))).catch(() => {});
    // Kuota dihitung sesudah cleanup yang diperkirakan.
    const afterCleanup = existing.length - toKill.length;
    if (afterCleanup >= MAX_SESSIONS) {
      const names = existing.filter(({ activitySec }) => activitySec <= idleThresholdSec).map((x) => x.name).join(", ");
      throw new Error(
        `Batas sesi MCP tercapai (${MAX_SESSIONS}). Sesi aktif: ${names}. ` +
        `Kill sesi yang tidak dipakai lewat tmux_kill_session atau tmux_cleanup.`
      );
    }
  } else if (existing.length >= MAX_SESSIONS) {
    const names = existing.map((x) => x.name).join(", ");
    throw new Error(
      `Batas sesi MCP tercapai (${MAX_SESSIONS}). Sesi aktif: ${names}. ` +
      `Kill sesi yang tidak dipakai lewat tmux_kill_session atau tmux_cleanup.`
    );
  }

  const args = ["new-session", "-d", "-s", s, "-x", "220", "-y", "50"];
  if (cwd) args.push("-c", cwd);
  await tmux(args);
  await sleep(800); // beri waktu shell menampilkan prompt
  return true;
}

async function capture(s, lines = 5000) {
  const r = await tmux(["capture-pane", "-t", s, "-p", "-J", "-S", `-${lines}`]);
  return r.stdout.replace(/\r/g, "").replace(/[ \t]+$/gm, "");
}
async function sendText(s, text, enter = true) {
  const parts = text.split("\n");
  for (let i = 0; i < parts.length; i++) {
    if (parts[i].length) await tmux(["send-keys", "-t", s, "-l", parts[i]]);
    if (i < parts.length - 1 || enter) await tmux(["send-keys", "-t", s, "Enter"]);
  }
}

const text = (s) => ({ content: [{ type: "text", text: s }] });
const fail = (msg) => ({ isError: true, content: [{ type: "text", text: msg }] });

// ---------- server ----------
const server = new McpServer({ name: "tmux-terminal", version: "2.1.1" });

server.registerTool(
  "tmux_run",
  {
    title: "Run command in tmux",
    description:
      "Run one command in a tmux session (auto-created), wait, return plain output. Nonzero exit appends [exit N]; timeout appends [timeout] (still running; use tmux_read / tmux_send_keys C-c). shell: powershell (local), bash (session's pane is already bash, e.g. via tmux_ssh_connect), or wsl (local WSL: on a brand-new session this launches wsl.exe first, then runs the command in bash).",
    inputSchema: {
      command: z.string().min(1),
      session: nameSchema.default("main"),
      shell: z.enum(["powershell", "bash", "wsl"]).default("powershell"),
      cwd: z.string().optional(),
      timeout_sec: z.number().int().min(1).max(3600).default(DEFAULT_TIMEOUT_SEC),
      max_chars: z.number().int().min(300).max(100000).default(6000),
    },
  },
  async ({ command, session, shell, cwd, timeout_sec, max_chars }) => {
    const s = sname(session);
    const id = randomBytes(4).toString("hex");
    audit("tmux_run", { session: s, shell, command });
    let created;
    try {
      created = await ensureSession(s, cwd);
    } catch (e) {
      return fail(e.message);
    }
    if (shell === "wsl" && created) {
      // Sesi baru: pane masih shell default Windows. Masuk WSL dulu sebelum mengirim perintah.
      await sendText(s, "wsl.exe");
      await sleep(1200);
    }
    // Penanda dirakit dari potongan agar baris echo perintah tidak cocok dengan regex pencari output.
    const line =
      shell === "powershell"
        ? `$global:LASTEXITCODE=$null; Write-Output ("__MCP_"+"BEG_${id}"); ${command}; $mcpok=$?; Write-Output ("__MCP_"+"END_${id}_"+$(if($null -ne $LASTEXITCODE){$LASTEXITCODE}elseif($mcpok){0}else{1}))`
        : `printf '__MCP_%s\\n' BEG_${id}; ${command}
printf '__MCP_%s_%s\\n' END_${id} "$?"`;
    await sendText(s, line);
    const begRe = new RegExp(`^__MCP_BEG_${id}$`, "m");
    const endRe = new RegExp(`^__MCP_END_${id}_(-?\\d+)$`, "m");
    const deadline = Date.now() + timeout_sec * 1000;
    // Polling adaptif: mulai cepat (100ms) untuk perintah pendek,
    // naik bertahap ke 500ms setelah 2 detik — hemat round trips tanpa perlu tunggu lama.
    let pollMs = 100;
    const pollStart = Date.now();
    while (Date.now() < deadline) {
      await sleep(pollMs);
      // Selama polling, hanya ambil 80 baris terakhir — cukup untuk mendeteksi penanda END.
      const probe = await capture(s, 80);
      if (endRe.test(probe)) { break; }
      // Naikkan interval setelah 2 detik, maksimum 500ms.
      if (Date.now() - pollStart > 2000 && pollMs < 500) pollMs = 500;
    }
    // Ambil scrollback penuh hanya sekali, setelah penanda ditemukan (atau timeout).
    const screen = await capture(s);
    const m = endRe.exec(screen);
    const b = begRe.exec(screen);
    let out = screen;
    if (b) out = screen.slice(b.index + b[0].length);
    if (m && b) out = screen.slice(b.index + b[0].length, screen.indexOf(m[0], b.index));
    return text(renderRun(out, { exitCode: m ? Number(m[1]) : null, timedOut: !m, maxChars: max_chars, timeoutSec: timeout_sec, session: s }));
  }
);

server.registerTool(
  "tmux_ssh_connect",
  {
    title: "Open SSH session in tmux",
    description:
      "Start ssh inside a new tmux session (uses ~/.ssh/config, key/agent; no passwords). Then use tmux_run(shell='bash', session=...). Extra ssh flags via extra_options (-o values).",
    inputSchema: {
      host: z.string().regex(/^[A-Za-z0-9_.:@-]+$/),
      session: nameSchema.optional(),
      user: z.string().regex(/^[A-Za-z0-9_.-]+$/).optional(),
      port: z.number().int().min(1).max(65535).optional(),
      identity_file: z.string().optional(),
      jump_host: z.string().regex(/^[A-Za-z0-9_.:@,-]+$/).optional(),
      extra_options: z.array(z.string().regex(/^[A-Za-z0-9=_.\/\\:-]+$/)).default([]),
      wait_sec: z.number().int().min(1).max(120).default(20),
    },
  },
  async ({ host, session, user, port, identity_file, jump_host, extra_options, wait_sec }) => {
    const s = sname(session ?? `ssh-${host.replace(/[^A-Za-z0-9_.-]/g, "_")}`.slice(0, 40));
    if (await hasSession(s)) return fail(`Sesi ${s} sudah ada.`);
    const args = ["-o", "ServerAliveInterval=30", ...extra_options.flatMap((o) => ["-o", o])];
    if (port) args.push("-p", String(port));
    if (identity_file) args.push("-i", identity_file); // execFile, bukan shell — tidak perlu quoting
    if (jump_host) args.push("-J", jump_host);
    args.push(user ? `${user}@${host}` : host);
    const cmd = "ssh " + args.join(" ");
    audit("tmux_ssh_connect", { session: s, host, user: user ?? null, port: port ?? null });
    try {
      await ensureSession(s);
    } catch (e) {
      return fail(e.message);
    }
    await sendText(s, cmd);
    const id = randomBytes(4).toString("hex");
    const deadline = Date.now() + wait_sec * 1000;
    let ready = false, screen = "";
    await sleep(2500);
    await sendText(s, `printf '__MCP_%s\\n' READY_${id}`);
    const readyRe = new RegExp(`^__MCP_READY_${id}$`, "m");
    while (Date.now() < deadline) {
      await sleep(500);
      screen = await capture(s, 200);
      if (readyRe.test(screen)) { ready = true; break; }
    }
    if (ready) return text(`connected: ${s.slice(PREFIX.length)}`);
    return text(`not ready: ${s.slice(PREFIX.length)}\n${fmt(screen, 1500)}`);
  }
);

server.registerTool(
  "tmux_send_keys",
  {
    title: "Send input/keys to session",
    description: "Send literal text and/or tmux keys (Enter, C-c, C-d, Up, Tab...) to a session, then return the last few lines.",
    inputSchema: {
      session: nameSchema,
      text: z.string().optional(),
      keys: z.array(z.string().regex(/^[A-Za-z0-9\-]{1,20}$/)).default([]),
      enter: z.boolean().default(false),
      lines: z.number().int().min(0).max(200).default(15).describe("tail lines returned; 0 = none"),
      wait_ms: z.number().int().min(0).max(30000).default(800),
    },
  },
  async ({ session, text: txt, keys, enter, lines, wait_ms }) => {
    const s = sname(session);
    if (!(await hasSession(s))) return fail(`Sesi ${s} tidak ada.`);
    audit("tmux_send_keys", { session: s, text: txt ? "<redacted>" : undefined, keys, enter });
    if (txt) await sendText(s, txt, enter);
    else if (enter) await tmux(["send-keys", "-t", s, "Enter"]);
    for (const k of keys) await tmux(["send-keys", "-t", s, k]);
    if (!lines) return text("sent");
    await sleep(wait_ms);
    return text(fmt(await capture(s, lines + 5), 3000).split("\n").slice(-lines).join("\n") || "sent");
  }
);

server.registerTool(
  "tmux_read",
  {
    title: "Read session output",
    description: "Read the last N lines of a session's pane (cleaned, truncated).",
    inputSchema: { session: nameSchema, lines: z.number().int().min(1).max(20000).default(40), max_chars: z.number().int().min(300).max(100000).default(4000) },
  },
  async ({ session, lines, max_chars }) => {
    const s = sname(session);
    if (!(await hasSession(s))) return fail(`Sesi ${s} tidak ada.`);
    audit("tmux_read", { session: s, lines });
    return text(fmt(await capture(s, lines), max_chars) || "(kosong)");
  }
);

server.registerTool(
  "tmux_list_sessions",
  { title: "List tmux sessions", description: "List tmux sessions; '*' marks MCP-managed ones, with idle time.", inputSchema: {} },
  async () => {
    const r = await tmux(["list-sessions", "-F", "#{session_name}|#{session_activity}"], { allowFail: true });
    if (!r.stdout.trim()) return text("(tidak ada sesi)");
    const now = Math.floor(Date.now() / 1000);
    const lines = r.stdout
      .split("\n")
      .map((l) => l.replace(/\r/g, "").trim())
      .filter(Boolean)
      .map((l) => {
        const [name, actStr] = l.split("|");
        const act = parseInt(actStr ?? "0", 10);
        const idleMin = (!isNaN(act) && act > 0) ? Math.round((now - act) / 60) : null;
        const idleTag = idleMin !== null ? ` (idle ${idleMin}mnt)` : "";
        return (name.startsWith(PREFIX) ? "* " : "  ") + name + idleTag;
      });
    return text(lines.length ? lines.join("\n") : "(tidak ada sesi)");
  }
);

server.registerTool(
  "tmux_new_session",
  {
    title: "Create tmux session",
    description: "Create an empty tmux session (default shell).",
    inputSchema: { session: nameSchema, cwd: z.string().optional() },
  },
  async ({ session, cwd }) => {
    const s = sname(session);
    audit("tmux_new_session", { session: s, cwd });
    let created;
    try {
      created = await ensureSession(s, cwd);
    } catch (e) {
      return fail(e.message);
    }
    return text(created ? `created: ${s}` : `exists: ${s}`);
  }
);

server.registerTool(
  "tmux_kill_session",
  {
    title: "Kill tmux session",
    description: "Kill an MCP-created session (prefix 'mcp-' only). Never touches user sessions.",
    inputSchema: { session: nameSchema },
  },
  async ({ session }) => {
    const s = sname(session);
    if (!(await hasSession(s))) return fail(`Sesi ${s} tidak ada.`);
    audit("tmux_kill_session", { session: s });
    const ok = await killSessionByName(s);
    if (ok) return text(`killed: ${s}`);
    return fail(`kill-session tidak menghapus ${s} (sesi masih ada).`);
  }
);

server.registerTool(
  "tmux_cleanup",
  {
    title: "Cleanup idle tmux sessions",
    description:
      "Kill all MCP-managed sessions that have been idle longer than MCP_IDLE_MINUTES (default 60 min). " +
      "Returns a summary of killed sessions and remaining active sessions. " +
      "Safe to run anytime; use this to reclaim resources or before hitting the session quota.",
    inputSchema: {
      idle_minutes: z
        .number()
        .int()
        .min(0)
        .max(10080)
        .optional()
        .describe("Override idle threshold for this call only (minutes). 0 = kill all MCP sessions."),
    },
  },
  async ({ idle_minutes }) => {
    const threshold = idle_minutes !== undefined ? idle_minutes : IDLE_MINUTES;
    audit("tmux_cleanup", { threshold_minutes: threshold });

    const sessions = await listMcpSessions();
    if (!sessions.length) return text("Tidak ada sesi MCP aktif.");

    const thresholdSec = threshold * 60;
    const killed = [];
    const kept = [];

    for (const { name, activitySec } of sessions) {
      if (thresholdSec === 0 || activitySec > thresholdSec) {
        const ok = await killSessionByName(name);
        killed.push(ok ? `  killed: ${name} (idle ${Math.round(activitySec / 60)} mnt)` : `  GAGAL: ${name}`);
      } else {
        kept.push(`  aktif:  ${name} (idle ${Math.round(activitySec / 60)} mnt)`);
      }
    }

    const lines = [];
    if (killed.length) lines.push(`Dihapus (${killed.length}):`, ...killed);
    if (kept.length) lines.push(`Dipertahankan (${kept.length}):`, ...kept);
    if (!killed.length) lines.push(`Tidak ada sesi yang idle > ${threshold} mnt. Gunakan idle_minutes=0 untuk kill semua.`);
    return text(lines.join("\n"));
  }
);

await server.connect(new StdioServerTransport());
