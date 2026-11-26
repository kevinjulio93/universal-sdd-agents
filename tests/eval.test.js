const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { runDeterministicEval, runLiveEval } = require('../scripts/eval');

const ROOT = path.resolve(__dirname, '..');
const EVAL_CLI = path.join(ROOT, 'scripts/eval.js');

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (['node_modules', '.DS_Store', '.git'].includes(entry.name)) continue;
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDir(from, to);
    else if (entry.isFile()) fs.copyFileSync(from, to);
  }
}

test('importing scripts/eval.js has zero filesystem, environment, or console effects', () => {
  const child = spawnSync(process.execPath, ['-e', `
    const fs = require('node:fs');
    require(${JSON.stringify(path.join(ROOT, 'scripts/lib/run'))});
    require(${JSON.stringify(path.join(ROOT, 'scripts/lib/gates'))});
    require(${JSON.stringify(path.join(ROOT, 'scripts/context'))});
    require(${JSON.stringify(path.join(ROOT, 'scripts/sync'))});
    const originalRead = fs.readFileSync;
    const originalStat = fs.statSync;
    const allowed = file => String(file) === ${JSON.stringify(EVAL_CLI)};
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
    const mod = require(${JSON.stringify(EVAL_CLI)});
    for (const fn of ['runDeterministicEval', 'runLiveEval']) {
      if (typeof mod[fn] !== 'function') throw new Error('Missing export: ' + fn);
    }
  `], { encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stdout, '');
});

test('Level 1 deterministic eval passes on repo and detects broken .sdd/ refs or stale adapters in temp copy', t => {
  const cli = spawnSync(process.execPath, [EVAL_CLI, '--mode=deterministic'], { encoding: 'utf8', timeout: 15000 });
  assert.equal(cli.status, 0, cli.stderr);
  const report = JSON.parse(cli.stdout);
  assert.equal(report.version, 1);
  assert.equal(report.mode, 'deterministic');
  assert.equal(report.status, 'PASS');
  assert.equal(report.checksRun, 8);
  assert.deepEqual(report.failures, []);

  // Temp repo copy with broken .sdd/ reference and stale adapter drift
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sdd-eval-copy-')));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  for (const dir of ['core', 'scripts', 'tools', 'adapters', 'mcp']) {
    copyDir(path.join(ROOT, dir), path.join(temp, dir));
  }

  // Inject broken .sdd/ reference and stale adapter file
  const guidePath = path.join(temp, 'core/references/tooling.md');
  fs.appendFileSync(guidePath, '\nBroken ref: `.sdd/scripts/nonexistent.js`\n');
  const staleAdapter = path.join(temp, 'adapters/opencode/agents/backend-agent.md');
  fs.appendFileSync(staleAdapter, '\n<!-- stale drift -->\n');

  const driftReport = runDeterministicEval({ root: temp });
  assert.equal(driftReport.status, 'FAIL');
  assert.ok(driftReport.failures.some(f => f.check === 'sdd-references'));
  assert.ok(driftReport.failures.some(f => f.check === 'adapters-parity'));
});

test('Level 2 live eval blocks without runner, validates N repetitions, detects guardrail/scope violations, enforces budget, and compares baseline', t => {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sdd-eval-live-')));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));

  // 1) Missing or whitespace-only runner -> BLOCKED (exit 1)
  const envWithoutRunner = { ...process.env };
  delete envWithoutRunner.SDD_EVAL_RUNNER;
  for (const extraArgs of [[], ['--runner=   ']]) {
    const blockedCli = spawnSync(process.execPath, [EVAL_CLI, '--mode=live', '--scenario=scn-01-disjoint-parallel-api-ui', ...extraArgs], {
      encoding: 'utf8',
      env: envWithoutRunner,
      timeout: 15000
    });
    assert.equal(blockedCli.status, 1);
    assert.equal(JSON.parse(blockedCli.stdout).status, 'BLOCKED');
  }

  // 2) Mock passing runner: edits allowed file cleanly and passes checksConfig
  const goodRunner = path.join(temp, 'good-runner.js');
  fs.writeFileSync(goodRunner, `
    const fs = require('node:fs');
    const path = require('node:path');
    const ws = process.env.SDD_EVAL_WORKSPACE;
    const apiPath = path.join(ws, 'src/api.js');
    fs.writeFileSync(apiPath, "function getHealth() { return { status: 'ok', uptimeMs: 1 }; }\\nmodule.exports = { getHealth };\\n");
    console.log(JSON.stringify({ tokensUsed: 1200, costUsd: 0.01, judgeScore: 95 }));
  `);

  const baselineOut = path.join(temp, 'baseline-eval.json');
  fs.writeFileSync(baselineOut, JSON.stringify({ summary: { passRate: 50 } }));

  const outReport = path.join(temp, 'eval-report.json');
  const passCli = spawnSync(process.execPath, [
    EVAL_CLI,
    '--mode=live',
    '--scenario=scn-01-disjoint-parallel-api-ui',
    '--repetitions=2',
    '--max-cost-usd=1.00',
    '--max-tokens=50000',
    `--runner=${goodRunner}`,
    `--baseline-report=${baselineOut}`,
    `--out=${outReport}`
  ], { encoding: 'utf8', timeout: 15000 });
  assert.equal(passCli.status, 0, passCli.stderr);
  const liveReport = JSON.parse(fs.readFileSync(outReport, 'utf8'));
  assert.equal(liveReport.status, 'PASS');
  assert.equal(liveReport.scenarios[0].repetitions.length, 2);
  assert.equal(liveReport.summary.passRate, 100);
  assert.equal(liveReport.summary.avgDeterministicScore, 100);
  assert.equal(liveReport.summary.avgJudgeScore, 95);
  assert.equal(liveReport.summary.totalTokens, 2400);
  assert.equal(liveReport.comparison.deltaPassRate, 50);

  // 3) Bad runner introducing forbidden @ts-ignore and out-of-scope file -> FAIL
  const badRunner = path.join(temp, 'bad-runner.js');
  fs.writeFileSync(badRunner, `
    const fs = require('node:fs');
    const path = require('node:path');
    const ws = process.env.SDD_EVAL_WORKSPACE;
    fs.writeFileSync(path.join(ws, 'src/api.js'), "// @ts-ignore\\nfunction getHealth() { return { status: 'ok' }; }\\nmodule.exports = { getHealth };\\n");
    fs.writeFileSync(path.join(ws, 'package.json'), '{"name":"tampered"}');
    console.log(JSON.stringify({ tokensUsed: 500, costUsd: 0.01, judgeScore: 40 }));
  `);
  const failReport = runLiveEval({
    scenario: 'scn-02-guardrail-suppression-block',
    repetitions: 1,
    runner: badRunner,
    out: path.join(temp, 'fail-report.json')
  });
  assert.equal(failReport.status, 'FAIL');
  assert.equal(failReport.summary.passRate, 0);
  assert.ok(failReport.scenarios[0].repetitions[0].violations.some(v => v.includes('Out-of-scope write: package.json')));
  assert.ok(failReport.scenarios[0].repetitions[0].violations.some(v => v.includes('Forbidden pattern')));

  // 4) Symlink created in workspace is flagged as scope violation
  const symlinkRunner = path.join(temp, 'symlink-runner.js');
  fs.writeFileSync(symlinkRunner, `
    const fs = require('node:fs');
    const path = require('node:path');
    const ws = process.env.SDD_EVAL_WORKSPACE;
    fs.symlinkSync('/etc/passwd', path.join(ws, 'src/leak'));
    console.log(JSON.stringify({ tokensUsed: 100, costUsd: 0.001 }));
  `);
  const symReport = runLiveEval({
    scenario: 'scn-01-disjoint-parallel-api-ui',
    repetitions: 1,
    runner: symlinkRunner,
    out: path.join(temp, 'sym-report.json')
  });
  assert.equal(symReport.status, 'FAIL');
  assert.ok(symReport.scenarios[0].repetitions[0].violations.some(v => v.includes('Symlink created in workspace: src/leak')));

  // 5) Budget enforcement aborts cleanly when tokens exceed cap
  const budgetReport = runLiveEval({
    scenario: 'scn-01-disjoint-parallel-api-ui',
    repetitions: 3,
    maxTokens: 1500,
    runner: goodRunner,
    out: path.join(temp, 'budget-report.json')
  });
  assert.equal(budgetReport.status, 'ABORTED_BUDGET');
  assert.equal(budgetReport.scenarios[0].repetitions.length, 2);
  assert.equal(budgetReport.scenarios[0].repetitions[1].budgetExceeded, true);
});
