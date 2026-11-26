# 01 — Phase 1: Context, Pre-G0 Discovery, and Guardrails

- **Spec ID:** `SDD-EVOLVE-001`
- **Parent Architecture:** [00-architecture-and-roadmap.md](00-architecture-and-roadmap.md)
- **Status:** `READY FOR IMPLEMENTATION`
- **Assigned Implementation Roles:** `backend-agent`, `security-agent`, `spec-writer` (independent verification by `code-review-agent`, `qa-agent`, `quality-gate-evaluator`)

---

## 1. Summary

Phase 1 establishes three foundational capabilities in `universal-sdd-agents`:
1. **Formal Pre-G0 Discovery Protocol:** Clarifies ambiguous requirements, UX, boundaries, and persistence interactively with the user *before* baseline capture, spec writing, or implementation begins, across `core/rules/AGENTS.md`, `core/agents/orchestrator.md`, `core/agents/software-architect.md`, `core/references/workflow.md`, and `core/skills/sdd-protocol/SKILL.md`.
2. **Persistent Project Context & Lookup CLI:** Adds `core/schemas/feature-map.schema.json` and `core/schemas/memory.schema.json` (`version: 1`), example templates (`core/templates/feature-map.example.json`, `core/templates/memory.example.json`), and a deterministic zero-dependency Node CLI `scripts/context.js` supporting `--action=validate|lookup|update`.
3. **Standard & Strict Guardrails:** Expands `tools/semgrep.yaml` with 14 standard blocking rules (1 existing + 13 added), adds opt-in `tools/semgrep.strict.yaml`, adds per-stack guardrail presets and boundary templates under `tools/guardrails/{typescript,python,go,java}/`, and updates `core/stacks/{typescript,python,go,java}/guidelines.md`.

---

## 2. Scope & Non-Goals

### 2.1 In Scope
- `core/rules/AGENTS.md`
- `core/agents/orchestrator.md` (must remain `< 60` lines)
- `core/agents/software-architect.md` (must remain `< 60` lines)
- `core/references/workflow.md`
- `core/skills/sdd-protocol/SKILL.md`
- `core/schemas/feature-map.schema.json`
- `core/schemas/memory.schema.json`
- `core/templates/feature-map.example.json`
- `core/templates/memory.example.json`
- `scripts/context.js`
- `tools/semgrep.yaml`
- `tools/semgrep.strict.yaml`
- `tools/guardrails/{typescript,python,go,java}/...`
- `core/stacks/{typescript,python,go,java}/guidelines.md`
- Unit & schema tests under `tests/context.test.js` and `tests/guardrails.test.js`

### 2.2 Non-Goals
- Modifying `core/roles.json` or `scripts/sync.js` permissions (handled in Phase 2).
- Automatic post-G5 updates to `.sdd/feature-map.json` and `.sdd/memory.json` (handled by `scripts/post-run.js` in Phase 4).
- Interactive TUI preset selection in `bin/sdd.js` (handled in Phase 4).
- Executing Semgrep/Biome/Ruff/Mypy/Checkstyle automatically from `scripts/context.js`.

---

## 3. Task List

| Task ID | Owner | Description | Dependencies | Affected Areas | Priority |
| --- | --- | --- | --- | --- | --- |
| `TASK-P1-01` | `spec-writer` / `backend-agent` | Add Pre-G0 Discovery Protocol to `AGENTS.md`, `orchestrator.md`, `software-architect.md`, `workflow.md`, `sdd-protocol/SKILL.md`. | — | `core/rules/`, `core/agents/`, `core/references/`, `core/skills/sdd-protocol/` | P0 |
| `TASK-P1-02` | `backend-agent` | Author `feature-map.schema.json`, `memory.schema.json`, `feature-map.example.json`, `memory.example.json`. | — | `core/schemas/`, `core/templates/` | P0 |
| `TASK-P1-03` | `backend-agent` | Implement `scripts/context.js` (`validate`, `lookup`, `update`) using `scripts/lib/run.js` helpers and write `tests/context.test.js`. | `TASK-P1-02` | `scripts/context.js`, `tests/context.test.js` | P0 |
| `TASK-P1-04` | `security-agent` / `backend-agent` | Expand `tools/semgrep.yaml`, create `tools/semgrep.strict.yaml`, create `tools/guardrails/{typescript,python,go,java}/` presets & boundary templates, update `core/stacks/*/guidelines.md`, write `tests/guardrails.test.js`. | — | `tools/`, `core/stacks/`, `tests/guardrails.test.js` | P0 |

---

## 4. Detailed Requirements

### 4.1 `TASK-P1-01`: Pre-G0 Discovery Protocol
1. **Trigger Condition:** When a new feature, workflow, bugfix with behavioral ambiguity, or architectural change is requested and critical decisions (edge cases, UX states, input/output formats, data persistence, trust boundaries, or acceptance scope) are unresolved.
2. **Protocol Steps:**
   - **Step 0 (Pre-G0 Discovery):** `orchestrator` delimits the request and consults `software-architect` (and `.sdd/feature-map.json` / `.sdd/memory.json` via `scripts/context.js --action=lookup` if present) BEFORE authoring specs, capturing implementation baselines, or delegating writes.
   - `software-architect` identifies unresolved product/technical ambiguities and formulates targeted clarification questions (preferring the harness's structured question tool when available, or concise numbered multiple-choice prompts with a recommended option when not).
   - **Blocking Rule:** Neither `spec-writer` nor any implementation writer may receive write assignments until all critical Discovery questions are answered by the user (or explicitly marked as non-ambiguous/user-approved defaults).
   - **Low-Ambiguity Fast Path:** For strictly scoped deterministic tasks where all contracts, files, and acceptance criteria are already explicit in the user prompt or existing spec, Discovery records `"no critical ambiguities"` and proceeds directly to baseline capture + G0.
3. **File Constraints:**
   - `core/agents/orchestrator.md`: MUST remain `< 60` lines (`tests/adapters.test.js` invariant). Insert Step 0 before current Step 1 (renumbering cleanly) and mention consulting `.sdd/feature-map.json` / `.sdd/memory.json` if present.
   - `core/agents/software-architect.md`: MUST remain `< 60` lines. Add Pre-G0 Discovery responsibility: formulate clarification questions for unresolved product/UX/boundary decisions before spec creation.
   - `core/rules/AGENTS.md`: Add a concise `## Pre-G0 Discovery` subsection (or integrate into `## Authority` / `## Evidence And Gates`) stating that `orchestrator` + `software-architect` resolve critical ambiguities with the user before `spec-writer` edits `spec/**`.
   - `core/references/workflow.md`: Add Step `0. Pre-G0 Discovery` before Step `1`.
   - `core/skills/sdd-protocol/SKILL.md`: Document Discovery handoff expectations concisely.
   - All `.sdd/` path references in updated Markdown files MUST remain compatible with `scripts/deploy.js` global path rewriting (`.sdd/` -> `${target}/.sdd/global/`).

### 4.2 `TASK-P1-02`: Context Schemas & Example Templates

#### 4.2.1 `core/schemas/feature-map.schema.json`
JSON Schema (Draft 2020-12) defining `.sdd/feature-map.json` in a consumer project:
- Required top-level fields:
  - `version`: const `1`
  - `updatedAt`: `string` (`format: "date-time"`)
  - `features`: `object` (keys matching `^[a-z0-9][a-z0-9_-]*$`), each value an object with:
    - Required: `summary` (`string`, `minLength: 1`), `owners` (`array` of canonical role names or `string`s), `files` (`array` of relative posix path `string`s, no leading `/`, no `..`), `contracts` (`array` of `string`s), `lastRunId` (`string` or `null`)
    - Optional:
      - `entrypoints`: `array` of `string`s
      - `uiRoutes`: `array` of objects `{ "path": string, "authRequired": boolean, "expectedStatus"?: integer, "readySelector"?: string }`
      - `uiFlows`: `array` of objects `{ "id": string, "route": string, "steps": array<object>, "assertions": array<object> }`
      - `dependencies`: `array` of feature ID `string`s
      - `checks`: `array` of check ID `string`s
      - `status`: enum `["active", "deprecated", "planned"]`
      - `updatedAt`: `string` (`format: "date-time"`)

#### 4.2.2 `core/schemas/memory.schema.json`
JSON Schema (Draft 2020-12) defining `.sdd/memory.json` in a consumer project:
- Required top-level fields:
  - `version`: const `1`
  - `updatedAt`: `string` (`format: "date-time"`)
  - `decisions`: `array` of objects `{ "id": string, "date": string (date-time), "feature"?: string, "decision": string, "rationale": string, "runId"?: string|null }`
  - `conventions`: `array` of objects `{ "id": string, "scope": string, "rule": string, "source"?: string }`
  - `knownPitfalls`: `array` of objects `{ "id": string, "area": string, "symptom": string, "mitigation": string, "lastSeenRunId"?: string|null, "occurrences"?: integer (>=1) }`
  - `runs`: `array` of objects `{ "runId": string, "finishedAt": string (date-time), "decision": enum["RELEASE_APPROVED","NOT_APPROVED"], "features": array<string>, "repairCycles"?: integer (>=0) }` (capped or append-ordered; `post-run.js` in Phase 4 appends here).

#### 4.2.3 Templates
- `core/templates/feature-map.example.json`: Valid against `feature-map.schema.json` showing 1 example feature (`auth-login` or `health-check`) including `uiRoutes` and `uiFlows` so Phase 2 `ui-check.js` and tests have a canonical concrete example.
- `core/templates/memory.example.json`: Valid against `memory.schema.json` showing 1 example `decision`, 1 `convention`, 1 `knownPitfall`, and an empty or 1-entry `runs` array.

### 4.3 `TASK-P1-03`: Deterministic Context CLI (`scripts/context.js`)
- Zero external dependencies; uses `scripts/lib/run.js` (`fs`, `path`, `readJson`, `writeJson`, `safePath`, `parseArgs`, `failure`).
- **Pure Import Rule:** `require('./scripts/context')` MUST produce zero filesystem, env, or console side effects. Export `{ validateContext, lookupContext, updateContext }`.
- **Supported Actions (`--action=...`):**
  1. `validate`:
     - Reads `--file=<path>` (or defaults to `--root` + `.sdd/feature-map.json` / `.sdd/memory.json` when `--kind=feature-map|memory` or inferred from filename / `--kind`).
     - Validates structure, types, relative posix paths (rejecting leading `/`, `..`, null bytes, symlinks via `safePath` check on non-null file paths when `--root` is provided), `version === 1`, and required fields.
     - Outputs JSON: `{ "ok": true, "kind": "feature-map"|"memory", "file": "...", "entries": <number> }`.
     - On validation error: outputs `{ "status": "BLOCKED", "message": "..." }` to stderr and exits with code `1` (via `failure()`).
  2. `lookup`:
     - Inputs: `--root=<dir>` (defaults to `process.cwd()`), optional `--feature=<id>`, optional `--file=<relative-path>`, optional `--kind=feature-map|memory|all` (default `all`).
     - If `.sdd/feature-map.json` or `.sdd/memory.json` does not exist in `--root`, does **NOT** fail with an error unless `--strict=true`; returns `{ "ok": true, "found": false, "features": {}, "memory": null, "matches": [] }`.
     - When present:
       - If `--feature=<id>` is given, filters `features[id]` plus directly referenced `dependencies` and matching `memory.decisions` / `memory.knownPitfalls` where `feature === id` or `area` matches.
       - If `--file=<path>` is given (normalized relative to `--root`), returns all features whose `files` or `entrypoints` match `<path>` (exact or directory prefix), plus matching `conventions` / `knownPitfalls`.
       - Output JSON: `{ "ok": true, "found": true, "featureMapPath": "...|null", "memoryPath": "...|null", "features": {...}, "decisions": [...], "conventions": [...], "knownPitfalls": [...] }`.
  3. `update`:
     - Inputs: `--root=<dir>` (defaults `process.cwd()`), `--kind=feature-map|memory`, `--input=<json-file>`, optional `--run=<run-dir>`.
     - If `--run` is provided, loads run via `loadRun(run)` and enforces `--root` matches `run.manifest.root`.
     - Reads `--input`, validates patch payload before writing:
       - For `kind=feature-map`: merges `input.features` into existing `.sdd/feature-map.json` (creating `.sdd/feature-map.json` from `version: 1` skeleton if absent), validates every file path in `files` does not escape `--root` (no `..`, no leading `/`, no symlink), sets `updatedAt` ISO timestamp, validates complete resulting document against feature-map schema rules, writes atomically via `writeJson`.
       - For `kind=memory`: merges/appends `decisions`, `conventions`, `knownPitfalls`, `runs` deduplicating by `id` (for `decisions`/`conventions`/`knownPitfalls`, updating `occurrences` / `lastSeenRunId` on matching `id`) and `runId` (for `runs`), sets `updatedAt`, validates complete resulting document, writes atomically via `writeJson`.
     - Outputs JSON: `{ "ok": true, "kind": "...", "file": "...", "updatedKeys": [...] }`.

### 4.4 `TASK-P1-04`: Semgrep Rules, Strict Preset & Stack Guardrail Presets

#### 4.4.1 `tools/semgrep.yaml` (Standard Blocking Rules)
Expand existing `tools/semgrep.yaml` (which currently has `hardcoded-secret-or-key`) to include all 13 standard blocking rules with `severity: ERROR` (or `WARNING` where specified below; note in SDD `check.js`, any new diagnostic in `after` that was not in `before` fails the gate regardless of `error` vs `warning`!):
1. `hardcoded-secret-or-key` (existing, preserve ID and broaden safely across JS/TS/Python/Go/Java without breaking existing behavior).
2. `no-eval-or-function-constructor`: `eval(...)`, `new Function(...)`, Python `eval(...)` / `exec(...)`.
3. `no-dangerously-set-inner-html`: React `dangerouslySetInnerHTML`.
4. `no-child-process-shell-true`: Node `child_process` (`exec`, `execSync`, `spawn`, `spawnSync`, `execFile`, `execFileSync`) with `shell: true` (and Python `subprocess.*(..., shell=True)`).
5. `no-sql-string-concatenation`: SQL query strings built via `+` concatenation or template interpolation (`SELECT|INSERT|UPDATE|DELETE ...` concatenated with variables in JS/TS/Python/Go/Java).
6. `no-ts-ignore-comment`: `@ts-ignore` comments (JS/TS; use `pattern-regex` in `generic` or `typescript`/`javascript` languages so comments are matched reliably).
7. `no-ts-nocheck-comment`: `@ts-nocheck` comments.
8. `no-eslint-disable-comment`: `eslint-disable` / `eslint-disable-next-line` comments.
9. `no-biome-ignore-comment`: `biome-ignore` comments.
10. `no-focused-or-skipped-tests`: `.only(` / `.skip(` (`describe.only`, `it.only`, `test.only`, `describe.skip`, `it.skip`, `test.skip`) in JS/TS test files, and `@pytest.mark.skip` / `t.Skip(` / `@Disabled` where appropriate.
11. `no-python-type-ignore`: `# type: ignore` comments (Python).
12. `no-python-noqa`: `# noqa` comments (Python).
13. `no-go-nolint`: `//nolint` or `// nolint` comments (Go).
14. `no-java-suppress-warnings-all`: `@SuppressWarnings("all")` (Java).

*(Note: All comment-suppression rules MUST target actual code/comment patterns without matching documentation strings in `tools/` itself if `tools/` is excluded or scanned specifically; rule IDs MUST be unique, kebab-case, and descriptive.)*

#### 4.4.2 `tools/semgrep.strict.yaml` (Opt-in Strict Rules)
Opt-in rule pack (imported via `--config=.sdd/tools/semgrep.yaml --config=.sdd/tools/semgrep.strict.yaml` or `include` / standalone):
1. `strict-no-react-use-effect`: Flags `useEffect(...)` / `React.useEffect(...)` in JS/TSX to encourage derived state, event handlers, or server/query hooks unless explicitly justified as legacy debt.
2. `strict-no-unsafe-ts-cast`: Flags `as any` and `as unknown as` in TypeScript.
3. `strict-no-narrative-step-comment`: Flags obvious narrative step comments like `// Step 1:`, `// Initialize variables`, `# Step 1:` using a targeted regex.
4. `strict-no-empty-catch`: Flags empty `catch (...) {}` or `except ...: pass` blocks that silently swallow errors.

#### 4.4.3 Stack Guardrail Presets & Boundary Templates (`tools/guardrails/`)
Create directory tree `tools/guardrails/` containing both **guardrail configs** and **boundary/check templates** per stack:
- `tools/guardrails/typescript/`:
  - `biome.guardrails.json`: Biome linter rules (`noExplicitAny: error`, `noDangerouslySetInnerHtml: error`, `noUnusedVariables: error`, `noUnusedImports: error`, `useConst: error`).
  - `tsconfig.strict.json`: Extendable `compilerOptions` (`strict: true`, `noUncheckedIndexedAccess: true`, `exactOptionalPropertyTypes: true`, `noImplicitOverride: true`, `noFallthroughCasesInSwitch: true`).
  - `checks.typescript.example.json`: Valid `checks.json` v1 template running `tsc --noEmit`, `biome check`, `check.js --kind=semgrep`, and `check.js --kind=lcov`.
- `tools/guardrails/python/`:
  - `ruff.guardrails.toml`: Ruff lint rules (`E`, `F`, `B`, `S` bandit security, `UP`, `I`, `ARG`, `SIM`).
  - `mypy.strict.ini`: `[mypy]` with `strict = True`, `warn_unreachable = True`, `disallow_any_explicit = True`.
  - `checks.python.example.json`: Valid `checks.json` v1 template running `ruff check`, `mypy`, `pytest --cov`, and `check.js --kind=semgrep`.
- `tools/guardrails/go/`:
  - `golangci.guardrails.yml`: `golangci-lint` linters (`errcheck`, `govet`, `staticcheck`, `gosec`, `unused`, `ineffassign`, `revive`).
  - `checks.go.example.json`: Valid `checks.json` v1 template running `go vet ./...`, `golangci-lint run`, `go test -coverprofile=coverage.out ./...`, and `check.js --kind=semgrep`.
- `tools/guardrails/java/`:
  - `checkstyle.guardrails.xml`: Minimal valid Checkstyle XML checking unused imports, empty catch blocks, `MagicNumber` / `AvoidStarImport`, and `SuppressWarningsFilter` ban.
  - `checks.java.example.json`: Valid `checks.json` v1 template for Maven/Gradle compile, Checkstyle, JUnit + JaCoCo, and `check.js --kind=semgrep`.

#### 4.4.4 `core/stacks/*/guidelines.md` Updates
Update `typescript/guidelines.md`, `python/guidelines.md`, `go/guidelines.md`, and `java/guidelines.md` to reference:
- The corresponding `.sdd/tools/guardrails/<stack>/` preset files and `.sdd/tools/semgrep.yaml` (+ `.sdd/tools/semgrep.strict.yaml` opt-in).
- Explicit boundary rules (e.g., no `as any`/`@ts-ignore` in TS; no `# type: ignore`/`# noqa` in Python; no `//nolint` or unchecked `err` in Go; no `@SuppressWarnings("all")` or raw exceptions in Java).
- Keep each `guidelines.md` concise (< 40 lines) and compatible with `deploy.js` global `.sdd/` path rewriting.

---

## 5. Data Contracts & CLI Specifications

### 5.1 `scripts/context.js` CLI Contract
```text
node scripts/context.js --action=validate --file=<path> [--kind=feature-map|memory] [--root=<dir>]
node scripts/context.js --action=lookup [--root=<dir>] [--feature=<id>] [--file=<relpath>] [--kind=feature-map|memory|all] [--strict=true|false]
node scripts/context.js --action=update --kind=feature-map|memory --input=<json-path> [--root=<dir>] [--run=<run-dir>]
```

- **Allowed Flags (`parseArgs`):** `['action', 'file', 'kind', 'root', 'feature', 'input', 'run', 'strict']`.
- **Exit Codes:** `0` on success (single JSON object on stdout); `1` on error/`BLOCKED` (single JSON `{ "status": "BLOCKED", "message": "..." }` on stderr via `failure()`).
- **Error / `BLOCKED` Conditions:**
  - Unknown or duplicate flag (`parseArgs` throws).
  - Missing `--action` or unsupported `--action`.
  - `--action=validate`: missing `--file`, file does not exist, invalid JSON, `version !== 1`, schema violation, or path escaping/symlink in `files` when `--root` is provided.
  - `--action=lookup`: `--strict=true` when `.sdd/feature-map.json` or `.sdd/memory.json` is missing; malformed JSON in existing file; `--file` escaping `--root` or traversing a symlink.
  - `--action=update`: missing `--kind` or `--input`; invalid `--input` JSON; `--run` mismatch with `--root`; schema validation failure on merged output; path escape or symlink in `features[*].files`.

---

## 6. Security & Safety Invariants

- `scripts/context.js` MUST validate every target path with `safePath(root, ...)` and MUST NEVER traverse symlinks or write outside `<root>/.sdd/`.
- `scripts/context.js` uses atomic `writeJson` (`0o600` temp file + `renameSync`).
- Semgrep rules in `tools/semgrep.yaml` and `tools/semgrep.strict.yaml` are pure YAML static definitions; no network rule registries (`--config=auto` or `p/...`) are ever referenced.
- Every `checks.<stack>.example.json` template MUST pass `configFor()` from `scripts/lib/gates.js` and use argv arrays with `shell: false` semantics.

---

## 7. Acceptance Criteria

- **`AC-P1-01` (Pre-G0 Discovery):** `core/rules/AGENTS.md`, `core/agents/orchestrator.md`, `core/agents/software-architect.md`, `core/references/workflow.md`, and `core/skills/sdd-protocol/SKILL.md` all document Pre-G0 Discovery consistently; every `core/agents/*.md` file has `< 60` lines; `npm run sync` succeeds cleanly.
- **`AC-P1-02` (Context Schemas & Templates):** `core/schemas/feature-map.schema.json` and `core/schemas/memory.schema.json` are valid JSON Schemas (`version: 1`); `core/templates/feature-map.example.json` and `core/templates/memory.example.json` validate cleanly via `scripts/context.js --action=validate`.
- **`AC-P1-03` (Context CLI):** `scripts/context.js` passes unit tests for `validate` (valid + malformed + escaping paths), `lookup` (missing files non-strict vs strict, by `--feature`, by `--file`), and `update` (atomic merge, deduplication, `--run` root verification, symlink rejection). Importing `scripts/context.js` has zero side effects.
- **`AC-P1-04` (Semgrep Guardrails):** `tools/semgrep.yaml` contains all 14 documented rules (including `hardcoded-secret-or-key` and the 13 added rules) and `tools/semgrep.strict.yaml` contains the 4 strict opt-in rules. When `semgrep` is available locally, `semgrep --validate` passes on both files; unit tests verify rule IDs, severities, and representative positive/negative snippets (if Semgrep binary is installed, executed directly; always verified structurally in Node tests).
- **`AC-P1-05` (Stack Guardrails & Templates):** `tools/guardrails/{typescript,python,go,java}/` exist with all specified preset configs and `checks.<stack>.example.json` files; every `checks.<stack>.example.json` passes `configFor()` in `tests/guardrails.test.js`; `core/stacks/*/guidelines.md` reference the corresponding presets accurately.

---

## 8. Testing Strategy

1. **`tests/context.test.js`:**
   - Pure-import check for `scripts/context.js` (mirroring `tests/adapters.test.js` pattern).
   - Validate `core/templates/feature-map.example.json` and `core/templates/memory.example.json`.
   - Reject missing `version`, wrong `version`, invalid `files` (`../outside`, `/abs/path`), invalid `uiRoutes`, malformed JSON.
   - `lookup` on empty project (non-strict `found: false`, strict `BLOCKED`), lookup by `--feature` and `--file` with dependency/decision matching.
   - `update` merges features/decisions/pitfalls atomically, deduplicates `knownPitfalls` by `id` incrementing `occurrences`, rejects `--run` root mismatch and symlinks.
2. **`tests/guardrails.test.js`:**
   - Parse `tools/semgrep.yaml` and `tools/semgrep.strict.yaml` and verify all required rule IDs and `ERROR`/`WARNING` severities.
   - Validate every `tools/guardrails/*/checks.*.example.json` using `configFor()`.
   - Verify `tools/guardrails/{typescript,python,go,java}` preset files parse cleanly (JSON/TOML/YAML/XML structure checks).
   - If `semgrep` is installed in the test environment (`which semgrep`), optionally run `semgrep --validate --config tools/semgrep.yaml --config tools/semgrep.strict.yaml` (without failing in environments lacking Semgrep).
3. **Regression:** `npm test` (all existing 72 tests + new Phase 1 tests pass with 0 skipped assertions).

---

## 9. Risks & Open Questions

- **Semgrep Regex vs AST Rules for Comment Suppressions:** Comment patterns (`@ts-ignore`, `eslint-disable`, `biome-ignore`, `# type: ignore`, `# noqa`, `//nolint`) are matched reliably across Semgrep versions using `pattern-regex` scoped to target `languages` (e.g., `[typescript, javascript]`, `[python]`, `[go]`). Implementation MUST verify with `semgrep --validate` (or document exact tested Semgrep version) that `pattern-regex` rules do not trigger parse warnings on target files.
- **No YAML Parser in Node Core:** `tests/guardrails.test.js` must validate `tools/semgrep.yaml`, `tools/semgrep.strict.yaml`, and `golangci.guardrails.yml` using deterministic structural checks or `semgrep --validate` when available, without adding third-party npm dependencies to `package.json`.

---

## 10. Decision

`READY FOR IMPLEMENTATION`
