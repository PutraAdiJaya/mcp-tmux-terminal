# mcp-tmux-terminal

![node](https://img.shields.io/badge/node-%3E%3D18-339933?logo=node.js&logoColor=white)
![license](https://img.shields.io/badge/license-MIT-blue)
![MCP](https://img.shields.io/badge/MCP-server-8A2BE2)
![platform](https://img.shields.io/badge/platform-Windows%20%7C%20Linux%20%7C%20macOS-lightgrey)

MCP server yang memaksa **semua aksi terminal dan SSH** berjalan di dalam **tmux**
(di Windows memakai [psmux](https://github.com/marlocarlo/psmux), clone tmux native).
Perintah dikirim ke pane tmux dan outputnya dibaca lewat `capture-pane`; tidak ada jalur eksekusi lain.

## Kenapa dipakai
- **Sesi persisten**: variabel, cwd, dan koneksi SSH bertahan walau chat ditutup atau MCP di-restart.
- **Hemat token**: respons teks polos (tanpa JSON), output dibersihkan dan dipotong. Pada fixture benchmark, total hemat ±60% (lihat [Bukti hemat token](#bukti-hemat-token)).
- **Terkontrol**: semua aktivitas lewat satu jalur tmux, tercatat di audit log.
- **Aman secara desain**: tanpa shell di sisi server, input divalidasi, tanpa password SSH (lihat [Keamanan](#keamanan)).

## Mulai cepat

**1. Install psmux** (Windows — pilih salah satu):
```powershell
winget install psmux          # direkomendasikan
# atau: scoop install psmux / choco install psmux / cargo install psmux
```
Linux/macOS: pastikan `tmux` ada di PATH (`apt install tmux` / `brew install tmux`).

**2. Clone dan install dependensi:**
```
git clone https://github.com/PutraAdiJaya/mcp-tmux-terminal.git
cd mcp-tmux-terminal
npm install
```

**3. Daftarkan ke Claude Code** (pakai path Node absolut):
```
claude mcp add tmux-terminal --scope user -- node "/path/ke/mcp-tmux-terminal/server.mjs"
```

**4. Verifikasi:** jalankan `claude mcp get tmux-terminal` — harus `Connected`. Lalu minta Claude: *"jalankan `hostname` lewat tmux_run"*.

Detail dan opsi lain ada di [Instalasi](#instalasi).

Author: 𝒲𝒾𝒿𝒶𝓎𝒶𝒹𝒾 𝒮𝒶𝓅𝓊𝓉𝓇𝒶 · Lisensi: MIT

## Kebutuhan
- Node.js **>= 18** (SDK MCP tidak jalan di Node 14/16)
- `tmux` ada di PATH (psmux di Windows, atau tmux asli di Linux/macOS/WSL)
- `ssh` (OpenSSH) bila memakai `tmux_ssh_connect`

## Struktur kode
```
mcp-tmux-terminal/
├─ server.mjs        # server MCP: tmux primitives + 8 tool
├─ format.mjs        # pembersih/pemotong output (inti hemat token)
├─ package.json      # metadata, bin, engines, script
├─ package-lock.json
├─ README.md
├─ LICENSE           # MIT
├─ .gitignore
└─ test/
   ├─ e2e.mjs        # tes end-to-end (server + tmux sungguhan)
   ├─ bench.mjs      # benchmark penghematan token
   └─ perf.mjs       # validasi performa: pakai MCP vs tanpa MCP
```
- **`server.mjs`**: `execFile` tanpa shell (anti-injection), `ensureSession` (dengan kuota + idle cleanup otomatis), `capture`, `sendText`, lalu tool: `tmux_run`, `tmux_ssh_connect`, `tmux_send_keys`, `tmux_read`, `tmux_list_sessions`, `tmux_new_session`, `tmux_kill_session`, `tmux_cleanup`.
- **`format.mjs`**: `clean` (buang ANSI, spasi akhir, baris kosong beruntun, penanda internal; baris identik jadi `(xN)`), `squeeze` (potong tengah: 20% awal + 80% akhir), `renderRun` (bentuk respons akhir `tmux_run`). Dipakai bersama oleh server dan benchmark, jadi angka benchmark berasal dari kode yang sama dengan produksi.

Cara `tmux_run` mendeteksi selesai: perintah dibungkus penanda unik per eksekusi (`BEG_<id>` dan `END_<id>_<exit>`),
lalu pane dibaca berkala sampai penanda akhir muncul. Penanda dirakit dari potongan string agar baris echo perintah tidak ikut cocok.

## Tools
| Tool | Fungsi | Respons |
|---|---|---|
| `tmux_run` | Jalankan 1 perintah, tunggu selesai | Output polos. Gagal: `+ [exit N]`. Timeout: `+ [timeout Ns, masih jalan di <sesi>]` |
| `tmux_ssh_connect` | Buka `ssh` di sesi baru (key/agent/`~/.ssh/config`, ProxyJump, `-o`) | `connected: <sesi>` atau `not ready:` + layar |
| `tmux_send_keys` | Teks/tombol (`C-c`, `Enter`, ...) | N baris terakhir (default 15, `0` = tidak ada) |
| `tmux_read` | Baca scrollback | N baris terakhir (default 40) |
| `tmux_list_sessions` | Daftar sesi | Nama per baris, `*` = dikelola MCP |
| `tmux_new_session` / `tmux_kill_session` | Buat / tutup sesi | `created:` / `killed:` |
| `tmux_cleanup` | Kill semua sesi MCP yang idle | Ringkasan sesi yang dihapus / dipertahankan |

Parameter `tmux_run`: `command`, `session` (default `main`), `shell` (`powershell` lokal; `bash` bila pane sudah bash,
misalnya lewat `tmux_ssh_connect`; `wsl` untuk WSL lokal — pada sesi yang baru dibuat, `tmux_run` otomatis
menjalankan `wsl.exe` dulu sebelum mengirim perintah, lalu sesi itu tetap bash untuk panggilan berikutnya),
`cwd` (hanya saat sesi baru), `timeout_sec` (60), `max_chars` (6000).

Catatan `shell="wsl"`: auto-masuk WSL hanya terjadi saat `tmux_run` sendiri yang membuat sesinya. Bila sesi
sudah dibuat lebih dulu lewat `tmux_new_session` (masih shell Windows biasa), masuk WSL manual dulu lewat
`tmux_send_keys(session=..., text="wsl.exe", enter=true)` sebelum memakai `shell="wsl"`/`"bash"` di sesi itu.

Tips hemat token: gabungkan beberapa perintah dalam satu panggilan, dan filter di sisi remote (`| tail -20`, `grep`, `--format`).

## Bukti hemat token
Perbandingan format respons **v1** (JSON berindentasi, output mentah, batas 20.000 char) dengan **v2** (teks polos, output dibersihkan, batas 6.000 char) pada fixture output yang sama.
Hasil `npm run bench`:

| Skenario | v1 char | v2 char | v1 ~token | v2 ~token | Hemat |
|---|---:|---:|---:|---:|---:|
| perintah pendek (hostname) | 144 | 13 | 36 | 4 | 91% |
| tabel df/free (sudah rapat) | 433 | 298 | 109 | 75 | 31% |
| ssh -v (path Windows, ~60 baris) | 4860 | 4430 | 1215 | 1108 | 9% |
| npm install (ANSI + spinner berulang) | 4609 | 168 | 1153 | 42 | 96% |
| log build panjang (400 baris, banyak kosong) | 14525 | 6028 | 3632 | 1507 | 58% |
| polling berulang (waiting..., 120x) | 4944 | 60 | 1236 | 15 | 99% |
| gagal (exit 1) + stack trace | 1804 | 1532 | 451 | 383 | 15% |
| **Total** | **31319** | **12529** | **7832** | **3134** | **60%** |

Cara membaca angka ini:
- Penghematan **tergantung jenis output**: 9% untuk output rapat yang sudah informatif (`ssh -v`), sampai 90%+ untuk output berisik (spinner, polling, ANSI) atau perintah sangat pendek (pembungkus JSON hilang).
- Total 60% adalah angka untuk **campuran fixture ini**, bukan janji untuk beban kerja Anda. Campuran lain memberi angka lain; jalankan `npm run bench` dan ubah fixture sesuai pemakaian nyata.
- Token diestimasi `ceil(char / 4)`. Itu kasar; tokenizer asli berbeda, tetapi rasio penghematan antar-format cukup stabil.
- Fixture sintetis yang meniru bentuk output nyata (tidak berisi data host sungguhan). Format v1 direkonstruksi dari kode versi sebelumnya di dalam `test/bench.mjs`.
- Bench gagal (exit 1) bila v2 lebih besar dari v1 pada skenario mana pun.
- Belum diukur: penghematan dari sesi yang bertahan (tidak mengulang `ssh` dan handshake) dan skema tool yang lebih pendek.

## Validasi performa: pakai MCP vs tanpa MCP
Skrip `test/perf.mjs` (`npm run perf`) membandingkan dua jalur pada mesin yang sama:
**tanpa MCP** (`execFile powershell -NoProfile -Command ...`, satu proses baru per perintah) dan
**dengan MCP** (`tmux_run` lewat client MCP sungguhan ke `server.mjs` dan psmux).
Setiap pengujian diukur dengan `performance.now()`; sesi uji dibuat acak (`mcp-perf-`) dan dibersihkan sendiri.

Hasil dua kali jalan berurutan (Windows 11, Node v22.20.0, N=10, setup simulasi 1 detik):

| Pengujian | Tanpa MCP, run 1 | Dengan MCP, run 1 | Tanpa MCP, run 2 | Dengan MCP, run 2 |
|---|---:|---:|---:|---:|
| Latensi perintah pendek, median | 1049 ms | 1495 ms | 1299 ms | 1960 ms |
| Latensi perintah pendek, p95 | 2173 ms | 4082 ms | 1879 ms | 8319 ms |
| Output berisik (char / ~token) | 6806 / 1702 | 3134 / 784 | 6806 / 1702 | 3134 / 784 |
| Alur 5 langkah dengan setup 1 detik | 10.1 s | 17.1 s | 18.9 s | 9.1 s |
| State (variabel + cwd) bertahan | tidak | ya | tidak | ya |

Kesimpulan yang didukung data:
- **Ukuran output (stabil, deterministik): MCP mengirim 54% lebih sedikit** (784 vs 1702 ~token) pada keluaran berisik.
- **State: hanya jalur MCP yang mempertahankan variabel dan cwd** antar panggilan. Tanpa MCP, setiap perintah mulai dari nol.
- **Latensi per perintah pendek: MCP lebih lambat**, median 1,4x sampai 1,5x pada dua run ini. Penyebabnya polling `capture-pane` dan penanda selesai; ekor (p95) bisa jauh lebih buruk.
- **Alur berulang dengan setup mahal: tidak konklusif.** Run 1 MCP lebih lambat (17,1 s vs 10,1 s), run 2 lebih cepat (9,1 s vs 18,9 s). Waktu startup PowerShell dan psmux di mesin ini bervariasi besar (kemungkinan antivirus atau beban sistem), jadi satu run tidak bisa dijadikan klaim. Keunggulan teoretisnya (setup sekali, dipakai ulang) baru terlihat bila setup lebih mahal dari overhead polling; jalankan `npm run perf` di mesin Anda, bisa dengan `PERF_N=30` untuk hasil lebih stabil.

Jadi MCP ini dipilih karena **sesi persisten, kontrol dan audit, serta output yang lebih ringkas**, bukan karena lebih cepat per perintah.
Skrip keluar dengan kode 0 hanya bila jalur MCP mempertahankan state dan jalur langsung tidak.

## Instalasi

### Prasyarat

**Windows:** install [psmux](https://github.com/psmux/psmux) terlebih dahulu — tmux native untuk Windows tanpa WSL:
```powershell
winget install psmux
```
Atau pakai Scoop / Chocolatey / Cargo — lihat [halaman psmux](https://github.com/psmux/psmux) untuk opsi lain.

**Linux/macOS:** install tmux lewat package manager (`apt install tmux` / `brew install tmux`).

### Clone dan install
```
git clone https://github.com/PutraAdiJaya/mcp-tmux-terminal.git
cd mcp-tmux-terminal
npm install
npm run check        # cek sintaksis
```

### Daftarkan ke Claude Code
Gunakan **path Node absolut** agar tidak terpengaruh pergantian versi nvm
(versi lama menyebabkan server diam dan timeout):
```
claude mcp add tmux-terminal --scope user -- "C:\nvm\v22.20.0\node.exe" "C:\path\ke\mcp-tmux-terminal\server.mjs"
```
Cek dengan `claude mcp get tmux-terminal` (harus `Connected`). Tool baru muncul di chat berikutnya,
atau lewat `/mcp` lalu *Reconnect*.

### Klien MCP lain
Server memakai transport **stdio**. Contoh konfigurasi (Claude Desktop, Cursor, dan klien sejenis):
```json
{
  "mcpServers": {
    "tmux-terminal": {
      "command": "node",
      "args": ["/path/ke/mcp-tmux-terminal/server.mjs"]
    }
  }
}
```
Bila sudah `npm install -g`, cukup `"command": "mcp-tmux-terminal"` tanpa `args`.

### Memaksa "wajib tmux"
MCP ini hanya menyediakan jalur tmux. Untuk menutup jalur lain, blokir tool shell bawaan di `~/.claude/settings.json`:
```json
{ "permissions": { "deny": ["Bash", "PowerShell"] } }
```
Perhatian: server MCP lain yang bisa menjalankan perintah (mis. Desktop Commander) tidak ikut terblokir; tambahkan ke daftar deny bila perlu.
Untuk membatalkan, hapus blok itu lewat editor Anda.

## Keamanan
- Nama sesi dibatasi regex dan otomatis berawalan `mcp-`; `kill` hanya untuk sesi berawalan itu. Tidak ada `kill-server`.
- Argumen tmux dikirim tanpa shell; host, user, dan opsi SSH divalidasi regex.
- Password SSH tidak diterima; gunakan key/agent. Passphrase dijawab lewat `tmux_send_keys`.
- Audit: `~/.mcp-tmux-terminal/audit.jsonl` (teks `send_keys` disamarkan).
- Perintah di `tmux_run` dijalankan apa adanya oleh shell di sesi: server ini bukan sandbox.

### Mengetatkan ACL file private key (Windows)
OpenSSH di Windows menolak private key yang bisa dibaca akun lain dengan `UNPROTECTED PRIVATE KEY FILE!`.
Perbaiki ACL-nya (PowerShell, bukan WSL — key tetap dipakai sebagai path Windows di `identity_file`):
```powershell
icacls "D:\path\ke\key" /inheritance:r
icacls "D:\path\ke\key" /grant:r "$($env:USERNAME):R"
```
Kalau `icacls` membalas `Access is denied`, sesi ini bukan pemilik file itu (mis. key dibuat/di-copy oleh proses
atau user lain). Ambil alih kepemilikannya dulu, baru ulangi dua perintah di atas:
```powershell
takeown /F "D:\path\ke\key"
```
Kalau tetap gagal, cara paling cepat: salin key ke folder milik user sendiri lalu pakai salinan itu sebagai `identity_file`:
```powershell
Copy-Item "D:\path\ke\key" "$env:USERPROFILE\.ssh\key"
icacls "$env:USERPROFILE\.ssh\key" /inheritance:r
icacls "$env:USERPROFILE\.ssh\key" /grant:r "$($env:USERNAME):R"
```

## Perilaku sesi
- Sesi hidup di server tmux, bukan di proses MCP: tetap ada saat chat ditutup atau MCP di-restart (variabel, cwd, koneksi SSH ikut bertahan).
- Chat baru tidak ingat nama sesi: panggil `tmux_list_sessions`.
- Jangan campur perintah baru dengan proses yang masih berjalan di pane; hentikan dulu dengan `C-c`.
- Pilihan `shell` harus cocok dengan isi sesi, kalau tidak penanda selesai tidak terbaca dan hasilnya timeout.

## Catatan psmux
- `kill-session -t =nama` diabaikan (exit 0, sesi tetap hidup). Server mencoba `=nama` lalu `nama`, kemudian memverifikasi hasilnya.
- Versi yang dites: psmux yang melapor tmux 3.3.5, Windows 11, OpenSSH 9.5.

## Pengujian
```
npm test         # test/e2e.mjs: 16 pemeriksaan pada server + tmux sungguhan
npm run bench    # test/bench.mjs: tabel penghematan token di atas
npm run perf     # test/perf.mjs: MCP vs tanpa MCP (latensi, ukuran output, state)
```
`e2e` mencakup: respons polos, pelipatan baris/ANSI/baris kosong, `[exit N]`, `[timeout]` lalu pulih dengan `C-c`,
pemotongan, **sesi bertahan antar proses MCP** (env dan cwd), list, kill terverifikasi, dan kill sesi yang tidak ada.
Tes memakai sesi acak berawalan `mcp-e2e-` dan membersihkannya sendiri. Perintah uji berupa PowerShell, jadi `e2e` ditujukan untuk Windows.

## Environment opsional
| Variabel | Default | Keterangan |
|---|---|---|
| `TMUX_BIN` | `tmux` | Path ke biner tmux/psmux |
| `MCP_TMUX_LOG_DIR` | `~/.mcp-tmux-terminal` | Folder audit log |
| `MCP_MAX_SESSIONS` | `20` | Batas maksimum sesi `mcp-` yang boleh hidup bersamaan. Pembuatan sesi baru ditolak bila kuota penuh (setelah cleanup idle). Set lebih kecil untuk lingkungan ketat, `0` tidak valid (minimum 1). |
| `MCP_IDLE_MINUTES` | `60` | Sesi `mcp-` yang tidak aktif lebih dari nilai ini (menit) di-kill otomatis saat sesi baru mau dibuat. Set `0` untuk menonaktifkan idle-cleanup otomatis (cleanup manual tetap bisa via `tmux_cleanup`). |
| `MCP_DEFAULT_TIMEOUT_SEC` | `120` | Default `timeout_sec` untuk `tmux_run`. Naikkan untuk perintah lama (build, download, install). Batas tetap 1–3600, bisa di-override per panggilan. |
| `MCP_TMUX_EXEC_TIMEOUT_MS` | `60000` | Timeout (ms) untuk setiap eksekusi binary tmux (`capture-pane`, `send-keys`, dll). Naikkan bila psmux lambat startup di mesin Anda (umumnya karena antivirus). Rentang 5000–120000. |

## Pemecahan masalah
| Gejala | Penyebab umum | Solusi |
|---|---|---|
| Server `Failed`/diam lalu timeout | Node < 18 atau versi nvm berganti | Pakai path Node absolut (>= 18) saat `claude mcp add` |
| `tmux: command not found` / spawn error | `tmux` tidak ada di PATH | Pasang psmux/tmux, atau set `TMUX_BIN` |
| `tmux_run` selalu `[timeout]` | `shell` tidak cocok dengan isi sesi | Pakai `powershell` untuk sesi lokal Windows, `bash` untuk SSH/WSL |
| `[timeout]` pada perintah lama (build/install) | Default 120 dtk tidak cukup | Naikkan `timeout_sec` per panggilan, atau set `MCP_DEFAULT_TIMEOUT_SEC` lebih besar |
| `[timeout ...]` padahal perintah selesai | psmux lambat startup (antivirus) | Naikkan `MCP_TMUX_EXEC_TIMEOUT_MS` (default 60000); coba `MCP_TMUX_EXEC_TIMEOUT_MS=90000` |
| `not ready:` pada `tmux_ssh_connect` | Menunggu passphrase/konfirmasi host key | Jawab lewat `tmux_send_keys`, cek dengan `tmux_read` |
| Sesi tidak bisa di-kill | Sesi bukan berawalan `mcp-` | Hanya sesi yang dikelola MCP yang boleh di-kill |
| `tmux_ssh_connect` gagal: `Could not resolve hostname` | `host` memakai alias dari `~/.ssh/config` yang tidak dibaca (mis. beda `HOME`/profil) | Pakai IP + `user` + `identity_file` eksplisit, atau cek `~/.ssh/config` ada di `%USERPROFILE%\.ssh\config` |
| SSH menolak key: `UNPROTECTED PRIVATE KEY FILE!` | Windows ACL file key mewarisi izin dari folder (readable oleh lebih dari pemilik) | Lihat [Mengetatkan ACL file private key (Windows)](#mengetatkan-acl-file-private-key-windows) di bawah |
| `icacls` gagal dengan `Access is denied` | File key dimiliki user lain / sesi tidak punya izin ubah ACL-nya | `takeown /F "<path>"` dulu untuk ambil alih kepemilikan, baru jalankan `icacls`; atau pindahkan key ke folder milik user sendiri (mis. `%USERPROFILE%\.ssh\`) lalu ulangi |
| Perintah di `tmux_run` malah tercetak literal (bukan dieksekusi) saat `shell="bash"` | Pane sesi itu sebenarnya masih shell Windows biasa, bukan bash/WSL | Pakai `shell="wsl"` pada sesi baru (auto masuk WSL), atau masuk WSL manual dulu — lihat catatan `shell="wsl"` di bagian [Tools](#tools) |
| Hasil `tmux_run` kacau (spasi/kutip hilang) saat memanggil `wsl.exe -e bash -lc '...'` dari dalam `command` | Kutip berlapis: PowerShell → `wsl.exe bash -lc` → `ssh "..."`, tiap lapis parsing ulang quoting | Hindari membungkus shell di dalam `command`; pakai `shell="wsl"` (atau `tmux_ssh_connect`) supaya `tmux_run` mengirim perintah langsung ke bash tanpa lapisan tambahan, atau tulis perintah panjang ke file skrip lalu jalankan filenya |

## Distribusi

- **Git**: `git clone https://github.com/PutraAdiJaya/mcp-tmux-terminal.git`, lalu `npm install`.
- **npm**: field `files` membatasi paket ke `server.mjs`, `format.mjs`, `README.md`, `LICENSE` (folder `test/` tidak ikut). Setelah `npm install -g`, perintah `mcp-tmux-terminal` tersedia (`server.mjs` sudah memakai shebang `#!/usr/bin/env node`). Untuk Claude Code di Windows tetap disarankan path Node absolut seperti contoh di atas, supaya tidak bergantung pada versi Node yang aktif.
- **Salin langsung**: salin folder lalu `npm install` di tujuan.

## Berkontribusi
Issue dan pull request dipersilakan. Sebelum mengirim perubahan, jalankan `npm run check` dan `npm test`
(`npm test` butuh tmux/psmux dan ditujukan untuk Windows).

## Lisensi
[MIT](LICENSE) © 𝒲𝒾𝒿𝒶𝓎𝒶𝒹𝒾 𝒮𝒶𝓅𝓊𝓉𝓇𝒶
