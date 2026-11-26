const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { postRun } = require('../scripts/post-run');
const { executeGate, release, recordReview } = require('../scripts/lib/gates');
const { session } = require('../scripts/sessions');
const { capture } = require('../scripts/baseline');
const { createWorktree, reconcileWorktrees } = require('../scripts/workspace');
const { validateContext } = require('../scripts/context');
const { fixture: baseFixture } = require('./helpers');

const ROOT = path.resolve(__dirname, '..');
const POST_RUN_CLI = path.join(ROOT, 'scripts/post-run.js');

function fixture(t) {
  const f = baseFixture(t);
  return { ...f, temp: fs.realpathSync(f.temp), root: fs.realpathSync(f.root) };
}

function git(cwd, args) {
  const res = spawnSync('git', args, { cwd, shell: false, encoding: 'utf8' });
  assert.equal(res.status, 0, `git ${args.join(' ')} failed: ${res.stderr}`);
  return res.stdout.trim();
}

function runCli(args, options = {}) {
  return spawnSync(process.execPath, [POST_RUN_CLI, ...args], {
    encoding: 'utf8',
    timeout: 15000,
    ...options
  });
}

test('importing scripts/post-run.js has zero filesystem, environment, or console effects', () => {
  const child = spawnSync(process.execPath, ['-e', `
    const fs = require('node:fs');
    require(${JSON.stringify(path.join(ROOT, 'scripts/lib/run'))});
    require(${JSON.stringify(path.join(ROOT, 'scripts/context'))});
    require(${JSON.stringify(path.join(ROOT, 'scripts/workspace'))});
    const originalRead = fs.readFileSync;
    const originalStat = fs.statSync;
    const allowed = file => String(file) === ${JSON.stringify(POST_RUN_CLI)};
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
    const mod = require(${JSON.stringify(POST_RUN_CLI)});
    if (typeof mod.postRun !== 'function') throw new Error('Missing postRun export');
  `], { encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stdout, '');
});

test('post-run blocks when G5.after.json is missing or NOT_APPROVED with zero side effects', t => {
  const f = fixture(t);
  const inputFile = path.join(f.temp, 'post-input.json');
  fs.writeFileSync(inputFile, JSON.stringify({
    features: {
      'auth-login': {
        summary: 'Login',
        owners: ['backend-agent'],
        files: ['src/example.js'],
        contracts: ['POST /login'],
        lastRunId: f.run.runId
      }
    }
  }));

  // Missing G5.after.json
  const missingCli = runCli([`--run=${f.run.directory}`, `--input=${inputFile}`]);
  assert.equal(missingCli.status, 1);
  assert.equal(JSON.parse(missingCli.stderr).status, 'BLOCKED');
  assert.equal(fs.existsSync(path.join(f.root, '.sdd/feature-map.json')), false);
  assert.equal(fs.existsSync(path.join(f.root, '.sdd/memory.json')), false);
  assert.equal(fs.existsSync(path.join(f.run.directory, 'evidence/learning-proposals.json')), false);

  // BLOCKED / NOT_APPROVED G5.after.json
  release({ directory: f.run.directory, configPath: f.configPath });
  const blockedCli = runCli([`--run=${f.run.directory}`, `--input=${inputFile}`]);
  assert.equal(blockedCli.status, 1);
  assert.equal(JSON.parse(blockedCli.stderr).status, 'BLOCKED');
  assert.equal(fs.existsSync(path.join(f.root, '.sdd/feature-map.json')), false);
  assert.equal(fs.existsSync(path.join(f.root, '.sdd/memory.json')), false);
  assert.equal(fs.existsSync(path.join(f.run.directory, 'evidence/learning-proposals.json')), false);
});

test('post-run refuses mutating universal-sdd-agents source repository directly', t => {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sdd-src-guard-')));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const run = capture({ root: ROOT, files: ['package.json'], tempParent: temp });
  const inputFile = path.join(temp, 'post-input.json');
  fs.writeFileSync(inputFile, JSON.stringify({ repairCycles: 0 }));
  assert.throws(() => postRun({ directory: run.directory, input: inputFile }), /universal-sdd-agents source repository/);
});

test('post-run on G5 PASS updates context, cleans worktrees, and emits learning-proposals.json', t => {
  const f = fixture(t);
  git(f.root, ['init', '-b', 'main']);
  git(f.root, ['config', 'user.email', 'test@example.com']);
  git(f.root, ['config', 'user.name', 'SDD Test']);
  git(f.root, ['add', '.']);
  git(f.root, ['commit', '-m', 'init']);

  const run = capture({ root: f.root, files: ['src/example.js', 'checks.json'], tempParent: f.temp });
  const wt = createWorktree({
    directory: run.directory,
    harness: 'opencode',
    parent: 'p1',
    role: 'backend-agent',
    slot: 'be',
    files: ['src/example.js']
  });
  fs.writeFileSync(path.join(wt.worktree, 'src/example.js'), 'const updated = true;\n');
  assert.equal(reconcileWorktrees({ directory: run.directory, order: ['be'] }).ok, true);

  for (const gate of ['G0', 'G1', 'G2', 'G3', 'G4']) {
    executeGate({ directory: run.directory, gate, phase: 'after', configPath: f.configPath });
  }
  const reviewBase = {
    directory: run.directory,
    harness: 'opencode',
    parent: 'p1',
    verdict: 'APPROVED',
    reason: 'Verified implementation and tests',
    findings: [],
    acceptance: ['AC-01'],
    evidence: ['G0', 'G1', 'G2', 'G3', 'G4'].map(g => `evidence/${g}.after.json`)
  };
  for (const role of ['code-review-agent', 'quality-gate-evaluator']) {
    session({ directory: run.directory, harness: 'opencode', parent: 'p1', role, id: role });
    recordReview({ ...reviewBase, role, sessionId: role });
  }
  // Attach priorRecommendations metadata to code-review-agent file while keeping G5 pass state
  // (G5 already checks verdict/findings/digest; release() runs before adding optional recommendations)
  const g5 = release({ directory: run.directory, configPath: f.configPath });
  assert.equal(g5.decision, 'RELEASE_APPROVED');

  const reviewFile = path.join(run.directory, 'evidence/review.code-review-agent.json');
  const reviewData = JSON.parse(fs.readFileSync(reviewFile, 'utf8'));
  reviewData.recommendations = [{ kind: 'semgrep-rule', summary: 'Ban custom helper without validation' }];
  fs.writeFileSync(reviewFile, JSON.stringify(reviewData, null, 2));

  const postInputFile = path.join(f.temp, 'post-run-input.json');
  fs.writeFileSync(postInputFile, JSON.stringify({
    repairCycles: 2,
    features: {
      'example-feature': {
        summary: 'Updated example module',
        owners: ['backend-agent'],
        files: ['src/example.js'],
        contracts: ['example()'],
        lastRunId: run.runId
      }
    },
    decisions: [
      { id: 'DEC-10', date: '2026-01-01T00:00:00.000Z', feature: 'example-feature', decision: 'Keep pure', rationale: 'Testability', runId: run.runId }
    ],
    conventions: [
      { id: 'CONV-10', scope: 'src', rule: 'Zero side effects on import' }
    ],
    knownPitfalls: [
      { id: 'PIT-10', area: 'example-feature', symptom: 'Missed edge validation', mitigation: 'Check inputs', lastSeenRunId: run.runId, occurrences: 1 }
    ]
  }));

  const cli = runCli([`--run=${run.directory}`, `--input=${postInputFile}`]);
  assert.equal(cli.status, 0, cli.stderr);
  const out = JSON.parse(cli.stdout);
  assert.equal(out.ok, true);
  assert.equal(out.runId, run.runId);
  assert.deepEqual(out.updatedContext, ['feature-map', 'memory']);
  assert.equal(out.worktreesCleaned, 1);
  assert.equal(fs.existsSync(wt.worktree), false);

  // Updated context files pass schema validation
  assert.equal(validateContext({ root: f.root, kind: 'feature-map' }).ok, true);
  assert.equal(validateContext({ root: f.root, kind: 'memory' }).ok, true);
  const memory = JSON.parse(fs.readFileSync(path.join(f.root, '.sdd/memory.json'), 'utf8'));
  assert.equal(memory.runs.length, 1);
  assert.equal(memory.runs[0].decision, 'RELEASE_APPROVED');
  assert.equal(memory.runs[0].repairCycles, 2);

  // Learning proposals generated for review recommendations and repairCycles >= 2
  const proposals = JSON.parse(fs.readFileSync(out.learningProposalsPath, 'utf8'));
  assert.equal(proposals.version, 1);
  assert.equal(proposals.repairCycles, 2);
  assert.ok(proposals.proposals.length >= 2);
  assert.ok(proposals.proposals.some(p => p.source === 'review.code-review-agent.json'));
  assert.ok(proposals.proposals.some(p => p.source === 'repair-cycles' && p.kind === 'memory-pitfall'));
});

test('post-run validates memory before writing feature-map so invalid memory leaves feature-map untouched', t => {
  const f = fixture(t);
  for (const gate of ['G0', 'G1', 'G2', 'G3', 'G4']) {
    executeGate({ directory: f.run.directory, gate, phase: 'after', configPath: f.configPath });
  }
  const reviewBase = {
    directory: f.run.directory,
    harness: 'opencode',
    parent: 'p1',
    verdict: 'APPROVED',
    reason: 'Clean',
    findings: [],
    acceptance: ['AC-01'],
    evidence: ['G0', 'G1', 'G2', 'G3', 'G4'].map(g => `evidence/${g}.after.json`)
  };
  for (const role of ['code-review-agent', 'quality-gate-evaluator']) {
    session({ directory: f.run.directory, harness: 'opencode', parent: 'p1', role, id: role });
    recordReview({ ...reviewBase, role, sessionId: role });
  }
  assert.equal(release({ directory: f.run.directory, configPath: f.configPath }).decision, 'RELEASE_APPROVED');

  const badInputFile = path.join(f.temp, 'bad-memory-input.json');
  fs.writeFileSync(badInputFile, JSON.stringify({
    features: {
      'new-feat': {
        summary: 'Valid feature',
        owners: ['backend-agent'],
        files: ['src/example.js'],
        contracts: ['fn()'],
        lastRunId: f.run.runId
      }
    },
    knownPitfalls: [
      { id: 'BAD-PIT', area: 'src' }
    ]
  }));

  assert.throws(() => postRun({ directory: f.run.directory, input: badInputFile }), /Invalid knownPitfalls/);
  assert.equal(fs.existsSync(path.join(f.root, '.sdd/feature-map.json')), false);
  assert.equal(fs.existsSync(path.join(f.root, '.sdd/memory.json')), false);
});
