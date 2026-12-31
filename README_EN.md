# Backlog Desk

[![NPM Publish](https://github.com/huazie/backlog-desk/actions/workflows/publish.yml/badge.svg)](https://github.com/huazie/backlog-desk/actions/workflows/publish.yml) [![npm version](https://img.shields.io/npm/v/backlog-desk.svg?style=flat&logo=npm)](https://www.npmjs.com/package/backlog-desk) [![Node version](https://img.shields.io/badge/node-%3E%3D18-green?style=flat&logo=node.js)](https://nodejs.org/) [![license](https://img.shields.io/badge/license-MIT-orange)](https://github.com/huazie/backlog-desk/blob/main/LICENSE) [![GitHub Repo stars](https://img.shields.io/github/stars/huazie/backlog-desk?style=flat)](https://github.com/huazie/backlog-desk/stargazers)

A zero-dependency local workbench that reads the backlog files in each project's Agent memory directory and tracks improvement progress automatically in both directions.

[中文说明/Chinese Documentation](README.md)

## Quick Start

```bash
# Option 1: run directly with npx (no installation needed)
npx backlog-desk

# Option 2: install globally and use the bdesk command (starts with no arguments)
npm i -g backlog-desk
bdesk                 # equivalent to bdesk start

# Option 3: run without installing, directly inside the backlog-desk project directory
cd backlog-desk
npm start                # dev mode: data directory = repo root, config read from config/workbench.json
node bin/cli.js start    # run the project's CLI directly: data directory = ~/.backlog-desk, equivalent to bdesk start
```

Open `http://127.0.0.1:8787` in your browser. By default it only listens on `127.0.0.1` and is never exposed externally; it stops when the terminal closes.

For first use it is recommended to generate the user-level config first (defaults to `~/.backlog-desk/`); it also starts without it, but the project list will be empty:

```bash
bdesk init                         # generate an empty config template, then register projects in the "Project Config" page
bdesk init --from ./my-config.json # import from an existing config
bdesk doctor                       # health check: project paths, backlog files, config and port conflicts
bdesk stop                         # gracefully stop the desk via the data directory's PID file (or locate by --port)
bdesk demo                         # copy the sanitized example to a temp directory and start (8788); demo/ inside the package is read-only
bdesk skill                        # install the collaboration convention skill for the current project by agent (default workbuddy); Agent sessions load it automatically
bdesk skill --all                  # install to every connected Agent's project-level skills directory at once
```

## Commands

| Command | Description |
|---|---|
| `bdesk [start]` | Start the workbench (default command; `127.0.0.1:8787`, `Ctrl+C` to stop); writes `bdesk.pid` into the data directory on startup |
| `bdesk stop` | Stop the workbench: prefers the data directory's `bdesk.pid` for a graceful stop (`--port N` can locate it by listening port; Windows uses `taskkill /T`, POSIX sends `SIGTERM` then `SIGKILL` on timeout); reports if it is not running |
| `bdesk init` | Generate user-level config; does not overwrite an existing one |
| `bdesk doctor` | Health check: project paths, backlog files, config and port conflicts |
| `bdesk demo` | Copy the sanitized example to a temp directory and start (8788, package directory read-only, real memories untouched) |
| `bdesk skill` | Install the "Backlog Collaboration Convention" skill by agent: default `--agent workbuddy`, installs to the current project's `.workbuddy/skills/bdesk-collab/`; `--all` batch-installs/uninstalls every adapter that declares `skillDir` (mutually exclusive with `--agent`; with `--all`, `--dir` acts as a parent directory and each agent lands in `<DIR>/<skillDir>/skills/bdesk-collab/`); `--global` installs to user level `~/.workbuddy/skills/`; `--force` overwrites (i.e. updates to the current template version); `--uninstall` removes it (located by `--agent` / `--all` / `--global` / `--dir`, deletes only the `bdesk-collab` directory and leaves other skills untouched). Template layering: the generic `skill/SKILL.md` uses `{{AGENT}}` / `{{SKILLS_DIR}}` / `{{HOME_SKILLS_DIR}}` / `{{MEMORY_DIR}}` placeholders, injected with actual paths per agent at install time with the generic body unchanged; `skill/<agent>/SKILL.md` is an optional per-agent customized override |
| `bdesk help` | Show full help (equivalent to `-h` / `--help`) |
| `bdesk --version` | Show version (equivalent to `-v`) |

> Adding support for a new agent: adapters are config-driven (single source of truth) — add an adapter with a `skillDir` field (skills root dir name, e.g. `.claude`) via the "Agent Config" drawer or the `agents` section of `config`, and `bdesk skill --agent <name>` works right away (template paths and memory notes are injected automatically via `skillDir` / `memoryHint` / `memoryDir` placeholders with the generic body untouched; create `skill/<agent>/SKILL.md` to override the whole body for a specific agent). Same-name adapters in the user-level config override the built-in ones field by field.
>
> **Auto-sync on startup**: a historical user's `config.json` is a snapshot of the built-ins taken at install / `bdesk init` time — adapters added by newer releases won't appear automatically. On startup the server merges any missing built-in adapters from `default.json` in an **add-only** manner (existing entries may be user-customized and are never touched; built-ins removed upstream are not deleted either). The console prints what was added.

### Built-in adapters

| Agent | Project-level skills dir | Default memory dir | Dispatch command (headless) |
|---|---|---|---|
| workbuddy | `.workbuddy/skills/` | `.workbuddy/memory/` | no public headless CLI, left empty |
| trae | `.trae-cn/skills/` (CN edition, observed) | user-level `.trae-cn/memory/projects/<project-key>/` (the key is generated by Trae from the project path; cross-project preferences live in its sibling `user_profile.md`) | no public headless CLI, left empty |
| qoder | `.qoder/skills/` (plugin skills are IDE-versioned; `.qoder/skills/` only hosts the collaboration convention skill) | user-level `~/.qoder/projects/<project-key>/memory/` (the key is encoded from the project path: drive colon and path separators replaced with hyphens, no hash suffix; cross-project memory lives in the parent `~/.qoder/memory/`) | no public headless CLI, left empty |
| codearts | `.codeartsdoer/skills/` (personal-level skills in `~/.codeartsdoer/skills`) | user-level `~/.codeartsdoer/memory/<project-key>/` (the key is encoded from the project path: drive colon and path separators replaced with hyphens, observed `E:\fleaworkspace\flea-framework` → `E--fleaworkspace-flea-framework`; personal-level memory lives in the `~/.codeartsdoer/codearts-data/opencode.db` SQLite database, not managed by the desk) | no public headless CLI, left empty |
| dsh | `.dsh/skills/` | **empty = memory dir is the project memory root itself** | no documented stdin, left empty |
| claude | `.claude/skills/` | user-level `~/.claude/projects/<project-key>/memory/` (auto memory; the key is encoded from the git repo path) | `claude -p < {{PROMPT_FILE}}` |
| codex | `.codex/skills/` | user-level `~/.codex/memories/` (Codex Memories layer) | `codex exec --sandbox workspace-write - < {{PROMPT_FILE}}` (Windows support is experimental) |

> claude / codex dispatch commands bypass interactive approval by default (changes apply automatically) — only enable `autoDispatch` on trusted projects; codex requires the workspace-write sandbox to edit files.
> **dsh memory paths depend on the memory plugin** and have no fixed value — point the project's "memory root (memoryRoot)" to the actual memory directory of the plugin in use (paths outside the project root are supported): dsh-memory-palace uses `.deepseek-harness/` inside the project, dsh-persist uses `~/.dsh-memory/projects/<key>/`, dsh-workspace-memories defaults to `~/.dsh/workspace-memory/<workspace>/` (configurable to `.dsh/memory/` inside the project). `syncFile` must match the plugin's memory file name (e.g. `memory.md` for dsh-persist).
> Installed skill copies from older template versions need a `bdesk skill --force` refresh (add `--global` for user level) after template upgrades.

## Common Options

| Option | Description |
|---|---|
| `--port N` | Port for `start` / `demo` (default 8787 / demo 8788; precedence `--port` > `PORT` > config `port`); for `stop`, locates the process listening on that port |
| `--host H` | Bind address for `start` (default `127.0.0.1`; when the port comes from `PORT` and `--host` is not passed, defaults to `0.0.0.0`) |
| `--config FILE` | Specify the config file (`start` / `stop` / `doctor`) |
| `--data-dir DIR` | Specify the data directory (`start` / `stop` / `init` / `doctor`; defaults to `~/.backlog-desk/`, also settable via the `BACKLOG_HOME` env var) |
| `--from FILE` | `init`: import from an existing config (relative project paths are expanded to absolute paths based on the current directory) |
| `--force` | `init`: overwrite an existing config |
| `--help` / `-h` | Show full help |
| `--version` / `-v` | Show version |

Environment variables: `PORT` sets the `start` port (only when the port is actually taken from `PORT` and `--host` is not passed does it default to binding `0.0.0.0`; an explicit `--port` still listens on loopback only), and `BACKLOG_HOME` sets the data directory; precedence and defaults are shown in the table above.

> Omitting `start` also works: `bdesk` (no arguments) and `bdesk --port 9000` (options only) are both equivalent to `bdesk start`, except for `--help` / `-h` / `--version` / `-v`. Unknown commands also print help, but exit with code 1.

The full command-line reference is always available via `bdesk help`.

## Data & Privacy

- **The single source of truth is always each project's own memory files** (the marked block in `改造清单.md`); nothing is copied or stored centrally.
- A globally installed `bdesk` never writes to the package directory: runtime artifacts (config copies, `history.jsonl`, pre-write backups, and the `bdesk.pid` written on startup and removed on exit) all land in `~/.backlog-desk/`; `npm start` dev mode writes to the repository root instead; `bdesk demo` copies the example into the system temp directory before calibrating, likewise never writing to the package directory.
- `demo/` inside the package is a sanitized fictional example for demonstration only; the npm package contains no real project memories.

## Backlog File Format

The workbench reads and writes only the marked block of `改造清单.md` in each project's memory directory; content outside the block is preserved as-is:

```markdown
<!-- backlog:begin -->
| id | priority | status | title | note | updated |
| --- | --- | --- | --- | --- | --- |
| 1 | P1 | todo | Example item | Notes | 2026-11-09 |
<!-- backlog:end -->
```

`priority` = `P0`~`P3`; `status` = `todo` / `doing` / `done` / `removed`; `updated` is `YYYY-MM-DD`. Page changes are written back to the file immediately, with a status mirror maintained in `MEMORY.md` and decision notes appended to the daily log.

## Task Card Dispatch

Besides manually copying task card instructions (generated when an item is added or moves to "in progress") into an Agent session, the workbench can dispatch them directly to the bound Agent via a command template:

**1. Configure the dispatch command on the adapter**: "Agent Config" → the `dispatchCommand` field of the adapter card. Placeholders are substituted at execution time:

| Placeholder | Description |
|---|---|
| `{{PROMPT_FILE}}` | **Required**. Full path to the temp file holding the task card prompt; all instructions are inside |
| `{{PROJECT_ROOT}}` | Optional. The project root directory |
| `{{MEMORY_DIR}}` | Optional. The project memory directory |

The command must run the Agent in headless (non-interactive) mode and read instructions from the file (redirection is the most reliable), e.g.:

```bash
claude -p < {{PROMPT_FILE}}
```

Empty = the adapter does not support dispatch (e.g. workbuddy has no headless CLI) and task cards are only generated for manual copying; when non-empty, validation requires `{{PROMPT_FILE}}` to be present.

**2. Enable auto dispatch on the project**: check "Auto Dispatch" on the project card. **Off by default** — auto dispatch grants the Agent unattended code changes, so it must be explicitly opted in; it cannot be enabled while the adapter has no dispatch command.

**3. Runtime behavior** (defaults, no configuration needed):

- The dispatch process runs in the project root; at most one per project at a time, further task cards queue up;
- Killed with the whole process tree after a 30-minute timeout;
- Prompt and stdout/stderr go to `dispatch-logs/` in the data directory, viewable via "Dispatch Log" on the task card;
- Exit code 0 → card marked "dispatched"; failure or timeout → back to pending with the reason shown, retryable;
- Once the Agent marks the backlog item `done`, the task card closes automatically.

## List Self-Audit

The workbench periodically compares the commit-trace wording in backlog notes against the actual git repository state (server-side `/api/verify-commits`; git calls run in a dedicated isolated worker that self-terminates on repeated failures and is respawned by the server), rendering badges and warning icons per row across six conclusion types:

| Conclusion | Trigger | Handling |
|---|---|---|
| False claim | note says "pushed / in remote / pushed to remote" but the commit is actually not pushed | Warning only; confirm dialog intercepts on edit-save |
| Invalid trace | The traced hash does not exist in the repository | Badge turns warning color (typo or false record) |
| Lag | A remote commit message already references `(#N)`, or the row's hash is actually pushed, while the row status / note hasn't caught up | **The only auto-fix type**: wording is backfilled to "pushed" per git facts, with a dedicated log trace |
| Status regression | A pushed row is changed back to todo / in progress | Warning only (never auto-restores `done`, to avoid killing intentional reopens) |
| Cross-repo trace | The change happened in another repo: the hash is probed against other projects' roots, the parent-repo chain and sibling repos in turn | Neutral notice "a commit of another repo, the trace is genuine" |
| Wording contradiction | Mutually exclusive status words coexist within one 80-char window (e.g. "pushed not pushed") | Separate warning; when the hash is actually pushed, stale words are removed and punctuation repaired automatically |

Auto-fix only walks the "fact is one-way certain" safe subset: lag backfills per git facts, contradiction removes stale words (never downgrades by deleting "pushed"; false claims are always left to humans); the wording dictionaries (claim words and negative variants: not / pending / haven't / not yet pushed etc.) live in one unified place — extending words means editing one spot.

**Manual audit**: the ⟳ button on a project row clears that project's frontend conclusions and the server's three caches (verdicts / remote commit set / cross-repo), then re-tests immediately; a toast summarizes "N warnings (per-type counts)" or "all consistent" — mid-run differences like a push from another machine, remote rewrites or note edits don't have to wait for cache expiry.

**Switches & interval** ("Tracking" drawer; project-level config fields of the same names override the globals):

- `autoAudit` auto audit: on by default; when off only manual ⟳ remains, and lag backfill stops with it;
- `auditIntervalSec` audit interval: 30~600 seconds, default 60 (the lower bound aligns with the server's 30-second verdict cache; smaller values just re-fetch cached results).

Audit is disabled automatically in demo mode and file:// static builds.

## Cross-Platform

Supports Windows / Linux / macOS with Node ≥ 18; CI runs the same 198 regression checks on 3 systems × 4 Node versions (18 / 20 / 22 / 24).

- Paths consistently use `path.join` / `path.resolve`; `~/` expansion detects the separator per platform, and absolute paths in configs are validated in both POSIX and Windows forms.
- When writing memory files back, the **original file's CRLF / LF style is preserved** — a Windows CRLF backlog is never converted into mixed line endings; content outside the block is preserved byte for byte.
- File watchers are registered per directory without `recursive`, avoiding `ERR_FEATURE_UNAVAILABLE_ON_PLATFORM` on Linux; temp directory deletion includes retries for Windows file handles.
- Repository text is normalized to LF by `.gitattributes` to keep shebangs from being written as CRLF; `bdesk demo` copies its example to the system temp directory before calibrating, and `demo/` inside the package stays read-only.

## Local Development

```bash
cd <this repository root>
npm start            # dev mode: data directory = repo root, config read from config/workbench.json
BACKLOG_HOME=. npm start   # equivalent, with the data directory set explicitly
```

`config/workbench.json` is machine-private config (git-ignored, not shipped in the npm package); write project paths relative to the repo root as `../project-name` and the server resolves them against the package directory regardless of the working directory at startup; on a new machine just keep the sibling directory structure — no drive letters to change. When importing with `bdesk init --from`, relative paths are expanded to absolute paths, so the user-level config does not depend on the directory you start `bdesk` from.

Verification (recommended: one command, no server needed in advance):

```bash
npm test
```

`npm test` creates two sanitized fixture projects in the system temp directory, starts an isolated service, runs the four regression suites in order (40 + 40 + 37 + 81 checks, the last one being the audit regression), then shuts the service down and deletes the temp directory — no real project memories are read or written.

Local verification against real projects (requires `npm start` first; temporarily modifies the project list registered in `config/workbench.json` and restores it from a snapshot afterwards):

```bash
npm run test:local         # equivalent to running tests/smoke.js, sync-check.js, track-check.js and audit-check.js in order
```

All four scripts automatically restore the config, `history.jsonl` and temp directories afterwards, leaving no verification traces.

## Features

| Feature | How to use |
|---|---|
| Switch project | Click in the left project bar; double-click a project card to edit |
| Project config | "Project Config" button at the top, fill in `projectRoot` / `memoryRoot` / Agent adapter (supports `~/` paths) |
| Configure other agents | "Agent Config" at the top → "Add Adapter" at the drawer's top-right; each adapter card is edited independently, the header "Save" commits only that card and keeps the drawer open; click a card header to collapse/expand; deleting a card "×" asks for confirmation (not allowed when the adapter is used by a project or is the last one; unsaved new cards are removed directly) → fill in `memoryDir` / `backlogFile` / `contextFiles` / `syncFile` / `dailyFile` / `skillDir` (skills root dir name; when set, `bdesk skill --agent <name>` can install, empty = not supported) / `dispatchCommand`, then select it in a project |
| Add backlog item | Fill in title, priority and notes above the table → "Add" |
| Change priority / status / text | Use dropdowns or inputs in the table; saved and written back on blur |
| Remove backlog item | "Remove" = mark `removed` and keep the decision record; "×" = delete permanently (double confirmation, with pre-write backup) |
| Filter | Search box + priority + status dropdowns |
| Memory quick view | The right side shows the full `MEMORY.md`, recent log titles and the log tail; the "Sync" button calibrates once against the current backlog |
| Auto refresh | File changes in the memory directory refresh the workbench automatically (SSE main channel + 10s polling fallback); typing in the table is never interrupted |
| Drift indicator | A banner above the table shows "backlog and mirror consistent / needs calibration / no baseline", with one-click calibration |
| Pending task cards | Generated when an item is added or moves to "in progress"; click "Copy Instructions" and paste into an Agent session, "Done" closes the card; adapters with a dispatch command can execute cards automatically (see "Task Card Dispatch" below), and task cards carry a dispatch status badge with "Dispatch Now" and "Dispatch Log" actions |
| Audit badges | done / todo / doing rows are periodically compared between the note trace and git facts, rendering six conclusion badges (false claim / invalid / lag / regression / cross-repo / wording contradiction); lag and contradiction auto-fix within the safe subset (see "List Self-Audit") |
| Manual audit | The ⟳ button on a project row: clears frontend conclusions and the server's three caches and re-tests immediately, with a toast summary of per-type warnings |
| Tracking settings | "Tracking" at the top → four switches (auto refresh / auto calibrate / auto audit / generate task cards) + audit interval input (30~600 seconds) + the current number of watched directories and alerts; project-level config fields of the same names override the globals |
