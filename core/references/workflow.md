# SDD workflow and session ownership

For AI/model/retrieval changes and automation integrations, use
[AI workflow, acceptance and evidence](ai-workflow.md). ai-engineer and
automation-integration-agent implement assigned files; QA loads ai-evaluation and
security loads ai-security for independent review. Skills do not add reviewer roles.

0. Pre-G0 Discovery: Before baseline capture or any scoped write, orchestrator checks
   project context (`feature-map.json` / `memory.json`) via
   `.sdd/scripts/context.js --action=lookup` when present and asks software-architect
   to surface critical ambiguities (edge cases, UX states, input/output contracts,
   persistence, or trust boundaries). Clarify them interactively with the user
   (preferring structured multiple-choice questions with a recommended option). No
   spec-writer or writer delegation is allowed until critical ambiguities are resolved.
   Low-ambiguity fast path: when contracts, paths, and acceptance are already explicit,
   record "no critical ambiguities" and proceed directly to step 1.
1. Orchestrator delimits the objective. Software-architect resolves actual decision
   points; planner-agent proposes preliminary scope/checks without authorizing code.
   Capture before-copies including spec, configuration inputs and anticipated files,
   then run initial checks BEFORE any scoped edit. No Git repository is required.
2. Spec-writer owns the active spec under spec/. G0 verifies its configured checks
   and readiness. Missing initial spec/tool evidence cannot be used to waive errors.
3. Resume planner-agent to map approved acceptance to tasks, owners, dependencies,
   consumers and gates. Finalization may narrow the plan, never silently expand
   writes or waive acceptance. Config changes invalidate old diagnostic comparison;
   a newly selected failing check needs baseline reproduction before debt attribution.
4. Writers implement ready tasks. Coordinator extends baseline BEFORE newly scoped
   files are edited. For parallel writers, coordinator prepares hybrid isolation via
   `.sdd/scripts/workspace.js --action=create` (`--isolation=auto` resolves to detached
   ephemeral `git worktree` when Git `HEAD` exists, or `disjoint` when Git is absent,
   enforcing `--action=check-disjoint`). Record any `worktree` path in `sessions.json`
   and include it in the writer handoff. Owner sessions are reused; references do not
   grant write access. During implementation, writers with `verify: true` may run
   bounded fast-feedback via `node .sdd/scripts/verify.js` (passing `--worktree=...`
   in `worktree` mode) on configured checks. On advisory harnesses (Cursor, Windsurf,
   Antigravity) or when subagent Bash is unavailable/denied, writers return changes +
   proposed check IDs and orchestrator runs `node .sdd/scripts/verify.js` in a
   fast-loop fallback (up to 3 retries max) before escalating or proceeding to full
   gates. Passing `verify.js` NEVER substitutes for `.sdd/scripts/gate.js --phase=after`
   or independent reviews.
5. Before unified `G2`–`G4` and independent review in `worktree` mode, coordinator runs
   `.sdd/scripts/workspace.js --action=verify-scope` and `--action=reconcile --order=...`
   in planner dependency order (no commits or branch switches; any `CONFLICT` or scope
   violation stops reconciliation and escalates to owning slots). Coordinator then runs
   `G1`–`G4` for the delta on the reconciled root. G0 must also be current at release.
   Gate commands may inspect entire dependent projects, but existing verified
   diagnostics do not block the delta. Changed acceptance and new failures always matter.
6. Code-review-agent independently challenges source, tests and evidence. QA,
   security and gate evaluator inspect the relevant acceptance/evidence. Repairs
   resume original owners; two ineffective cycles trigger root-cause diagnosis.
7. G5 aggregates current G0–G4 evidence and independent review artifacts. Final
   response distinguishes passed checks, unchanged debt and unresolved evidence.
   Run `.sdd/scripts/workspace.js --action=cleanup` after G5 (or on run abort) to
   remove temporary SDD worktrees under `<run>/worktrees/`.

## Session registry

One execution directory owns baseline, evidence and sessions.json. The registry is
coordination metadata, not an approval ledger or lock. It records real harness IDs
by harness + parentSession + role + owner slot; never by task ID alone.

Before spawning: lookup. If found, resume the exact ID with new objective/delta and
changed references. OpenCode uses task_id. Claude Code uses SendMessage to the
returned agent ID (or the installed version's explicit resume mechanism). Preserve
the parent session as required by the harness. Antigravity conversation handles and
other harness resume mechanisms must be confirmed in the running harness; never
invent tools. If unavailable/expired, record the reason and explicitly replace the
ID after a fresh launch. Reload only then, or when guidance actually changed.

The registry cannot launch/resume a remote agent itself; the coordinator must call
the harness tool. A stored ID is not evidence that the provider retained context.
Concurrent owners use distinct slots; serialize registry updates through coordinator.
Do not share a run across checkouts or unrelated objectives.

## Scope and old debt

Before evidence is accepted only when captured against the original baseline inputs
with the same check definition. Diagnostic comparison uses file, identity, severity,
message and context fingerprint, with multiplicity preserved. New or aggravated
findings block even in unchanged consumer files. Unstructured failures cannot be
waived as old debt. Necessary missing evidence remains BLOCKED.

A baseline is not a sandbox: it tracks explicitly selected files and their dependencies.
Include all relevant inputs in scope. Review ownership violations separately. Do not
run destructive commands to manufacture a baseline or reset user changes.
