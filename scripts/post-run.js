#!/usr/bin/env node
const { fs, path, readJson, writeJson, safePath, loadRun, parseArgs, failure } = require('./lib/run');
const { updateContext } = require('./context');
const { cleanupWorktrees } = require('./workspace');

const ALLOWED_FLAGS = ['run', 'input', 'cleanup-worktrees'];
const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function parseBooleanFlag(value, defaultVal = true) {
  if (value === undefined) return defaultVal;
  if (typeof value === 'boolean') return value;
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new Error(`Invalid --cleanup-worktrees value: ${value}`);
}

function assertNotSddSourceRepo(root) {
  const selfRoot = fs.realpathSync(path.resolve(__dirname, '..'));
  if (root === selfRoot) {
    throw new Error('Refusing post-run mutation on universal-sdd-agents source repository');
  }
  const pkgFile = path.join(root, 'package.json');
  if (fs.existsSync(pkgFile) && fs.existsSync(path.join(root, 'core/roles.json'))) {
    try {
      const pkg = readJson(pkgFile);
      if (pkg?.name === 'universal-sdd-agents') {
        throw new Error('Refusing post-run mutation on universal-sdd-agents source repository');
      }
    } catch (error) {
      if (error.message.includes('universal-sdd-agents')) throw error;
    }
  }
}

function buildLearningProposals(run, repairCycles) {
  const proposals = [];
  const evidenceDir = safePath(run.directory, 'evidence');
  const entries = fs.existsSync(evidenceDir) ? fs.readdirSync(evidenceDir).sort() : [];

  for (const name of entries) {
    if (!/^review\..+\.json$/.test(name)) continue;
    const review = readJson(safePath(evidenceDir, name));
    const findings = Array.isArray(review.findings) ? review.findings : [];
    const priorFindings = Array.isArray(review.priorFindings) ? review.priorFindings : [];
    const recommendations = Array.isArray(review.recommendations) ? review.recommendations : [];

    for (const item of [...findings, ...priorFindings]) {
      const msg = typeof item === 'string' ? item : (item?.message ?? item?.summary ?? JSON.stringify(item));
      const isRuleLike = typeof item === 'object' && (item?.rule || item?.severity === 'critical' || /security|semgrep|lint/i.test(msg));
      proposals.push({
        id: `prop-${String(proposals.length + 1).padStart(3, '0')}`,
        kind: isRuleLike ? 'semgrep-rule' : 'eval-scenario',
        source: name,
        summary: `Candidate from ${review.role ?? name}: ${msg}`,
        rationale: review.reason ?? 'Recorded in independent review findings',
        draftArtifact: typeof item === 'object' ? item : { note: item }
      });
    }
    for (const rec of recommendations) {
      const msg = typeof rec === 'string' ? rec : (rec?.summary ?? JSON.stringify(rec));
      proposals.push({
        id: `prop-${String(proposals.length + 1).padStart(3, '0')}`,
        kind: typeof rec === 'object' && rec?.kind ? rec.kind : 'eval-scenario',
        source: name,
        summary: `Review recommendation (${review.role ?? name}): ${msg}`,
        rationale: review.reason ?? 'Recorded in independent review recommendations',
        draftArtifact: typeof rec === 'object' ? rec : { recommendation: rec }
      });
    }
  }

  for (const name of entries) {
    if (!/^verify\..+\.json$/.test(name)) continue;
    const verifyDoc = readJson(safePath(evidenceDir, name));
    const failedChecks = (verifyDoc.checks ?? []).filter(c => c.status !== 'PASS' || c.diagnosticCount > 0);
    for (const check of failedChecks) {
      proposals.push({
        id: `prop-${String(proposals.length + 1).padStart(3, '0')}`,
        kind: 'eval-scenario',
        source: name,
        summary: `Capture regression for verify check '${check.id}' (${check.diagnosticCount ?? 0} diagnostics)`,
        rationale: 'Fast-feedback verify check flagged diagnostics before final approval',
        draftArtifact: {
          slot: verifyDoc.slot,
          checkId: check.id,
          sampleDiagnostics: (check.diagnostics ?? []).slice(0, 3)
        }
      });
    }
  }

  if (repairCycles >= 2) {
    proposals.push({
      id: `prop-${String(proposals.length + 1).padStart(3, '0')}`,
      kind: 'memory-pitfall',
      source: 'repair-cycles',
      summary: `Run required ${repairCycles} repair cycles before G5 approval`,
      rationale: 'Repeated repair cycles indicate missing pre-G0 clarity, contract coverage, or guardrail rule',
      draftArtifact: {
        runId: run.manifest.runId,
        repairCycles,
        suggestedAction: 'Review diff/pitfalls and promote a deterministic guardrail or eval scenario'
      }
    });
  }

  return proposals;
}

function postRun({ directory, input, cleanupWorktrees: cleanupFlag = true } = {}) {
  if (!directory) throw new Error('Missing --run directory');
  if (input === undefined || input === '') throw new Error('Missing --input metadata file');
  const shouldCleanup = parseBooleanFlag(cleanupFlag, true);

  const run = loadRun(directory);
  assertNotSddSourceRepo(run.manifest.root);

  const g5Path = safePath(run.directory, 'evidence/G5.after.json');
  if (!fs.existsSync(g5Path)) {
    throw new Error('Missing evidence/G5.after.json; G5 PASS is required before post-run');
  }
  const g5 = readJson(g5Path);
  if (
    g5.version !== 1
    || g5.runId !== run.manifest.runId
    || g5.gate !== 'G5'
    || g5.phase !== 'after'
    || g5.status !== 'PASS'
    || g5.decision !== 'RELEASE_APPROVED'
  ) {
    throw new Error(`G5 is not RELEASE_APPROVED (status=${g5.status}, decision=${g5.decision})`);
  }

  const inputData = typeof input === 'string'
    ? (() => {
        const resolved = path.resolve(input);
        if (!fs.existsSync(resolved) || fs.lstatSync(resolved).isSymbolicLink() || !fs.statSync(resolved).isFile()) {
          throw new Error(`Invalid --input file: ${input}`);
        }
        return readJson(resolved);
      })()
    : input;

  if (!isPlainObject(inputData)) throw new Error('Post-run --input must be a JSON object');
  const repairCycles = inputData.repairCycles ?? 0;
  if (!Number.isInteger(repairCycles) || repairCycles < 0) {
    throw new Error('Invalid repairCycles: expected integer >= 0');
  }

  const memoryInput = {
    ...(inputData.decisions !== undefined ? { decisions: inputData.decisions } : {}),
    ...(inputData.conventions !== undefined ? { conventions: inputData.conventions } : {}),
    ...(inputData.knownPitfalls !== undefined ? { knownPitfalls: inputData.knownPitfalls } : {}),
    runs: [{
      runId: run.manifest.runId,
      finishedAt: g5.finishedAt,
      decision: g5.decision,
      features: Object.keys(inputData.features ?? {}),
      repairCycles
    }]
  };

  // Validate both context updates in memory before writing either file
  if (inputData.features !== undefined) {
    updateContext({
      root: run.manifest.root,
      kind: 'feature-map',
      input: { features: inputData.features },
      run: run.directory,
      dryRun: true
    });
  }
  updateContext({
    root: run.manifest.root,
    kind: 'memory',
    input: memoryInput,
    run: run.directory,
    dryRun: true
  });

  const updatedContext = [];
  if (inputData.features !== undefined) {
    updateContext({
      root: run.manifest.root,
      kind: 'feature-map',
      input: { features: inputData.features },
      run: run.directory
    });
    updatedContext.push('feature-map');
  }

  updateContext({
    root: run.manifest.root,
    kind: 'memory',
    input: memoryInput,
    run: run.directory
  });
  updatedContext.push('memory');

  let worktreesCleaned = 0;
  if (shouldCleanup) {
    const workspacesFile = safePath(run.directory, 'workspaces.json');
    if (fs.existsSync(workspacesFile)) {
      const workspaces = readJson(workspacesFile);
      if (workspaces.mode === 'worktree') {
        const cleanRes = cleanupWorktrees({ directory: run.directory });
        worktreesCleaned = cleanRes.removed.length;
      }
    }
  }

  const proposals = buildLearningProposals(run, repairCycles);
  const learningProposalsPath = safePath(run.directory, 'evidence/learning-proposals.json');
  writeJson(learningProposalsPath, {
    version: 1,
    runId: run.manifest.runId,
    generatedAt: new Date().toISOString(),
    repairCycles,
    proposals
  });

  return {
    ok: true,
    runId: run.manifest.runId,
    updatedContext,
    worktreesCleaned,
    learningProposalsPath
  };
}

if (require.main === module) {
  try {
    const args = parseArgs(process.argv.slice(2), ALLOWED_FLAGS);
    const result = postRun({
      directory: args.run,
      input: args.input,
      cleanupWorktrees: args['cleanup-worktrees']
    });
    console.log(JSON.stringify(result));
  } catch (error) {
    failure(error);
  }
}

module.exports = { postRun };
