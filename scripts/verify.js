#!/usr/bin/env node
const { spawnSync } = require('node:child_process');
const { fs, path, hash, readJson, writeJson, safePath, contents, loadRun, scope, parseArgs, failure } = require('./lib/run');
const { configFor, coverageMetrics } = require('./lib/gates');
const { delta, changedLines } = require('./baseline');

const ALLOWED_FLAGS = ['run', 'slot', 'config', 'checks', 'gates', 'worktree', 'max-diagnostics'];
const ALLOWED_GATES = ['G0', 'G1', 'G2', 'G3', 'G4'];
const SLOT_RE = /^[a-zA-Z0-9_-]+$/;
const SEVERITIES = ['info', 'warning', 'error', 'critical'];
const FORBIDDEN_CHECK_SCRIPT_RE = /(?:^|[\\/\s'"])(gate|review|post-run|sessions|baseline)\.js(?:$|\s|['";,)])/;

function normalizeDiagnostics(data, root) {
  if (data.complete !== true || !Array.isArray(data.diagnostics)) {
    throw new Error('Complete structured diagnostic report required');
  }
  return data.diagnostics.map(item => {
    if (!item.file || !item.rule || !item.message || !item.fingerprint || !SEVERITIES.includes(item.severity)) {
      throw new Error('Diagnostic identity/context/severity missing');
    }
    const file = path.relative(root, safePath(root, item.file)).split(path.sep).join('/');
    if (item.line !== undefined && (!Number.isInteger(item.line) || item.line < 1)) {
      throw new Error('Invalid diagnostic line');
    }
    return { ...item, file };
  });
}

function parseMaxDiagnostics(value) {
  if (value === undefined) return 25;
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(num) || num < 1 || num > 200) {
    throw new Error('Invalid --max-diagnostics: expected integer between 1 and 200');
  }
  return num;
}

function safeAbsoluteInRoot(root, absolutePath) {
  for (let cur = path.dirname(absolutePath); cur !== path.dirname(cur); cur = path.dirname(cur)) {
    try {
      if (fs.realpathSync(cur) === root) {
        const rel = path.relative(cur, absolutePath);
        return safePath(root, rel);
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return safePath(root, absolutePath);
}

function isAllowedVerifyConfigPath(relConfig) {
  if (relConfig === 'spec' || relConfig.startsWith('spec/') || relConfig.startsWith('.sdd/spec/')) {
    return false;
  }
  return relConfig === 'checks.json'
    || relConfig === '.sdd/checks.json'
    || /^\.sdd\/checks\.[^/]+\.json$/.test(relConfig)
    || (relConfig.startsWith('.sdd/') && relConfig.endsWith('.json'));
}

function resolveConfigFile(configPath, run) {
  if (typeof configPath !== 'string' || !configPath.trim() || /[\0\r\n]/.test(configPath)) {
    throw new Error('Valid --config path required');
  }
  const resolved = path.isAbsolute(configPath)
    ? safeAbsoluteInRoot(run.manifest.root, configPath)
    : safePath(run.manifest.root, configPath);

  const relConfig = path.relative(run.manifest.root, resolved).split(path.sep).join('/');
  if (!isAllowedVerifyConfigPath(relConfig)) {
    throw new Error(`Disallowed verify config path: ${relConfig}`);
  }

  const workspacesFile = safePath(run.directory, 'workspaces.json');
  if (fs.existsSync(workspacesFile)) {
    const workspaces = readJson(workspacesFile);
    const assigned = Object.values(workspaces.slots ?? {}).some(
      entry => Array.isArray(entry.assignedFiles) && entry.assignedFiles.includes(relConfig)
    );
    if (assigned) {
      throw new Error(`Verify config path is writer-assigned in workspaces.json: ${relConfig}`);
    }
  }

  if (Object.hasOwn(run.manifest.files, relConfig)) {
    const current = contents(run.manifest.root, relConfig);
    const currentHash = current === null ? null : hash(current);
    if (currentHash !== run.manifest.files[relConfig].hash) {
      throw new Error(`Verify config modified since baseline capture: ${relConfig}`);
    }
  }

  return resolved;
}

function assertSafeVerifyCommand(check) {
  for (const arg of check.command) {
    if (FORBIDDEN_CHECK_SCRIPT_RE.test(arg)) {
      throw new Error(`Forbidden governance script target in verify check '${check.id}': ${arg}`);
    }
  }
}

function computeExecutionDelta(run, executionRoot) {
  if (executionRoot === run.manifest.root) return delta(run.directory).changes;
  const beforeRoot = path.join(run.directory, 'before');
  return Object.entries(run.manifest.files).flatMap(([file, entry]) => {
    const after = contents(executionRoot, file);
    if ((after === null ? null : hash(after)) === entry.hash) return [];
    const before = contents(beforeRoot, file);
    return [{
      file,
      kind: before === null ? 'added' : after === null ? 'deleted' : 'modified',
      lines: changedLines(before, after)
    }];
  });
}

function parseGateList(gatesArg, hasChecks) {
  if (gatesArg === undefined) return hasChecks ? [...ALLOWED_GATES] : ['G1'];
  const list = (Array.isArray(gatesArg) ? gatesArg : String(gatesArg).split(','))
    .map(g => g.trim())
    .filter(Boolean);
  if (!list.length) throw new Error('At least one gate required when --gates is specified');
  for (const gate of list) {
    if (!ALLOWED_GATES.includes(gate)) {
      throw new Error(`Unsupported gate for verify: ${gate} (allowed: ${ALLOWED_GATES.join(', ')})`);
    }
  }
  return [...new Set(list)];
}

function parseCheckList(checksArg) {
  if (checksArg === undefined) return null;
  const list = (Array.isArray(checksArg) ? checksArg : String(checksArg).split(','))
    .map(c => c.trim())
    .filter(Boolean);
  if (!list.length) throw new Error('At least one check ID required when --checks is specified');
  return [...new Set(list)];
}

function verify({
  directory,
  slot,
  configPath,
  checks,
  gates,
  worktree,
  maxDiagnostics = 25,
  runner = spawnSync
} = {}) {
  if (!directory) throw new Error('Missing --run directory');
  const run = loadRun(directory);
  if (typeof slot !== 'string' || !SLOT_RE.test(slot)) {
    throw new Error('Invalid or missing --slot identifier');
  }
  const maxDiag = parseMaxDiagnostics(maxDiagnostics);

  const sessionsFile = safePath(run.directory, 'sessions.json');
  if (!fs.existsSync(sessionsFile)) throw new Error('Missing sessions.json in run directory');
  const registry = readJson(sessionsFile);
  if (registry.runId !== run.manifest.runId) throw new Error('Session registry belongs to another run');

  const { roles } = readJson(path.join(__dirname, '../core/roles.json'));
  const writerMatches = Object.values(registry.sessions ?? {}).filter(entry => (
    entry.slot === slot
    && roles[entry.role]?.kind === 'writer'
    && roles[entry.role]?.verify === true
  ));
  if (!writerMatches.length) {
    throw new Error(`No registered verified writer session for slot: ${slot}`);
  }

  let executionRoot = run.manifest.root;
  if (worktree !== undefined) {
    if (typeof worktree !== 'string' || !worktree.trim() || /[\0\r\n]/.test(worktree)) {
      throw new Error('Invalid --worktree path');
    }
    if (!fs.existsSync(worktree) || fs.lstatSync(worktree).isSymbolicLink() || !fs.statSync(worktree).isDirectory()) {
      throw new Error(`Invalid worktree directory: ${worktree}`);
    }
    const resolvedWorktree = fs.realpathSync(worktree);
    const worktreeMatches = writerMatches.some(entry => {
      if (typeof entry.worktree !== 'string' || !entry.worktree || !fs.existsSync(entry.worktree)) return false;
      return fs.realpathSync(entry.worktree) === resolvedWorktree;
    });
    if (!worktreeMatches) {
      throw new Error(`Worktree does not match registered session worktree for slot: ${slot}`);
    }
    executionRoot = resolvedWorktree;
  }

  const resolvedConfig = resolveConfigFile(configPath, run);
  const { config, digest } = configFor(resolvedConfig);

  const requestedChecks = parseCheckList(checks);
  const selectedGates = parseGateList(gates, Boolean(requestedChecks));

  const available = [];
  for (const gate of selectedGates) {
    const def = config.gates[gate];
    if (!def.applicable) continue;
    for (const check of def.checks ?? []) {
      available.push({ gate, check });
    }
  }

  let selected;
  if (requestedChecks) {
    const byId = new Map();
    for (const item of available) {
      if (!byId.has(item.check.id)) byId.set(item.check.id, item);
    }
    selected = requestedChecks.map(id => {
      const match = byId.get(id);
      if (!match) throw new Error(`Unknown or non-applicable check ID: ${id}`);
      return match;
    });
  } else {
    selected = available;
  }

  if (!selected.length) {
    throw new Error(`No applicable checks found for gates: ${selectedGates.join(', ')}`);
  }

  const prepared = selected.map(({ gate, check }) => {
    assertSafeVerifyCommand(check);
    const cwd = check.cwd && check.cwd !== '.' ? safePath(executionRoot, check.cwd) : executionRoot;
    if (!fs.statSync(cwd).isDirectory()) throw new Error(`Check cwd must be a directory: ${check.cwd}`);
    return { gate, check, cwd };
  });

  const startedAt = new Date().toISOString();
  const currentScope = scope(run);
  const scopeDigest = currentScope.digest;
  const deltaChanges = prepared.some(item => item.check.format === 'coverage')
    ? computeExecutionDelta(run, executionRoot)
    : null;

  const checkResults = [];
  for (const { gate, check, cwd } of prepared) {
    const started = Date.now();
    const execution = runner(check.command[0], check.command.slice(1), {
      cwd,
      encoding: 'utf8',
      timeout: check.timeoutMs ?? 120000,
      maxBuffer: 16 * 1024 * 1024,
      shell: false,
      env: {
        ...process.env,
        SDD_RUN: run.directory,
        SDD_ROOT: executionRoot,
        SDD_PHASE: 'verify',
        SDD_SCOPE_DIGEST: scopeDigest,
        SDD_RUN_ID: run.manifest.runId,
        SDD_SLOT: slot
      }
    });
    const durationMs = Date.now() - started;
    const exitCode = execution.status ?? null;
    const stdout = String(execution.stdout ?? '');
    const stderr = String(execution.stderr ?? '');

    let status = 'BLOCKED';
    let diagnostics = [];
    let diagnosticCount = 0;
    let truncated = false;
    let summary = '';

    try {
      if (execution.error || execution.signal || exitCode === null || exitCode === undefined) {
        throw new Error(execution.error?.message ?? `Check terminated: ${execution.signal}`);
      }
      if (check.format === 'exit-code') {
        if (exitCode === 0) {
          status = 'PASS';
          summary = '0 diagnostics (0 truncated)';
        } else {
          status = 'FAIL';
          const tailLines = `${stderr}\n${stdout}`.split(/\r?\n/).filter(line => line.trim()).slice(-10);
          const allDiag = tailLines.map((message, idx) => ({
            file: '.',
            line: idx + 1,
            rule: check.id,
            severity: 'error',
            message
          }));
          diagnosticCount = allDiag.length;
          diagnostics = allDiag.slice(0, maxDiag);
          truncated = diagnosticCount > maxDiag;
          summary = tailLines.join('\n') || `Exited with code ${exitCode}`;
        }
      } else {
        const data = JSON.parse(stdout);
        if (data.runId !== run.manifest.runId || data.scopeDigest !== scopeDigest || data.phase !== 'verify') {
          throw new Error('Report missing current run/scope/phase provenance');
        }
        if (data.toolStatus === 'BLOCKED') {
          throw new Error(data.reason ?? 'Tool unavailable/incomplete');
        }
        if (check.format === 'coverage') {
          if (exitCode !== 0) throw new Error('Coverage producer failed');
          const metrics = coverageMetrics(data, check, deltaChanges, executionRoot);
          const failed = (metrics.lineCoverage !== null && metrics.lineCoverage < check.lineThreshold)
            || (metrics.branchCoverage !== null && metrics.branchCoverage < check.branchThreshold);
          status = failed ? 'FAIL' : 'PASS';
          summary = `line=${metrics.lineCoverage ?? 'n/a'} branch=${metrics.branchCoverage ?? 'n/a'}`;
        } else {
          const allDiag = normalizeDiagnostics(data, executionRoot);
          if (exitCode !== 0 && !allDiag.length) throw new Error('Nonzero exit without diagnostics');
          diagnosticCount = allDiag.length;
          truncated = diagnosticCount > maxDiag;
          diagnostics = allDiag.slice(0, maxDiag).map(item => ({
            file: item.file,
            ...(item.line !== undefined ? { line: item.line } : {}),
            rule: item.rule,
            severity: item.severity,
            message: item.message
          }));
          status = diagnosticCount > 0 ? 'FAIL' : 'PASS';
          summary = `${diagnostics.length} diagnostics (${diagnosticCount - diagnostics.length} truncated)`;
        }
      }
    } catch (error) {
      status = 'BLOCKED';
      summary = error.message;
    }

    checkResults.push({
      gate,
      id: check.id,
      status,
      exitCode,
      durationMs,
      diagnosticCount,
      truncated,
      diagnostics,
      summary
    });
  }

  const overallStatus = checkResults.some(c => c.status === 'BLOCKED')
    ? 'BLOCKED'
    : checkResults.some(c => c.status === 'FAIL')
      ? 'FAIL'
      : 'PASS';

  const result = {
    version: 1,
    kind: 'sdd-verify',
    runId: run.manifest.runId,
    slot,
    executionRoot,
    configDigest: digest,
    status: overallStatus,
    startedAt,
    finishedAt: new Date().toISOString(),
    checks: checkResults
  };

  const reportPath = safePath(run.directory, `evidence/verify.${slot}.json`);
  writeJson(reportPath, result);
  return result;
}

if (require.main === module) {
  try {
    const args = parseArgs(process.argv.slice(2), ALLOWED_FLAGS);
    const result = verify({
      directory: args.run,
      slot: args.slot,
      configPath: args.config,
      checks: args.checks,
      gates: args.gates,
      worktree: args.worktree,
      maxDiagnostics: args['max-diagnostics']
    });
    console.log(JSON.stringify(result));
    if (result.status !== 'PASS') process.exitCode = 1;
  } catch (error) {
    failure(error);
  }
}

module.exports = { verify };
