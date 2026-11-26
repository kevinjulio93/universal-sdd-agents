#!/usr/bin/env node
// Generic Playwright UI verification & reproduction runner (INV-05: zero auto-downloads).
const { spawnSync } = require('node:child_process');
const { fs, path, hash, readJson, safePath, parseArgs } = require('./lib/run');
const { contextFingerprint } = require('./check');

const ALLOWED_FLAGS = ['base-url', 'mode', 'feature-map', 'feature', 'suite', 'out', 'timeout-ms', 'headless'];
const VALID_MODES = ['verify', 'reproduce'];
const VALID_SEVERITIES = ['info', 'warning', 'error', 'critical'];
const DEFAULT_TIMEOUT_MS = 30000;

function sanitizeUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl) return rawUrl;
  try {
    const parsed = new URL(rawUrl);
    parsed.username = '';
    parsed.password = '';
    return parsed.toString();
  } catch {
    return rawUrl.replace(/(https?:\/\/)[^/@\s]+@/gi, '$1');
  }
}

function sanitizeText(text) {
  if (typeof text !== 'string') return String(text ?? '');
  return text.replace(/(https?:\/\/)[^/@\s]+@/gi, '$1');
}

function parseBaseUrl(baseUrl) {
  if (typeof baseUrl !== 'string' || !baseUrl.trim()) {
    throw new Error('--base-url is required');
  }
  let parsed;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new Error(`Invalid --base-url: ${sanitizeText(baseUrl)}`);
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error(`Unsupported URL scheme (${parsed.protocol}): only http:// and https:// are allowed`);
  }
  parsed.username = '';
  parsed.password = '';
  return { parsed, cleanUrl: parsed.toString() };
}

function sameOrigin(urlA, parsedBase) {
  try {
    return new URL(urlA).origin === parsedBase.origin;
  } catch {
    return false;
  }
}

function urlPath(rawUrl) {
  try {
    const u = new URL(rawUrl);
    return `${u.pathname}${u.search}`;
  } catch {
    return sanitizeText(rawUrl);
  }
}

function resolveTargetUrl(routeOrPath, parsedBase) {
  if (typeof routeOrPath !== 'string' || !routeOrPath.trim()) {
    throw new Error('Route path must be a non-empty string');
  }
  const resolved = new URL(routeOrPath, parsedBase.toString());
  if (!['http:', 'https:'].includes(resolved.protocol)) {
    throw new Error(`Rejected non-HTTP(S) route scheme: ${resolved.protocol}`);
  }
  if (resolved.origin !== parsedBase.origin) {
    throw new Error(`Cross-origin route rejected: ${sanitizeUrl(resolved.toString())}`);
  }
  resolved.username = '';
  resolved.password = '';
  return resolved.toString();
}

function relSafeFile(root, filePath) {
  const abs = safePath(root, filePath);
  return path.relative(root, abs).split(path.sep).join('/');
}

function sanitizeSlug(value) {
  return String(value ?? 'target')
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'target';
}

function allocateUniqueSlug(rawId, usedSlugs) {
  const base = sanitizeSlug(rawId);
  if (!usedSlugs.has(base)) {
    usedSlugs.add(base);
    return base;
  }
  let counter = 2;
  while (usedSlugs.has(`${base}-${counter}`)) {
    counter++;
  }
  const unique = `${base}-${counter}`;
  usedSlugs.add(unique);
  return unique;
}

function provenanceFromEnv(env) {
  const hasSddRunId = typeof env.SDD_RUN_ID === 'string' && env.SDD_RUN_ID.length > 0;
  return {
    runId: hasSddRunId ? env.SDD_RUN_ID : (env.SDD_RUN_ID ?? null),
    scopeDigest: hasSddRunId ? (env.SDD_SCOPE_DIGEST ?? null) : (env.SDD_SCOPE_DIGEST ?? null),
    phase: hasSddRunId ? (env.SDD_PHASE ?? null) : (env.SDD_PHASE ?? 'standalone')
  };
}

function blockedResult(reason, env = {}) {
  const { runId, scopeDigest, phase } = provenanceFromEnv(env);
  return {
    toolStatus: 'BLOCKED',
    reason: sanitizeText(reason),
    runId,
    scopeDigest,
    phase
  };
}

function buildDiagnostics({
  events = [],
  root = null,
  cwd = null,
  defaultFile = null,
  runId = null,
  scopeDigest = null,
  phase = null,
  artifacts = { screenshots: [], traces: [] }
} = {}) {
  const resolvedRoot = root ? fs.realpathSync(root) : null;
  const resolvedCwd = cwd ? fs.realpathSync(cwd) : resolvedRoot;
  const fallbackFile = defaultFile && resolvedRoot ? relSafeFile(resolvedRoot, defaultFile) : defaultFile;

  const diagnostics = events.map(event => {
    const rule = event.rule || 'ui-assertion-failed';
    const message = sanitizeText(event.message || 'UI check failed');
    const severity = VALID_SEVERITIES.includes(event.severity) ? event.severity : 'error';
    const rawFile = event.file || fallbackFile;
    if (!rawFile) {
      throw new Error('Diagnostic file path could not be resolved');
    }
    const absFile = resolvedRoot ? safePath(resolvedRoot, rawFile) : null;
    const rootRelFile = absFile ? path.relative(resolvedRoot, absFile).split(path.sep).join('/') : String(rawFile);
    const file = absFile && resolvedCwd && resolvedCwd !== resolvedRoot
      ? path.relative(resolvedCwd, absFile).split(path.sep).join('/')
      : rootRelFile;
    const line = Number.isInteger(event.line) && event.line >= 1 ? event.line : 1;
    const route = event.route !== undefined ? sanitizeText(String(event.route)) : undefined;
    const flowId = event.flowId !== undefined && event.flowId !== null ? String(event.flowId) : undefined;
    const fingerprintInput = JSON.stringify([rule, route ?? '', flowId ?? '', message]);
    const fingerprint = resolvedRoot
      ? contextFingerprint(resolvedRoot, rootRelFile, 0, fingerprintInput)
      : hash(fingerprintInput);

    const item = { file, line, rule, severity, message, fingerprint };
    if (route !== undefined) item.route = route;
    if (flowId !== undefined) item.flowId = flowId;
    if (event.evidence) item.evidence = String(event.evidence);
    return item;
  });

  const screenshots = [...new Set(artifacts?.screenshots ?? [])];
  const traces = [...new Set(artifacts?.traces ?? [])];

  return {
    complete: true,
    runId: runId ?? null,
    scopeDigest: scopeDigest ?? null,
    phase: phase ?? null,
    source: 'ui-check',
    artifacts: { screenshots, traces },
    diagnostics
  };
}

function resolveEvidenceDir({ root, out, env }) {
  const hasSddRun = typeof env.SDD_RUN === 'string' && env.SDD_RUN.length > 0;
  if (hasSddRun) {
    const runDir = fs.realpathSync(env.SDD_RUN);
    const baseEvidence = path.join(runDir, 'evidence');
    if (fs.existsSync(baseEvidence) && fs.lstatSync(baseEvidence).isSymbolicLink()) {
      throw new Error('Evidence directory cannot be a symlink');
    }
    let evidenceDir = baseEvidence;
    if (out) {
      const candidate = path.resolve(runDir, out);
      if (candidate !== baseEvidence) {
        evidenceDir = safePath(baseEvidence, path.relative(baseEvidence, candidate));
      }
    }
    fs.mkdirSync(evidenceDir, { recursive: true });
    return {
      evidenceDir,
      toEvidenceRef: absPath => path.relative(runDir, absPath).split(path.sep).join('/')
    };
  }

  if (!out) {
    throw new Error('--out is required when SDD_RUN is not set');
  }
  const evidenceDir = safePath(root, out);
  fs.mkdirSync(evidenceDir, { recursive: true });
  return {
    evidenceDir,
    toEvidenceRef: absPath => path.relative(root, absPath).split(path.sep).join('/')
  };
}

function resolvePlaywrightModule(root) {
  const candidates = [root, process.cwd()];
  try {
    const resolved = require.resolve('playwright', { paths: candidates });
    return require(resolved);
  } catch {
    return null;
  }
}

function resolvePlaywrightCli(root) {
  const candidates = [root, process.cwd()];
  for (const pkgEntry of ['@playwright/test/cli', 'playwright/cli']) {
    try {
      const resolved = require.resolve(pkgEntry, { paths: candidates });
      return { command: process.execPath, prefixArgs: [resolved] };
    } catch {
      // Try next candidate.
    }
  }
  for (const base of candidates) {
    const binPath = path.join(base, 'node_modules', '.bin', 'playwright');
    if (fs.existsSync(binPath)) {
      return { command: binPath, prefixArgs: [] };
    }
  }
  return null;
}

function matchesUrl(actualUrl, expected) {
  const cleanActual = sanitizeUrl(actualUrl);
  const exp = String(expected ?? '');
  try {
    const actualParsed = new URL(cleanActual);
    if (exp.startsWith('/')) {
      return `${actualParsed.pathname}${actualParsed.search}` === exp || actualParsed.pathname === exp;
    }
    return cleanActual === sanitizeUrl(exp) || cleanActual.includes(exp);
  } catch {
    return cleanActual.includes(exp);
  }
}

async function assertUrl(page, expected, timeoutMs) {
  const current = page.url();
  if (matchesUrl(current, expected)) return;
  if (typeof page.waitForURL === 'function') {
    try {
      await page.waitForURL(u => matchesUrl(String(u), expected), { timeout: Math.min(timeoutMs, 5000) });
      return;
    } catch {
      // Fall through to report exact mismatch.
    }
  }
  throw new Error(`Expected URL "${expected}" but got "${urlPath(sanitizeUrl(page.url()))}"`);
}

async function assertText(page, selector, expectedText, timeoutMs) {
  if (typeof page.waitForSelector === 'function') {
    await page.waitForSelector(selector, { timeout: timeoutMs });
  }
  let actual = '';
  if (typeof page.textContent === 'function') {
    actual = (await page.textContent(selector)) ?? '';
  } else if (typeof page.locator === 'function') {
    actual = (await page.locator(selector).textContent()) ?? '';
  } else {
    throw new Error('Playwright page missing textContent/locator API');
  }
  if (!actual.includes(String(expectedText))) {
    throw new Error(`Expected text "${expectedText}" in "${selector}"`);
  }
}

async function runSingleTarget({
  browser,
  parsedBase,
  mode,
  timeoutMs,
  evidenceDir,
  toEvidenceRef,
  usedSlugs = new Set(),
  target
}) {
  const { id, routePath, flowId, file, run } = target;
  const events = [];
  const artifacts = { screenshots: [], traces: [] };
  const context = await browser.newContext();
  let page;
  let pendingNavUrl = null;
  let handledMainNav = true;

  const pushEvent = event => {
    events.push({ ...event, file, route: event.route ?? routePath, ...(flowId ? { flowId } : {}) });
  };

  const navigateAndCheck = async (targetUrl, expectedStatus = 200) => {
    pendingNavUrl = targetUrl;
    handledMainNav = false;
    const response = await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    handledMainNav = true;
    if (!response) {
      pushEvent({ rule: 'ui-assertion-failed', message: `Navigation to ${urlPath(targetUrl)} returned no response` });
      return;
    }
    const status = response.status();
    if (status !== expectedStatus) {
      const rule = status >= 500 ? 'ui-http-5xx' : status >= 400 ? 'ui-http-4xx' : 'ui-assertion-failed';
      pushEvent({
        rule,
        message: `HTTP ${status} on GET ${urlPath(targetUrl)} (expected ${expectedStatus})`
      });
    }
  };

  try {
    page = await context.newPage();
    if (context.tracing && typeof context.tracing.start === 'function') {
      await context.tracing.start({ screenshots: true, snapshots: true });
    }

    if (typeof page.on === 'function') {
      page.on('console', msg => {
        if (typeof msg?.type === 'function' && msg.type() === 'error') {
          pushEvent({ rule: 'ui-console-error', message: sanitizeText(msg.text()) });
        }
      });

      page.on('pageerror', err => {
        pushEvent({ rule: 'ui-pageerror', message: sanitizeText(err?.message || String(err)) });
      });

      page.on('response', res => {
        const resUrl = sanitizeUrl(res.url());
        const status = res.status();
        const isNav = typeof res.request === 'function' ? Boolean(res.request()?.isNavigationRequest?.()) : true;
        if (!handledMainNav && isNav && resUrl === pendingNavUrl) {
          handledMainNav = true;
          return;
        }
        if (!sameOrigin(resUrl, parsedBase)) return;
        const method = typeof res.request === 'function' ? (res.request()?.method?.() || 'GET') : 'GET';
        if (status >= 500) {
          pushEvent({ rule: 'ui-http-5xx', message: `HTTP ${status} on ${method} ${urlPath(resUrl)}` });
        } else if (status >= 400) {
          pushEvent({ rule: 'ui-http-4xx', message: `HTTP ${status} on ${method} ${urlPath(resUrl)}` });
        }
      });
    }

    try {
      await run({ page, navigateAndCheck });
    } catch (error) {
      pushEvent({ rule: 'ui-assertion-failed', message: sanitizeText(error?.message || String(error)) });
    }

    const shouldCapture = events.length > 0 || mode === 'reproduce';
    if (shouldCapture) {
      const slug = allocateUniqueSlug(id, usedSlugs);
      const suffix = mode === 'reproduce' ? 'reproduce' : 'fail';
      const shotAbs = safePath(evidenceDir, `ui-${slug}-${suffix}.png`);
      const traceAbs = safePath(evidenceDir, `ui-${slug}-trace.zip`);
      let shotRef;

      if (typeof page.screenshot === 'function') {
        await page.screenshot({ path: shotAbs });
        shotRef = toEvidenceRef(shotAbs);
        artifacts.screenshots.push(shotRef);
      }
      if (context.tracing && typeof context.tracing.stop === 'function') {
        await context.tracing.stop({ path: traceAbs });
        artifacts.traces.push(toEvidenceRef(traceAbs));
      }
      if (shotRef) {
        for (const event of events) {
          event.evidence = shotRef;
        }
      }
    } else if (context.tracing && typeof context.tracing.stop === 'function') {
      await context.tracing.stop();
    }
  } finally {
    if (page && typeof page.close === 'function') {
      await page.close().catch(() => {});
    }
    if (typeof context.close === 'function') {
      await context.close().catch(() => {});
    }
  }

  return { events, artifacts };
}

function collectFeatureTargets(featureMap, featureFilter, root, fallbackMapFile) {
  if (!featureMap || featureMap.version !== 1 || !featureMap.features || typeof featureMap.features !== 'object') {
    throw new Error('Invalid feature-map.json: expected version 1 with features object');
  }
  const entries = Object.entries(featureMap.features);
  if (featureFilter) {
    if (!Object.hasOwn(featureMap.features, featureFilter)) {
      throw new Error(`Unknown feature: ${featureFilter}`);
    }
  }

  const selected = featureFilter ? [[featureFilter, featureMap.features[featureFilter]]] : entries;
  const targets = [];

  for (const [featureId, feat] of selected) {
    const defaultFile = Array.isArray(feat?.files) && feat.files.length > 0
      ? relSafeFile(root, feat.files[0])
      : fallbackMapFile;

    for (const [index, route] of (feat?.uiRoutes ?? []).entries()) {
      targets.push({
        kind: 'route',
        id: `${featureId}-${route.path || index}`,
        routePath: route.path,
        file: defaultFile,
        route
      });
    }

    for (const flow of feat?.uiFlows ?? []) {
      targets.push({
        kind: 'flow',
        id: `${featureId}-${flow.id}`,
        routePath: flow.route,
        flowId: flow.id,
        file: defaultFile,
        flow
      });
    }
  }

  return targets;
}

async function executeFlow({ page, navigateAndCheck, flow, parsedBase, timeoutMs }) {
  const initialUrl = resolveTargetUrl(flow.route, parsedBase);
  await navigateAndCheck(initialUrl, 200);

  for (const step of flow.steps ?? []) {
    switch (step.action) {
      case 'goto': {
        const dest = resolveTargetUrl(step.path ?? step.url ?? step.value, parsedBase);
        await navigateAndCheck(dest, step.expectedStatus ?? 200);
        break;
      }
      case 'fill':
        await page.fill(step.selector, String(step.value ?? ''), { timeout: timeoutMs });
        break;
      case 'click':
        await page.click(step.selector, { timeout: timeoutMs });
        break;
      case 'waitForSelector':
        await page.waitForSelector(step.selector, { timeout: timeoutMs });
        break;
      case 'expectText':
        await assertText(page, step.selector || 'body', step.value ?? step.text ?? '', timeoutMs);
        break;
      case 'expectUrl':
        await assertUrl(page, step.value ?? step.url ?? '', timeoutMs);
        break;
      default:
        throw new Error(`Unsupported flow step action: ${step.action}`);
    }
  }

  for (const assertion of flow.assertions ?? []) {
    switch (assertion.type) {
      case 'url':
      case 'expectUrl':
        await assertUrl(page, assertion.value ?? assertion.url ?? '', timeoutMs);
        break;
      case 'text':
      case 'expectText':
        await assertText(page, assertion.selector || 'body', assertion.value ?? assertion.text ?? '', timeoutMs);
        break;
      case 'selector':
      case 'waitForSelector':
        await page.waitForSelector(assertion.selector, { timeout: timeoutMs });
        break;
      default:
        throw new Error(`Unsupported flow assertion type: ${assertion.type}`);
    }
  }
}

function resolveSuiteSpecFile(root, cwd, specFile, fallbackFile) {
  if (!specFile) return fallbackFile;
  const fromCwd = path.resolve(cwd, specFile);
  try {
    const abs = safePath(root, fromCwd);
    if (fs.existsSync(abs)) return path.relative(root, abs).split(path.sep).join('/');
  } catch {
    // Fall through to root-relative resolution.
  }
  return relSafeFile(root, specFile);
}

function collectSuiteDiagnostics(suiteReport, root, cwd, suiteRelFile, evidenceDir, toEvidenceRef) {
  const events = [];
  const artifacts = { screenshots: [], traces: [] };

  const captureAttachment = attPath => {
    if (typeof attPath !== 'string' || !attPath) return null;
    try {
      const abs = path.resolve(cwd, attPath);
      const relToEv = path.relative(evidenceDir, abs);
      if (relToEv.startsWith('..') || path.isAbsolute(relToEv)) return null;
      const checked = safePath(evidenceDir, relToEv);
      return toEvidenceRef(checked);
    } catch {
      return null;
    }
  };

  const walkSuite = node => {
    for (const spec of node?.specs ?? []) {
      const specFile = resolveSuiteSpecFile(root, cwd, spec.file, suiteRelFile);
      const specLine = Number.isInteger(spec.line) && spec.line >= 1 ? spec.line : 1;
      for (const testItem of spec.tests ?? []) {
        for (const result of testItem.results ?? []) {
          const failed = ['failed', 'timedOut', 'interrupted'].includes(result.status);
          let primaryEvidence;
          for (const att of result.attachments ?? []) {
            const ref = captureAttachment(att.path);
            if (!ref) continue;
            if ((att.contentType && att.contentType.includes('image')) || ref.endsWith('.png')) {
              artifacts.screenshots.push(ref);
              if (!primaryEvidence) primaryEvidence = ref;
            } else if (ref.endsWith('.zip') || att.name === 'trace') {
              artifacts.traces.push(ref);
              if (!primaryEvidence) primaryEvidence = ref;
            }
          }
          if (failed) {
            const rawMsg = result.error?.message ?? result.errors?.[0]?.message ?? `Playwright test failed: ${spec.title || 'unnamed'}`;
            events.push({
              rule: 'ui-assertion-failed',
              message: sanitizeText(rawMsg),
              file: specFile,
              line: specLine,
              route: spec.title || suiteRelFile,
              ...(primaryEvidence ? { evidence: primaryEvidence } : {})
            });
          }
        }
      }
    }
    for (const child of node?.suites ?? []) {
      walkSuite(child);
    }
  };

  for (const s of suiteReport?.suites ?? []) {
    walkSuite(s);
  }
  for (const err of suiteReport?.errors ?? []) {
    events.push({
      rule: 'ui-assertion-failed',
      message: sanitizeText(err?.message || String(err)),
      file: suiteRelFile,
      line: 1
    });
  }

  return { events, artifacts };
}

async function runSuiteMode({
  root,
  cwd,
  suitePath,
  cleanUrl,
  mode,
  timeoutMs,
  headless,
  evidenceDir,
  toEvidenceRef,
  runner,
  env
}) {
  const suiteAbs = safePath(root, suitePath);
  if (!fs.existsSync(suiteAbs)) {
    return blockedResult(`Playwright suite not found: ${suitePath}`, env);
  }
  const suiteRel = path.relative(root, suiteAbs).split(path.sep).join('/');

  const cli = runner === spawnSync ? resolvePlaywrightCli(root) : { command: 'playwright', prefixArgs: [] };
  if (!cli) {
    return blockedResult('Playwright not installed in consumer project', env);
  }

  const suiteOutDir = safePath(evidenceDir, 'suite-artifacts');
  fs.mkdirSync(suiteOutDir, { recursive: true });

  const args = [
    ...cli.prefixArgs,
    'test',
    suiteRel,
    '--reporter=json',
    `--output=${suiteOutDir}`,
    `--timeout=${timeoutMs}`,
    ...(mode === 'reproduce' ? ['--trace=on'] : []),
    ...(headless ? [] : ['--headed'])
  ];

  const execResult = runner(cli.command, args, {
    cwd: root,
    encoding: 'utf8',
    timeout: Math.max(timeoutMs * 4, 120000),
    maxBuffer: 16 * 1024 * 1024,
    shell: false,
    env: { ...env, PLAYWRIGHT_BASE_URL: cleanUrl }
  });

  if (execResult.error || execResult.signal || ![0, 1].includes(execResult.status)) {
    return blockedResult(
      execResult.error?.message ?? `Playwright suite failed (${execResult.status}): ${sanitizeText(String(execResult.stderr ?? '')).slice(-500)}`,
      env
    );
  }

  let parsedReport;
  try {
    parsedReport = JSON.parse(String(execResult.stdout ?? ''));
  } catch {
    return blockedResult('Playwright suite did not emit valid JSON reporter output', env);
  }

  const { events, artifacts } = collectSuiteDiagnostics(parsedReport, root, cwd, suiteRel, evidenceDir, toEvidenceRef);
  const provenance = provenanceFromEnv(env);
  return buildDiagnostics({
    events,
    root,
    cwd,
    defaultFile: suiteRel,
    ...provenance,
    artifacts
  });
}

function resolveCwd(root, explicitRoot, explicitCwd) {
  if (explicitCwd) return fs.realpathSync(explicitCwd);
  if (!explicitRoot) return fs.realpathSync(process.cwd());
  const current = fs.realpathSync(process.cwd());
  const rel = path.relative(root, current);
  const insideRoot = rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  return insideRoot ? current : root;
}

async function runUiCheck({
  baseUrl,
  mode = 'verify',
  featureMap = '.sdd/feature-map.json',
  feature,
  suite,
  out,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  headless = true,
  root: explicitRoot,
  cwd: explicitCwd,
  env = process.env,
  playwright: injectedPlaywright = null,
  runner = spawnSync
} = {}) {
  try {
    if (!VALID_MODES.includes(mode)) {
      return blockedResult(`Invalid --mode: ${mode} (expected verify or reproduce)`, env);
    }
    if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) {
      return blockedResult(`Invalid --timeout-ms: ${timeoutMs}`, env);
    }
    if (typeof headless !== 'boolean') {
      return blockedResult(`Invalid --headless: ${headless}`, env);
    }

    const { parsed: parsedBase, cleanUrl } = parseBaseUrl(baseUrl);
    const root = fs.realpathSync(explicitRoot || env.SDD_ROOT || process.cwd());
    const cwd = resolveCwd(root, explicitRoot, explicitCwd);
    const { evidenceDir, toEvidenceRef } = resolveEvidenceDir({ root, out, env });

    if (suite) {
      return await runSuiteMode({
        root,
        cwd,
        suitePath: suite,
        cleanUrl,
        mode,
        timeoutMs,
        headless,
        evidenceDir,
        toEvidenceRef,
        runner,
        env
      });
    }

    const pw = injectedPlaywright ?? resolvePlaywrightModule(root);
    if (!pw || !pw.chromium || typeof pw.chromium.launch !== 'function') {
      return blockedResult('Playwright not installed in consumer project', env);
    }
    if (typeof pw.chromium.executablePath === 'function') {
      const exePath = pw.chromium.executablePath();
      if (!exePath || !fs.existsSync(exePath)) {
        return blockedResult('Playwright Chromium executable not installed in consumer project', env);
      }
    }

    const fmAbs = safePath(root, featureMap);
    if (!fs.existsSync(fmAbs)) {
      return blockedResult('No uiRoutes, uiFlows, or --suite configured', env);
    }
    const fmRel = path.relative(root, fmAbs).split(path.sep).join('/');
    const fmDoc = readJson(fmAbs);
    const targets = collectFeatureTargets(fmDoc, feature, root, fmRel);

    if (!targets.length) {
      return blockedResult('No uiRoutes, uiFlows, or --suite configured', env);
    }

    let browser;
    try {
      browser = await pw.chromium.launch({ headless });
    } catch (error) {
      return blockedResult(`Playwright failed to launch Chromium: ${sanitizeText(error.message)}`, env);
    }

    const allEvents = [];
    const allArtifacts = { screenshots: [], traces: [] };
    const usedSlugs = new Set();

    try {
      for (const target of targets) {
        const res = await runSingleTarget({
          browser,
          parsedBase,
          mode,
          timeoutMs,
          evidenceDir,
          toEvidenceRef,
          usedSlugs,
          target: {
            ...target,
            run: async ({ page, navigateAndCheck }) => {
              if (target.kind === 'route') {
                const url = resolveTargetUrl(target.route.path, parsedBase);
                await navigateAndCheck(url, target.route.expectedStatus ?? 200);
                if (target.route.readySelector) {
                  await page.waitForSelector(target.route.readySelector, { timeout: timeoutMs });
                }
              } else {
                await executeFlow({
                  page,
                  navigateAndCheck,
                  flow: target.flow,
                  parsedBase,
                  timeoutMs
                });
              }
            }
          }
        });
        allEvents.push(...res.events);
        allArtifacts.screenshots.push(...res.artifacts.screenshots);
        allArtifacts.traces.push(...res.artifacts.traces);
      }
    } finally {
      if (browser && typeof browser.close === 'function') {
        await browser.close().catch(() => {});
      }
    }

    const provenance = provenanceFromEnv(env);
    return buildDiagnostics({
      events: allEvents,
      root,
      cwd,
      defaultFile: fmRel,
      ...provenance,
      artifacts: allArtifacts
    });
  } catch (error) {
    return blockedResult(error.message, env);
  }
}

function parseCliOptions(argv) {
  const args = parseArgs(argv, ALLOWED_FLAGS);
  let timeoutMs = DEFAULT_TIMEOUT_MS;
  if (args['timeout-ms'] !== undefined) {
    if (!/^\d+$/.test(args['timeout-ms'])) {
      throw new Error(`Invalid --timeout-ms: ${args['timeout-ms']}`);
    }
    timeoutMs = Number(args['timeout-ms']);
  }
  let headless = true;
  if (args.headless !== undefined) {
    if (args.headless !== 'true' && args.headless !== 'false') {
      throw new Error(`Invalid --headless: ${args.headless}`);
    }
    headless = args.headless === 'true';
  }
  return {
    baseUrl: args['base-url'],
    mode: args.mode ?? 'verify',
    featureMap: args['feature-map'] ?? '.sdd/feature-map.json',
    feature: args.feature,
    suite: args.suite,
    out: args.out,
    timeoutMs,
    headless
  };
}

if (require.main === module) {
  (async () => {
    try {
      const options = parseCliOptions(process.argv.slice(2));
      const report = await runUiCheck({ ...options, env: process.env });
      console.log(JSON.stringify(report));
      if (report.toolStatus === 'BLOCKED' || (report.diagnostics && report.diagnostics.length > 0)) {
        process.exitCode = 1;
      }
    } catch (error) {
      console.log(JSON.stringify(blockedResult(error.message, process.env)));
      process.exitCode = 1;
    }
  })();
}

module.exports = { runUiCheck, buildDiagnostics };
