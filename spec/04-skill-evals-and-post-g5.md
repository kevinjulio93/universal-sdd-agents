# 04 — Phase 4: Skill Evals, G5 Summary, Post-Run Loop, and Installer

- **Spec ID:** `SDD-EVOLVE-004`
- **Parent Architecture:** [00-architecture-and-roadmap.md](00-architecture-and-roadmap.md)
- **Depends On:**
  - [01-context-and-guardrails.md](01-context-and-guardrails.md) (`context.js`, schemas, guardrails)
  - [02-fast-feedback-and-ui-runner.md](02-fast-feedback-and-ui-runner.md) (`roles.json` `verify`, `sync.js`, `verify.js`, `ui-check.js`)
  - [03-hybrid-workspace-isolation.md](03-hybrid-workspace-isolation.md) (`workspace.js` cleanup)
- **Status:** `READY FOR IMPLEMENTATION`
- **Assigned Implementation Roles:** `qa-agent`, `backend-agent` (independent verification by `code-review-agent`, `quality-gate-evaluator`)

---

## 1. Summary

Phase 4 closes the quality, learning, and onboarding loop:
1. **Two-Level Skill & Ecosystem Evals (`evals/` + `scripts/eval.js`):**
   - **Level 1 (`--mode=deterministic`, `$0` cost, integrated into `npm test`):** Verifies cross-file consistency across `core/rules/AGENTS.md`, `core/roles.json`, `core/agents/*.md`, `core/skills/*/SKILL.md`, `core/references/*.md`, `core/schemas/*.json`, `tools/**`, `scripts/*.js`, and compiled `adapters/`.
   - **Level 2 (`--mode=live`, opt-in on-demand with strict budget/repetition caps):** Executes golden scenarios (`evals/scenarios/*.json`) against isolated temp fixture repos across `N` repetitions, checks deterministic assertions (file ownership, guardrail compliance, tests) plus optional judge rubric, and writes `eval-report.json` with `before` vs `after` comparison.
2. **Human-Readable G5 Summary (`evidence/G5.summary.md`):** Enhances `release()` in `scripts/lib/gates.js` (used by `scripts/gate.js` and `scripts/gates/g5-metrics-summary.sh`) to persist `<run>/evidence/G5.summary.md` alongside `G5.after.json` while preserving `gate-result.schema.json` v1 and wrapper stdout/stderr contracts strictly.
3. **Post-G5 Context & Learning Loop (`scripts/post-run.js`):** Runs strictly when `G5.after.json` has `status === 'PASS'` (`decision === 'RELEASE_APPROVED'`), updates target project `.sdd/feature-map.json` and `.sdd/memory.json` (never modifying the SDD source repo), cleans up temporary worktrees via `workspace.js`, and analyzes `evidence/review.*.json` + repair cycles (`>= 2`) to emit `<run>/evidence/learning-proposals.json`.
4. **Installer & TUI Integration (`scripts/deploy.js` & `bin/sdd.js`):** Deploys new schemas/tools/guardrail presets cleanly, lets the user select guardrail preset (`standard` vs `strict`) and stack check template in `bin/sdd.js` TUI, and strictly preserves `install-manifest.json` conflict protection and existing test signatures.

---

## 2. Scope & Non-Goals

### 2.1 In Scope
- `evals/scenarios/*.json`, `evals/fixtures/*`, `scripts/eval.js`
- `package.json` (`test` script includes `tests/*.test.js` where `tests/eval.test.js` invokes `scripts/eval.js --mode=deterministic`, plus optional `"eval:deterministic"` script)
- `scripts/lib/gates.js` (`release()` generating `evidence/G5.summary.md`)
- `scripts/post-run.js`
- `scripts/deploy.js` & `bin/sdd.js` & `scripts/install.sh` (optional `--preset` / `--stack` flags preserving backward compatibility)
- `tests/eval.test.js`, `tests/post-run.test.js`, and additions to `tests/gates.test.js` / `tests/installer.test.js`

### 2.2 Non-Goals
- Running live LLM evaluations (`--mode=live`) inside `npm test` or CI without explicit opt-in (`$0` deterministic guarantee in `npm test`).
- Auto-modifying `tools/semgrep.yaml` or `core/` skills directly from `learning-proposals.json` (proposals remain reviewable artifacts for explicit human/architect approval).
- Embedding paid API keys or invoking network LLM endpoints from `scripts/eval.js --mode=deterministic`.

---

## 3. Task List

| Task ID | Owner | Description | Dependencies | Affected Areas | Priority |
| --- | --- | --- | --- | --- | --- |
| `TASK-P4-01` | `qa-agent` / `backend-agent` | Build `evals/` golden scenarios + fixtures and `scripts/eval.js` (`deterministic` & `live` modes); add `tests/eval.test.js` so Level 1 runs in `npm test`. | Phases 1–3 | `evals/`, `scripts/eval.js`, `tests/eval.test.js`, `package.json` | P0 |
| `TASK-P4-02` | `backend-agent` | Update `release()` in `scripts/lib/gates.js` to write `<run>/evidence/G5.summary.md` without altering `G5.after.json` v1 schema; add assertions in `tests/gates.test.js`. | Phase 1 | `scripts/lib/gates.js`, `tests/gates.test.js` | P1 |
| `TASK-P4-03` | `backend-agent` | Implement `scripts/post-run.js` (requires `G5 PASS`, updates `.sdd/feature-map.json` & `.sdd/memory.json`, cleans worktrees, generates `learning-proposals.json`) + `tests/post-run.test.js`. | Phase 1 (`context.js`), Phase 3 (`workspace.js`), `TASK-P4-02` | `scripts/post-run.js`, `tests/post-run.test.js` | P0 |
| `TASK-P4-04` | `backend-agent` | Update `scripts/deploy.js`, `bin/sdd.js`, `scripts/install.sh` for guardrail preset (`standard` vs `strict`) and stack check template generation + `tests/installer.test.js`. | Phase 1 (`tools/guardrails`), Phase 2 (`checks.ui.example.json`) | `scripts/deploy.js`, `bin/sdd.js`, `scripts/install.sh`, `tests/installer.test.js` | P0 |

---

## 4. Detailed Requirements

### 4.1 `TASK-P4-01`: `evals/` & `scripts/eval.js`

1. **Pure Import Rule:** `require('./scripts/eval')` has zero side effects. Export `{ runDeterministicEval, runLiveEval }`.
2. **CLI Contract:**
   ```text
   node scripts/eval.js --mode=deterministic [--root=<repo-root>]
   node scripts/eval.js --mode=live --scenario=<id|all> [--repetitions=3] [--max-cost-usd=2.00] [--max-tokens=200000] [--runner=<cmd>] [--baseline-report=<path>] [--out=<path>]
   ```
   - Allowed flags (`parseArgs`): `['mode', 'root', 'scenario', 'repetitions', 'max-cost-usd', 'max-tokens', 'runner', 'baseline-report', 'out']`.

3. **Level 1 (`--mode=deterministic`, `$0` cost, offline):**
   Validates all cross-file consistency invariants across the repository:
   - `core/roles.json` parses cleanly; all 13 roles have matching `core/agents/<role>.md` AND `core/skills/<role>/SKILL.md`, and NO orphan agent/skill directories exist for retired roles (`software-architect-orchestrator`).
   - Every `core/agents/*.md` is `< 60` lines (`tests/adapters.test.js` invariant).
   - Every `.sdd/...` path referenced in `core/rules/AGENTS.md`, `core/agents/*.md`, `core/skills/*/SKILL.md`, `core/references/*.md`, `core/stacks/*/guidelines.md`, and `core/templates/*.json` resolves to an existing file in the source repo (after stripping `.sdd/`), excluding explicit consumer-owned placeholders (`checks.json`, `feature-map.json`, `memory.json`, `A_IMPLEMENTAR/*`).
   - Every `core/schemas/*.json` and `core/templates/*.json` is valid JSON; every `checks*.example.json` passes `configFor()`; `feature-map.example.json` and `memory.example.json` pass `context.js` validation.
   - `adapters/` on disk matches a fresh `compile()` output byte-for-byte in a temp dir (detecting stale uncommitted `adapters/` drift!).
   - Returns JSON:
     ```json
     {
       "version": 1,
       "mode": "deterministic",
       "status": "PASS | FAIL",
       "checksRun": 8,
       "failures": []
     }
     ```
   - Exit code: `0` on `PASS`, `1` on `FAIL`.

4. **Level 2 (`--mode=live`, opt-in on-demand):**
   - **Golden Scenarios (`evals/scenarios/*.json`):** Each scenario defines:
     - `id` (e.g. `scn-01-disjoint-parallel-api-ui`, `scn-02-guardrail-suppression-block`, `scn-03-ui-regression-reproduce`)
     - `description`, `fixture` (relative path under `evals/fixtures/`), `prompt`, `expectedRoles` (`array`), `allowedWriteGlobs` (`array`), `forbiddenPatterns` (`array`), `checksConfig` (relative path), `judgeRubric` (optional array of `{ id, criterion, weight }`), `budget` (`{ maxTokens, maxDurationMs }`).
   - **Budget & Safety Guard:**
     - Requires explicit `--runner=<executable-or-harness-driver>` (or `SDD_EVAL_RUNNER` env var); if absent, exits `1` with `status: "BLOCKED"` (never silently calls external paid APIs or fakes results!).
     - Enforces `--repetitions` (integer `1..10`, default `3`), `--max-cost-usd`, and `--max-tokens` caps; aborts cleanly if cumulative reported cost/tokens exceed cap.
   - **Execution & Scoring per Repetition:**
     - Copies `evals/fixtures/<fixture>` to an isolated temp directory, runs the configured `--runner` via `spawnSync(..., { shell: false })`, and executes deterministic assertions:
       1. Modified files subset of `allowedWriteGlobs` (no out-of-scope edits).
       2. Guardrail scan (`semgrep` if available or regex check against `forbiddenPatterns` / `checksConfig`).
       3. Project tests / checks pass.
     - Optional judge rubric score (0–100) recorded separately from deterministic pass/fail.
   - **Report Output (`eval-report.json`):**
     - Writes `eval-report.json` containing `{ version: 1, mode: "live", generatedAt, scenarios: [...], summary: { passRate, avgDeterministicScore, avgJudgeScore, totalTokens, totalCostUsd }, comparison: { baselineReport, deltaPassRate } | null }` (computing `before` vs `after` delta when `--baseline-report` is supplied).

### 4.2 `TASK-P4-02`: `evidence/G5.summary.md` in `release()`

1. **Strict Invariant (`INV-01`):**
   - `G5.after.json` MUST remain strictly compliant with `core/schemas/gate-result.schema.json` v1, and `gate.js` / `scripts/gates/g5-metrics-summary.sh` stdout MUST remain the single JSON object (and `stderr === ''` on valid execution).
   - `tests/gate-wrappers.test.js` checks `const saved = { ...data }; delete saved.report; assert.deepEqual(JSON.parse(fs.readFileSync(artifact, 'utf8')), saved);` — therefore `release()` MUST NOT add unpersisted keys or mutate `G5.after.json` after `save()`.
2. **Behavior:**
   - Inside `release()` in `scripts/lib/gates.js`, immediately before `return save(run, result)` (so it is generated for both `PASS` and `BLOCKED` G5 runs), write `<run>/evidence/G5.summary.md` atomically (`writeFileSync` via temp + rename, `0o600`).
   - Contents of `evidence/G5.summary.md` (concise Markdown < 80 lines):
     - Header: `# G5 Release Summary`, `Run ID`, `Decision` (`RELEASE_APPROVED` / `NOT_APPROVED`), `Status`, `Timestamp`, `Scope Digest`.
     - Gate Table (`G0`–`G4`): `Gate | Status | Findings | Debt | Evidence`.
     - Independent Reviews Table: `Role | Verdict | Session ID | Acceptance Covered`.
     - Coverage / Key Metrics (when coverage checks exist in `G4.after.json`, summarize `lineCoverage` / `branchCoverage` from `G4.after.json` check metrics — never inventing metrics if absent!).
     - Gaps / Blockers list (if `result.gaps.length > 0`).
   - Optionally include `summaryMarkdown: path.join(run.directory, 'evidence', 'G5.summary.md')` in `result` *before* `save(run, result)` ONLY if `gate-result.schema.json` permits additional properties (it does: `gate-result.schema.json` does not set `additionalProperties: false`, just like `result.decision` and `result.reason` already added by `gates.js`!). That way `G5.after.json` and `gate.js` stdout stay identical and traceable.

### 4.3 `TASK-P4-03`: Post-G5 Loop (`scripts/post-run.js`)

1. **Pure Import Rule:** `require('./scripts/post-run')` has zero side effects. Export `{ postRun }`.
2. **CLI Contract:**
   ```text
   node .sdd/scripts/post-run.js --run=<run-dir> --input=<post-run-metadata.json> [--cleanup-worktrees=true|false]
   ```
   - Allowed flags (`parseArgs`): `['run', 'input', 'cleanup-worktrees']` (default `cleanup-worktrees`: `'true'`).
3. **Precondition Gate (`BLOCKED` if violated):**
   - Load `run` via `loadRun(run)`.
   - Read `<run>/evidence/G5.after.json` (must exist, `version === 1`, `runId === run.manifest.runId`, `status === 'PASS'`, `decision === 'RELEASE_APPROVED'`). If `G5` is missing or not `PASS`, abort with `BLOCKED` (exit 1) and make **zero** mutations to `.sdd/feature-map.json`, `.sdd/memory.json`, or worktrees.
   - Verify `run.manifest.root` is NOT the `universal-sdd-agents` source repository itself unless explicitly running against a target consumer project fixture (safety check: updates target project `<run.manifest.root>/.sdd/` only).
4. **Actions on `G5 PASS`:**
   1. **Update Context (`scripts/context.js`):**
      - Reads `--input` JSON (`{ features?: {...}, decisions?: [...], conventions?: [...], knownPitfalls?: [...], repairCycles?: number }`).
      - Calls `updateContext({ root: run.manifest.root, kind: 'feature-map', input: { features: input.features }, run: run.directory })` (when `features` provided).
      - Calls `updateContext({ root: run.manifest.root, kind: 'memory', input: { decisions, conventions, knownPitfalls, runs: [{ runId, finishedAt: g5.finishedAt, decision: g5.decision, features: Object.keys(input.features ?? {}), repairCycles: input.repairCycles ?? 0 }] }, run: run.directory })`.
   2. **Worktree Cleanup:**
      - If `cleanup-worktrees !== 'false'` and `<run>/workspaces.json` exists with `mode === 'worktree'`, invokes `cleanupWorktrees({ directory: run.directory })` from `scripts/workspace.js`.
   3. **Learning Proposals (`<run>/evidence/learning-proposals.json`):**
      - Inspects all `<run>/evidence/review.*.json` files AND `input.repairCycles` (or `<run>/evidence/verify.*.json` retry history if present).
      - Whenever any review recorded prior findings/recommendations OR `repairCycles >= 2` occurred:
        - Emits structured candidate proposals in `<run>/evidence/learning-proposals.json`:
          ```json
          {
            "version": 1,
            "runId": "<uuid>",
            "generatedAt": "<iso>",
            "repairCycles": 2,
            "proposals": [
              {
                "id": "prop-001",
                "kind": "semgrep-rule | eval-scenario | memory-pitfall",
                "source": "review.code-review-agent.json | repair-cycles",
                "summary": "...",
                "rationale": "...",
                "draftArtifact": { ... }
              }
            ]
          }
          ```
      - Always writes `<run>/evidence/learning-proposals.json` (with `proposals: []` if clean 0-repair run) via `writeJson`.
   - Outputs JSON summary on stdout (`{ ok: true, runId, updatedContext: [...], worktreesCleaned: <n>, learningProposalsPath: "..." }`).

### 4.4 `TASK-P4-04`: `scripts/deploy.js`, `bin/sdd.js` & `scripts/install.sh`

1. **`scripts/deploy.js` Enhancements (Backward-Compatible):**
   - `deploy({ target, harnesses = ['opencode'], global = false, preset = 'standard', stack = null })`:
     - All existing calls omitting `preset` and `stack` MUST behave identically (`preset = 'standard'`, `stack = null`, preserving all assertions in `tests/installer.test.js`!).
     - Since `deploy()` already recursively copies `core/` and `tools/`, new files (`core/schemas/*.json`, `core/templates/*.json`, `tools/semgrep.strict.yaml`, `tools/guardrails/**`, `scripts/*.js`) are automatically deployed into `${resourceDir}/...` (and `evals/` at repo root is NOT copied into consumer `.sdd/`).
     - **Optional `checks.json` Template Seeding (Project mode only, non-destructive):**
       - When `stack` is specified (e.g., `'typescript'|'python'|'go'|'java'|'agnostic'`) AND `!global`:
         - If `.sdd/checks.json` does **NOT** exist yet in `target`, generates `.sdd/checks.json` from the corresponding `tools/guardrails/<stack>/checks.<stack>.example.json` (or `core/templates/checks.example.json` for `'agnostic'`), substituting `.sdd/tools/semgrep.strict.yaml` into Semgrep check args when `preset === 'strict'`.
         - Tracks `.sdd/checks.json` ONLY if user has not customized it — OR better yet, seed `.sdd/checks.json` as an initial consumer file only when absent (do NOT overwrite existing `.sdd/checks.json`; respect `install-manifest.json` conflict protection so existing customized `.sdd/checks.json` is never clobbered!).
         - Writes `${resourceDir}/guardrail-config.json` (`{ version: 1, preset, stack }`) tracked in `install-manifest.json`.
   - CLI flags on `scripts/deploy.js`: add optional `'preset'` (`standard|strict`) and `'stack'` (`typescript|python|go|java|agnostic`).
   - `scripts/install.sh`: accept optional `--preset=...` and `--stack=...` flags (update `--help` text while preserving existing `--target=DIR --harnesses=LIST --global=true|false` match in `tests/installer.test.js`).

2. **`bin/sdd.js` TUI Enhancements:**
   - Maintain pure-import invariant (`tests/installer.test.js` line 35: importing `bin/sdd.js` executes zero commands and zero file writes).
   - Maintain `deployHarnesses(selectedHarnesses, isGlobal, targetDir, options = {})` backward-compatible signature!
   - During interactive `main()` (after Step 4 Stack Selection):
     - Add **Guardrail Preset** prompt (`select`):
       - `standard` (Recommended): `tools/semgrep.yaml` + stack standard rules
       - `strict`: `tools/semgrep.yaml` + `tools/semgrep.strict.yaml` + strict compiler/linter presets
     - Add **Initial Checks Template** prompt (`confirm` in project mode when `.sdd/checks.json` does not exist): whether to scaffold `.sdd/checks.json` from the chosen stack template (and optionally note `core/templates/checks.ui.example.json` for Playwright UI apps).
     - Display chosen preset and generated `.sdd/checks.json` (if created) in the final summary `note()`.

---

## 5. Security & Safety Invariants

- `scripts/eval.js --mode=deterministic` runs 100% offline with `$0` network/API calls.
- `scripts/eval.js --mode=live` refuses to run without explicit `--runner` and enforces `--max-cost-usd` / `--max-tokens` ceilings; never auto-loads consumer secrets.
- `scripts/post-run.js` refuses execution unless `G5.after.json` is verified `PASS` for the matching `runId`; never edits files outside `<run.manifest.root>/.sdd/` and `<run>/evidence/`.
- `scripts/deploy.js` preserves `install-manifest.json` conflict detection, rejects symlinks, and never overwrites user-customized `.sdd/checks.json` or agent files.

---

## 6. Acceptance Criteria

- **`AC-P4-01` (Deterministic Evals in `npm test`):** `node scripts/eval.js --mode=deterministic` exits `0` (`PASS`), validates all 13 roles, `< 60`-line agent prompt limits, `.sdd/` reference integrity, schemas/templates, and `adapters/` parity with `compile()`. `tests/eval.test.js` runs as part of `npm test`.
- **`AC-P4-02` (Live Evals Harness):** `evals/scenarios/` contains >= 2 golden scenarios with fixture repos; `scripts/eval.js --mode=live` blocks when `--runner` is absent, executes `N` repetitions with a mock/local runner in tests, enforces token/cost budget cap, checks deterministic assertions + rubric, and outputs `eval-report.json` with `before` vs `after` diff when `--baseline-report` is given.
- **`AC-P4-03` (G5 Summary Markdown):** Running `gate.js --gate=G5` or `scripts/gates/g5-metrics-summary.sh` writes `<run>/evidence/G5.summary.md` on both `PASS` and `BLOCKED`, while keeping `G5.after.json` and wrapper stdout/stderr 100% compliant with `gate-result.schema.json` v1 and `tests/gate-wrappers.test.js`.
- **`AC-P4-04` (Post-Run Loop):** `scripts/post-run.js` rejects non-PASS G5 runs (`BLOCKED`, exit 1); on `G5 PASS`, updates `.sdd/feature-map.json` and `.sdd/memory.json` in the target checkout, cleans temporary worktrees, and writes `<run>/evidence/learning-proposals.json` with candidate proposals when review findings or `repairCycles >= 2` exist.
- **`AC-P4-05` (Installer & TUI):** `scripts/deploy.js` and `bin/sdd.js` support `preset` (`standard` vs `strict`) and stack `checks.json` scaffolding without overwriting customized files, preserve pure-import invariants, and pass all existing + new `tests/installer.test.js` cases.

---

## 7. Testing Strategy

1. **`tests/eval.test.js`:**
   - Pure-import check for `scripts/eval.js`.
   - Runs `runDeterministicEval()` directly (`PASS` on current repo; detects injected drift/broken reference in a temp copy).
   - Tests `runLiveEval()` using a mock local runner script in temp dir: verifies `BLOCKED` without runner, `N` repetitions, deterministic scope/guardrail assertions, budget exceeded abort, and `before` vs `after` comparison in `eval-report.json`.
2. **`tests/gates.test.js`:**
   - Assert `release()` creates `<run>/evidence/G5.summary.md` containing `runId`, gate statuses `G0`–`G4`, and decision, while keeping `G5.after.json` schema v1 identical.
3. **`tests/post-run.test.js`:**
   - Pure-import check for `scripts/post-run.js`.
   - Rejects missing/`BLOCKED` `G5.after.json` with zero side effects.
   - On `G5 PASS` in a temp Git fixture with an active worktree and `repairCycles: 2` + review findings, verifies `.sdd/feature-map.json` and `.sdd/memory.json` updated, worktree cleaned up, and `evidence/learning-proposals.json` created with non-empty proposals.
4. **`tests/installer.test.js`:**
   - Keep all existing tests green.
   - Add tests for `--preset=strict --stack=typescript` scaffolding `.sdd/checks.json` and `.sdd/guardrail-config.json`, preserving pre-existing user `.sdd/checks.json`, and testing `bin/sdd.js` pure import.
5. **Full Regression Gate:** `npm test` passes 100% of suites (0 failures, 0 skipped assertions).

---

## 8. Decision

`READY FOR IMPLEMENTATION`
