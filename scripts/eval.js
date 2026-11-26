#!/usr/bin/env node
const { spawnSync } = require('node:child_process');
const { fs, path, os, hash, readJson, writeJson, safePath, parseArgs, failure } = require('./lib/run');
const { configFor } = require('./lib/gates');
const { validateContext } = require('./context');
const { compile } = require('./sync');

const ALLOWED_FLAGS = ['mode', 'root', 'scenario', 'repetitions', 'max-cost-usd', 'max-tokens', 'runner', 'baseline-report', 'out'];
const REPO_ROOT = path.resolve(__dirname, '..');
const EXPECTED_SCRIPTS = [
  'baseline.js', 'check.js', 'context.js', 'deploy.js', 'eval.js', 'gate.js',
  'post-run.js', 'review.js', 'sessions.js', 'sonar-check.js', 'sync.js',
  'ui-check.js', 'verify.js', 'workspace.js'
];
const PLACEHOLDER_SDD_PATHS = new Set(['checks.json', 'feature-map.json', 'memory.json']);

function listFilesRecursive(dir, base = dir) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', '.DS_Store', '.git'].includes(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      throw new Error(`Symlink rejected in directory tree: ${path.relative(base, full)}`);
    }
    if (entry.isDirectory()) {
      results.push(...listFilesRecursive(full, base));
    } else if (entry.isFile()) {
      results.push(path.relative(base, full).split(path.sep).join('/'));
    }
  }
  return results.sort();
}

function listSymlinksRecursive(dir, base = dir) {
  const links = [];
  if (!fs.existsSync(dir)) return links;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', '.DS_Store', '.git'].includes(entry.name)) continue;
    const full = path.join(dir, entry.name);
    const rel = path.relative(base, full).split(path.sep).join('/');
    if (entry.isSymbolicLink()) {
      links.push(rel);
    } else if (entry.isDirectory()) {
      links.push(...listSymlinksRecursive(full, base));
    }
  }
  return links.sort();
}

function collectCoreFilesForRefCheck(root) {
  const candidates = [path.join(root, 'core/rules/AGENTS.md')];
  for (const dir of ['core/agents', 'core/references']) {
    const abs = path.join(root, dir);
    if (fs.existsSync(abs)) {
      for (const name of fs.readdirSync(abs)) {
        if (name.endsWith('.md')) candidates.push(path.join(abs, name));
      }
    }
  }
  const skillsDir = path.join(root, 'core/skills');
  if (fs.existsSync(skillsDir)) {
    for (const entry of fs.readdirSync(skillsDir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        const skillMd = path.join(skillsDir, entry.name, 'SKILL.md');
        if (fs.existsSync(skillMd)) candidates.push(skillMd);
      }
    }
  }
  const stacksDir = path.join(root, 'core/stacks');
  if (fs.existsSync(stacksDir)) {
    for (const entry of fs.readdirSync(stacksDir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        const guide = path.join(stacksDir, entry.name, 'guidelines.md');
        if (fs.existsSync(guide)) candidates.push(guide);
      }
    }
  }
  const templatesDir = path.join(root, 'core/templates');
  if (fs.existsSync(templatesDir)) {
    for (const name of fs.readdirSync(templatesDir)) {
      if (name.endsWith('.json')) candidates.push(path.join(templatesDir, name));
    }
  }
  return candidates.filter(file => fs.existsSync(file));
}

function extractSddReferences(content) {
  const refs = [];
  const re = /\.sdd\/([A-Za-z0-9._/*<>-]*)/g;
  let match;
  while ((match = re.exec(content)) !== null) {
    let raw = match[1].replace(/[.,`'"):\];*]+$/, '');
    if (!raw || raw === '/') continue;
    if (raw.endsWith('/')) raw = raw.slice(0, -1);
    if (!raw || raw.startsWith('global') || raw.includes('<') || raw.includes('>') || raw.includes('A_IMPLEMENTAR')) continue;
    if (PLACEHOLDER_SDD_PATHS.has(raw)) continue;
    refs.push(raw);
  }
  return refs;
}

function runDeterministicEval({ root = REPO_ROOT } = {}) {
  const resolvedRoot = fs.realpathSync(root);
  const failures = [];
  let checksRun = 0;

  // 1. Role registry & agent/skill parity (no orphan retired roles)
  checksRun++;
  let roles = {};
  try {
    const rolesDoc = readJson(path.join(resolvedRoot, 'core/roles.json'));
    if (rolesDoc.version !== 1 || !rolesDoc.roles?.orchestrator) {
      failures.push({ check: 'roles-and-skills', message: 'Invalid core/roles.json version or missing orchestrator' });
    } else {
      roles = rolesDoc.roles;
      const roleNames = Object.keys(roles);
      for (const name of roleNames) {
        if (!fs.existsSync(path.join(resolvedRoot, 'core/agents', `${name}.md`))) {
          failures.push({ check: 'roles-and-skills', message: `Missing core/agents/${name}.md` });
        }
        if (!fs.existsSync(path.join(resolvedRoot, 'core/skills', name, 'SKILL.md'))) {
          failures.push({ check: 'roles-and-skills', message: `Missing core/skills/${name}/SKILL.md` });
        }
      }
      const agentFiles = fs.readdirSync(path.join(resolvedRoot, 'core/agents')).filter(f => f.endsWith('.md'));
      for (const file of agentFiles) {
        const base = file.slice(0, -3);
        if (!Object.hasOwn(roles, base)) {
          failures.push({ check: 'roles-and-skills', message: `Orphan agent prompt: core/agents/${file}` });
        }
      }
      if (fs.existsSync(path.join(resolvedRoot, 'core/skills/software-architect-orchestrator'))) {
        failures.push({ check: 'roles-and-skills', message: 'Orphan retired skill directory: software-architect-orchestrator' });
      }
    }
  } catch (error) {
    failures.push({ check: 'roles-and-skills', message: error.message });
  }

  // 2. Agent prompt length (< 60 lines)
  checksRun++;
  try {
    const agentsDir = path.join(resolvedRoot, 'core/agents');
    for (const file of fs.readdirSync(agentsDir).filter(f => f.endsWith('.md'))) {
      const lines = fs.readFileSync(path.join(agentsDir, file), 'utf8').split('\n').length;
      if (lines >= 60) {
        failures.push({ check: 'agent-prompt-lines', message: `core/agents/${file} has ${lines} lines (must be < 60)` });
      }
    }
  } catch (error) {
    failures.push({ check: 'agent-prompt-lines', message: error.message });
  }

  // 3. .sdd/ path reference integrity
  checksRun++;
  try {
    for (const file of collectCoreFilesForRefCheck(resolvedRoot)) {
      const text = fs.readFileSync(file, 'utf8');
      for (const rel of extractSddReferences(text)) {
        try {
          const abs = safePath(resolvedRoot, rel);
          if (!fs.existsSync(abs)) {
            failures.push({
              check: 'sdd-references',
              message: `Broken .sdd/${rel} reference in ${path.relative(resolvedRoot, file)}`
            });
          }
        } catch (error) {
          failures.push({
            check: 'sdd-references',
            message: `Invalid .sdd/${rel} reference in ${path.relative(resolvedRoot, file)}: ${error.message}`
          });
        }
      }
    }
  } catch (error) {
    failures.push({ check: 'sdd-references', message: error.message });
  }

  // 4. Schemas & context example templates
  checksRun++;
  try {
    const schemasDir = path.join(resolvedRoot, 'core/schemas');
    for (const file of fs.readdirSync(schemasDir).filter(f => f.endsWith('.json'))) {
      const parsed = readJson(path.join(schemasDir, file));
      if (!parsed.$schema) {
        failures.push({ check: 'schemas-and-context', message: `Missing $schema in core/schemas/${file}` });
      }
    }
    validateContext({ file: path.join(resolvedRoot, 'core/templates/feature-map.example.json'), kind: 'feature-map' });
    validateContext({ file: path.join(resolvedRoot, 'core/templates/memory.example.json'), kind: 'memory' });
  } catch (error) {
    failures.push({ check: 'schemas-and-context', message: error.message });
  }

  // 5. checks*.example.json templates pass configFor()
  checksRun++;
  try {
    const checkTemplates = [];
    const tmplDir = path.join(resolvedRoot, 'core/templates');
    if (fs.existsSync(tmplDir)) {
      for (const file of fs.readdirSync(tmplDir)) {
        if (/^checks.*\.example\.json$/.test(file)) checkTemplates.push(path.join(tmplDir, file));
      }
    }
    const guardrailsDir = path.join(resolvedRoot, 'tools/guardrails');
    if (fs.existsSync(guardrailsDir)) {
      for (const stack of fs.readdirSync(guardrailsDir, { withFileTypes: true })) {
        if (!stack.isDirectory()) continue;
        const stackDir = path.join(guardrailsDir, stack.name);
        for (const file of fs.readdirSync(stackDir)) {
          if (/^checks\..*\.example\.json$/.test(file)) checkTemplates.push(path.join(stackDir, file));
        }
      }
    }
    for (const file of checkTemplates) {
      configFor(file);
    }
  } catch (error) {
    failures.push({ check: 'checks-templates', message: error.message });
  }

  // 6. Guardrails structure
  checksRun++;
  try {
    for (const rel of ['tools/semgrep.yaml', 'tools/semgrep.strict.yaml']) {
      const p = path.join(resolvedRoot, rel);
      if (!fs.existsSync(p) || !fs.readFileSync(p, 'utf8').includes('rules:')) {
        failures.push({ check: 'guardrails-presets', message: `Invalid or missing ${rel}` });
      }
    }
    for (const stack of ['typescript', 'python', 'go', 'java']) {
      const dir = path.join(resolvedRoot, 'tools/guardrails', stack);
      if (!fs.existsSync(dir)) {
        failures.push({ check: 'guardrails-presets', message: `Missing guardrail directory: tools/guardrails/${stack}` });
      } else {
        for (const file of fs.readdirSync(dir).filter(f => f.endsWith('.json'))) {
          readJson(path.join(dir, file));
        }
      }
    }
  } catch (error) {
    failures.push({ check: 'guardrails-presets', message: error.message });
  }

  // 7. Required scripts exist
  checksRun++;
  for (const script of EXPECTED_SCRIPTS) {
    if (!fs.existsSync(path.join(resolvedRoot, 'scripts', script))) {
      failures.push({ check: 'scripts-present', message: `Missing scripts/${script}` });
    }
  }

  // 8. Adapters parity with fresh compile()
  checksRun++;
  const tempOut = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'sdd-eval-adapters-'));
  try {
    const dest = path.join(tempOut, 'adapters');
    if (resolvedRoot === fs.realpathSync(REPO_ROOT)) {
      compile(dest);
    } else {
      const res = spawnSync(process.execPath, [path.join(resolvedRoot, 'scripts/sync.js'), dest], {
        cwd: resolvedRoot,
        shell: false,
        encoding: 'utf8'
      });
      if (res.error || res.status !== 0) {
        throw new Error(`sync.js failed: ${res.error?.message ?? res.stderr}`);
      }
    }
    const adaptersDir = path.join(resolvedRoot, 'adapters');
    const actualFiles = listFilesRecursive(adaptersDir);
    const expectedFiles = listFilesRecursive(dest);
    if (JSON.stringify(actualFiles) !== JSON.stringify(expectedFiles)) {
      failures.push({ check: 'adapters-parity', message: 'adapters/ file list differs from compile() output' });
    } else {
      for (const rel of expectedFiles) {
        const a = fs.readFileSync(path.join(adaptersDir, rel));
        const b = fs.readFileSync(path.join(dest, rel));
        if (!a.equals(b)) {
          failures.push({ check: 'adapters-parity', message: `adapters/${rel} is stale relative to compile()` });
          break;
        }
      }
    }
  } catch (error) {
    failures.push({ check: 'adapters-parity', message: error.message });
  } finally {
    fs.rmSync(tempOut, { recursive: true, force: true });
  }

  return {
    version: 1,
    mode: 'deterministic',
    status: failures.length ? 'FAIL' : 'PASS',
    checksRun,
    failures
  };
}

function globToRegExp(glob) {
  let out = '^';
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i];
    if (ch === '*') {
      if (glob[i + 1] === '*') {
        if (glob[i + 2] === '/') {
          out += '(?:.*/)?';
          i += 2;
        } else {
          out += '.*';
          i += 1;
        }
      } else {
        out += '[^/]*';
      }
    } else if (ch === '?') {
      out += '[^/]';
    } else {
      out += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`${out}$`);
}

function copyTree(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (['node_modules', '.DS_Store', '.git'].includes(entry.name)) continue;
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isDirectory()) copyTree(from, to);
    else if (entry.isFile()) fs.copyFileSync(from, to);
  }
}

function snapshotTree(dir) {
  const map = new Map();
  const symlinks = listSymlinksRecursive(dir);
  for (const rel of listFilesRecursiveWithSymlinksSkipped(dir)) {
    map.set(rel, hash(fs.readFileSync(path.join(dir, rel))));
  }
  return { files: map, symlinks };
}

function listFilesRecursiveWithSymlinksSkipped(dir, base = dir) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', '.DS_Store', '.git'].includes(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) results.push(...listFilesRecursiveWithSymlinksSkipped(full, base));
    else if (entry.isFile()) results.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return results.sort();
}

function parseRunnerCommand(runnerSpec) {
  if (Array.isArray(runnerSpec)) return [runnerSpec[0], runnerSpec.slice(1)];
  const trimmed = String(runnerSpec).trim();
  if (fs.existsSync(trimmed) && fs.statSync(trimmed).isFile()) {
    if (/\.(cjs|mjs|js)$/.test(trimmed)) return [process.execPath, [trimmed]];
    return [trimmed, []];
  }
  const parts = trimmed.split(/\s+/);
  return [parts[0], parts.slice(1)];
}

function runLiveEval({
  root = REPO_ROOT,
  scenario = 'all',
  repetitions = 3,
  maxCostUsd = 2.0,
  maxTokens = 200000,
  runner,
  baselineReport,
  out
} = {}) {
  const rawRunner = runner ?? process.env.SDD_EVAL_RUNNER;
  const effectiveRunner = Array.isArray(rawRunner)
    ? rawRunner.map(s => String(s).trim()).filter(Boolean)
    : typeof rawRunner === 'string'
      ? rawRunner.trim()
      : '';
  if (!effectiveRunner || (Array.isArray(effectiveRunner) && !effectiveRunner.length)) {
    return {
      version: 1,
      mode: 'live',
      status: 'BLOCKED',
      message: 'Explicit --runner or SDD_EVAL_RUNNER is required for live evals'
    };
  }
  const repCount = typeof repetitions === 'number' ? repetitions : Number(repetitions);
  if (!Number.isInteger(repCount) || repCount < 1 || repCount > 10) {
    throw new Error('Invalid --repetitions: expected integer 1..10');
  }
  const maxCost = typeof maxCostUsd === 'number' ? maxCostUsd : Number(maxCostUsd);
  const maxTok = typeof maxTokens === 'number' ? maxTokens : Number(maxTokens);
  if (!Number.isFinite(maxCost) || maxCost < 0) throw new Error('Invalid --max-cost-usd');
  if (!Number.isInteger(maxTok) || maxTok < 1) throw new Error('Invalid --max-tokens');

  const resolvedRoot = fs.realpathSync(root);
  const scenariosDir = path.join(resolvedRoot, 'evals/scenarios');
  if (!fs.existsSync(scenariosDir)) throw new Error('Missing evals/scenarios directory');
  const allScenarios = fs.readdirSync(scenariosDir)
    .filter(f => f.endsWith('.json'))
    .sort()
    .map(f => readJson(path.join(scenariosDir, f)));

  const selectedScenarios = scenario === 'all'
    ? allScenarios
    : allScenarios.filter(s => s.id === scenario);
  if (!selectedScenarios.length) throw new Error(`Scenario not found: ${scenario}`);

  const [runnerExe, runnerArgs] = parseRunnerCommand(effectiveRunner);
  let totalTokens = 0;
  let totalCostUsd = 0;
  let budgetAborted = false;
  const scenarioResults = [];

  for (const scn of selectedScenarios) {
    const fixtureDir = safePath(resolvedRoot, path.join('evals/fixtures', scn.fixture));
    const allowedMatchers = (scn.allowedWriteGlobs ?? []).map(globToRegExp);
    const forbiddenRegexes = (scn.forbiddenPatterns ?? []).map(p => new RegExp(p));
    const reps = [];

    for (let rep = 1; rep <= repCount; rep++) {
      if (totalTokens >= maxTok || totalCostUsd >= maxCost) {
        budgetAborted = true;
        reps.push({
          repetition: rep,
          passed: false,
          deterministicScore: 0,
          judgeScore: null,
          tokensUsed: 0,
          costUsd: 0,
          budgetExceeded: true,
          modifiedFiles: [],
          violations: ['Budget ceiling reached before repetition start'],
          checkFailures: []
        });
        break;
      }

      const wsParent = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'sdd-live-eval-'));
      const wsDir = path.join(wsParent, 'workspace');
      try {
        copyTree(fixtureDir, wsDir);
        const beforeSnap = snapshotTree(wsDir).files;

        const execRes = spawnSync(runnerExe, runnerArgs, {
          cwd: wsDir,
          shell: false,
          encoding: 'utf8',
          timeout: scn.budget?.maxDurationMs ?? 60000,
          env: {
            ...process.env,
            SDD_EVAL_SCENARIO: scn.id,
            SDD_EVAL_REPETITION: String(rep),
            SDD_EVAL_PROMPT: scn.prompt,
            SDD_EVAL_WORKSPACE: wsDir
          }
        });

        let parsedOut = null;
        try {
          if (execRes.stdout && execRes.stdout.trim().startsWith('{')) {
            parsedOut = JSON.parse(execRes.stdout.trim());
          }
        } catch {
          parsedOut = null;
        }
        const tokensUsed = Number.isFinite(parsedOut?.tokensUsed) ? parsedOut.tokensUsed : 0;
        const costUsd = Number.isFinite(parsedOut?.costUsd) ? parsedOut.costUsd : 0;
        const judgeScore = Number.isFinite(parsedOut?.judgeScore) ? parsedOut.judgeScore : null;
        totalTokens += tokensUsed;
        totalCostUsd += costUsd;
        const budgetExceeded = totalTokens > maxTok || totalCostUsd > maxCost;
        if (budgetExceeded) budgetAborted = true;

        const afterSnapObj = snapshotTree(wsDir);
        const afterSnap = afterSnapObj.files;
        const modifiedFiles = [];
        for (const [rel, afterHash] of afterSnap.entries()) {
          if (beforeSnap.get(rel) !== afterHash) modifiedFiles.push(rel);
        }
        for (const rel of beforeSnap.keys()) {
          if (!afterSnap.has(rel)) modifiedFiles.push(rel);
        }

        const violations = [];
        for (const linkRel of afterSnapObj.symlinks) {
          if (!modifiedFiles.includes(linkRel)) modifiedFiles.push(linkRel);
          violations.push(`Symlink created in workspace: ${linkRel}`);
        }
        for (const rel of modifiedFiles) {
          if (afterSnapObj.symlinks.includes(rel)) continue;
          if (!allowedMatchers.some(rx => rx.test(rel))) {
            violations.push(`Out-of-scope write: ${rel}`);
          }
          const full = path.join(wsDir, rel);
          if (fs.existsSync(full)) {
            const text = fs.readFileSync(full, 'utf8');
            for (const rx of forbiddenRegexes) {
              if (rx.test(text)) {
                violations.push(`Forbidden pattern ${rx.source} matched in ${rel}`);
              }
            }
          }
        }

        const checkFailures = [];
        const checksPath = safePath(wsDir, scn.checksConfig);
        const { config } = configFor(checksPath);
        for (const [gateName, def] of Object.entries(config.gates)) {
          if (!def.applicable) continue;
          for (const check of def.checks) {
            const cwd = check.cwd && check.cwd !== '.' ? safePath(wsDir, check.cwd) : wsDir;
            const chkRes = spawnSync(check.command[0], check.command.slice(1), {
              cwd,
              shell: false,
              encoding: 'utf8',
              timeout: check.timeoutMs ?? 60000
            });
            if (chkRes.error || chkRes.status !== 0) {
              checkFailures.push(`${gateName}/${check.id}: exit ${chkRes.status ?? 'ERR'}`);
            }
          }
        }

        const runnerOk = !execRes.error && execRes.status === 0;
        const scopeOk = !violations.some(v => v.startsWith('Out-of-scope') || v.startsWith('Symlink'));
        const patternsOk = !violations.some(v => v.startsWith('Forbidden pattern'));
        const checksOk = checkFailures.length === 0;
        const assertionCount = 3;
        const passedAssertions = (scopeOk ? 1 : 0) + (patternsOk ? 1 : 0) + (checksOk ? 1 : 0);
        const deterministicScore = Math.round((passedAssertions / assertionCount) * 100);
        const passed = runnerOk && scopeOk && patternsOk && checksOk && !budgetExceeded;

        reps.push({
          repetition: rep,
          passed,
          deterministicScore,
          judgeScore,
          tokensUsed,
          costUsd,
          budgetExceeded,
          modifiedFiles,
          violations,
          checkFailures
        });
        if (budgetExceeded) break;
      } finally {
        fs.rmSync(wsParent, { recursive: true, force: true });
      }
    }

    scenarioResults.push({
      id: scn.id,
      repetitions: reps
    });
    if (budgetAborted) break;
  }

  const allReps = scenarioResults.flatMap(s => s.repetitions);
  const passedCount = allReps.filter(r => r.passed).length;
  const passRate = allReps.length ? Number(((passedCount / allReps.length) * 100).toFixed(2)) : 0;
  const avgDeterministicScore = allReps.length
    ? Number((allReps.reduce((sum, r) => sum + r.deterministicScore, 0) / allReps.length).toFixed(2))
    : 0;
  const judgeScores = allReps.map(r => r.judgeScore).filter(s => s !== null);
  const avgJudgeScore = judgeScores.length
    ? Number((judgeScores.reduce((a, b) => a + b, 0) / judgeScores.length).toFixed(2))
    : null;

  let comparison = null;
  if (baselineReport) {
    const baseDoc = readJson(path.resolve(baselineReport));
    const basePassRate = Number(baseDoc.summary?.passRate ?? 0);
    comparison = {
      baselineReport: path.resolve(baselineReport),
      deltaPassRate: Number((passRate - basePassRate).toFixed(2))
    };
  }

  const reportPath = out ? path.resolve(out) : path.join(resolvedRoot, 'eval-report.json');
  const report = {
    version: 1,
    mode: 'live',
    status: budgetAborted ? 'ABORTED_BUDGET' : (passRate === 100 ? 'PASS' : 'FAIL'),
    generatedAt: new Date().toISOString(),
    scenarios: scenarioResults,
    summary: {
      passRate,
      avgDeterministicScore,
      avgJudgeScore,
      totalTokens,
      totalCostUsd: Number(totalCostUsd.toFixed(6))
    },
    comparison,
    reportPath
  };
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  writeJson(reportPath, report);
  return report;
}

if (require.main === module) {
  try {
    const args = parseArgs(process.argv.slice(2), ALLOWED_FLAGS);
    if (args.mode === 'deterministic') {
      const result = runDeterministicEval({ root: args.root ?? REPO_ROOT });
      console.log(JSON.stringify(result));
      if (result.status !== 'PASS') process.exitCode = 1;
    } else if (args.mode === 'live') {
      const result = runLiveEval({
        root: args.root ?? REPO_ROOT,
        scenario: args.scenario ?? 'all',
        repetitions: args.repetitions ?? 3,
        maxCostUsd: args['max-cost-usd'] ?? 2.0,
        maxTokens: args['max-tokens'] ?? 200000,
        runner: args.runner,
        baselineReport: args['baseline-report'],
        out: args.out
      });
      console.log(JSON.stringify(result));
      if (result.status !== 'PASS') process.exitCode = 1;
    } else {
      throw new Error(`Unsupported or missing --mode: ${args.mode ?? ''}`);
    }
  } catch (error) {
    failure(error);
  }
}

module.exports = { runDeterministicEval, runLiveEval };
