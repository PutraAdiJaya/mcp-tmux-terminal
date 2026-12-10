# Repository Guidelines

## Project Structure & Modules

This is a small Node.js MCP server. `server.mjs` implements the MCP tools and tmux process handling; `format.mjs` cleans and limits command output. The `test/` directory contains `e2e.mjs` for server integration, `bench.mjs` for output-size comparisons, and `perf.mjs` for timing checks. `README.md` documents setup, behavior, and security assumptions. Dependencies are declared in `package.json` and locked in `package-lock.json`.

## Build, Test, and Development

- `npm install` installs dependencies (Node.js 18 or newer).
- `npm start` starts the MCP server over its configured stdio transport.
- `npm run check` runs Node syntax checks on `server.mjs` and `format.mjs`.
- `npm test` runs the end-to-end test; it requires a working tmux-compatible executable (psmux on Windows).
- `npm run bench` compares output formatting against fixtures; `npm run perf` measures local execution paths and may vary by machine.

## Coding Style & Naming

Use modern JavaScript modules (`.mjs`), two-space indentation, semicolons, and `const` by default. Use descriptive camelCase names for functions and variables, and keep tool names and their parameter schemas consistent between implementation and README. Keep process invocation argument-based (`execFile`) and avoid shell interpolation. `format.mjs` and `test/bench.mjs` use `format.mjs` exports directly; preserve those module contracts.

## Testing Guidelines

There is no separate test framework; tests are executable Node scripts in `test/`. Name new test scripts descriptively with the `.mjs` extension and add an npm script when they represent a repeatable workflow. Run `npm run check` and `npm test` for server changes; run the benchmark or performance script when changing output formatting or execution behavior. End-to-end tests depend on tmux/psmux being available.

## Commits and Pull Requests

The repository has no accessible Git history in this workspace, so no established commit convention can be confirmed. Use concise imperative commit subjects (for example, `Handle tmux startup timeout`). Pull requests should explain behavior changes, list validation commands and results, link related issues when available, and include README updates for user-facing configuration or tool changes.

## Security and Configuration

All terminal and SSH activity is intended to pass through tmux. Preserve input validation, avoid shell-based process execution, and do not add password handling. Keep machine-specific paths, credentials, and audit output out of commits; document configuration changes in `README.md`.
