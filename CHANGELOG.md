# Changelog

All notable changes to mcp-tmux-terminal are documented here.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

---

## [2.1.1] - 2025-07-14

### Added
- Startup binary check: server now verifies that `tmux` (or `TMUX_BIN`) is executable when it starts. If the binary is missing or fails, it prints a clear error message with install instructions for Windows (psmux), Linux, and macOS, then exits with code 1 — instead of silently failing on the first tool call.

---

## [2.1.0] - 2026-12-17

### Added
- `tmux_cleanup` tool: kill all idle MCP sessions in bulk, with optional `idle_minutes` override per call (`0` = kill all).
- `MCP_MAX_SESSIONS` env var (default `20`): hard cap on concurrent `mcp-` sessions; creation is refused when quota is full after idle cleanup.
- `MCP_IDLE_MINUTES` env var (default `60`): sessions idle longer than this threshold are auto-killed before a new session is created.
- `MCP_DEFAULT_TIMEOUT_SEC` env var (default `120`): configurable default for `tmux_run`'s `timeout_sec` without changing call sites.
- `MCP_TMUX_EXEC_TIMEOUT_MS` env var (default `60000`): configurable per-call timeout for the tmux binary itself (was hard-coded at 30 s).
- `tmux_list_sessions` now shows idle time per session (e.g. `* mcp-main (idle 5mnt)`).

### Fixed
- **`tmux_ssh_connect` identity_file bug**: path was wrapped in shell single-quotes before being passed to `execFile` — quotes were sent literally to ssh, causing "No such file" errors. Now passes the raw value.
- **Uncaught quota error**: `ensureSession` threw an unhandled exception when the session quota was full, crashing the MCP process instead of returning a tool error. Fixed in `tmux_run`, `tmux_new_session`, and `tmux_ssh_connect`.
- **psmux `#{session_activity}` = 0 fallback**: sessions on older psmux builds that report `0` activity were never eligible for idle cleanup. Now treated as idle for 7 days so cleanup can reach them.
- **`tmux_ssh_connect` audit log**: previously logged the full reconstructed `ssh` command string including the `identity_file` path. Now logs only `host`, `user`, and `port`.

### Changed
- **Polling is now adaptive**: `tmux_run` starts polling at 100 ms and backs off to 500 ms after 2 seconds, reducing round-trips for fast commands without adding latency for slow ones.
- **Capture during polling uses 80 lines** (was 5 000): only enough to detect the end marker. The full scrollback is fetched once after the marker is found, cutting per-poll data transfer by ~98%.
- **`execFile` buffer is now role-based**: control commands (`has-session`, `send-keys`, etc.) get a 64 KB buffer; only `capture-pane` allocates the full 32 MB. Reduces peak memory per call.
- **Audit writes are now async**: `appendFileSync` replaced with a `setImmediate`-flushed queue using `appendFile`, so the hot path no longer blocks the event loop on disk I/O.
- **`ensureSession` uses one `list-sessions` call** instead of a separate `has-session` + `list-sessions`, saving one tmux round-trip per session creation.
- **Idle cleanup in `ensureSession` runs in parallel**: multiple idle sessions are now killed concurrently instead of sequentially.

---

## [2.0.0] - 2024

### Added
- Initial release: 7 MCP tools (`tmux_run`, `tmux_ssh_connect`, `tmux_send_keys`, `tmux_read`, `tmux_list_sessions`, `tmux_new_session`, `tmux_kill_session`).
- All terminal and SSH actions routed through tmux/psmux; no direct shell execution on the server.
- `format.mjs`: ANSI stripping, duplicate-line folding, mid-squeeze truncation, plain-text responses.
- Argument-based `execFile` (no shell interpolation); session names prefixed `mcp-`; kill restricted to `mcp-` sessions only.
- Audit log at `~/.mcp-tmux-terminal/audit.jsonl`.
- WSL auto-entry on new sessions when `shell="wsl"`.
- `MCP_TMUX_LOG_DIR` and `TMUX_BIN` env vars.
