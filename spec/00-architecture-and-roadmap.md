# 00 — Architecture and Roadmap: Universal SDD Agents Evolution

- **Spec ID:** `SDD-EVOLVE-000`
- **Status:** `READY FOR IMPLEMENTATION`
- **Target Repository:** `universal-sdd-agents` (Node.js >= 22, zero-dependency core scripts, `@clack/prompts` + `picocolors` for TUI)
- **Phase Specs:**
  - Phase 1: [01-context-and-guardrails.md](01-context-and-guardrails.md)
  - Phase 2: [02-fast-feedback-and-ui-runner.md](02-fast-feedback-and-ui-runner.md)
  - Phase 3: [03-hybrid-workspace-isolation.md](03-hybrid-workspace-isolation.md)
  - Phase 4: [04-skill-evals-and-post-g5.md](04-skill-evals-and-post-g5.md)

---

## 1. Summary

This specification suite defines the 4-phase evolution of `universal-sdd-agents` to close five operational gaps while preserving the repository's deterministic gate kernel, capability model, and multi-harness portability:

1. **Phase 1 (`01-context-and-guardrails.md`):** Formalize the Pre-G0 interactive Discovery Protocol across coordinator/architect guidance; introduce persistent consumer-side project context (`.sdd/feature-map.json`, `.sdd/memory.json`) backed by JSON Schemas and `scripts/context.js`; expand `tools/semgrep.yaml`, add opt-in `tools/semgrep.strict.yaml`, and add per-stack guardrail presets and boundary templates under `tools/guardrails/`.
2. **Phase 2 (`02-fast-feedback-and-ui-runner.md`):** Grant writers bounded self-verification (`"verify": true` in `core/roles.json`, while keeping `"shell": false` and `"delegate": false`) compiled into narrow harness allowlists by `scripts/sync.js`; introduce `scripts/verify.js` (bounded check runner over `.sdd/checks.json` writing only `evidence/verify.<slot>.json`) and `scripts/ui-check.js` (generic Playwright CLI runner for G3 & `verify.js`, plus `core/templates/checks.ui.example.json`).
3. **Phase 3 (`03-hybrid-workspace-isolation.md`):** Add `scripts/workspace.js` implementing hybrid parallel writer isolation (`--isolation=worktree|disjoint|auto`): ephemeral detached `git worktree` isolation per owner slot when Git is available, strict disjoint-file enforcement when Git is absent, deterministic scope verification, and dependency-ordered patch reconciliation with explicit `CONFLICT` detection before unified G2/G3/G4.
4. **Phase 4 (`04-skill-evals-and-post-g5.md`):** Add `evals/` + `scripts/eval.js` (Level 1 `$0` deterministic cross-file consistency suite integrated into `npm test`, plus opt-in Level 2 live golden-scenario harness); add `evidence/G5.summary.md` generation in `gate.js`/`g5-metrics-summary.sh`; add `scripts/post-run.js` for post-G5 context updates, worktree cleanup, and `evidence/learning-proposals.json` generation; update `scripts/deploy.js` and `bin/sdd.js` TUI for guardrail preset and stack template selection.

---

## 2. Scope & Non-Goals

### 2.1 In Scope
- `core/` canonical rules, role registry (`core/roles.json`), agent prompts (`core/agents/*.md`), skills (`core/skills/*/SKILL.md`), references (`core/references/*.md`), schemas (`core/schemas/*.json`), stack guidelines (`core/stacks/*/guidelines.md`), and templates (`core/templates/*.json`).
- `scripts/` deterministic Node.js CLIs (`context.js`, `verify.js`, `ui-check.js`, `workspace.js`, `eval.js`, `post-run.js`), updates to `sync.js`, `deploy.js`, `lib/gates.js`, `lib/run.js`, and `bin/sdd.js`.
- `tools/` Semgrep rule packs and stack-specific guardrail presets/templates.
- `adapters/` compiled output regenerated via `npm run sync`.
- `evals/` deterministic and live evaluation definitions and fixture scenarios.
- `tests/` automated `node --test` coverage verifying all contracts and backward-compatibility invariants.

### 2.2 Non-Goals
- Replacing or breaking `core/schemas/gate-result.schema.json` v1 or modifying G0–G5 pass/fail/blocked semantics.
- Turning `universal-sdd-agents` into a daemon, background watcher, or remote SaaS orchestration service.
- Auto-downloading external binaries (`semgrep`, `spectral`, `playwright`, `sonar-scanner`, `schemathesis`, `git`) during gate or verify execution.
- Granting general shell (`"shell": true`), arbitrary command execution, or delegation (`"delegate": true`) to writer or reader roles.
- Allowing writers or orchestrators to fabricate or self-certify `G0`–`G5` gate artifacts or independent reviews.
- Requiring Git to run SDD (non-Git projects MUST continue to work seamlessly via baseline snapshots and `disjoint` isolation).

---

## 3. Preserved Architectural Invariants

Every phase MUST preserve the following invariants verified against the current repository:

| ID | Invariant | Current Anchor | Enforcement Rule |
| --- | --- | --- | --- |
| `INV-01` | **Gate Envelope v1 Compatibility** | `core/schemas/gate-result.schema.json`, `scripts/lib/gates.js`, `scripts/gate.js` | All `G*.before.json`, `G*.after.json`, and `gate.js` CLI stdout outputs MUST remain valid against `gate-result.schema.json` (`version: 1` and all 14 required fields). Wrapper scripts (`scripts/gates/g*.sh`) MUST emit only the single JSON object on stdout and empty stderr on valid JSON output (`tests/gate-wrappers.test.js`). |
| `INV-02` | **No General Shell / No Delegation for Writers & Readers** | `core/roles.json`, `scripts/sync.js` | `roles.json` `version` remains `1`. All 13 canonical role names remain unchanged (`software-architect-orchestrator` stays absent). For `kind !== "coordinator"`, `shell` MUST be `false` and `delegate` MUST be `false`. Only `orchestrator` has `shell: "validation"` and `delegate: true`. |
| `INV-03` | **No Self-Certification** | `core/rules/AGENTS.md`, `scripts/lib/gates.js`, `scripts/review.js` | `verify.js` and writers NEVER write `G*.before.json`, `G*.after.json`, or `review.*.json`. Only `gate.js` persists `G0`–`G5` evidence and only `review.js` persists independent reviewer verdicts tied to registered non-writer reviewer sessions. |
| `INV-04` | **Canonical Capability Registry & Pure Imports** | `core/roles.json`, `scripts/sync.js`, `scripts/deploy.js`, `bin/sdd.js` | `core/roles.json` is the sole canonical capability source. Importing `scripts/sync.js`, `scripts/deploy.js`, `bin/sdd.js`, or any new script module MUST have zero filesystem, `process.env`, child process, or `console.log` side effects (`tests/adapters.test.js`, `tests/installer.test.js`). |
| `INV-05` | **Zero Auto-Downloading of External Tools** | `core/references/evidence-contract.md`, `scripts/check.js`, `scripts/lib/gates.js` | Gate runners, `verify.js`, and `ui-check.js` NEVER download packages or browsers (`npx`, `npm install`, `playwright install`, `pip install`, etc.) at runtime. Missing tools produce explicit `BLOCKED` status. |
| `INV-06` | **Safe Path, No-Shell Execution, Atomic Writes** | `scripts/lib/run.js` | Every new CLI MUST use `parseArgs` (`--key=value`, rejecting duplicates/unknown flags), `safePath` (rejecting `..`, null bytes, newlines, and symlinks), `spawnSync(..., { shell: false })`, and `writeJson` (atomic temp file `0o600` + rename). |
| `INV-07` | **Agent Prompt Compactness & Global Path Rewrite** | `tests/adapters.test.js`, `scripts/deploy.js` | Every `core/agents/*.md` file MUST remain `< 60` lines (`split('\n').length < 60`). Every `.sdd/` reference in `core/` Markdown files MUST be compatible with `deploy.js` global prefix rewriting (`.sdd/` -> `${target}/.sdd/global/`). |
| `INV-08` | **Install-Manifest Conflict Protection** | `scripts/deploy.js`, `tests/installer.test.js` | `deploy()` tracks managed files in `${resourceDir}/install-manifest.json` (`version: 1`). Customized user files MUST NEVER be overwritten; repeat deployments MUST be idempotent (`install-manifest.json` unchanged). |

---

## 4. Phased Dependency Order

```text
Phase 1: Context, Discovery & Guardrails (spec/01)
   │  Produces: Pre-G0 discovery rules, feature-map & memory schemas,
   │            scripts/context.js, expanded Semgrep & stack guardrails
   ▼
Phase 2: Bounded Fast-Feedback & UI Runner (spec/02)
   │  Consumes: feature-map.json (uiRoutes/uiFlows from Phase 1),
   │            guardrail presets in .sdd/checks.json
   │  Produces: roles.json verify capability, sync.js narrow bash allowlists,
   │            scripts/verify.js, scripts/ui-check.js, checks.ui.example.json
   ▼
Phase 3: Hybrid Workspace Isolation (spec/03)
   │  Consumes: sessions.json, baseline.js, verify.js (--worktree support from Phase 2)
   │  Produces: scripts/workspace.js (worktree + disjoint),
   │            orchestrator & planner skill updates
   ▼
Phase 4: Skill Evals, G5 Summary, Post-Run & Installer (spec/04)
      Consumes: Phases 1–3 scripts, roles, adapters, feature-map/memory, worktrees
      Produces: evals/ + scripts/eval.js, G5.summary.md, scripts/post-run.js,
                deploy.js & bin/sdd.js preset/template selection
```

---

## 5. Task List & Cross-Phase Execution Order

| Task ID | Phase | Owner | Description | Dependencies | Priority |
| --- | --- | --- | --- | --- | --- |
| `TASK-P1-01` | 1 | `spec-writer` / `backend-agent` | Update Pre-G0 Discovery Protocol in `AGENTS.md`, `orchestrator.md`, `software-architect.md`, `workflow.md`, `sdd-protocol/SKILL.md` | — | P0 |
| `TASK-P1-02` | 1 | `backend-agent` | Create `core/schemas/feature-map.schema.json`, `core/schemas/memory.schema.json`, and example templates | — | P0 |
| `TASK-P1-03` | 1 | `backend-agent` | Implement `scripts/context.js` (`validate`, `lookup`, `update`) + unit tests | `TASK-P1-02` | P0 |
| `TASK-P1-04` | 1 | `security-agent` / `backend-agent` | Expand `tools/semgrep.yaml`, create `tools/semgrep.strict.yaml`, `tools/guardrails/{typescript,python,go,java}/`, and update `core/stacks/*/guidelines.md` | — | P0 |
| `TASK-P2-01` | 2 | `backend-agent` | Add `"verify": true` to writer roles in `core/roles.json` and update `scripts/sync.js` + `adapters/` + `harness-support.md` | Phase 1 | P0 |
| `TASK-P2-02` | 2 | `backend-agent` | Implement `scripts/verify.js` + orchestrator fast-loop fallback docs + tests | `TASK-P2-01` | P0 |
| `TASK-P2-03` | 2 | `frontend-agent` / `backend-agent` | Implement `scripts/ui-check.js` + `core/templates/checks.ui.example.json` + tests | `TASK-P1-02`, `TASK-P2-02` | P0 |
| `TASK-P3-01` | 3 | `backend-agent` | Implement `scripts/workspace.js` (`create`, `verify-scope`, `reconcile`, `cleanup`, `check-disjoint`) + `sessions.js` worktree metadata integration | `TASK-P2-02` | P0 |
| `TASK-P3-02` | 3 | `backend-agent` | Update `core/skills/orchestrator/SKILL.md`, `core/skills/planner-agent/SKILL.md`, `core/references/tooling.md` for hybrid workspace isolation | `TASK-P3-01` | P1 |
| `TASK-P4-01` | 4 | `qa-agent` / `backend-agent` | Create `evals/` and `scripts/eval.js` (`deterministic` + `live` modes) and wire Level 1 into `npm test` | Phases 1–3 | P0 |
| `TASK-P4-02` | 4 | `backend-agent` | Enhance `scripts/lib/gates.js` (`release()`) / `g5-metrics-summary.sh` to emit `evidence/G5.summary.md` | Phase 1 | P1 |
| `TASK-P4-03` | 4 | `backend-agent` | Implement `scripts/post-run.js` (context update, worktree cleanup, `evidence/learning-proposals.json`) | `TASK-P1-03`, `TASK-P3-01`, `TASK-P4-02` | P0 |
| `TASK-P4-04` | 4 | `backend-agent` | Update `scripts/deploy.js`, `bin/sdd.js`, `scripts/install.sh` for guardrail preset and stack check template deployment + manifest tests | `TASK-P1-04`, `TASK-P2-03` | P0 |

---

## 6. Acceptance ID Index

| Acceptance ID | Phase Spec | Summary |
| --- | --- | --- |
| `AC-P1-01` | [01-context-and-guardrails.md](01-context-and-guardrails.md) | Pre-G0 Discovery Protocol documented consistently; `core/agents/*.md` remain `< 60` lines; no duplicate/contradictory workflow steps. |
| `AC-P1-02` | [01-context-and-guardrails.md](01-context-and-guardrails.md) | `feature-map.schema.json` and `memory.schema.json` (`version: 1`) + example templates validate cleanly and reject malformed inputs. |
| `AC-P1-03` | [01-context-and-guardrails.md](01-context-and-guardrails.md) | `scripts/context.js` executes `validate`, `lookup`, and `update` atomically with `safePath`, strict CLI args, and deterministic JSON output. |
| `AC-P1-04` | [01-context-and-guardrails.md](01-context-and-guardrails.md) | `tools/semgrep.yaml` enforces all 13 standard blocking rules; `tools/semgrep.strict.yaml` adds strict opt-in rules; both pass Semgrep syntax/smoke validation. |
| `AC-P1-05` | [01-context-and-guardrails.md](01-context-and-guardrails.md) | `tools/guardrails/{typescript,python,go,java}/` provide preset configs and boundary templates; `core/stacks/*/guidelines.md` reference them accurately. |
| `AC-P2-01` | [02-fast-feedback-and-ui-runner.md](02-fast-feedback-and-ui-runner.md) | `core/roles.json` grants `"verify": true` only to writers (`shell: false`, `delegate: false`); `sync.js` compiles narrow OpenCode & Claude Code bash rules and advisory metadata for Cursor/Windsurf/Antigravity. |
| `AC-P2-02` | [02-fast-feedback-and-ui-runner.md](02-fast-feedback-and-ui-runner.md) | `scripts/verify.js` runs only checks declared in `.sdd/checks.json`, verifies slot/run/worktree binding, writes only `<run>/evidence/verify.<slot>.json`, and returns compact diagnostics. |
| `AC-P2-03` | [02-fast-feedback-and-ui-runner.md](02-fast-feedback-and-ui-runner.md) | Orchestrator fast-loop fallback (max 3 retries) documented for harnesses without narrow subagent verify execution. |
| `AC-P2-04` | [02-fast-feedback-and-ui-runner.md](02-fast-feedback-and-ui-runner.md) | `scripts/ui-check.js` executes Playwright in `verify` or `reproduce` mode, consumes `.sdd/feature-map.json` or suite, captures console/page/HTTP/assertion failures + screenshots/traces, and emits `check.js --kind=diagnostics` JSON. |
| `AC-P2-05` | [02-fast-feedback-and-ui-runner.md](02-fast-feedback-and-ui-runner.md) | `core/templates/checks.ui.example.json` passes `configFor()` validation and leaves unconfigured runtime targets safely documented. |
| `AC-P3-01` | [03-hybrid-workspace-isolation.md](03-hybrid-workspace-isolation.md) | `scripts/workspace.js` resolves `auto` to `worktree` when Git is available and `disjoint` when Git is absent without touching user branch or creating permanent commits. |
| `AC-P3-02` | [03-hybrid-workspace-isolation.md](03-hybrid-workspace-isolation.md) | `worktree` mode creates detached ephemeral worktrees from baseline `HEAD`, registers path in `sessions.json`, verifies slot write scope, reconciles patches in planner order, and emits structured `CONFLICT` on overlap. |
| `AC-P3-03` | [03-hybrid-workspace-isolation.md](03-hybrid-workspace-isolation.md) | `disjoint` mode enforces strict disjoint file ownership across active slots before parallel dispatch and rejects overlapping writes. |
| `AC-P3-04` | [03-hybrid-workspace-isolation.md](03-hybrid-workspace-isolation.md) | `cleanup` removes temporary worktrees safely without deleting unmerged user work or non-SDD worktrees. |
| `AC-P4-01` | [04-skill-evals-and-post-g5.md](04-skill-evals-and-post-g5.md) | `scripts/eval.js --mode=deterministic` runs in `$0` offline mode inside `npm test` and validates cross-file consistency across `AGENTS.md`, `roles.json`, `agents/*.md`, `skills/*/SKILL.md`, script paths, and compiled adapters. |
| `AC-P4-02` | [04-skill-evals-and-post-g5.md](04-skill-evals-and-post-g5.md) | `scripts/eval.js --mode=live` runs opt-in golden scenarios (`evals/scenarios/*.json`) with explicit budget caps, N repetitions, deterministic assertions, optional judge rubric, and `eval-report.json` (`before` vs `after`). |
| `AC-P4-03` | [04-skill-evals-and-post-g5.md](04-skill-evals-and-post-g5.md) | `gate.js` / `g5-metrics-summary.sh` emits `<run>/evidence/G5.summary.md` while keeping `G5.after.json` 100% compliant with `gate-result.schema.json` v1 and wrapper stdout contract. |
| `AC-P4-04` | [04-skill-evals-and-post-g5.md](04-skill-evals-and-post-g5.md) | `scripts/post-run.js` executes only when `G5.status === 'PASS'`, updates target `.sdd/feature-map.json` and `.sdd/memory.json`, cleans temporary worktrees, and writes `evidence/learning-proposals.json` from review findings and `>= 2` repair cycles. |
| `AC-P4-05` | [04-skill-evals-and-post-g5.md](04-skill-evals-and-post-g5.md) | `scripts/deploy.js` and `bin/sdd.js` deploy new schemas/tools/guardrails, offer `standard` vs `strict` guardrail preset and stack check template in TUI, and preserve install-manifest conflict protection. |

---

## 7. Risks & Open Questions

1. **Test Invariant Updates in Existing Tests (Expected, Bounded):**
   - `tests/adapters.test.js` currently asserts `permission.bash === undefined` for writers and `disallowed.includes('Bash')` for Claude Code writers. Phase 2 MUST update those exact assertions to verify the narrow `verify.js` allowlist while asserting general bash/shell remains denied.
   - `tests/adapters.test.js` asserts `core/agents/*.md` line count `< 60`. Phase 1 edits to `orchestrator.md` and `software-architect.md` MUST stay within this budget by linking procedural detail to `core/references/workflow.md` and `core/skills/*/SKILL.md`.
2. **Claude Code `tools` vs `disallowedTools` Precedence:**
   - In `scripts/sync.js`, writers currently list `disallowedTools: ["NotebookEdit", "Bash", "Agent", "Task"]` and `tools: ["Read", "Glob", "Grep", "WebFetch", "Skill", "Edit", "Write"]`. When adding `"Bash(node .sdd/scripts/verify.js:*)"` to `tools`, putting `"Bash"` in `disallowedTools` could override the narrowed pattern in Claude Code's tool matcher. Phase 2 (`spec/02`) explicitly specifies excluding `"Bash"` from `disallowedTools` ONLY as bare `"Bash"` when `"Bash(node .sdd/scripts/verify.js:*)"` is in `tools` (or keeping general `"Bash"` absent from `tools`, since Claude Code's `tools` list is an allowlist).
3. **Semgrep Language Coverage for Go/Java/Python/TypeScript:**
   - Some requested standard blocking rules (e.g., `//nolint`, `@SuppressWarnings("all")`, `# type: ignore`) target languages beyond `[javascript, typescript, python]`. `tools/semgrep.yaml` MUST scope each rule's `languages:` array accurately to the language(s) where Semgrep supports that syntax or regex pattern (`generic` / `regex` fallback where AST matching does not cover comments).

---

## 8. Decision

`READY FOR IMPLEMENTATION` (Proceed sequentially from Phase 1 to Phase 4 per Section 4).
