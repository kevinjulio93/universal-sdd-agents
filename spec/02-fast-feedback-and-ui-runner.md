# 02 — Phase 2: Bounded Fast-Feedback & UI Verification Runner

- **Spec ID:** `SDD-EVOLVE-002`
- **Parent Architecture:** [00-architecture-and-roadmap.md](00-architecture-and-roadmap.md)
- **Depends On:** [01-context-and-guardrails.md](01-context-and-guardrails.md) (`feature-map.json` `uiRoutes`/`uiFlows`, guardrail check definitions)
- **Status:** `READY FOR IMPLEMENTATION`
- **Assigned Implementation Roles:** `backend-agent`, `frontend-agent` (independent verification by `code-review-agent`, `qa-agent`, `quality-gate-evaluator`)

---

## 1. Summary

Phase 2 eliminates the high-latency "blind writer -> orchestrator -> full gate -> repair" roundtrip by introducing:
1. **Bounded Verify Capability (`"verify": true`):** Grants writer roles in `core/roles.json` the ability to execute ONLY the pre-configured deterministic check wrapper (`node .sdd/scripts/verify.js`), while strictly keeping `"shell": false` and `"delegate": false`. `scripts/sync.js` compiles this into narrow per-harness allowlists/rules and updates `adapters/`.
2. **Bounded Fast-Feedback Runner (`scripts/verify.js`):** Executes only checks already declared in `.sdd/checks.json` (with `shell: false`, `safePath`, and `sessions.json` slot/worktree validation), writes ONLY `<run>/evidence/verify.<slot>.json` (never `G*.after.json`), and returns compact diagnostics. Includes an orchestrator fast-loop fallback (max 3 retries) for harnesses lacking narrow subagent verify execution.
3. **Generic Playwright UI Runner (`scripts/ui-check.js` + `core/templates/checks.ui.example.json`):** Integrable into `G3` and `verify.js`, consuming `.sdd/feature-map.json` (`uiRoutes`, `uiFlows`) or a configured Playwright test suite, supporting `--mode=verify|reproduce`, capturing `console.error`, `pageerror`, HTTP `>= 500` / unexpected `4xx`, assertion failures, and screenshots/traces into `<run>/evidence/`, and emitting `scripts/check.js --kind=diagnostics` compatible JSON.

---

## 2. Scope & Non-Goals

### 2.1 In Scope
- `core/roles.json` & `scripts/sync.js` validation + adapter compilation (`adapters/` regenerated via `npm run sync`)
- `core/references/harness-support.md`, `core/references/workflow.md`, `core/references/tooling.md`, `core/rules/AGENTS.md`, `core/skills/sdd-protocol/SKILL.md`, `core/skills/orchestrator/SKILL.md`, and writer skills/prompts (staying `< 60` lines in `core/agents/*.md`)
- `scripts/verify.js`
- `scripts/ui-check.js`
- `core/templates/checks.ui.example.json`
- Updates to `tests/adapters.test.js` (to reflect bounded writer verify allowlist) + new `tests/verify.test.js` and `tests/ui-check.test.js`

### 2.2 Non-Goals
- Granting arbitrary shell (`"shell": true`), arbitrary command flags, or delegation (`"delegate": true`) to writers or readers.
- Allowing `verify.js` to execute commands not declared in `.sdd/checks.json` or to satisfy/bypass formal `G0`–`G5` gate artifacts.
- Auto-installing Playwright (`npx playwright install`, `npm install playwright`) at runtime (`INV-05`).
- Creating detached git worktrees (implemented in Phase 3 `scripts/workspace.js`; Phase 2 accepts an optional `--worktree=<dir>` path validated against `sessions.json`).

---

## 3. Task List

| Task ID | Owner | Description | Dependencies | Affected Areas | Priority |
| --- | --- | --- | --- | --- | --- |
| `TASK-P2-01` | `backend-agent` | Add `"verify": true` to writer roles in `core/roles.json`; update `scripts/sync.js`, `adapters/`, `harness-support.md`, `AGENTS.md`, writer skills, and `tests/adapters.test.js`. | Phase 1 | `core/roles.json`, `scripts/sync.js`, `adapters/`, `core/references/harness-support.md`, `tests/adapters.test.js` | P0 |
| `TASK-P2-02` | `backend-agent` | Implement `scripts/verify.js`, document orchestrator fast-loop fallback (max 3 retries), and write `tests/verify.test.js`. | `TASK-P2-01` | `scripts/verify.js`, `core/skills/orchestrator/SKILL.md`, `core/references/workflow.md`, `tests/verify.test.js` | P0 |
| `TASK-P2-03` | `frontend-agent` / `backend-agent` | Implement `scripts/ui-check.js` and `core/templates/checks.ui.example.json`; write `tests/ui-check.test.js`. | Phase 1 (`feature-map.json`), `TASK-P2-02` | `scripts/ui-check.js`, `core/templates/checks.ui.example.json`, `tests/ui-check.test.js` | P0 |

---

## 4. Detailed Requirements

### 4.1 `TASK-P2-01`: Bounded `verify` Capability in `roles.json` and `sync.js`

1. **`core/roles.json` Schema Extension (`version: 1` preserved):**
   - Add `"verify": true` to all 6 writer roles (`spec-writer`, `backend-agent`, `frontend-agent`, `database-agent`, `ai-engineer`, `automation-integration-agent`), while keeping `"shell": false` and `"delegate": false`.
   - Readers (`software-architect`, `planner-agent`, `security-agent`, `code-review-agent`, `qa-agent`, `quality-gate-evaluator`) MUST have `"verify": false` (or omitted, treated as `false`), `"shell": false`, `"delegate": false`.
   - Coordinator (`orchestrator`) keeps `"shell": "validation"`, `"delegate": true` (and `verify` omitted/false since it already holds validation shell).
   - `registry()` in `scripts/sync.js` MUST validate:
     - `role.verify === undefined || typeof role.verify === 'boolean'`
     - If `role.kind === 'reader'` and `role.verify === true`, throw `Invalid role: <name>` (readers NEVER verify via bash).
     - Existing invariant `(role.kind !== 'coordinator' && (role.shell || role.delegate))` remains strictly enforced.

2. **Adapter Compilation in `scripts/sync.js`:**
   - **OpenCode (`openCodePermissions(role)`):**
     - When `role.kind === 'writer'` and `role.verify === true`:
       ```js
       permission.bash = { '*': 'deny', 'node .sdd/scripts/verify.js *': 'allow' };
       ```
     - When `role.kind === 'reader'` or `!role.verify`: `permission.bash` remains `undefined` (denied by `'*': 'deny'`).
     - In global deployment (`scripts/deploy.js`, `global: true`), if `node .sdd/scripts/verify.js *` is inside OpenCode agent frontmatter, `deploy.js` rewrites `.sdd/` -> `${target}/.sdd/global/` in `.md` files automatically, so global OpenCode agents allow `node ${target}/.sdd/global/scripts/verify.js *`.
   - **Claude Code (`claude-code/agents/<name>.md`):**
     - When `role.kind === 'writer'` and `role.verify === true`:
       - `tools` includes `'Bash(node .sdd/scripts/verify.js:*)'` (in addition to `['Read', 'Glob', 'Grep', 'WebFetch', 'Skill', 'Edit', 'Write']`).
       - `disallowedTools` is `['NotebookEdit', 'Agent', 'Task']` — bare `'Bash'` is NOT placed in `disallowedTools` because Claude Code `disallowedTools` overrides `tools` patterns, whereas bare `'Bash'` is already excluded from the `tools` allowlist! (Document this explicitly in `capabilities.json` and `harness-support.md`).
     - When `role.kind === 'reader'` (or `!role.verify`): `disallowedTools` keeps `['NotebookEdit', 'Edit', 'Write', 'Bash', 'Agent', 'Task']`.
   - **Cursor / Windsurf / Antigravity:**
     - `capabilities.json`: include `"verifyCommand": "node .sdd/scripts/verify.js"` in limitations/capabilities metadata and document in `limitations[]` that bounded verify execution is procedural/advisory in these harnesses and falls back to orchestrator fast-loop when subagent execution is unavailable.
     - Antigravity `advertised`: add `'verify (node .sdd/scripts/verify.js only)'` for writer roles with `verify: true`.
     - Cursor `.cursor/rules/00-quality-gates.mdc`, Windsurf `rules/sdd.md`, Antigravity `rules/sdd.md`: include the procedural rule that writers may only invoke `node .sdd/scripts/verify.js` (never general shell or `gate.js`).
   - **Existing Test Update (`tests/adapters.test.js`):**
     - Update writer bash assertions in `tests/adapters.test.js` to assert:
       - `permission.bash` for writers equals `{ '*': 'deny', 'node .sdd/scripts/verify.js *': 'allow' }` (never `'allow'` or `'ask'`).
       - Claude Code writers have `'Bash(node .sdd/scripts/verify.js:*)'` in `tools`, do NOT have bare `'Bash'` in `tools`, and keep `'Agent'`, `'Task'`, `'NotebookEdit'` in `disallowedTools`.
       - Reader invariants remain unchanged (`permission.bash === undefined`, `'Bash'` in `disallowedTools`).

### 4.2 `TASK-P2-02`: `scripts/verify.js` & Orchestrator Fast-Loop Fallback

1. **Purpose:** Allow a writer (or orchestrator fallback) to run a fast, bounded subset of checks already declared in `.sdd/checks.json` during implementation, without modifying `G*.before.json` / `G*.after.json` or allowing arbitrary commands.
2. **Pure Import Rule:** `require('./scripts/verify')` has zero side effects. Export `{ verify }`.
3. **CLI Contract:**
   ```text
   node .sdd/scripts/verify.js --run=<run-dir> --slot=<owner-slot> --config=<checks.json> [--checks=<id1,id2>] [--gates=<G1,G3>] [--worktree=<dir>] [--max-diagnostics=<n>]
   ```
   - Allowed flags (`parseArgs`): `['run', 'slot', 'config', 'checks', 'gates', 'worktree', 'max-diagnostics']`.
   - Defaults: `--gates=G1` (if `--checks` is not specified); `--max-diagnostics=25` (positive integer `1..200`).
4. **Validation Rules (Fail-Closed -> `BLOCKED`, exit 1):**
   - Load `--run` via `loadRun(run)`.
   - Validate `--slot` is non-empty (`^[a-zA-Z0-9_-]+$`).
   - Validate `<run>/sessions.json` exists, `sessions.json.runId === run.manifest.runId`, and at least one registered writer session entry matches `slot === <slot>` (rejecting `reader` roles!).
   - If `--worktree` is supplied:
     - Resolve `fs.realpathSync(worktree)` and verify it is NOT a symlink escape and matches the `worktree` path recorded on the matching `slot` entry in `sessions.json`. (If no `worktree` is recorded for that slot in `sessions.json`, reject as `BLOCKED`).
     - Execution `root` becomes that verified worktree directory (otherwise `run.manifest.root`).
   - Validate `--config` via `configFor(configPath)` from `scripts/lib/gates.js` (must be inside `run.manifest.root` or `--worktree` or `.sdd/` via `safePath` check on the config path relative to `run.manifest.root` if relative; absolute paths inside `run.manifest.root` or `.sdd/` allowed).
   - Select target checks ONLY from `config.gates[g].checks` where `g` is in `--gates` (subset of `['G0', 'G1', 'G2', 'G3', 'G4']` — never `G5`) and `config.gates[g].applicable === true`.
   - If `--checks` is provided, every requested check ID MUST exist in the selected gates; unknown check IDs cause `BLOCKED` (never silently ignored).
   - Validate every check `cwd` with `safePath(executionRoot, check.cwd || '.')`.
5. **Execution & Output:**
   - Executes each selected check via `spawnSync(check.command[0], check.command.slice(1), { cwd, encoding: 'utf8', timeout: check.timeoutMs ?? 120000, maxBuffer: 16 * 1024 * 1024, shell: false, env: { ...process.env, SDD_RUN: run.directory, SDD_ROOT: executionRoot, SDD_PHASE: 'verify', SDD_SCOPE_DIGEST: scopeDigest, SDD_RUN_ID: run.manifest.runId, SDD_SLOT: slot } })`.
   - Note on `check.js`: When `.sdd/checks.json` wraps `scripts/check.js`, `check.js` accepts `SDD_PHASE=verify` (it only checks `Boolean(env.SDD_PHASE)`).
   - **Evidence Persistence:** Writes ONLY `<run>/evidence/verify.<slot>.json` via `writeJson()`. NEVER touches `G*.before.json`, `G*.after.json`, `review.*.json`, `baseline.json`, or `sessions.json`.
   - **Artifact & Stdout Compact Schema:**
     ```json
     {
       "version": 1,
       "kind": "sdd-verify",
       "runId": "<uuid>",
       "slot": "<slot>",
       "executionRoot": "<realpath>",
       "configDigest": "<sha256>",
       "status": "PASS | FAIL | BLOCKED",
       "startedAt": "<iso>",
       "finishedAt": "<iso>",
       "checks": [
         {
           "gate": "G1",
           "id": "static",
           "status": "PASS | FAIL | BLOCKED",
           "exitCode": 0,
           "durationMs": 412,
           "diagnosticCount": 2,
           "truncated": false,
           "diagnostics": [
             { "file": "src/a.ts", "line": 10, "rule": "...", "severity": "error", "message": "..." }
           ],
           "summary": "2 diagnostics (0 truncated)"
         }
       ]
     }
     ```
   - For `exit-code` checks that exit non-zero, `diagnostics` includes up to 10 tail lines of stderr/stdout in `summary` and marks check `FAIL` (or `BLOCKED` on spawn `error`/signal/timeout).
   - Exit code: `0` if `status === 'PASS'`; `1` if `status === 'FAIL'` or `'BLOCKED'`.
6. **Orchestrator Fast-Loop Fallback (Procedural Rule):**
   - Document in `core/skills/orchestrator/SKILL.md` and `core/references/workflow.md`:
     - On harnesses where writers cannot execute `node .sdd/scripts/verify.js` directly (e.g., Cursor, Windsurf, Antigravity, or when parent policy denies subagent Bash), the writer returns changes + proposed check IDs, and `orchestrator` runs `node .sdd/scripts/verify.js` in a fast feedback loop up to **3 retries max** before escalating or proceeding to full `gate.js` + independent review.
     - Passing `verify.js` NEVER substitutes for `gate.js --phase=after` or independent reviews.

### 4.3 `TASK-P2-03`: Generic Playwright UI Runner (`scripts/ui-check.js`) & Template

1. **Purpose:** Provide a generic, zero-magic UI verification & reproduction runner usable both as a `G3` `json` diagnostic check (via `check.js --kind=diagnostics` or direct `format: "json"` check) and inside `scripts/verify.js`.
2. **Pure Import Rule:** `require('./scripts/ui-check')` has zero side effects. Export `{ runUiCheck, buildDiagnostics }`.
3. **CLI Contract:**
   ```text
   node .sdd/scripts/ui-check.js --base-url=<url> --mode=verify|reproduce [--feature-map=<path>] [--feature=<id>] [--suite=<playwright-cmd-json-or-spec>] [--out=<evidence-dir>] [--timeout-ms=<ms>] [--headless=true|false]
   ```
   - Allowed flags (`parseArgs`): `['base-url', 'mode', 'feature-map', 'feature', 'suite', 'out', 'timeout-ms', 'headless']`.
   - Environment provenance (supplied by `gate.js` / `verify.js` / `check.js`): `SDD_RUN`, `SDD_ROOT`, `SDD_RUN_ID`, `SDD_SCOPE_DIGEST`, `SDD_PHASE`.
   - If `SDD_RUN`, `SDD_RUN_ID`, `SDD_SCOPE_DIGEST`, `SDD_PHASE` are absent when invoked outside `gate.js`/`verify.js`, default `out` to `--out` (required in standalone mode) and populate `runId`/`scopeDigest`/`phase` from env or `null`/explicit `'standalone'` only when `--out` is passed; when `SDD_RUN_ID` is present (gate/verify mode), echo exact `runId`, `scopeDigest`, and `phase`.
4. **Input & Execution Modes:**
   - **Pre-flight Dependency Check (`INV-05`):** Resolves Playwright from consumer project (`require.resolve('playwright', { paths: [root, process.cwd()] })` or `@playwright/test` CLI in `node_modules/.bin/playwright`). NEVER downloads browsers or installs packages. If Playwright or Chromium executable is missing, outputs `{ "toolStatus": "BLOCKED", "reason": "Playwright not installed in consumer project", "runId": ..., "scopeDigest": ..., "phase": ... }` and exits `1`.
   - **URL Validation:** `--base-url` MUST be `http://` or `https://`. Reject non-HTTP(S) schemes (`file://`, `javascript:`).
   - **Target Resolution:**
     - If `--suite=<spec-path>` is given: validates `<spec-path>` via `safePath(root, spec)` and executes Playwright test runner with `--reporter=json` (`shell: false`), capturing JSON test failures, attachments, and traces.
     - Else reads `--feature-map` (defaults to `.sdd/feature-map.json` via `safePath(root, ...)`), extracts `uiRoutes` and `uiFlows` (filtered by `--feature=<id>` if provided). If neither `--suite` nor any `uiRoutes`/`uiFlows` exist, returns `toolStatus: "BLOCKED"` with explicit reason `"No uiRoutes, uiFlows, or --suite configured"`.
   - **Modes:**
     - `--mode=verify`: Visits each configured `uiRoute` (checking HTTP status matches `expectedStatus ?? 200`, `readySelector` if specified, zero `console.error`, zero `pageerror`, zero HTTP `>= 500` or unexpected `>= 400` responses on same-origin assets/APIs) and executes each `uiFlow` (`goto`, `fill`, `click`, `waitForSelector`, `expectText`, `expectUrl`). Captures screenshot + trace only on failure (or if configured).
     - `--mode=reproduce`: Runs the failing route/flow with Playwright tracing (`screenshots: true, snapshots: true`) enabled unconditionally and always saves screenshot (`ui-<id>-reproduce.png`) + trace (`ui-<id>-trace.zip`) into `<run>/evidence/` (or `--out`) to aid bug diagnosis.
5. **Diagnostic Output Contract (100% compatible with `scripts/check.js --kind=diagnostics` and `scripts/lib/gates.js`):**
   - Outputs a single JSON object to stdout:
     ```json
     {
       "complete": true,
       "runId": "<SDD_RUN_ID>",
       "scopeDigest": "<SDD_SCOPE_DIGEST>",
       "phase": "<SDD_PHASE>",
       "source": "ui-check",
       "artifacts": {
         "screenshots": ["evidence/ui-auth-login-fail.png"],
         "traces": ["evidence/ui-auth-login-trace.zip"]
       },
       "diagnostics": [
         {
           "file": "src/routes/login.tsx",
           "line": 1,
           "rule": "ui-console-error | ui-pageerror | ui-http-5xx | ui-http-4xx | ui-assertion-failed",
           "severity": "error",
           "message": "HTTP 500 on POST /api/login",
           "fingerprint": "<sha256-contextFingerprint>",
           "route": "/login",
           "flowId": "login-submit",
           "evidence": "evidence/ui-auth-login-fail.png"
         }
       ]
     }
     ```
   - `file` defaults to the first mapped source file from `feature-map.json` for that feature (or `feature-map.json` / `suite` path) validated via `safePath(root, file)` so `gates.js::diagnostics()` always resolves a valid root-relative path.
   - `fingerprint` is computed deterministically via `contextFingerprint` (or `hash(JSON.stringify([rule, route, message]))` — NOT volatile timestamps or UUIDs) so `before`/`after` debt classification in `gates.js` works identically to Semgrep/Spectral!
   - Exit code: `0` if `diagnostics.length === 0`, `1` if `diagnostics.length > 0` (matching `check.js` `[0, 1]` contract) or `1` with `toolStatus: "BLOCKED"` on setup/runtime failure.

4. **`core/templates/checks.ui.example.json`:**
   - Must pass `configFor()` from `scripts/lib/gates.js`.
   - Declares `G0`–`G4` with `G3` containing a concrete `ui-verify` check invoking `["node", ".sdd/scripts/check.js", "--kind=diagnostics", "--", "node", ".sdd/scripts/ui-check.js", "--base-url=http://127.0.0.1:3000", "--mode=verify", "--feature-map=.sdd/feature-map.json"]` and `acceptance: ["AC-UI-01"]`, `requiredReviews: ["qa-agent"]`.

---

## 5. Security & Safety Invariants

- Writers NEVER gain general shell execution (`shell: false`, `delegate: false` preserved in `roles.json`).
- `verify.js` validates `sessions.json` slot ownership and check existence in `.sdd/checks.json` before spawning any command; it never accepts raw shell strings or ad-hoc commands from CLI arguments.
- `verify.js` NEVER writes `G*.before.json`, `G*.after.json`, or `review.*.json`.
- `ui-check.js` writes screenshots/traces ONLY inside `<run>/evidence/` (or explicit `--out` validated via `safePath`), strips credentials from URLs before logging/fingerprinting, and never auto-downloads Playwright or browsers.

---

## 6. Acceptance Criteria

- **`AC-P2-01` (Roles & Sync):** `core/roles.json` sets `"verify": true` on all 6 writer roles while keeping `shell: false` and `delegate: false`; readers cannot have `verify: true`; `scripts/sync.js` generates narrow bash permissions for OpenCode and Claude Code and procedural docs/`capabilities.json` for Cursor/Windsurf/Antigravity. `npm run sync` and updated `tests/adapters.test.js` pass.
- **`AC-P2-02` (`verify.js`):** `scripts/verify.js` executes declared checks with `shell: false`, rejects unregistered slots, mismatched `--worktree`, unknown check IDs, or G5 requests with `BLOCKED` (exit 1), writes only `<run>/evidence/verify.<slot>.json`, truncates diagnostics cleanly to `--max-diagnostics`, and never writes `G*.after.json`.
- **`AC-P2-03` (Orchestrator Fallback):** `core/skills/orchestrator/SKILL.md` and `core/references/workflow.md` define the max-3-retry orchestrator fast-loop fallback for advisory harnesses.
- **`AC-P2-04` (`ui-check.js`):** `scripts/ui-check.js` handles `--mode=verify` and `--mode=reproduce`, returns `toolStatus: "BLOCKED"` when Playwright or routes/suite are missing (without auto-downloading), captures `console.error`, `pageerror`, HTTP `>= 500`/unexpected `4xx`, assertion failures, and artifacts into `<run>/evidence/`, and produces output accepted cleanly by `check.js --kind=diagnostics` and `gates.js::executeGate()`.
- **`AC-P2-05` (`checks.ui.example.json`):** `core/templates/checks.ui.example.json` passes `configFor()` validation in unit tests.

---

## 7. Testing Strategy

1. **`tests/adapters.test.js`:** Update writer bash assertions for `verify: true`; verify readers keep `bash` denied/undefined; verify `sync.js` rejects `kind: "reader"` with `verify: true`.
2. **`tests/verify.test.js`:**
   - Pure-import check.
   - Mocked/real child checks from `.sdd/checks.json` writing `<run>/evidence/verify.<slot>.json` (`PASS` and `FAIL` cases) and confirming `G*.after.json` is untouched.
   - Rejections (`BLOCKED`): unregistered slot, reader slot, `--worktree` mismatch against `sessions.json`, unknown check ID, `--gates=G5`, path escape.
   - Diagnostic truncation (`--max-diagnostics=2`).
3. **`tests/ui-check.test.js`:**
   - Pure-import check.
   - Missing Playwright -> `toolStatus: "BLOCKED"` with exit code `1`.
   - Missing routes/suite -> `toolStatus: "BLOCKED"` with exit code `1`.
   - Mocked Playwright runner / local `http.createServer` test verifying diagnostic normalization (`console.error`, `pageerror`, `500`, `404`), `reproduce` artifact creation, deterministic `fingerprint`, and end-to-end compatibility with `scripts/check.js --kind=diagnostics` inside `executeGate()`.
   - Validate `core/templates/checks.ui.example.json` via `configFor()`.

---

## 8. Decision

`READY FOR IMPLEMENTATION`
