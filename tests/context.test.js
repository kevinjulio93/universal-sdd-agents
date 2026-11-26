const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { validateContext, lookupContext, updateContext } = require('../scripts/context');
const { capture } = require('../scripts/baseline');
const { fixture: baseFixture } = require('./helpers');

const ROOT = path.resolve(__dirname, '..');
const CONTEXT_CLI = path.join(ROOT, 'scripts/context.js');

function fixture(t) {
  const f = baseFixture(t);
  return { ...f, temp: fs.realpathSync(f.temp), root: fs.realpathSync(f.root) };
}

function runCli(args, options = {}) {
  return spawnSync(process.execPath, [CONTEXT_CLI, ...args], {
    encoding: 'utf8',
    timeout: 15000,
    ...options
  });
}

test('importing scripts/context.js has zero filesystem, environment, or console effects', () => {
  const child = spawnSync(process.execPath, ['-e', `
    const fs = require('node:fs');
    require(${JSON.stringify(path.join(ROOT, 'scripts/lib/run'))});
    const originalRead = fs.readFileSync;
    const originalStat = fs.statSync;
    const allowedModuleRead = file => String(file) === ${JSON.stringify(CONTEXT_CLI)};
    fs.readFileSync = function(file, ...args) {
      if (!allowedModuleRead(file)) throw new Error('Import read file: ' + file);
      return originalRead.call(this, file, ...args);
    };
    fs.statSync = function(file, ...args) {
      if (!allowedModuleRead(file) && !String(file).endsWith('scripts')) throw new Error('Import statSync: ' + file);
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
    const ctx = require(${JSON.stringify(CONTEXT_CLI)});
    for (const fn of ['validateContext', 'lookupContext', 'updateContext']) {
      if (typeof ctx[fn] !== 'function') throw new Error('Missing export: ' + fn);
    }
  `], { encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stdout, '');
});

test('context schemas and example templates are valid and validate via CLI', () => {
  const featureSchema = JSON.parse(fs.readFileSync(path.join(ROOT, 'core/schemas/feature-map.schema.json'), 'utf8'));
  const memorySchema = JSON.parse(fs.readFileSync(path.join(ROOT, 'core/schemas/memory.schema.json'), 'utf8'));
  assert.equal(featureSchema.$schema, 'https://json-schema.org/draft/2020-12/schema');
  assert.equal(memorySchema.$schema, 'https://json-schema.org/draft/2020-12/schema');
  assert.equal(featureSchema.properties.version.const, 1);
  assert.equal(memorySchema.properties.version.const, 1);

  const fmExample = path.join(ROOT, 'core/templates/feature-map.example.json');
  const memExample = path.join(ROOT, 'core/templates/memory.example.json');

  const fmRes = runCli(['--action=validate', `--file=${fmExample}`]);
  assert.equal(fmRes.status, 0, fmRes.stderr);
  const fmJson = JSON.parse(fmRes.stdout);
  assert.equal(fmJson.ok, true);
  assert.equal(fmJson.kind, 'feature-map');
  assert.equal(fmJson.entries, 1);

  const memRes = runCli(['--action=validate', `--file=${memExample}`]);
  assert.equal(memRes.status, 0, memRes.stderr);
  const memJson = JSON.parse(memRes.stdout);
  assert.equal(memJson.ok, true);
  assert.equal(memJson.kind, 'memory');
  assert.equal(memJson.entries, 4);
});

test('validate rejects missing/wrong version, escaping/symlink paths, invalid uiRoutes, and malformed JSON', t => {
  const f = fixture(t);
  const validFm = JSON.parse(fs.readFileSync(path.join(ROOT, 'core/templates/feature-map.example.json'), 'utf8'));

  const writeTempJson = (name, value) => {
    const filePath = path.join(f.temp, name);
    fs.writeFileSync(filePath, typeof value === 'string' ? value : JSON.stringify(value));
    return filePath;
  };

  const missingVersion = { ...validFm };
  delete missingVersion.version;
  const wrongVersion = { ...validFm, version: 2 };
  const escapePathFm = {
    ...validFm,
    features: {
      ...validFm.features,
      'auth-login': { ...validFm.features['auth-login'], files: ['../outside.ts'] }
    }
  };
  const absPathFm = {
    ...validFm,
    features: {
      ...validFm.features,
      'auth-login': { ...validFm.features['auth-login'], files: ['/abs/path.ts'] }
    }
  };
  const badUiRoutesFm = {
    ...validFm,
    features: {
      ...validFm.features,
      'auth-login': { ...validFm.features['auth-login'], uiRoutes: [{ path: '/login' }] }
    }
  };

  for (const [name, payload] of [
    ['missing-version.json', missingVersion],
    ['wrong-version.json', wrongVersion],
    ['escape.json', escapePathFm],
    ['abs.json', absPathFm],
    ['bad-routes.json', badUiRoutesFm],
    ['malformed.json', '{ "version": 1, ']
  ]) {
    const filePath = writeTempJson(name, payload);
    const cli = runCli(['--action=validate', `--file=${filePath}`, '--kind=feature-map']);
    assert.equal(cli.status, 1);
    assert.equal(cli.stdout, '');
    const err = JSON.parse(cli.stderr);
    assert.equal(err.status, 'BLOCKED');
    assert.ok(err.message.length > 0);
  }

  // Symlink in feature files rejected when --root is provided
  fs.symlinkSync(f.temp, path.join(f.root, 'linked'));
  const symlinkFm = {
    ...validFm,
    features: {
      ...validFm.features,
      'auth-login': { ...validFm.features['auth-login'], files: ['linked/secret.ts'] }
    }
  };
  f.write('.sdd/sym-fm.json', symlinkFm);
  assert.throws(() => validateContext({ file: '.sdd/sym-fm.json', kind: 'feature-map', root: f.root }), /Symlink/);

  // Relative --file with --root never falls back to cwd, and absolute --file outside --root is rejected
  assert.throws(() => validateContext({ file: 'core/templates/feature-map.example.json', kind: 'feature-map', root: f.root }), /Missing file/);
  assert.throws(() => validateContext({ file: path.join(ROOT, 'core/templates/feature-map.example.json'), kind: 'feature-map', root: f.root }), /escapes root/);

  // Symlink ancestor is rejected even when --root is omitted
  const linkTargetDir = path.join(f.temp, 'real-dir');
  fs.mkdirSync(linkTargetDir);
  fs.writeFileSync(path.join(linkTargetDir, 'fm.json'), JSON.stringify(validFm));
  fs.symlinkSync(linkTargetDir, path.join(f.temp, 'sym-dir'));
  assert.throws(() => validateContext({ file: path.join(f.temp, 'sym-dir/fm.json'), kind: 'feature-map' }), /Symlink/);

  // Missing --file or unsupported action returns BLOCKED
  for (const args of [
    ['--action=validate'],
    ['--action=unknown'],
    ['--action=validate', '--action=lookup']
  ]) {
    const cli = runCli(args);
    assert.equal(cli.status, 1);
    assert.equal(JSON.parse(cli.stderr).status, 'BLOCKED');
  }
});

test('lookup handles missing files (non-strict vs strict), --feature with dependencies, and --file normalization', t => {
  const f = fixture(t);

  // Empty project, non-strict
  const emptyRes = runCli(['--action=lookup', `--root=${f.root}`]);
  assert.equal(emptyRes.status, 0, emptyRes.stderr);
  assert.deepEqual(JSON.parse(emptyRes.stdout), {
    ok: true,
    found: false,
    features: {},
    memory: null,
    matches: []
  });

  // Empty project, strict fails
  const strictRes = runCli(['--action=lookup', `--root=${f.root}`, '--strict=true']);
  assert.equal(strictRes.status, 1);
  assert.equal(JSON.parse(strictRes.stderr).status, 'BLOCKED');

  // Escaping and symlink --file rejected even when .sdd is absent
  assert.throws(() => lookupContext({ root: f.root, file: '../outside.js' }), /escapes/);
  fs.symlinkSync(f.temp, path.join(f.root, 'link'));
  assert.throws(() => lookupContext({ root: f.root, file: 'link/target.js' }), /Symlink/);

  // Populate .sdd/feature-map.json and .sdd/memory.json
  f.write('.sdd/feature-map.json', {
    version: 1,
    updatedAt: '2026-01-01T00:00:00.000Z',
    features: {
      'session-core': {
        summary: 'Session cookie utilities',
        owners: ['backend-agent'],
        files: ['src/session/store.ts'],
        contracts: ['SessionStore'],
        lastRunId: null
      },
      'auth-login': {
        summary: 'Login endpoint',
        owners: ['backend-agent'],
        files: ['src/auth/login.ts'],
        entrypoints: ['src/auth'],
        contracts: ['POST /api/login'],
        dependencies: ['session-core'],
        lastRunId: null
      },
      'billing-invoices': {
        summary: 'Invoice PDF export',
        owners: ['backend-agent'],
        files: ['src/billing/invoice.ts'],
        contracts: ['GET /api/invoices'],
        lastRunId: null
      }
    }
  });
  f.write('.sdd/memory.json', {
    version: 1,
    updatedAt: '2026-01-01T00:00:00.000Z',
    decisions: [
      {
        id: 'DEC-1',
        date: '2026-01-01T00:00:00.000Z',
        feature: 'auth-login',
        decision: 'Use signed session IDs',
        rationale: 'Prevent tampering'
      },
      {
        id: 'DEC-2',
        date: '2026-01-01T00:00:00.000Z',
        feature: 'billing-invoices',
        decision: 'Generate PDFs asynchronously',
        rationale: 'Avoid request timeouts'
      }
    ],
    conventions: [
      { id: 'CONV-1', scope: 'src/auth', rule: 'Validate all auth inputs' },
      { id: 'CONV-2', scope: 'src/billing', rule: 'Round currency at display only' }
    ],
    knownPitfalls: [
      {
        id: 'PIT-1',
        area: 'auth-login',
        symptom: 'Double submit',
        mitigation: 'Disable button while pending',
        occurrences: 1
      },
      {
        id: 'PIT-2',
        area: 'src/auth',
        symptom: 'Clock skew on JWT',
        mitigation: 'Allow 30s leeway',
        occurrences: 2
      },
      {
        id: 'PIT-3',
        area: 'billing-invoices',
        symptom: 'Missing tax line',
        mitigation: 'Assert tax line presence',
        occurrences: 1
      }
    ],
    runs: []
  });

  // Lookup by --feature returns feature + direct dependency + matching decisions/pitfalls
  const byFeature = lookupContext({ root: f.root, feature: 'auth-login' });
  assert.equal(byFeature.ok, true);
  assert.equal(byFeature.found, true);
  assert.deepEqual(Object.keys(byFeature.features).sort(), ['auth-login', 'session-core']);
  assert.deepEqual(byFeature.decisions.map(d => d.id), ['DEC-1']);
  assert.deepEqual(byFeature.knownPitfalls.map(p => p.id).sort(), ['PIT-1', 'PIT-2']);

  // Lookup by --file matches exact/prefix paths and relevant conventions/pitfalls
  const byFileCli = runCli(['--action=lookup', `--root=${f.root}`, '--file=./src/auth/login.ts']);
  assert.equal(byFileCli.status, 0, byFileCli.stderr);
  const byFile = JSON.parse(byFileCli.stdout);
  assert.deepEqual(Object.keys(byFile.features), ['auth-login']);
  assert.deepEqual(byFile.conventions.map(c => c.id), ['CONV-1']);
  assert.deepEqual(byFile.knownPitfalls.map(p => p.id).sort(), ['PIT-1', 'PIT-2']);
});

test('update merges feature-map and memory atomically, deduplicates pitfalls, and enforces run root and symlink safety', t => {
  const f = fixture(t);

  // Initial feature-map update creates .sdd/feature-map.json
  const fmInput1 = path.join(f.temp, 'fm-patch-1.json');
  fs.writeFileSync(fmInput1, JSON.stringify({
    features: {
      'auth-login': {
        summary: 'Login flow',
        owners: ['backend-agent'],
        files: ['src/example.js'],
        contracts: ['POST /login'],
        lastRunId: f.run.runId
      }
    }
  }));
  const res1 = runCli([
    '--action=update',
    '--kind=feature-map',
    `--root=${f.root}`,
    `--input=${fmInput1}`,
    `--run=${f.run.directory}`
  ]);
  assert.equal(res1.status, 0, res1.stderr);
  const out1 = JSON.parse(res1.stdout);
  assert.equal(out1.ok, true);
  assert.deepEqual(out1.updatedKeys, ['auth-login']);
  assert.equal(fs.readdirSync(path.join(f.root, '.sdd')).some(name => name.endsWith('.tmp')), false);

  // Second feature-map update merges another feature while preserving existing one
  const fmInput2 = path.join(f.temp, 'fm-patch-2.json');
  fs.writeFileSync(fmInput2, JSON.stringify({
    features: {
      'user-profile': {
        summary: 'Profile view',
        owners: ['frontend-agent'],
        files: ['src/new.js'],
        contracts: ['GET /profile'],
        lastRunId: null
      }
    }
  }));
  const res2 = updateContext({ root: f.root, kind: 'feature-map', input: fmInput2 });
  assert.deepEqual(res2.updatedKeys, ['user-profile']);
  const savedFm = JSON.parse(fs.readFileSync(path.join(f.root, '.sdd/feature-map.json'), 'utf8'));
  assert.deepEqual(Object.keys(savedFm.features).sort(), ['auth-login', 'user-profile']);

  // Reject --run from another root
  const otherRoot = path.join(f.temp, 'other-checkout');
  fs.mkdirSync(otherRoot);
  fs.writeFileSync(path.join(otherRoot, 'a.js'), 'export const a = 1;\n');
  const otherRun = capture({ root: otherRoot, files: ['a.js'], tempParent: f.temp });
  assert.throws(
    () => updateContext({ root: f.root, kind: 'feature-map', input: fmInput2, run: otherRun.directory }),
    /does not match/
  );

  // Reject symlink in features[*].files without modifying existing file
  fs.symlinkSync(f.temp, path.join(f.root, 'symdir'));
  const badFmInput = path.join(f.temp, 'fm-bad-sym.json');
  fs.writeFileSync(badFmInput, JSON.stringify({
    features: {
      'bad-feature': {
        summary: 'Escapes via symlink',
        owners: ['backend-agent'],
        files: ['symdir/leak.js'],
        contracts: [],
        lastRunId: null
      }
    }
  }));
  assert.throws(() => updateContext({ root: f.root, kind: 'feature-map', input: badFmInput }), /Symlink/);
  const afterBadFm = JSON.parse(fs.readFileSync(path.join(f.root, '.sdd/feature-map.json'), 'utf8'));
  assert.equal(afterBadFm.features['bad-feature'], undefined);

  // Memory update deduplicates decisions/conventions/runs and increments knownPitfalls.occurrences
  const memPatch1 = path.join(f.temp, 'mem-1.json');
  fs.writeFileSync(memPatch1, JSON.stringify({
    decisions: [
      { id: 'D1', date: '2026-01-01T00:00:00.000Z', feature: 'auth-login', decision: 'Cookie auth', rationale: 'XSS safety' }
    ],
    conventions: [
      { id: 'C1', scope: 'src', rule: 'No raw SQL' }
    ],
    knownPitfalls: [
      { id: 'P1', area: 'auth-login', symptom: 'Token expiry race', mitigation: 'Refresh early', lastSeenRunId: 'run-1', occurrences: 1 }
    ],
    runs: [
      { runId: 'run-1', finishedAt: '2026-01-01T00:00:00.000Z', decision: 'RELEASE_APPROVED', features: ['auth-login'], repairCycles: 0 }
    ]
  }));
  const memRes1 = updateContext({ root: f.root, kind: 'memory', input: memPatch1 });
  assert.deepEqual(memRes1.updatedKeys, ['decisions', 'conventions', 'knownPitfalls', 'runs']);

  const memPatch2 = path.join(f.temp, 'mem-2.json');
  fs.writeFileSync(memPatch2, JSON.stringify({
    decisions: [
      { id: 'D1', date: '2026-01-02T00:00:00.000Z', feature: 'auth-login', decision: 'Cookie auth v2', rationale: 'XSS + CSRF safety' }
    ],
    knownPitfalls: [
      { id: 'P1', area: 'auth-login', symptom: 'Token expiry race', mitigation: 'Refresh early', lastSeenRunId: 'run-2' }
    ],
    runs: [
      { runId: 'run-1', finishedAt: '2026-01-01T00:00:00.000Z', decision: 'RELEASE_APPROVED', features: ['auth-login'], repairCycles: 1 }
    ]
  }));
  updateContext({ root: f.root, kind: 'memory', input: memPatch2 });

  const savedMem = JSON.parse(fs.readFileSync(path.join(f.root, '.sdd/memory.json'), 'utf8'));
  assert.equal(savedMem.decisions.length, 1);
  assert.equal(savedMem.decisions[0].decision, 'Cookie auth v2');
  assert.equal(savedMem.knownPitfalls.length, 1);
  assert.equal(savedMem.knownPitfalls[0].occurrences, 2);
  assert.equal(savedMem.knownPitfalls[0].lastSeenRunId, 'run-2');
  assert.equal(savedMem.runs.length, 1);
  assert.equal(savedMem.runs[0].repairCycles, 1);

  const memValidate = validateContext({ root: f.root, kind: 'memory' });
  assert.equal(memValidate.ok, true);
  assert.equal(memValidate.entries, 4);
});
