# 03 — Phase 3: Hybrid Workspace Isolation (`worktree` & `disjoint`)

- **Spec ID:** `SDD-EVOLVE-003`
- **Parent Architecture:** [00-architecture-and-roadmap.md](00-architecture-and-roadmap.md)
- **Depends On:** [02-fast-feedback-and-ui-runner.md](02-fast-feedback-and-ui-runner.md) (`verify.js` `--worktree` validation)
- **Status:** `READY FOR IMPLEMENTATION`
- **Assigned Implementation Roles:** `backend-agent` (independent verification by `code-review-agent`, `qa-agent`, `quality-gate-evaluator`)

---

## 1. Summary

Phase 3 enables safe parallel execution of multiple writer slots (`frontend-agent`, `backend-agent`, `database-agent`, `ai-engineer`, `automation-integration-agent`) without clobbering concurrent edits or requiring Git everywhere:
1. **`scripts/workspace.js`:** Provides hybrid isolation (`--isolation=auto|worktree|disjoint`):
   - **Git repositories (`auto` -> `worktree`):** Creates detached, ephemeral `git worktree` directories per owner slot from the baseline `HEAD` commit without switching the user's current branch or creating permanent commits; records the `worktree` path in `<run>/sessions.json`; validates per-slot file ownership (`--action=verify-scope`); reconciles slot diffs in planner dependency order into the baseline root (`--action=reconcile`) with explicit `CONFLICT` reporting before unified `G2`/`G3`/`G4`; cleans up ephemeral worktrees (`--action=cleanup`).
   - **Non-Git directories (`auto` -> `disjoint`):** Enforces strict disjoint file ownership across active parallel slots (`--action=check-disjoint`) before parallel dispatch.
2. **Session & Baseline Integration:** Updates `scripts/sessions.js` to accept/preserve optional `worktree` metadata per session entry (compatible with existing `sessions.json` v1) and documents the parallel isolation lifecycle in `core/skills/orchestrator/SKILL.md`, `core/skills/planner-agent/SKILL.md`, `core/references/workflow.md`, and `core/references/tooling.md`.

---

## 2. Scope & Non-Goals

### 2.1 In Scope
- `scripts/workspace.js`
- `scripts/sessions.js` (optional `--worktree` and `--assigned` or worktree-registration metadata without breaking existing CLI calls or `tests/baseline-sessions.test.js`)
- `core/skills/orchestrator/SKILL.md`, `core/skills/planner-agent/SKILL.md`, `core/references/workflow.md`, `core/references/tooling.md`
- `tests/workspace.test.js`

### 2.2 Non-Goals
- Requiring Git to run SDD (`INV-06` / non-Git projects continue to work via `disjoint` mode).
- Auto-committing, rebasing, merging branches, pushing, or running `git reset --hard` on the user's main checkout.
- Automatically resolving merge conflicts via heuristics or LLMs (`CONFLICT` always stops and escalates to `orchestrator` / owning slots).

---

## 3. Task List

| Task ID | Owner | Description | Dependencies | Affected Areas | Priority |
| --- | --- | --- | --- | --- | --- |
| `TASK-P3-01` | `backend-agent` | Implement `scripts/workspace.js` (`resolve-mode`, `create`, `verify-scope`, `reconcile`, `cleanup`, `check-disjoint`) and extend `scripts/sessions.js` with optional `worktree` field; add `tests/workspace.test.js`. | Phase 2 (`verify.js`) | `scripts/workspace.js`, `scripts/sessions.js`, `tests/workspace.test.js` | P0 |
| `TASK-P3-02` | `backend-agent` | Update `core/skills/orchestrator/SKILL.md`, `core/skills/planner-agent/SKILL.md`, `core/references/workflow.md`, and `core/references/tooling.md` for hybrid isolation & reconciliation before unified `G2`–`G4`. | `TASK-P3-01` | `core/skills/orchestrator/`, `core/skills/planner-agent/`, `core/references/` | P1 |

---

## 4. Detailed Requirements

### 4.1 `TASK-P3-01`: `scripts/workspace.js` & `scripts/sessions.js`

1. **Pure Import Rule:** `require('./scripts/workspace')` has zero filesystem, env, or console side effects. Export `{ resolveIsolation, checkDisjoint, createWorktree, verifyScope, reconcileWorktrees, cleanupWorktrees }`.

2. **CLI Actions & Flags (`parseArgs`):**
   ```text
   node .sdd/scripts/workspace.js --action=resolve-mode --run=<run-dir> [--isolation=auto|worktree|disjoint]
   node .sdd/scripts/workspace.js --action=check-disjoint --run=<run-dir> --slots=<json-or-file>
   node .sdd/scripts/workspace.js --action=create --run=<run-dir> --harness=<h> --parent=<p> --role=<r> --slot=<slot> --files=<csv> [--isolation=auto|worktree|disjoint]
   node .sdd/scripts/workspace.js --action=verify-scope --run=<run-dir> --slot=<slot> --files=<csv>
   node .sdd/scripts/workspace.js --action=reconcile --run=<run-dir> --order=<slot1,slot2,...> [--dry-run=true|false]
   node .sdd/scripts/workspace.js --action=cleanup --run=<run-dir> [--slot=<slot>]
   ```
   - Allowed flags: `['action', 'run', 'isolation', 'harness', 'parent', 'role', 'slot', 'files', 'slots', 'order', 'dry-run']`.
   - Every git command uses `spawnSync('git', [...], { cwd: root, shell: false, encoding: 'utf8' })`.

3. **Mode Resolution (`--isolation=auto|worktree|disjoint`):**
   - `disjoint`: Always selects `disjoint`.
   - `worktree`: Requires `git rev-parse --is-inside-work-tree` === `'true'` AND `git rev-parse --verify HEAD` succeeds (has at least one commit). Otherwise fails with `BLOCKED` (exit 1).
   - `auto` (default): Selects `worktree` if inside a Git work tree with a valid `HEAD` commit and `git` executable is available; otherwise selects `disjoint`.

4. **`--action=check-disjoint`:**
   - Accepts `--slots=<path-to-json>` (or inline JSON object/array mapping `slot -> files[]`).
   - Normalizes every file via `safePath(run.manifest.root, file)` to root-relative posix paths.
   - Detects any file assigned to more than one active slot (or directory/parent overlap if explicitly listed, e.g., same normalized file path).
   - Output when disjoint: `{ "ok": true, "mode": "disjoint", "conflicts": [] }`.
   - Output when overlapping (exit `1`, `BLOCKED`):
     ```json
     {
       "status": "BLOCKED",
       "mode": "disjoint",
       "message": "Overlapping file ownership across parallel slots",
       "conflicts": [{ "file": "package.json", "slots": ["be-api", "fe-ui"] }]
     }
     ```

5. **`--action=create` (in `worktree` mode):**
   - Loads `run` via `loadRun(run)`.
   - Validates `slot` (`^[a-zA-Z0-9_-]+$`), `role` (must be a `writer` in `core/roles.json`), `harness`, `parent`, and `files` (each file validated with `safePath(run.manifest.root, f)` and must exist in `run.manifest.files` — i.e. baseline-captured BEFORE edits).
   - Checks `<run>/workspaces.json` (or `sessions.json`): if `slot` already has an active valid worktree inside `<run>/worktrees/<slot>`, returns it idempotently (`action: "reuse"`) without destroying edits.
   - Otherwise:
     - Captures current `HEAD` SHA (`git rev-parse --verify HEAD`).
     - Creates detached worktree at `<run>/worktrees/<slot>` via `git worktree add --detach <worktreePath> <headSha>`.
     - Note on dirty baseline files: if any assigned `files` had uncommitted baseline modifications in `run.manifest.root` at baseline capture (i.e. `run.directory/before/<file>` differs from `HEAD`), copies the exact `before/` snapshot (or removes if `before === null`? Wait: if `HEAD` had the file or didn't, `before/` is the exact baseline state!) into `<worktreePath>` so the worktree starts from the exact captured baseline state rather than stale `HEAD`!
     - Records worktree metadata in `<run>/workspaces.json` (`{ version: 1, runId, mode: "worktree", headSha, slots: { [slot]: { worktree, assignedFiles, role, harness, parent, status: "active" } } }`) AND updates the matching session entry in `<run>/sessions.json` (via `sessions.js` / atomic write) if that session exists, or stores `worktree` to be attached when `sessions.js` registers the ID.
   - In `disjoint` mode: `--action=create` checks disjointness against existing active slots in `<run>/workspaces.json`, records `worktree: null` and `assignedFiles` for `slot`, and returns `{ "ok": true, "mode": "disjoint", "slot": "...", "worktree": null }`.

6. **`--action=verify-scope`:**
   - In `worktree` mode: inspects `git status --porcelain=v1 -z` inside `<run>/worktrees/<slot>`.
   - Parses modified, added, renamed, deleted, and untracked paths; verifies EVERY changed/untracked path belongs to `assignedFiles` recorded for `<slot>` (or `--files` if stricter subset).
   - Rejects symlinks created inside the worktree via `safePath(worktreeRealpath, relPath)`.
   - If out-of-scope files were modified/created: outputs `{ "ok": false, "status": "BLOCKED", "slot": "...", "violations": ["..."] }` and exits `1`.
   - If clean/in-scope: outputs `{ "ok": true, "slot": "...", "changedFiles": ["..."] }`.

7. **`--action=reconcile`:**
   - Requires `--order=<slot1,slot2,...>` (planner dependency order; every active worktree slot in `workspaces.json` must be included).
   - First runs `verify-scope` on EVERY slot in `--order`; if any slot has scope violations, aborts immediately (`BLOCKED`, exit 1) before touching `run.manifest.root`.
   - Pre-flight baseline safety check on `run.manifest.root`: verifies no file touched by any slot was modified in `run.manifest.root` since `baseline.json` was captured (`scope` hash of those files in `run.manifest.root` still equals `run.manifest.files[f].hash`). If the user edited a target file in the main checkout after baseline capture, aborts with `CONFLICT` (`BLOCKED`, exit 1) without overwriting user work!
   - Applies each slot's delta in `--order`:
     - Uses `git diff --binary <headSha>` (plus untracked assigned files) or file-level 3-way check (`git apply --check` / line-level merge check when multiple slots touch no shared files; if two slots touch the same file, checks whether changes are disjoint via `git apply --3way` or rejects as `CONFLICT` if overlapping hunks exist).
     - Runs dry-run validation (`git apply --check` for all patches in sequence, or `--dry-run=true`) before mutating `run.manifest.root`, OR applies into a temporary staging check so partial failed reconciliations never leave `run.manifest.root` half-patched!
     - On conflict: rolls back any staging attempt, leaves `run.manifest.root` untouched, marks `status: "CONFLICT"` in output with `{ "status": "CONFLICT", "slot": "<failing-slot>", "files": ["..."], "message": "..." }`, and exits `1`.
     - On success: updates `workspaces.json` slot statuses to `"reconciled"` and returns `{ "ok": true, "reconciled": [...], "changedFiles": [...] }`.
   - **Important Invariant:** `reconcile` never runs `git commit` or modifies `HEAD`. All unified changes sit cleanly in `run.manifest.root` ready for `gate.js` (`G2`, `G3`, `G4`) and `baseline.js --delta`.

8. **`--action=cleanup`:**
   - Removes only worktrees registered in `<run>/workspaces.json` under `<run>/worktrees/` via `git worktree remove --force <path>` + `git worktree prune` (validating with `safePath(run.directory, ...)` so it NEVER removes non-SDD worktrees or paths outside `<run>/worktrees/`).
   - If `--slot=<slot>` is passed, cleans only that slot; otherwise cleans all slots for `<run>`.

9. **`scripts/sessions.js` Extension:**
   - Add optional `--worktree` flag to `parseArgs` (`['run', 'harness', 'parent', 'role', 'slot', 'id', 'replace-reason', 'worktree']`).
   - When `--worktree` is provided, validate it is a real existing directory inside `<run>/worktrees/` (using `safePath(run.directory, ...)` on realpath) and persist `worktree` on the session entry. Existing callers omitting `--worktree` behave 100% identically (`tests/baseline-sessions.test.js` preserved).

### 4.2 `TASK-P3-02`: Coordinator & Planner Protocol Updates
- **`core/skills/planner-agent/SKILL.md`:**
  - Instruct planner to specify `isolation` strategy (`auto`, `worktree`, or `disjoint`), explicit `owner slot`s, and `reconcile` dependency order when scheduling parallel writers.
- **`core/skills/orchestrator/SKILL.md` & `core/references/workflow.md` & `core/references/tooling.md`:**
  - Document the parallel dispatch lifecycle:
    1. Capture `baseline.js` on all planned files first.
    2. Run `workspace.js --action=create` per parallel writer slot.
    3. Writers edit and run `verify.js --worktree=<slot-worktree>` inside their assigned worktree (or assigned disjoint paths in `disjoint` mode).
    4. Run `workspace.js --action=reconcile --order=...` before unified `G2` / `G3` / `G4` and independent review.
    5. Run `workspace.js --action=cleanup` after G5 / post-run (or on aborted run cleanup).

---

## 5. Security & Safety Invariants

- Worktree paths MUST reside strictly inside `<run>/worktrees/<slot>` (enforced via `safePath(run.directory, ...)` and `fs.realpathSync`).
- `cleanup` NEVER deletes directories outside `<run>/worktrees/` and NEVER runs `git branch -D` or `git checkout`.
- `reconcile` NEVER overwrites user modifications made in `run.manifest.root` after baseline capture, and NEVER leaves partial patches applied on `CONFLICT`.
- All `git` invocations use `spawnSync('git', argv, { shell: false })`.

---

## 6. Acceptance Criteria

- **`AC-P3-01` (Hybrid Mode Resolution):** `scripts/workspace.js --action=resolve-mode --isolation=auto` resolves to `worktree` in a Git repo with a valid `HEAD` and to `disjoint` in a non-Git directory (or Git repo with no commits), without modifying user branches or creating commits.
- **`AC-P3-02` (Detached Worktree Lifecycle & Conflict Detection):** In a temp Git fixture repo, `create` creates detached worktrees under `<run>/worktrees/<slot>`, preserves dirty baseline state if applicable, records worktree path in `sessions.json`/`workspaces.json`, `verify-scope` catches out-of-scope edits, `reconcile` applies non-overlapping parallel slot edits in `--order` without creating commits, and `reconcile` emits `CONFLICT` without mutating `run.manifest.root` when two slots overlap incompatibly or baseline changed on disk.
- **`AC-P3-03` (Disjoint Fallback):** In a non-Git fixture, `check-disjoint` passes for disjoint slot file sets and returns `BLOCKED` with conflict details when two slots share a file.
- **`AC-P3-04` (Safe Cleanup):** `cleanup` removes SDD worktrees under `<run>/worktrees/` and refuses/ignores any path outside `<run>/worktrees/`.
- **`AC-P3-05` (Docs & Skills):** `core/skills/orchestrator/SKILL.md`, `core/skills/planner-agent/SKILL.md`, `core/references/workflow.md`, and `core/references/tooling.md` document hybrid isolation accurately and stay compatible with `deploy.js` global path rewriting.

---

## 7. Testing Strategy

1. **`tests/workspace.test.js`:**
   - Pure-import check for `scripts/workspace.js`.
   - Non-Git fixture: `resolve-mode` -> `disjoint`; `check-disjoint` pass + overlap `BLOCKED`; `create` in `disjoint` mode.
   - Git fixture (`git init` + initial commit in temp dir):
     - `resolve-mode` -> `worktree`.
     - Parallel `create` for 2 slots (`fe`, `be`) -> detached `HEAD`, original branch untouched, `git log` unchanged.
     - `verify-scope`: passes when editing assigned file; returns `BLOCKED` when editing unassigned file or creating symlink.
     - `reconcile`: applies `be` then `fe` cleanly into `root` with 0 new git commits; `baseline.js --delta` sees both changes; `G2`/`G4` gate executes cleanly on reconciled `root`.
     - `reconcile` conflict test: two slots modify the same line -> returns `status: "CONFLICT"`, exit 1, and `root` remains clean/unmutated.
     - `reconcile` user-dirty-post-baseline test: user modifies target file in `root` after baseline -> returns `CONFLICT`, preserves user edit.
     - `cleanup`: removes worktrees cleanly and prunes git worktree metadata.
   - `sessions.js --worktree` integration test + regression check that `tests/baseline-sessions.test.js` continues to pass unchanged.

---

## 8. Decision

`READY FOR IMPLEMENTATION`
