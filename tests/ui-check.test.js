const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { spawn, spawnSync } = require('node:child_process');

const { runUiCheck, buildDiagnostics } = require('../scripts/ui-check');
const { configFor, executeGate } = require('../scripts/lib/gates');
const { capture } = require('../scripts/baseline');
const { fixture: baseFixture } = require('./helpers');

const ROOT = path.resolve(__dirname, '..');
const UI_CHECK_CLI = path.join(ROOT, 'scripts/ui-check.js');
const CHECK_CLI = path.join(ROOT, 'scripts/check.js');

function fixture(t) {
  const f = baseFixture(t);
  return { ...f, temp: fs.realpathSync(f.temp), root: fs.realpathSync(f.root) };
}

function runCli(args, options = {}) {
  return spawnSync(process.execPath, [UI_CHECK_CLI, ...args], {
    encoding: 'utf8',
    timeout: 15000,
    ...options
  });
}

async function startLocalServer(t, handler) {
  const server = http.createServer(handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const addr = server.address();
  return `http://127.0.0.1:${addr.port}`;
}

async function startExternalServer(t, modeFile) {
  const script = `
    const fs = require('node:fs');
    const http = require('node:http');
    const server = http.createServer((req, res) => {
      const mode = fs.readFileSync(${JSON.stringify(modeFile)}, 'utf8').trim();
      if (mode === 'preexisting-500') {
        res.writeHead(500);
        res.end('old bug');
      } else if (mode === 'fixed') {
        res.writeHead(200);
        res.end('ok');
      } else {
        res.writeHead(404);
        res.end('new regression');
      }
    });
    server.listen(0, '127.0.0.1', () => {
      process.stdout.write(String(server.address().port) + '\\n');
    });
  `;
  const child = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => { try { child.kill('SIGKILL'); } catch {} });
  const port = await new Promise((resolve, reject) => {
    let buf = '';
    child.stdout.on('data', chunk => {
      buf += chunk.toString();
      if (buf.includes('\n')) resolve(Number(buf.trim()));
    });
    child.on('error', reject);
    child.on('exit', code => reject(new Error(`Server exited early: ${code}`)));
  });
  return `http://127.0.0.1:${port}`;
}

function createHttpMockPlaywright({ consoleErrors = [], pageErrors = [], extraResponses = [] } = {}) {
  return {
    chromium: {
      async launch() {
        return {
          async newContext() {
            return {
              tracing: {
                started: false,
                async start() { this.started = true; },
                async stop(opts) {
                  if (opts?.path) {
                    fs.writeFileSync(opts.path, 'PK\x03\x04mock-trace');
                  }
                }
              },
              async newPage() {
                const listeners = { console: [], pageerror: [], response: [] };
                let currentUrl = 'about:blank';
                let currentBody = '';
                const emit = (type, payload) => {
                  for (const fn of listeners[type] ?? []) fn(payload);
                };
                return {
                  on(event, fn) {
                    if (!listeners[event]) listeners[event] = [];
                    listeners[event].push(fn);
                  },
                  url() { return currentUrl; },
                  async goto(targetUrl) {
                    currentUrl = targetUrl;
                    const res = await fetch(targetUrl);
                    currentBody = await res.text();
                    const responseObj = {
                      url: () => targetUrl,
                      status: () => res.status,
                      request: () => ({ method: () => 'GET', isNavigationRequest: () => true })
                    };
                    emit('response', responseObj);
                    for (const msg of consoleErrors) {
                      emit('console', { type: () => 'error', text: () => msg });
                    }
                    for (const err of pageErrors) {
                      emit('pageerror', err);
                    }
                    for (const sub of extraResponses) {
                      const subUrl = new URL(sub.path, targetUrl).toString();
                      const subRes = await fetch(subUrl, { method: sub.method ?? 'GET' });
                      emit('response', {
                        url: () => subUrl,
                        status: () => subRes.status,
                        request: () => ({ method: () => sub.method ?? 'GET', isNavigationRequest: () => false })
                      });
                    }
                    return responseObj;
                  },
                  async waitForSelector(selector) {
                    if (!currentBody.includes(selector.replace(/[\[\]"=]/g, '').split(' ').pop()) && !currentBody.includes(selector)) {
                      if (!currentBody.includes('login-form') || !selector.includes('login-form')) {
                        throw new Error(`Timeout waiting for selector: ${selector}`);
                      }
                    }
                  },
                  async fill() {},
                  async click() {
                    if (currentBody.includes('data-next="/dashboard"')) {
                      currentUrl = new URL('/dashboard', currentUrl).toString();
                    }
                  },
                  async textContent() { return currentBody; },
                  async screenshot(opts) {
                    if (opts?.path) {
                      fs.writeFileSync(opts.path, Buffer.from('PNG_MOCK'));
                    }
                  },
                  async close() {}
                };
              },
              async close() {}
            };
          },
          async close() {}
        };
      }
    }
  };
}

test('importing scripts/ui-check.js has zero filesystem, environment, or console effects', () => {
  const child = spawnSync(process.execPath, ['-e', `
    const fs = require('node:fs');
    require(${JSON.stringify(path.join(ROOT, 'scripts/lib/run'))});
    require(${JSON.stringify(path.join(ROOT, 'scripts/check'))});
    const originalRead = fs.readFileSync;
    const originalStat = fs.statSync;
    const allowedModuleRead = file => String(file) === ${JSON.stringify(UI_CHECK_CLI)};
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
    const mod = require(${JSON.stringify(UI_CHECK_CLI)});
    for (const fn of ['runUiCheck', 'buildDiagnostics']) {
      if (typeof mod[fn] !== 'function') throw new Error('Missing export: ' + fn);
    }
  `], { encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stdout, '');
});

test('core/templates/checks.ui.example.json passes configFor() validation with G3 ui-verify check', t => {
  const f = fixture(t);
  const templatePath = path.join(ROOT, 'core/templates/checks.ui.example.json');
  const template = JSON.parse(fs.readFileSync(templatePath, 'utf8'));
  f.write('checks.json', template);

  const { config, digest } = configFor(f.configPath);
  assert.equal(config.version, 1);
  assert.match(digest, /^[a-f0-9]{64}$/);
  assert.deepEqual(config.acceptance, ['AC-UI-01']);
  assert.deepEqual(config.requiredReviews, ['qa-agent']);
  assert.deepEqual(Object.keys(config.gates), ['G0', 'G1', 'G2', 'G3', 'G4']);
  assert.equal(config.gates.G3.applicable, true);
  assert.equal(config.gates.G3.checks[0].id, 'ui-verify');
  assert.equal(config.gates.G3.checks[0].format, 'json');
  assert.deepEqual(config.gates.G3.checks[0].command, [
    'node',
    '.sdd/scripts/check.js',
    '--kind=diagnostics',
    '--',
    'node',
    '.sdd/scripts/ui-check.js',
    '--base-url=http://127.0.0.1:3000',
    '--mode=verify',
    '--feature-map=.sdd/feature-map.json'
  ]);
});

test('missing Playwright returns toolStatus BLOCKED with exit code 1 and never downloads packages', t => {
  const f = fixture(t);
  f.write('.sdd/feature-map.json', {
    version: 1,
    updatedAt: '2026-01-01T00:00:00.000Z',
    features: {
      'auth-login': {
        summary: 'Login',
        owners: ['frontend-agent'],
        files: ['src/example.js'],
        contracts: ['POST /api/login'],
        lastRunId: null,
        uiRoutes: [{ path: '/login', authRequired: false }]
      }
    }
  });

  const cli = runCli([
    '--base-url=http://127.0.0.1:3000',
    '--mode=verify',
    '--feature-map=.sdd/feature-map.json',
    '--out=evidence'
  ], {
    cwd: f.root,
    env: {
      ...process.env,
      SDD_ROOT: f.root,
      SDD_RUN_ID: 'run-123',
      SDD_SCOPE_DIGEST: 'digest-abc',
      SDD_PHASE: 'after'
    }
  });

  assert.equal(cli.status, 1);
  const out = JSON.parse(cli.stdout);
  assert.equal(out.toolStatus, 'BLOCKED');
  assert.match(out.reason, /Playwright not installed/i);
  assert.equal(out.runId, 'run-123');
  assert.equal(out.scopeDigest, 'digest-abc');
  assert.equal(out.phase, 'after');
});

test('missing Chromium executable or missing routes/suite returns toolStatus BLOCKED', async t => {
  const f = fixture(t);
  const missingExePw = {
    chromium: {
      executablePath: () => path.join(f.root, 'nonexistent-chromium'),
      async launch() { throw new Error('Should not launch'); }
    }
  };
  const blockedBrowser = await runUiCheck({
    baseUrl: 'http://127.0.0.1:3000',
    mode: 'verify',
    out: 'evidence',
    root: f.root,
    env: {},
    playwright: missingExePw
  });
  assert.equal(blockedBrowser.toolStatus, 'BLOCKED');
  assert.match(blockedBrowser.reason, /Chromium executable not installed/i);

  f.write('.sdd/feature-map.json', {
    version: 1,
    updatedAt: '2026-01-01T00:00:00.000Z',
    features: {
      backend: {
        summary: 'API only',
        owners: ['backend-agent'],
        files: ['src/example.js'],
        contracts: ['GET /health'],
        lastRunId: null
      }
    }
  });

  const validMockPw = createHttpMockPlaywright();
  const blockedRoutes = await runUiCheck({
    baseUrl: 'http://127.0.0.1:3000',
    mode: 'verify',
    featureMap: '.sdd/feature-map.json',
    out: 'evidence',
    root: f.root,
    env: {},
    playwright: validMockPw
  });
  assert.equal(blockedRoutes.toolStatus, 'BLOCKED');
  assert.equal(blockedRoutes.reason, 'No uiRoutes, uiFlows, or --suite configured');

  // Verify CLI exit code 1 when fake node_modules/playwright exists but routes are missing
  f.write('node_modules/playwright/index.js', 'module.exports = { chromium: { async launch() { return {}; } } };\n');
  const cli = runCli([
    '--base-url=http://127.0.0.1:3000',
    '--mode=verify',
    '--feature-map=.sdd/feature-map.json',
    '--out=evidence'
  ], { cwd: f.root, env: { ...process.env, SDD_ROOT: f.root } });
  assert.equal(cli.status, 1);
  assert.equal(JSON.parse(cli.stdout).toolStatus, 'BLOCKED');
});

test('URL validation rejects non-HTTP(S), strips credentials, and enforces evidence path boundaries', async t => {
  const f = fixture(t);
  const mockPw = createHttpMockPlaywright();

  for (const badUrl of ['file:///etc/passwd', 'javascript:alert(1)', 'ftp://127.0.0.1']) {
    const res = await runUiCheck({ baseUrl: badUrl, out: 'evidence', root: f.root, env: {}, playwright: mockPw });
    assert.equal(res.toolStatus, 'BLOCKED');
    assert.match(res.reason, /http:\/\/ and https:\/\//i);
  }

  const missingOut = await runUiCheck({ baseUrl: 'http://127.0.0.1:3000', root: f.root, env: {}, playwright: mockPw });
  assert.equal(missingOut.toolStatus, 'BLOCKED');
  assert.match(missingOut.reason, /--out is required/i);

  const escapingOut = await runUiCheck({ baseUrl: 'http://127.0.0.1:3000', out: '../escape', root: f.root, env: {}, playwright: mockPw });
  assert.equal(escapingOut.toolStatus, 'BLOCKED');
  assert.match(escapingOut.reason, /escapes/i);

  const serverUrl = await startLocalServer(t, (req, res) => {
    res.writeHead(500, { 'content-type': 'text/plain' });
    res.end('Internal Error');
  });
  const withCreds = serverUrl.replace('http://', 'http://alice:supersecret@');
  f.write('.sdd/feature-map.json', {
    version: 1,
    updatedAt: '2026-01-01T00:00:00.000Z',
    features: {
      auth: {
        summary: 'Auth',
        owners: ['frontend-agent'],
        files: ['src/example.js'],
        contracts: [],
        lastRunId: null,
        uiRoutes: [{ path: '/login', authRequired: false, expectedStatus: 200 }]
      }
    }
  });

  const credResult = await runUiCheck({
    baseUrl: withCreds,
    mode: 'verify',
    featureMap: '.sdd/feature-map.json',
    out: 'evidence',
    root: f.root,
    env: {},
    playwright: mockPw
  });
  const serialized = JSON.stringify(credResult);
  assert.equal(serialized.includes('alice'), false);
  assert.equal(serialized.includes('supersecret'), false);
  assert.equal(credResult.diagnostics[0].rule, 'ui-http-5xx');
});

test('captures console.error, pageerror, 5xx, 4xx, assertion failures, deterministic fingerprints, and reproduce artifacts', async t => {
  const f = fixture(t);
  f.write('src/routes/login.tsx', 'export function Login() { return null; }\n');
  f.write('.sdd/feature-map.json', {
    version: 1,
    updatedAt: '2026-01-01T00:00:00.000Z',
    features: {
      'auth-login': {
        summary: 'Login',
        owners: ['frontend-agent'],
        files: ['src/routes/login.tsx'],
        contracts: ['POST /api/login'],
        lastRunId: null,
        uiRoutes: [
          { path: '/login', authRequired: false, expectedStatus: 200, readySelector: '[data-testid="login-form"]' }
        ],
        uiFlows: [
          {
            id: 'login-submit',
            route: '/login',
            steps: [
              { action: 'fill', selector: 'input[name="email"]', value: 'user@example.com' },
              { action: 'click', selector: 'button[type="submit"]' }
            ],
            assertions: [
              { type: 'url', value: '/dashboard' }
            ]
          }
        ]
      }
    }
  });

  const baseUrl = await startLocalServer(t, (req, res) => {
    if (req.url === '/login') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<form data-testid="login-form"></form>');
      return;
    }
    if (req.url === '/api/login') {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end('{"error":"boom"}');
      return;
    }
    res.writeHead(404);
    res.end('missing');
  });

  const mockPw = createHttpMockPlaywright({
    consoleErrors: ['Unhandled rejection in login'],
    pageErrors: [new Error('ReferenceError: x is not defined')],
    extraResponses: [
      { method: 'POST', path: '/api/login' },
      { method: 'GET', path: '/assets/missing.js' }
    ]
  });

  const run1 = await runUiCheck({
    baseUrl,
    mode: 'verify',
    featureMap: '.sdd/feature-map.json',
    root: f.root,
    env: {
      SDD_RUN: f.run.directory,
      SDD_ROOT: f.root,
      SDD_RUN_ID: f.run.runId,
      SDD_SCOPE_DIGEST: 'scope-1',
      SDD_PHASE: 'before'
    },
    playwright: mockPw
  });

  assert.equal(run1.complete, true);
  assert.equal(run1.source, 'ui-check');
  assert.equal(run1.runId, f.run.runId);
  assert.equal(run1.scopeDigest, 'scope-1');
  assert.equal(run1.phase, 'before');

  const rules = new Set(run1.diagnostics.map(d => d.rule));
  assert.ok(rules.has('ui-console-error'));
  assert.ok(rules.has('ui-pageerror'));
  assert.ok(rules.has('ui-http-5xx'));
  assert.ok(rules.has('ui-http-4xx'));
  assert.ok(rules.has('ui-assertion-failed'));

  for (const diag of run1.diagnostics) {
    assert.equal(diag.file, 'src/routes/login.tsx');
    assert.equal(diag.line, 1);
    assert.equal(diag.severity, 'error');
    assert.match(diag.fingerprint, /^[a-f0-9]{64}$/);
    assert.match(diag.evidence, /^evidence\/ui-.*\.png$/);
    assert.ok(fs.existsSync(path.join(f.run.directory, diag.evidence)));
  }
  assert.ok(run1.artifacts.screenshots.length > 0);
  assert.ok(run1.artifacts.traces.length > 0);
  for (const traceRef of run1.artifacts.traces) {
    assert.match(traceRef, /^evidence\/ui-.*-trace\.zip$/);
    assert.ok(fs.existsSync(path.join(f.run.directory, traceRef)));
  }

  // Verify fingerprints are deterministic across independent runs
  const run2 = await runUiCheck({
    baseUrl,
    mode: 'verify',
    featureMap: '.sdd/feature-map.json',
    root: f.root,
    env: {
      SDD_RUN: f.run.directory,
      SDD_ROOT: f.root,
      SDD_RUN_ID: 'different-run-id',
      SDD_SCOPE_DIGEST: 'different-scope',
      SDD_PHASE: 'after'
    },
    playwright: mockPw
  });
  assert.deepEqual(run2.diagnostics.map(d => d.fingerprint), run1.diagnostics.map(d => d.fingerprint));

  // Verify reproduce mode unconditionally captures ui-<id>-reproduce.png and ui-<id>-trace.zip even on passing routes
  const cleanServer = await startLocalServer(t, (req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<div data-testid="login-form" data-next="/dashboard">ok</div>');
  });
  const cleanPw = createHttpMockPlaywright();
  const repro = await runUiCheck({
    baseUrl: cleanServer,
    mode: 'reproduce',
    featureMap: '.sdd/feature-map.json',
    out: 'repro-evidence',
    root: f.root,
    env: {},
    playwright: cleanPw
  });
  assert.equal(repro.complete, true);
  assert.equal(repro.diagnostics.length, 0);
  assert.equal(repro.phase, 'standalone');
  assert.ok(repro.artifacts.screenshots.some(s => s.startsWith('repro-evidence/ui-') && s.endsWith('-reproduce.png')));
  assert.ok(repro.artifacts.traces.some(tr => tr.startsWith('repro-evidence/ui-') && tr.endsWith('-trace.zip')));
  for (const rel of [...repro.artifacts.screenshots, ...repro.artifacts.traces]) {
    assert.ok(fs.existsSync(path.join(f.root, rel)));
  }
});

test('suite mode executes Playwright JSON reporter with shell:false and captures failures and in-evidence attachments', async t => {
  const f = fixture(t);
  f.write('tests/ui/login.spec.ts', 'test("login", async () => {});\n');
  const shotInside = path.join(f.run.directory, 'evidence', 'suite-artifacts', 'shot.png');
  fs.mkdirSync(path.dirname(shotInside), { recursive: true });
  fs.writeFileSync(shotInside, 'PNG');

  let capturedOptions;
  const result = await runUiCheck({
    baseUrl: 'http://127.0.0.1:3000',
    mode: 'reproduce',
    suite: 'tests/ui/login.spec.ts',
    root: f.root,
    env: {
      SDD_RUN: f.run.directory,
      SDD_ROOT: f.root,
      SDD_RUN_ID: f.run.runId,
      SDD_SCOPE_DIGEST: 'digest-suite',
      SDD_PHASE: 'after'
    },
    runner: (_cmd, args, options) => {
      capturedOptions = { args, options };
      return {
        status: 1,
        stdout: JSON.stringify({
          suites: [{
            specs: [{
              title: 'submits login form',
              file: 'tests/ui/login.spec.ts',
              line: 12,
              tests: [{
                results: [{
                  status: 'failed',
                  error: { message: 'Expected http://user:secret@127.0.0.1:3000/dashboard' },
                  attachments: [
                    { name: 'screenshot', contentType: 'image/png', path: shotInside },
                    { name: 'escape', contentType: 'image/png', path: '/etc/passwd' }
                  ]
                }]
              }]
            }]
          }]
        })
      };
    }
  });

  assert.equal(capturedOptions.options.shell, false);
  assert.ok(capturedOptions.args.includes('--reporter=json'));
  assert.ok(capturedOptions.args.includes('--trace=on'));
  assert.equal(result.complete, true);
  assert.equal(result.diagnostics.length, 1);
  assert.equal(result.diagnostics[0].file, 'tests/ui/login.spec.ts');
  assert.equal(result.diagnostics[0].line, 12);
  assert.equal(result.diagnostics[0].rule, 'ui-assertion-failed');
  assert.equal(result.diagnostics[0].message.includes('secret'), false);
  assert.equal(result.diagnostics[0].evidence, 'evidence/suite-artifacts/shot.png');
  assert.deepEqual(result.artifacts.screenshots, ['evidence/suite-artifacts/shot.png']);
});

test('buildDiagnostics builds check.js-compatible diagnostics with deterministic fingerprints', t => {
  const f = fixture(t);
  f.write('src/ui.tsx', 'export const UI = () => null;\n');
  const report = buildDiagnostics({
    root: f.root,
    defaultFile: 'src/ui.tsx',
    runId: 'r1',
    scopeDigest: 's1',
    phase: 'after',
    artifacts: { screenshots: ['evidence/a.png'], traces: ['evidence/a.zip'] },
    events: [
      { rule: 'ui-console-error', message: 'Boom at http://bob:pw@127.0.0.1:3000/x', route: '/x', evidence: 'evidence/a.png' }
    ]
  });
  assert.equal(report.complete, true);
  assert.equal(report.source, 'ui-check');
  assert.equal(report.diagnostics.length, 1);
  assert.equal(report.diagnostics[0].file, 'src/ui.tsx');
  assert.equal(report.diagnostics[0].message, 'Boom at http://127.0.0.1:3000/x');
  assert.match(report.diagnostics[0].fingerprint, /^[a-f0-9]{64}$/);
});

test('end-to-end G3 executeGate() runs ui-check.js through check.js --kind=diagnostics and classifies debt vs introduced', async t => {
  const f = fixture(t);
  f.write('src/routes/login.tsx', 'export function Login() { return null; }\n');
  const fm = {
    version: 1,
    updatedAt: '2026-01-01T00:00:00.000Z',
    features: {
      'auth-login': {
        summary: 'Login',
        owners: ['frontend-agent'],
        files: ['src/routes/login.tsx'],
        contracts: ['GET /login'],
        lastRunId: null,
        uiRoutes: [
          { path: '/login', authRequired: false, expectedStatus: 200 }
        ]
      }
    }
  };
  f.write('.sdd/feature-map.json', fm);

  // Install a tiny real consumer playwright shim that talks to our local http.createServer
  f.write('node_modules/playwright/index.js', `
    const fs = require('node:fs');
    exports.chromium = {
      async launch() {
        return {
          async newContext() {
            return {
              tracing: {
                async start() {},
                async stop(opts) { if (opts && opts.path) fs.writeFileSync(opts.path, 'ZIP'); }
              },
              async newPage() {
                return {
                  on() {},
                  url() { return 'http://127.0.0.1/'; },
                  async goto(url) {
                    const res = await fetch(url);
                    return { url: () => url, status: () => res.status, request: () => ({ method: () => 'GET', isNavigationRequest: () => true }) };
                  },
                  async screenshot(opts) { if (opts && opts.path) fs.writeFileSync(opts.path, 'PNG'); },
                  async close() {}
                };
              },
              async close() {}
            };
          },
          async close() {}
        };
      }
    };
  `);

  const modeFile = path.join(f.temp, 'server-mode.txt');
  fs.writeFileSync(modeFile, 'preexisting-500');
  const baseUrl = await startExternalServer(t, modeFile);

  const run = capture({ root: f.root, files: ['src/routes/login.tsx', '.sdd/feature-map.json'], tempParent: f.temp });
  f.config.gates.G3 = {
    applicable: true,
    checks: [
      {
        id: 'ui-verify',
        format: 'json',
        command: [
          process.execPath,
          CHECK_CLI,
          '--kind=diagnostics',
          '--',
          process.execPath,
          UI_CHECK_CLI,
          `--base-url=${baseUrl}`,
          '--mode=verify',
          '--feature-map=.sdd/feature-map.json'
        ]
      }
    ]
  };
  f.saveConfig();

  const before = executeGate({ directory: run.directory, configPath: f.configPath, gate: 'G3', phase: 'before' });
  assert.equal(before.status, 'FAIL', JSON.stringify(before.gaps));
  assert.equal(before.findings.length, 1);
  assert.equal(before.findings[0].rule, 'ui-http-5xx');
  assert.equal(before.findings[0].file, 'src/routes/login.tsx');

  // Same pre-existing 500 after run -> classified as debt, gate PASS
  const afterDebt = executeGate({ directory: run.directory, configPath: f.configPath, gate: 'G3', phase: 'after' });
  assert.equal(afterDebt.status, 'PASS', JSON.stringify(afterDebt.gaps));
  assert.equal(afterDebt.debt.length, 1);
  assert.equal(afterDebt.findings.length, 0);

  // Fixed -> zero findings, gate PASS
  fs.writeFileSync(modeFile, 'fixed');
  const afterFixed = executeGate({ directory: run.directory, configPath: f.configPath, gate: 'G3', phase: 'after' });
  assert.equal(afterFixed.status, 'PASS', JSON.stringify(afterFixed.gaps));
  assert.equal(afterFixed.findings.length, 0);

  // New regression -> introduced finding, gate FAIL
  fs.writeFileSync(modeFile, 'regression-404');
  const afterRegression = executeGate({ directory: run.directory, configPath: f.configPath, gate: 'G3', phase: 'after' });
  assert.equal(afterRegression.status, 'FAIL', JSON.stringify(afterRegression.gaps));
  assert.equal(afterRegression.findings.length, 1);
  assert.equal(afterRegression.findings[0].rule, 'ui-http-4xx');
});

test('supports --feature filtering and flow steps/assertions (goto, waitForSelector, expectText, expectUrl)', async t => {
  const f = fixture(t);
  f.write('src/routes/home.tsx', 'export const Home = () => null;\n');
  f.write('src/routes/profile.tsx', 'export const Profile = () => null;\n');
  f.write('.sdd/feature-map.json', {
    version: 1,
    updatedAt: '2026-01-01T00:00:00.000Z',
    features: {
      home: {
        summary: 'Home',
        owners: ['frontend-agent'],
        files: ['src/routes/home.tsx'],
        contracts: [],
        lastRunId: null,
        uiFlows: [
          {
            id: 'home-nav',
            route: '/home',
            steps: [
              { action: 'waitForSelector', selector: 'main' },
              { action: 'expectText', selector: 'main', value: 'Welcome' },
              { action: 'goto', path: '/next' },
              { action: 'expectUrl', value: '/next' }
            ],
            assertions: [
              { type: 'text', selector: 'body', value: 'Next Page' },
              { type: 'selector', selector: 'section' }
            ]
          }
        ]
      },
      profile: {
        summary: 'Broken Profile',
        owners: ['frontend-agent'],
        files: ['src/routes/profile.tsx'],
        contracts: [],
        lastRunId: null,
        uiRoutes: [{ path: '/profile', authRequired: false, expectedStatus: 200 }]
      }
    }
  });

  const baseUrl = await startLocalServer(t, (req, res) => {
    if (req.url === '/home') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<main>Welcome</main>');
      return;
    }
    if (req.url === '/next') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<body><section>Next Page</section></body>');
      return;
    }
    res.writeHead(500);
    res.end('Profile broken');
  });

  const mockPw = createHttpMockPlaywright();
  // Patch waitForSelector on mock to match tag names like <main>, <section>
  const origLaunch = mockPw.chromium.launch;
  mockPw.chromium.launch = async () => {
    const browser = await origLaunch();
    const origNewContext = browser.newContext.bind(browser);
    browser.newContext = async () => {
      const ctx = await origNewContext();
      const origNewPage = ctx.newPage.bind(ctx);
      ctx.newPage = async () => {
        const page = await origNewPage();
        let body = '';
        const origGoto = page.goto.bind(page);
        page.goto = async url => {
          const r = await origGoto(url);
          body = await page.textContent();
          return r;
        };
        page.waitForSelector = async sel => {
          if (!body.includes(`<${sel}`)) throw new Error(`Missing selector ${sel}`);
        };
        return page;
      };
      return ctx;
    };
    return browser;
  };

  // Filtering to --feature=home skips broken /profile and passes cleanly
  const homeOnly = await runUiCheck({
    baseUrl,
    mode: 'verify',
    featureMap: '.sdd/feature-map.json',
    feature: 'home',
    out: 'evidence',
    root: f.root,
    env: {},
    playwright: mockPw
  });
  assert.equal(homeOnly.complete, true);
  assert.equal(homeOnly.diagnostics.length, 0);
  assert.equal(homeOnly.artifacts.screenshots.length, 0);

  // Unknown --feature returns BLOCKED
  const unknown = await runUiCheck({
    baseUrl,
    mode: 'verify',
    featureMap: '.sdd/feature-map.json',
    feature: 'does-not-exist',
    out: 'evidence',
    root: f.root,
    env: {},
    playwright: mockPw
  });
  assert.equal(unknown.toolStatus, 'BLOCKED');
  assert.match(unknown.reason, /Unknown feature/);
});

test('nested monorepo cwd resolves diagnostic.file without path doubling via check.js and executeGate()', async t => {
  const f = fixture(t);
  const nestedFile = 'packages/web/src/routes/login.tsx';
  f.write(nestedFile, 'export function Login() { return null; }\n');
  f.write('.sdd/feature-map.json', {
    version: 1,
    updatedAt: '2026-01-01T00:00:00.000Z',
    features: {
      'web-login': {
        summary: 'Web login',
        owners: ['frontend-agent'],
        files: [nestedFile],
        contracts: ['GET /login'],
        lastRunId: null,
        uiRoutes: [{ path: '/login', authRequired: false, expectedStatus: 200 }]
      }
    }
  });
  f.write('node_modules/playwright/index.js', `
    const fs = require('node:fs');
    exports.chromium = {
      async launch() {
        return {
          async newContext() {
            return {
              tracing: {
                async start() {},
                async stop(opts) { if (opts && opts.path) fs.writeFileSync(opts.path, 'ZIP'); }
              },
              async newPage() {
                return {
                  on() {},
                  url() { return 'http://127.0.0.1/'; },
                  async goto(url) {
                    const res = await fetch(url);
                    return { url: () => url, status: () => res.status, request: () => ({ method: () => 'GET', isNavigationRequest: () => true }) };
                  },
                  async screenshot(opts) { if (opts && opts.path) fs.writeFileSync(opts.path, 'PNG'); },
                  async close() {}
                };
              },
              async close() {}
            };
          },
          async close() {}
        };
      }
    };
  `);

  // Direct runUiCheck with explicit nested cwd emits cwd-relative path for check.js
  const nestedCwd = path.join(f.root, 'packages/web');
  const directServer = await startLocalServer(t, (_req, res) => {
    res.writeHead(500);
    res.end('boom');
  });
  const directRes = await runUiCheck({
    baseUrl: directServer,
    mode: 'verify',
    featureMap: '.sdd/feature-map.json',
    out: 'evidence',
    root: f.root,
    cwd: nestedCwd,
    env: {},
    playwright: createHttpMockPlaywright()
  });
  assert.equal(directRes.diagnostics[0].file, 'src/routes/login.tsx');

  // End-to-end via executeGate() + check.js with check.cwd = 'packages/web'
  const modeFile = path.join(f.temp, 'monorepo-mode.txt');
  fs.writeFileSync(modeFile, 'preexisting-500');
  const extUrl = await startExternalServer(t, modeFile);

  const run = capture({ root: f.root, files: [nestedFile, '.sdd/feature-map.json'], tempParent: f.temp });
  f.config.gates.G3 = {
    applicable: true,
    checks: [
      {
        id: 'ui-verify',
        cwd: 'packages/web',
        format: 'json',
        command: [
          process.execPath,
          CHECK_CLI,
          '--kind=diagnostics',
          '--',
          process.execPath,
          UI_CHECK_CLI,
          `--base-url=${extUrl}`,
          '--mode=verify',
          '--feature-map=.sdd/feature-map.json'
        ]
      }
    ]
  };
  f.saveConfig();

  const before = executeGate({ directory: run.directory, configPath: f.configPath, gate: 'G3', phase: 'before' });
  assert.equal(before.status, 'FAIL', JSON.stringify(before.gaps));
  assert.equal(before.checks[0].cwd, path.join(f.root, 'packages/web'));
  assert.equal(before.findings.length, 1);
  assert.equal(before.findings[0].file, 'packages/web/src/routes/login.tsx');

  const afterDebt = executeGate({ directory: run.directory, configPath: f.configPath, gate: 'G3', phase: 'after' });
  assert.equal(afterDebt.status, 'PASS', JSON.stringify(afterDebt.gaps));
  assert.equal(afterDebt.debt.length, 1);
  assert.equal(afterDebt.debt[0].file, 'packages/web/src/routes/login.tsx');
});

test('deduplicates artifact filenames when sanitized route/flow slugs collide', async t => {
  const f = fixture(t);
  f.write('src/routes/item.tsx', 'export const Item = () => null;\n');
  f.write('.sdd/feature-map.json', {
    version: 1,
    updatedAt: '2026-01-01T00:00:00.000Z',
    features: {
      auth: {
        summary: 'Colliding slugs',
        owners: ['frontend-agent'],
        files: ['src/routes/item.tsx'],
        contracts: [],
        lastRunId: null,
        uiRoutes: [
          { path: '/a/b', authRequired: false, expectedStatus: 200 },
          { path: '/a?b', authRequired: false, expectedStatus: 200 },
          { path: '/a&b', authRequired: false, expectedStatus: 200 }
        ]
      }
    }
  });

  const serverUrl = await startLocalServer(t, (req, res) => {
    res.writeHead(500);
    res.end(`fail ${req.url}`);
  });

  let shotSeq = 0;
  const mockPw = createHttpMockPlaywright();
  const origLaunch = mockPw.chromium.launch;
  mockPw.chromium.launch = async () => {
    const browser = await origLaunch();
    const origNewContext = browser.newContext.bind(browser);
    browser.newContext = async () => {
      const ctx = await origNewContext();
      const origNewPage = ctx.newPage.bind(ctx);
      ctx.newPage = async () => {
        const page = await origNewPage();
        page.screenshot = async opts => {
          shotSeq += 1;
          fs.writeFileSync(opts.path, `PNG_SHOT_${shotSeq}`);
        };
        return page;
      };
      return ctx;
    };
    return browser;
  };

  const result = await runUiCheck({
    baseUrl: serverUrl,
    mode: 'verify',
    featureMap: '.sdd/feature-map.json',
    out: 'evidence',
    root: f.root,
    env: {},
    playwright: mockPw
  });

  assert.equal(result.diagnostics.length, 3);
  assert.equal(result.artifacts.screenshots.length, 3);
  assert.equal(result.artifacts.traces.length, 3);
  assert.equal(new Set(result.artifacts.screenshots).size, 3);
  assert.equal(new Set(result.artifacts.traces).size, 3);
  assert.deepEqual(result.artifacts.screenshots, [
    'evidence/ui-auth--a-b-fail.png',
    'evidence/ui-auth--a-b-2-fail.png',
    'evidence/ui-auth--a-b-3-fail.png'
  ]);
  assert.deepEqual(result.artifacts.traces, [
    'evidence/ui-auth--a-b-trace.zip',
    'evidence/ui-auth--a-b-2-trace.zip',
    'evidence/ui-auth--a-b-3-trace.zip'
  ]);
  assert.deepEqual(result.diagnostics.map(d => d.evidence), result.artifacts.screenshots);
  assert.equal(fs.readFileSync(path.join(f.root, result.artifacts.screenshots[0]), 'utf8'), 'PNG_SHOT_1');
  assert.equal(fs.readFileSync(path.join(f.root, result.artifacts.screenshots[1]), 'utf8'), 'PNG_SHOT_2');
  assert.equal(fs.readFileSync(path.join(f.root, result.artifacts.screenshots[2]), 'utf8'), 'PNG_SHOT_3');
});

