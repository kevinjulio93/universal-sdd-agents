const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { verify } = require('../scripts/verify');
const { session } = require('../scripts/sessions');
const { readJson, writeJson } = require('../scripts/lib/run');
const { fixture: baseFixture, jsonRunner } = require('./helpers');

const ROOT = path.resolve(__dirname, '..');
const VERIFY_CLI = path.join(ROOT, 'scripts/verify.js');

function fixture(t) {
  const f = baseFixture(t);
  return { ...f, temp: fs.realpathSync(f.temp), root: fs.realpathSync(f.root) };
}

function registerSession(runDir, { role = 'backend-agent', slot = 'api', id = 'sess-1', worktree } = {}) {
  const res = session({ directory: runDir, harness: 'opencode', parent: 'parent-1', role, slot, id });
  if (worktree !== undefined) {
    const file = path.join(runDir, 'sessions.json');
    const registry = readJson(file);
    const key = JSON.stringify(['opencode', 'parent-1', role, slot]);
    registry.sessions[key].worktree = worktree;
    writeJson(file, registry);
  }
  return res;
}

function runCli(args, options = {}) {
  return spawnSync(process.execPath, [VERIFY_CLI, ...args], {
    encoding: 'utf8',
    timeout: 15000,
    ...options
  });
}

test('importing scripts/verify.js has zero filesystem, environment, or console effects', () => {
  const child = spawnSync(process.execPath, ['-e', `
    const fs = require('node:fs');
    require(${JSON.stringify(path.join(ROOT, 'scripts/lib/run'))});
    require(${JSON.stringify(path.join(ROOT, 'scripts/lib/gates'))});
    const originalRead = fs.readFileSync;
    const originalStat = fs.statSync;
    const allowed = file => String(file) === ${JSON.stringify(VERIFY_CLI)};
    fs.readFileSync = function(file, ...args) {
      if (!allowed(file)) throw new Error('Import read file: ' + file);
      return originalRead.call(this, file, ...args);
    };
    fs.statSync = function(file, ...args) {
      if (!allowed(file) && !String(file).endsWith('scripts')) throw new Error('Import statSync: ' + file);
      return originalStat.call(this, file, ...args);
    };
    for (const method of ['writeFileSync', 'mkdirSync', 'renameSync', 'rmSync', 'appendFileSync', 'mkdtempSync', 'lstatSync', 'existsSync']) {
      fs[method] = () => { throw new Error('Import touched fs: ' + method); };
    }
    process.env = new Proxy(process.env, {
      ownKeys() { throw new Error('Import inspected environment'); },
      get(target, key) { throw new Error('Import read env key: ' + String(key)); }
    });
    console.log = () => { throw new Error('Import logged to stdout'); };
    console.error = () => { throw new Error('Import logged to stderr'); };
    const mod = require(${JSON.stringify(VERIFY_CLI)});
    if (typeof mod.verify !== 'function') throw new Error('Missing verify export');
  `], { encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stdout, '');
});

test('verify executes configured checks, writes only verify.<slot>.json, and never touches gate artifacts', t => {
  const f = fixture(t);
  registerSession(f.run.directory, { role: 'backend-agent', slot: 'api', id: 'writer-1' });
  const baselineBefore = fs.readFileSync(f.run.manifest, 'utf8');
  const sessionsBefore = fs.readFileSync(path.join(f.run.directory, 'sessions.json'), 'utf8');

  f.config.gates.G1 = {
    applicable: true,
    checks: [
      { id: 'lint', format: 'exit-code', command: [process.execPath, '-e', 'process.exit(0)'] },
      { id: 'typecheck', format: 'exit-code', command: [process.execPath, '-e', 'process.exit(0)'] }
    ]
  };
  f.saveConfig();

  const passCli = runCli([
    `--run=${f.run.directory}`,
    '--slot=api',
    `--config=${f.configPath}`,
    '--checks=lint'
  ]);
  assert.equal(passCli.status, 0, passCli.stderr);
  const passReport = JSON.parse(passCli.stdout);
  assert.equal(passReport.kind, 'sdd-verify');
  assert.equal(passReport.status, 'PASS');
  assert.equal(passReport.checks.length, 1);
  assert.equal(passReport.checks[0].id, 'lint');

  const evidenceDir = path.join(f.run.directory, 'evidence');
  assert.deepEqual(fs.readdirSync(evidenceDir), ['verify.api.json']);
  assert.equal(fs.readFileSync(f.run.manifest, 'utf8'), baselineBefore);
  assert.equal(fs.readFileSync(path.join(f.run.directory, 'sessions.json'), 'utf8'), sessionsBefore);

  // Real exit-code failure produces FAIL (exit 1) with tail lines
  f.config.gates.G1.checks[0] = {
    id: 'lint',
    format: 'exit-code',
    command: [process.execPath, '-e', 'console.error("line-a"); console.error("line-b"); process.exit(1)']
  };
  f.saveConfig();
  const failCli = runCli([
    `--run=${f.run.directory}`,
    '--slot=api',
    `--config=${f.configPath}`,
    '--checks=lint'
  ]);
  assert.equal(failCli.status, 1);
  const failReport = JSON.parse(failCli.stdout);
  assert.equal(failReport.status, 'FAIL');
  assert.equal(failReport.checks[0].status, 'FAIL');
  assert.match(failReport.checks[0].summary, /line-b/);
  assert.deepEqual(fs.readdirSync(evidenceDir), ['verify.api.json']);
});

test('verify truncates json diagnostics cleanly to --max-diagnostics and supports matching --worktree', t => {
  const f = fixture(t);
  const wt = path.join(f.temp, 'worktree-wt1');
  fs.mkdirSync(path.join(wt, 'src'), { recursive: true });
  fs.writeFileSync(path.join(wt, 'src/example.js'), 'const a = 1;\n');
  registerSession(f.run.directory, { role: 'frontend-agent', slot: 'ui', id: 'ui-1', worktree: wt });

  f.config.gates.G3 = {
    applicable: true,
    checks: [
      { id: 'ui-diag', format: 'json', command: ['fake-tool'] }
    ]
  };
  f.saveConfig();

  const findings = [1, 2, 3, 4, 5].map(line => ({
    file: 'src/example.js',
    line,
    rule: `rule-${line}`,
    message: `msg-${line}`,
    severity: 'error',
    fingerprint: `fp-${line}`
  }));

  const res = verify({
    directory: f.run.directory,
    slot: 'ui',
    configPath: f.configPath,
    gates: 'G3',
    worktree: wt,
    maxDiagnostics: 2,
    runner: jsonRunner(findings)
  });

  assert.equal(res.status, 'FAIL');
  assert.equal(res.executionRoot, wt);
  assert.equal(res.checks[0].diagnosticCount, 5);
  assert.equal(res.checks[0].truncated, true);
  assert.equal(res.checks[0].diagnostics.length, 2);
  assert.equal(res.checks[0].summary, '2 diagnostics (3 truncated)');
});

test('verify blocks unregistered slots, reader slots, mismatched worktrees, unknown check IDs, G5, and path escapes', t => {
  const f = fixture(t);
  registerSession(f.run.directory, { role: 'backend-agent', slot: 'api', id: 'w-1' });
  registerSession(f.run.directory, { role: 'qa-agent', slot: 'qa', id: 'r-1' });

  f.config.gates.G1 = {
    applicable: true,
    checks: [{ id: 'static', format: 'exit-code', command: [process.execPath, '-e', 'process.exit(0)'] }]
  };
  f.saveConfig();

  const badCases = [
    ['unregistered slot', [`--run=${f.run.directory}`, '--slot=missing', `--config=${f.configPath}`]],
    ['reader slot', [`--run=${f.run.directory}`, '--slot=qa', `--config=${f.configPath}`]],
    ['unknown check ID', [`--run=${f.run.directory}`, '--slot=api', `--config=${f.configPath}`, '--checks=nope']],
    ['G5 gate', [`--run=${f.run.directory}`, '--slot=api', `--config=${f.configPath}`, '--gates=G5']],
    ['worktree when none recorded', [`--run=${f.run.directory}`, '--slot=api', `--config=${f.configPath}`, `--worktree=${f.temp}`]],
    ['escaping config', [`--run=${f.run.directory}`, '--slot=api', '--config=../outside.json']],
    ['bad max-diagnostics', [`--run=${f.run.directory}`, '--slot=api', `--config=${f.configPath}`, '--max-diagnostics=999']]
  ];

  for (const [label, args] of badCases) {
    const cli = runCli(args);
    assert.equal(cli.status, 1, `${label}: expected exit 1`);
    assert.equal(cli.stdout, '', `${label}: expected empty stdout`);
    const err = JSON.parse(cli.stderr);
    assert.equal(err.status, 'BLOCKED', `${label}: expected BLOCKED`);
  }

  // Mismatched worktree when another worktree was recorded
  const wtA = path.join(f.temp, 'wt-a');
  const wtB = path.join(f.temp, 'wt-b');
  fs.mkdirSync(wtA);
  fs.mkdirSync(wtB);
  registerSession(f.run.directory, { role: 'frontend-agent', slot: 'ui', id: 'w-2', worktree: wtA });
  assert.throws(
    () => verify({ directory: f.run.directory, slot: 'ui', configPath: f.configPath, worktree: wtB }),
    /does not match/
  );
  assert.equal(fs.readdirSync(path.join(f.run.directory, 'evidence')).length, 0);
});

test('orchestrator skill and workflow document max-3-retry fast-loop fallback', () => {
  const orchSkill = fs.readFileSync(path.join(ROOT, 'core/skills/orchestrator/SKILL.md'), 'utf8');
  const workflow = fs.readFileSync(path.join(ROOT, 'core/references/workflow.md'), 'utf8');
  const tooling = fs.readFileSync(path.join(ROOT, 'core/references/tooling.md'), 'utf8');
  assert.match(orchSkill, /verify\.js/);
  assert.match(orchSkill, /3 retries/);
  assert.match(workflow, /verify\.js/);
  assert.match(workflow, /3 retries/);
  assert.match(tooling, /verify\.js/);
});

test('verify enforces config provenance, blocks writer/spec/modified configs and governance scripts, and computes worktree coverage delta', t => {
  const f = fixture(t);
  const wt = path.join(f.temp, 'wt-cov');
  fs.mkdirSync(path.join(wt, 'src'), { recursive: true });
  fs.writeFileSync(path.join(wt, 'src/example.js'), 'const old = 1;\nconst value = 2;\n');
  registerSession(f.run.directory, { role: 'backend-agent', slot: 'api', id: 'w-cov', worktree: wt });

  // 1) Reject config only existing in worktree (never resolves --config against --worktree)
  fs.writeFileSync(path.join(wt, 'checks.json'), JSON.stringify(f.config));
  fs.unlinkSync(f.configPath);
  assert.throws(
    () => verify({ directory: f.run.directory, slot: 'api', configPath: 'checks.json', worktree: wt }),
    /ENOENT|no such file/i
  );
  f.saveConfig();

  // 2) Reject spec/** and arbitrary non-.sdd config paths
  f.write('spec/checks.json', f.config);
  f.write('src/checks.json', f.config);
  assert.throws(
    () => verify({ directory: f.run.directory, slot: 'api', configPath: 'spec/checks.json' }),
    /Disallowed verify config path/
  );
  assert.throws(
    () => verify({ directory: f.run.directory, slot: 'api', configPath: 'src/checks.json' }),
    /Disallowed verify config path/
  );

  // 3) Reject config path listed in workspaces.json assignedFiles
  writeJson(path.join(f.run.directory, 'workspaces.json'), {
    version: 1,
    runId: f.run.runId,
    mode: 'worktree',
    slots: { api: { worktree: wt, assignedFiles: ['.sdd/checks.custom.json'], status: 'active' } }
  });
  f.write('.sdd/checks.custom.json', f.config);
  assert.throws(
    () => verify({ directory: f.run.directory, slot: 'api', configPath: '.sdd/checks.custom.json' }),
    /writer-assigned/
  );

  // 4) Reject config modified since baseline capture
  const { capture } = require('../scripts/baseline');
  f.write('.sdd/checks.base.json', f.config);
  const baseRun = capture({ root: f.root, files: ['src/example.js', '.sdd/checks.base.json'], tempParent: f.temp });
  registerSession(baseRun.directory, { role: 'backend-agent', slot: 'api', id: 'w-base', worktree: wt });
  const modifiedCfg = structuredClone(f.config);
  modifiedCfg.acceptance = ['AC-CHANGED'];
  f.write('.sdd/checks.base.json', modifiedCfg);
  assert.throws(
    () => verify({ directory: baseRun.directory, slot: 'api', configPath: '.sdd/checks.base.json' }),
    /modified since baseline/
  );

  // 5) Reject commands targeting gate.js, review.js, post-run.js, sessions.js, or baseline.js
  for (const script of ['gate.js', 'review.js', 'post-run.js', 'sessions.js', 'baseline.js']) {
    f.config.gates.G1 = {
      applicable: true,
      checks: [{ id: 'bad', format: 'exit-code', command: [process.execPath, `.sdd/scripts/${script}`] }]
    };
    f.saveConfig();
    assert.throws(
      () => verify({ directory: f.run.directory, slot: 'api', configPath: f.configPath }),
      /Forbidden governance script/
    );
  }

  // 6) Worktree coverage delta detects uncovered line modified inside --worktree while root is unmodified
  f.config.gates.G1 = {
    applicable: true,
    checks: [{ id: 'cov', format: 'coverage', files: ['src/example.js'], lineThreshold: 80, branchThreshold: 80, command: ['cov-tool'] }]
  };
  f.saveConfig();
  const covRes = verify({
    directory: f.run.directory,
    slot: 'api',
    configPath: f.configPath,
    worktree: wt,
    runner: (_exe, _args, options) => ({
      status: 0,
      stdout: JSON.stringify({
        complete: true,
        runId: options.env.SDD_RUN_ID,
        scopeDigest: options.env.SDD_SCOPE_DIGEST,
        phase: options.env.SDD_PHASE,
        coverage: [{ file: 'src/example.js', lines: [{ line: 1, hits: 1 }, { line: 2, hits: 0 }], branches: [] }]
      })
    })
  });
  assert.equal(covRes.status, 'FAIL');
  assert.match(covRes.checks[0].summary, /line=0/);
});
