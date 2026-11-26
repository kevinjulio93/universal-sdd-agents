const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const {
  resolveIsolation,
  checkDisjoint,
  createWorktree,
  verifyScope,
  reconcileWorktrees,
  cleanupWorktrees
} = require('../scripts/workspace');
const { capture, delta } = require('../scripts/baseline');
const { session } = require('../scripts/sessions');
const { verify } = require('../scripts/verify');
const { executeGate } = require('../scripts/lib/gates');
const { readJson, writeJson } = require('../scripts/lib/run');
const { fixture: baseFixture } = require('./helpers');

const ROOT = path.resolve(__dirname, '..');
const WORKSPACE_CLI = path.join(ROOT, 'scripts/workspace.js');

function fixture(t) {
  const f = baseFixture(t);
  return { ...f, temp: fs.realpathSync(f.temp), root: fs.realpathSync(f.root) };
}

function runCli(args, options = {}) {
  return spawnSync(process.execPath, [WORKSPACE_CLI, ...args], {
    encoding: 'utf8',
    timeout: 15000,
    ...options
  });
}

function git(cwd, args) {
  const res = spawnSync('git', args, { cwd, shell: false, encoding: 'utf8' });
  assert.equal(res.status, 0, `git ${args.join(' ')} failed: ${res.stderr}`);
  return res.stdout.trim();
}

function initGitRepo(root) {
  git(root, ['init', '-b', 'main']);
  git(root, ['config', 'user.email', 'test@example.com']);
  git(root, ['config', 'user.name', 'SDD Test']);
  git(root, ['add', '.']);
  git(root, ['commit', '-m', 'initial commit']);
}

test('importing scripts/workspace.js has zero filesystem, environment, or console effects', () => {
  const child = spawnSync(process.execPath, ['-e', `
    const fs = require('node:fs');
    require(${JSON.stringify(path.join(ROOT, 'scripts/lib/run'))});
    const originalRead = fs.readFileSync;
    const originalStat = fs.statSync;
    const allowed = file => String(file) === ${JSON.stringify(WORKSPACE_CLI)};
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
    const mod = require(${JSON.stringify(WORKSPACE_CLI)});
    for (const fn of ['resolveIsolation', 'checkDisjoint', 'createWorktree', 'verifyScope', 'reconcileWorktrees', 'cleanupWorktrees']) {
      if (typeof mod[fn] !== 'function') throw new Error('Missing export: ' + fn);
    }
  `], { encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stdout, '');
});

test('non-Git fixture resolves to disjoint mode, validates check-disjoint, and enforces disjoint create', t => {
  const f = fixture(t);
  const modeCli = runCli(['--action=resolve-mode', `--run=${f.run.directory}`, '--isolation=auto']);
  assert.equal(modeCli.status, 0, modeCli.stderr);
  assert.equal(JSON.parse(modeCli.stdout).mode, 'disjoint');

  // Explicit worktree mode fails BLOCKED on non-Git directory
  const badModeCli = runCli(['--action=resolve-mode', `--run=${f.run.directory}`, '--isolation=worktree']);
  assert.equal(badModeCli.status, 1);
  assert.equal(JSON.parse(badModeCli.stderr).status, 'BLOCKED');

  // Git repo without commits also resolves to disjoint
  const emptyGit = path.join(f.temp, 'empty-git');
  fs.mkdirSync(emptyGit);
  fs.writeFileSync(path.join(emptyGit, 'a.js'), 'const a = 1;\n');
  git(emptyGit, ['init']);
  const emptyRun = capture({ root: emptyGit, files: ['a.js'], tempParent: f.temp });
  assert.equal(resolveIsolation({ directory: emptyRun.directory, isolation: 'auto' }).mode, 'disjoint');

  // Disjoint pass
  const okDisjoint = checkDisjoint({
    directory: f.run.directory,
    slots: { 'be-api': ['src/example.js'], 'fe-ui': ['src/new.js'] }
  });
  assert.equal(okDisjoint.ok, true);
  assert.deepEqual(okDisjoint.conflicts, []);

  // Overlap BLOCKED
  const badSlotsFile = path.join(f.temp, 'slots.json');
  fs.writeFileSync(badSlotsFile, JSON.stringify({
    'be-api': ['src/example.js', 'package.json'],
    'fe-ui': ['src/new.js', 'package.json']
  }));
  const badDisjointCli = runCli([
    '--action=check-disjoint',
    `--run=${f.run.directory}`,
    `--slots=${badSlotsFile}`
  ]);
  assert.equal(badDisjointCli.status, 1);
  const conflictOut = JSON.parse(badDisjointCli.stdout);
  assert.equal(conflictOut.status, 'BLOCKED');
  assert.equal(conflictOut.conflicts[0].file, 'package.json');

  // Disjoint create + reuse + overlap rejection
  const created = createWorktree({
    directory: f.run.directory,
    harness: 'opencode',
    parent: 'p1',
    role: 'backend-agent',
    slot: 'be-api',
    files: ['src/example.js'],
    isolation: 'auto'
  });
  assert.equal(created.mode, 'disjoint');
  assert.equal(created.worktree, null);
  assert.equal(createWorktree({
    directory: f.run.directory,
    harness: 'opencode',
    parent: 'p1',
    role: 'backend-agent',
    slot: 'be-api',
    files: ['src/example.js']
  }).action, 'reuse');
  assert.throws(() => createWorktree({
    directory: f.run.directory,
    harness: 'opencode',
    parent: 'p1',
    role: 'frontend-agent',
    slot: 'fe-ui',
    files: ['src/example.js']
  }), /Disjoint ownership conflict/);
});

test('Git worktree lifecycle: dirty baseline sync, parallel create, verify-scope, reconcile, G4 gate, and cleanup', t => {
  const f = fixture(t);
  f.write('src/be.js', 'export const be = 1;\n');
  f.write('src/fe.js', 'export const fe = 1;\n');
  f.write('src/extra.js', 'export const extra = 1;\n');
  f.config.gates.G1 = {
    applicable: true,
    checks: [{ id: 'wt-check', format: 'exit-code', command: [process.execPath, '-e', 'process.exit(0)'] }]
  };
  f.config.gates.G4 = {
    applicable: true,
    checks: [{ id: 'unit', format: 'exit-code', command: [process.execPath, '-e', 'process.exit(0)'] }]
  };
  f.saveConfig();
  initGitRepo(f.root);

  // Modify src/be.js before baseline capture (dirty baseline state)
  f.write('src/be.js', 'export const be = 10;\n');
  const run = capture({
    root: f.root,
    files: ['src/be.js', 'src/fe.js', 'src/new.js', 'src/extra.js', 'checks.json'],
    tempParent: f.temp
  });
  const headBefore = git(f.root, ['rev-parse', 'HEAD']);
  const branchBefore = git(f.root, ['branch', '--show-current']);
  const commitCountBefore = git(f.root, ['rev-list', '--count', 'HEAD']);

  assert.equal(resolveIsolation({ directory: run.directory, isolation: 'auto' }).mode, 'worktree');

  const beRes = createWorktree({
    directory: run.directory,
    harness: 'opencode',
    parent: 'parent-1',
    role: 'backend-agent',
    slot: 'be',
    files: ['src/be.js', 'src/new.js']
  });
  const feRes = createWorktree({
    directory: run.directory,
    harness: 'opencode',
    parent: 'parent-1',
    role: 'frontend-agent',
    slot: 'fe',
    files: ['src/fe.js']
  });

  assert.equal(beRes.mode, 'worktree');
  assert.equal(beRes.action, 'create');
  assert.ok(beRes.worktree.startsWith(path.join(run.directory, 'worktrees', 'be')));
  assert.equal(fs.readFileSync(path.join(beRes.worktree, 'src/be.js'), 'utf8'), 'export const be = 10;\n');
  assert.equal(git(f.root, ['branch', '--show-current']), branchBefore);
  assert.equal(git(f.root, ['rev-list', '--count', 'HEAD']), commitCountBefore);

  // Reuse requires matching owner (role, harness, parent)
  assert.throws(
    () => createWorktree({
      directory: run.directory,
      harness: 'opencode',
      parent: 'parent-2',
      role: 'backend-agent',
      slot: 'be',
      files: ['src/be.js', 'src/new.js']
    }),
    /another owner/
  );

  // Register sessions (sessions.js attaches worktree from workspaces.json automatically)
  const beSess = session({ directory: run.directory, harness: 'opencode', parent: 'parent-1', role: 'backend-agent', slot: 'be', id: 'id-be' });
  const feSess = session({ directory: run.directory, harness: 'opencode', parent: 'parent-1', role: 'frontend-agent', slot: 'fe', id: 'id-fe', worktree: feRes.worktree });
  assert.equal(beSess.worktree, beRes.worktree);
  assert.equal(feSess.worktree, feRes.worktree);

  // Make valid assigned edits in each worktree
  fs.writeFileSync(path.join(beRes.worktree, 'src/be.js'), 'export const be = 20;\n');
  fs.writeFileSync(path.join(beRes.worktree, 'src/new.js'), 'export const created = true;\n');
  fs.writeFileSync(path.join(feRes.worktree, 'src/fe.js'), 'export const fe = 2;\n');

  assert.deepEqual(verifyScope({ directory: run.directory, slot: 'be' }).changedFiles.sort(), ['src/be.js', 'src/new.js']);

  // Out-of-scope edit and symlink detection in verify-scope
  fs.writeFileSync(path.join(feRes.worktree, 'src/extra.js'), 'unauthorized\n');
  const badScopeCli = runCli(['--action=verify-scope', `--run=${run.directory}`, '--slot=fe']);
  assert.equal(badScopeCli.status, 1);
  assert.deepEqual(JSON.parse(badScopeCli.stdout).violations, ['src/extra.js']);
  // Restore extra.js in fe worktree
  fs.writeFileSync(path.join(feRes.worktree, 'src/extra.js'), 'export const extra = 1;\n');

  // Symlink inside worktree triggers BLOCKED
  fs.symlinkSync(f.temp, path.join(feRes.worktree, 'badlink'));
  const symScope = verifyScope({ directory: run.directory, slot: 'fe' });
  assert.equal(symScope.ok, false);
  assert.equal(symScope.status, 'BLOCKED');
  fs.unlinkSync(path.join(feRes.worktree, 'badlink'));

  // Committing inside worktree changes HEAD and triggers BLOCKED in verifyScope
  git(feRes.worktree, ['config', 'user.email', 'test@example.com']);
  git(feRes.worktree, ['config', 'user.name', 'SDD Test']);
  git(feRes.worktree, ['add', 'src/fe.js']);
  git(feRes.worktree, ['commit', '-m', 'unexpected commit inside worktree']);
  const headDriftScope = verifyScope({ directory: run.directory, slot: 'fe' });
  assert.equal(headDriftScope.ok, false);
  assert.equal(headDriftScope.status, 'BLOCKED');
  assert.deepEqual(headDriftScope.violations, ['HEAD']);
  git(feRes.worktree, ['reset', '--soft', 'HEAD~1']);
  git(feRes.worktree, ['reset', 'HEAD']);

  // verify.js works inside slot worktree
  const vRes = verify({
    directory: run.directory,
    slot: 'be',
    configPath: f.configPath,
    worktree: beRes.worktree
  });
  assert.equal(vRes.status, 'PASS');

  // Dry-run reconcile leaves root untouched
  const dryRes = reconcileWorktrees({ directory: run.directory, order: ['be', 'fe'], dryRun: true });
  assert.equal(dryRes.ok, true);
  assert.equal(dryRes.dryRun, true);
  assert.equal(fs.readFileSync(path.join(f.root, 'src/fe.js'), 'utf8'), 'export const fe = 1;\n');

  // Real reconcile applies both slots cleanly with zero new git commits
  const recCli = runCli(['--action=reconcile', `--run=${run.directory}`, '--order=be,fe']);
  assert.equal(recCli.status, 0, recCli.stderr);
  const recOut = JSON.parse(recCli.stdout);
  assert.equal(recOut.ok, true);
  assert.deepEqual(recOut.changedFiles.sort(), ['src/be.js', 'src/fe.js', 'src/new.js']);
  assert.equal(fs.readFileSync(path.join(f.root, 'src/be.js'), 'utf8'), 'export const be = 20;\n');
  assert.equal(fs.readFileSync(path.join(f.root, 'src/fe.js'), 'utf8'), 'export const fe = 2;\n');
  assert.equal(fs.readFileSync(path.join(f.root, 'src/new.js'), 'utf8'), 'export const created = true;\n');
  assert.equal(git(f.root, ['rev-parse', 'HEAD']), headBefore);
  assert.equal(git(f.root, ['rev-list', '--count', 'HEAD']), commitCountBefore);

  // Creating a worktree on an already reconciled slot rejects and instructs cleanup first
  assert.throws(
    () => createWorktree({
      directory: run.directory,
      harness: 'opencode',
      parent: 'parent-1',
      role: 'backend-agent',
      slot: 'be',
      files: ['src/be.js', 'src/new.js']
    }),
    /already reconciled.*cleanup/
  );

  // baseline.js --delta sees unified changes and G4 gate runs cleanly
  const deltaFiles = delta(run.directory).changes.map(c => c.file).sort();
  assert.deepEqual(deltaFiles, ['src/be.js', 'src/fe.js', 'src/new.js']);
  const g4 = executeGate({ directory: run.directory, gate: 'G4', phase: 'after', configPath: f.configPath });
  assert.equal(g4.status, 'PASS');

  // Cleanup removes worktrees under <run>/worktrees/
  const cleanCli = runCli(['--action=cleanup', `--run=${run.directory}`]);
  assert.equal(cleanCli.status, 0, cleanCli.stderr);
  assert.deepEqual(JSON.parse(cleanCli.stdout).removed.sort(), ['be', 'fe']);
  assert.equal(fs.existsSync(beRes.worktree), false);
  assert.equal(fs.existsSync(feRes.worktree), false);
});

test('reconcile detects overlapping conflicts and post-baseline root edits without mutating root, and cleanup refuses outside paths', t => {
  const f = fixture(t);
  f.write('src/shared.js', 'line1\nline2\nline3\nline4\nline5\n');
  initGitRepo(f.root);
  const run = capture({ root: f.root, files: ['src/shared.js'], tempParent: f.temp });

  const s1 = createWorktree({
    directory: run.directory,
    harness: 'opencode',
    parent: 'p1',
    role: 'backend-agent',
    slot: 's1',
    files: ['src/shared.js']
  });
  const s2 = createWorktree({
    directory: run.directory,
    harness: 'opencode',
    parent: 'p1',
    role: 'frontend-agent',
    slot: 's2',
    files: ['src/shared.js']
  });

  // 1) Overlapping same-line modification -> CONFLICT, root unmutated
  fs.writeFileSync(path.join(s1.worktree, 'src/shared.js'), 'line1-s1\nline2\nline3\nline4\nline5\n');
  fs.writeFileSync(path.join(s2.worktree, 'src/shared.js'), 'line1-s2\nline2\nline3\nline4\nline5\n');
  const conflictCli = runCli(['--action=reconcile', `--run=${run.directory}`, '--order=s1,s2']);
  assert.equal(conflictCli.status, 1);
  const conflictOut = JSON.parse(conflictCli.stdout);
  assert.equal(conflictOut.status, 'CONFLICT');
  assert.equal(conflictOut.slot, 's2');
  assert.equal(fs.readFileSync(path.join(f.root, 'src/shared.js'), 'utf8'), 'line1\nline2\nline3\nline4\nline5\n');

  // 2) Non-overlapping edits on distant lines merge cleanly via 3-way merge
  fs.writeFileSync(path.join(s2.worktree, 'src/shared.js'), 'line1\nline2\nline3\nline4\nline5-s2\n');
  const dryMerge = reconcileWorktrees({ directory: run.directory, order: ['s1', 's2'], dryRun: true });
  assert.equal(dryMerge.ok, true);

  // 3) User edits root after baseline capture -> CONFLICT, user edit preserved
  f.write('src/shared.js', 'user-post-baseline-edit\nline2\nline3\nline4\nline5\n');
  const dirtyRootRes = reconcileWorktrees({ directory: run.directory, order: ['s1', 's2'] });
  assert.equal(dirtyRootRes.ok, false);
  assert.equal(dirtyRootRes.status, 'CONFLICT');
  assert.equal(fs.readFileSync(path.join(f.root, 'src/shared.js'), 'utf8'), 'user-post-baseline-edit\nline2\nline3\nline4\nline5\n');

  // 4) Cleanup refuses paths outside <run>/worktrees/
  const outsideDir = path.join(f.temp, 'do-not-delete');
  fs.mkdirSync(outsideDir);
  const workspacesPath = path.join(run.directory, 'workspaces.json');
  const wsData = readJson(workspacesPath);
  wsData.slots.s1.worktree = outsideDir;
  writeJson(workspacesPath, wsData);
  assert.throws(() => cleanupWorktrees({ directory: run.directory, slot: 's1' }), /outside <run>\/worktrees/);
  assert.equal(fs.existsSync(outsideDir), true);

  // Restore s1 path and clean up both properly
  wsData.slots.s1.worktree = s1.worktree;
  writeJson(workspacesPath, wsData);
  assert.equal(cleanupWorktrees({ directory: run.directory }).ok, true);
});

test('sessions.js --worktree validates path inside <run>/worktrees/ and rejects outside paths', t => {
  const f = fixture(t);
  initGitRepo(f.root);
  const run = capture({ root: f.root, files: ['src/example.js'], tempParent: f.temp });
  const wt = createWorktree({
    directory: run.directory,
    harness: 'opencode',
    parent: 'p1',
    role: 'backend-agent',
    slot: 'api',
    files: ['src/example.js']
  });

  // Rejects path outside <run>/worktrees/
  assert.throws(
    () => session({ directory: run.directory, harness: 'opencode', parent: 'p1', role: 'backend-agent', slot: 'api', id: 's1', worktree: f.root }),
    /inside <run>\/worktrees/
  );

  // Accepts valid worktree via CLI --worktree
  const sessCli = spawnSync(process.execPath, [
    path.join(ROOT, 'scripts/sessions.js'),
    `--run=${run.directory}`,
    '--harness=opencode',
    '--parent=p1',
    '--role=backend-agent',
    '--slot=api',
    '--id=s1',
    `--worktree=${wt.worktree}`
  ], { encoding: 'utf8', timeout: 10000 });
  assert.equal(sessCli.status, 0, sessCli.stderr);
  assert.equal(JSON.parse(sessCli.stdout).worktree, wt.worktree);
  assert.equal(cleanupWorktrees({ directory: run.directory }).ok, true);
});
