#!/usr/bin/env node
const { fs, path, readJson, writeJson, safePath, loadRun, parseArgs, failure } = require('./lib/run');

const ALLOWED_FLAGS = ['action', 'file', 'kind', 'root', 'feature', 'input', 'run', 'strict'];
const FEATURE_ID_RE = /^[a-z0-9][a-z0-9_-]*$/;
const ISO_DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const FEATURE_STATUSES = ['active', 'deprecated', 'planned'];
const RUN_DECISIONS = ['RELEASE_APPROVED', 'NOT_APPROVED'];
const CONTEXT_KINDS = ['feature-map', 'memory'];
const LOOKUP_KINDS = ['feature-map', 'memory', 'all'];

const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function assertNonEmptyString(value, field) {
  if (typeof value !== 'string' || value.length < 1) {
    throw new Error(`Invalid ${field}: expected non-empty string`);
  }
}

function assertIsoDateTime(value, field) {
  if (typeof value !== 'string' || !ISO_DATETIME_RE.test(value) || Number.isNaN(Date.parse(value))) {
    throw new Error(`Invalid ${field}: expected ISO date-time string`);
  }
}

function assertStringArray(value, field, pattern = null) {
  if (!Array.isArray(value)) throw new Error(`Invalid ${field}: expected array`);
  for (let i = 0; i < value.length; i++) {
    assertNonEmptyString(value[i], `${field}[${i}]`);
    if (pattern && !pattern.test(value[i])) {
      throw new Error(`Invalid ${field}[${i}]: format mismatch`);
    }
  }
}

function assertRelativePosixPath(value, field) {
  assertNonEmptyString(value, field);
  if (/[\0\r\n]/.test(value) || value.includes('\\') || value.startsWith('/') || /^[a-zA-Z]:/.test(value)) {
    throw new Error(`Invalid relative posix path in ${field}: ${value}`);
  }
  const segments = value.split('/');
  if (value === '.' || segments.includes('..')) {
    throw new Error(`Path escapes root in ${field}: ${value}`);
  }
}

function resolveRoot(root) {
  if (typeof root !== 'string' || !root.trim() || /[\0\r\n]/.test(root)) {
    throw new Error('Invalid --root directory');
  }
  if (!fs.existsSync(root)) throw new Error(`Root directory does not exist: ${root}`);
  if (fs.lstatSync(root).isSymbolicLink()) throw new Error(`Symlink root rejected: ${root}`);
  if (!fs.statSync(root).isDirectory()) throw new Error(`Root is not a directory: ${root}`);
  return fs.realpathSync(root);
}

function validateUiRoutes(routes, prefix) {
  if (!Array.isArray(routes)) throw new Error(`Invalid ${prefix}.uiRoutes: expected array`);
  for (let i = 0; i < routes.length; i++) {
    const route = routes[i];
    const loc = `${prefix}.uiRoutes[${i}]`;
    if (!isPlainObject(route)) throw new Error(`Invalid ${loc}: expected object`);
    assertNonEmptyString(route.path, `${loc}.path`);
    if (typeof route.authRequired !== 'boolean') {
      throw new Error(`Invalid ${loc}.authRequired: expected boolean`);
    }
    if (route.expectedStatus !== undefined && !Number.isInteger(route.expectedStatus)) {
      throw new Error(`Invalid ${loc}.expectedStatus: expected integer`);
    }
    if (route.readySelector !== undefined) {
      assertNonEmptyString(route.readySelector, `${loc}.readySelector`);
    }
  }
}

function validateUiFlows(flows, prefix) {
  if (!Array.isArray(flows)) throw new Error(`Invalid ${prefix}.uiFlows: expected array`);
  for (let i = 0; i < flows.length; i++) {
    const flow = flows[i];
    const loc = `${prefix}.uiFlows[${i}]`;
    if (!isPlainObject(flow)) throw new Error(`Invalid ${loc}: expected object`);
    assertNonEmptyString(flow.id, `${loc}.id`);
    assertNonEmptyString(flow.route, `${loc}.route`);
    if (!Array.isArray(flow.steps) || flow.steps.some(step => !isPlainObject(step))) {
      throw new Error(`Invalid ${loc}.steps: expected array of objects`);
    }
    if (!Array.isArray(flow.assertions) || flow.assertions.some(item => !isPlainObject(item))) {
      throw new Error(`Invalid ${loc}.assertions: expected array of objects`);
    }
  }
}

function validateFeatureEntry(id, feat, resolvedRoot) {
  if (!FEATURE_ID_RE.test(id)) throw new Error(`Invalid feature ID: ${id}`);
  const prefix = `features.${id}`;
  if (!isPlainObject(feat)) throw new Error(`Invalid ${prefix}: expected object`);
  assertNonEmptyString(feat.summary, `${prefix}.summary`);
  assertStringArray(feat.owners, `${prefix}.owners`);
  if (!Array.isArray(feat.files)) throw new Error(`Invalid ${prefix}.files: expected array`);
  for (let i = 0; i < feat.files.length; i++) {
    const filePath = feat.files[i];
    assertRelativePosixPath(filePath, `${prefix}.files[${i}]`);
    if (resolvedRoot) safePath(resolvedRoot, filePath);
  }
  assertStringArray(feat.contracts, `${prefix}.contracts`);
  if (feat.lastRunId !== null) assertNonEmptyString(feat.lastRunId, `${prefix}.lastRunId`);
  if (feat.entrypoints !== undefined) assertStringArray(feat.entrypoints, `${prefix}.entrypoints`);
  if (feat.uiRoutes !== undefined) validateUiRoutes(feat.uiRoutes, prefix);
  if (feat.uiFlows !== undefined) validateUiFlows(feat.uiFlows, prefix);
  if (feat.dependencies !== undefined) {
    assertStringArray(feat.dependencies, `${prefix}.dependencies`, FEATURE_ID_RE);
  }
  if (feat.checks !== undefined) assertStringArray(feat.checks, `${prefix}.checks`);
  if (feat.status !== undefined && !FEATURE_STATUSES.includes(feat.status)) {
    throw new Error(`Invalid ${prefix}.status: ${feat.status}`);
  }
  if (feat.updatedAt !== undefined) assertIsoDateTime(feat.updatedAt, `${prefix}.updatedAt`);
}

function validateFeatureMap(doc, resolvedRoot = null) {
  if (!isPlainObject(doc)) throw new Error('Feature map must be a JSON object');
  if (doc.version !== 1) throw new Error('Feature map version must equal 1');
  assertIsoDateTime(doc.updatedAt, 'updatedAt');
  if (!isPlainObject(doc.features)) throw new Error('Feature map features must be an object');
  for (const [id, feat] of Object.entries(doc.features)) {
    validateFeatureEntry(id, feat, resolvedRoot);
  }
}

function validateMemory(doc) {
  if (!isPlainObject(doc)) throw new Error('Memory document must be a JSON object');
  if (doc.version !== 1) throw new Error('Memory version must equal 1');
  assertIsoDateTime(doc.updatedAt, 'updatedAt');
  if (!Array.isArray(doc.decisions)) throw new Error('Memory decisions must be an array');
  for (let i = 0; i < doc.decisions.length; i++) {
    const d = doc.decisions[i];
    const loc = `decisions[${i}]`;
    if (!isPlainObject(d)) throw new Error(`Invalid ${loc}: expected object`);
    assertNonEmptyString(d.id, `${loc}.id`);
    assertIsoDateTime(d.date, `${loc}.date`);
    assertNonEmptyString(d.decision, `${loc}.decision`);
    assertNonEmptyString(d.rationale, `${loc}.rationale`);
    if (d.feature !== undefined) assertNonEmptyString(d.feature, `${loc}.feature`);
    if (d.runId !== undefined && d.runId !== null) assertNonEmptyString(d.runId, `${loc}.runId`);
  }
  if (!Array.isArray(doc.conventions)) throw new Error('Memory conventions must be an array');
  for (let i = 0; i < doc.conventions.length; i++) {
    const c = doc.conventions[i];
    const loc = `conventions[${i}]`;
    if (!isPlainObject(c)) throw new Error(`Invalid ${loc}: expected object`);
    assertNonEmptyString(c.id, `${loc}.id`);
    assertNonEmptyString(c.scope, `${loc}.scope`);
    assertNonEmptyString(c.rule, `${loc}.rule`);
    if (c.source !== undefined) assertNonEmptyString(c.source, `${loc}.source`);
  }
  if (!Array.isArray(doc.knownPitfalls)) throw new Error('Memory knownPitfalls must be an array');
  for (let i = 0; i < doc.knownPitfalls.length; i++) {
    const p = doc.knownPitfalls[i];
    const loc = `knownPitfalls[${i}]`;
    if (!isPlainObject(p)) throw new Error(`Invalid ${loc}: expected object`);
    assertNonEmptyString(p.id, `${loc}.id`);
    assertNonEmptyString(p.area, `${loc}.area`);
    assertNonEmptyString(p.symptom, `${loc}.symptom`);
    assertNonEmptyString(p.mitigation, `${loc}.mitigation`);
    if (p.lastSeenRunId !== undefined && p.lastSeenRunId !== null) {
      assertNonEmptyString(p.lastSeenRunId, `${loc}.lastSeenRunId`);
    }
    if (p.occurrences !== undefined && (!Number.isInteger(p.occurrences) || p.occurrences < 1)) {
      throw new Error(`Invalid ${loc}.occurrences: expected integer >= 1`);
    }
  }
  if (!Array.isArray(doc.runs)) throw new Error('Memory runs must be an array');
  for (let i = 0; i < doc.runs.length; i++) {
    const r = doc.runs[i];
    const loc = `runs[${i}]`;
    if (!isPlainObject(r)) throw new Error(`Invalid ${loc}: expected object`);
    assertNonEmptyString(r.runId, `${loc}.runId`);
    assertIsoDateTime(r.finishedAt, `${loc}.finishedAt`);
    if (!RUN_DECISIONS.includes(r.decision)) throw new Error(`Invalid ${loc}.decision: ${r.decision}`);
    assertStringArray(r.features, `${loc}.features`);
    if (r.repairCycles !== undefined && (!Number.isInteger(r.repairCycles) || r.repairCycles < 0)) {
      throw new Error(`Invalid ${loc}.repairCycles: expected integer >= 0`);
    }
  }
}

function inferKind(filePath, doc) {
  const base = path.basename(filePath);
  if (base.includes('feature-map')) return 'feature-map';
  if (base.includes('memory')) return 'memory';
  if (isPlainObject(doc)) {
    if (Object.hasOwn(doc, 'features')) return 'feature-map';
    if (['decisions', 'conventions', 'knownPitfalls', 'runs'].some(k => Object.hasOwn(doc, k))) {
      return 'memory';
    }
  }
  throw new Error('Unable to infer context kind; pass --kind=feature-map|memory');
}

function readRegularJsonFile(filePath, label = 'file') {
  if (!fs.existsSync(filePath)) throw new Error(`Missing ${label}: ${filePath}`);
  if (fs.lstatSync(filePath).isSymbolicLink()) throw new Error(`Symlink ${label} rejected: ${filePath}`);
  if (!fs.statSync(filePath).isFile()) throw new Error(`Not a file (${label}): ${filePath}`);
  return readJson(filePath);
}

function safeAbsoluteInRoot(root, absolutePath) {
  for (let cur = path.dirname(absolutePath); cur !== path.dirname(cur); cur = path.dirname(cur)) {
    try {
      if (fs.realpathSync(cur) === root) {
        return safePath(root, path.relative(cur, absolutePath));
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return safePath(root, absolutePath);
}

function validateContext({ file, kind, root } = {}) {
  if (kind !== undefined && !CONTEXT_KINDS.includes(kind)) {
    throw new Error(`Unsupported --kind: ${kind}`);
  }
  const resolvedRoot = root !== undefined ? resolveRoot(root) : null;
  let targetFile;
  if (file !== undefined) {
    assertNonEmptyString(file, 'file');
    if (/[\0\r\n]/.test(file)) throw new Error('Invalid file path');
    if (resolvedRoot) {
      targetFile = path.isAbsolute(file)
        ? safeAbsoluteInRoot(resolvedRoot, file)
        : safePath(resolvedRoot, file);
    } else {
      const abs = path.resolve(file);
      targetFile = safePath(path.parse(abs).root, abs);
    }
  } else if (resolvedRoot && kind) {
    targetFile = safePath(resolvedRoot, `.sdd/${kind}.json`);
  } else {
    throw new Error('Missing --file for validate action');
  }
  const doc = readRegularJsonFile(targetFile, 'file');
  const resolvedKind = kind ?? inferKind(targetFile, doc);
  if (resolvedKind === 'feature-map') {
    validateFeatureMap(doc, resolvedRoot);
    return { ok: true, kind: resolvedKind, file: targetFile, entries: Object.keys(doc.features).length };
  }
  validateMemory(doc);
  const entries = doc.decisions.length + doc.conventions.length + doc.knownPitfalls.length + doc.runs.length;
  return { ok: true, kind: resolvedKind, file: targetFile, entries };
}

function pathMatches(candidate, target) {
  const cleanCandidate = candidate.replace(/\/+$/, '');
  const cleanTarget = target.replace(/\/+$/, '');
  if (!cleanCandidate || !cleanTarget) return false;
  return cleanCandidate === cleanTarget
    || cleanTarget.startsWith(`${cleanCandidate}/`)
    || cleanCandidate.startsWith(`${cleanTarget}/`);
}

function parseStrictFlag(strict) {
  if (typeof strict === 'boolean') return strict;
  if (strict === 'true') return true;
  if (strict === 'false') return false;
  throw new Error(`Invalid --strict value: ${strict}`);
}

function lookupContext({ root = process.cwd(), feature, file, kind = 'all', strict = false } = {}) {
  if (!LOOKUP_KINDS.includes(kind)) throw new Error(`Unsupported --kind for lookup: ${kind}`);
  const strictMode = parseStrictFlag(strict);
  if (feature !== undefined) {
    assertNonEmptyString(feature, 'feature');
    if (/[\0\r\n]/.test(feature)) throw new Error('Invalid feature ID');
  }
  const resolvedRoot = resolveRoot(root);
  const normalizedFile = file !== undefined
    ? path.relative(resolvedRoot, safePath(resolvedRoot, file)).split(path.sep).join('/')
    : null;

  const wantFeatureMap = kind === 'all' || kind === 'feature-map';
  const wantMemory = kind === 'all' || kind === 'memory';
  const featureMapPath = wantFeatureMap ? safePath(resolvedRoot, '.sdd/feature-map.json') : null;
  const memoryPath = wantMemory ? safePath(resolvedRoot, '.sdd/memory.json') : null;
  const hasFeatureMap = Boolean(featureMapPath && fs.existsSync(featureMapPath));
  const hasMemory = Boolean(memoryPath && fs.existsSync(memoryPath));

  if (strictMode && ((wantFeatureMap && !hasFeatureMap) || (wantMemory && !hasMemory))) {
    throw new Error('Required .sdd context file missing in strict lookup mode');
  }
  if (!hasFeatureMap && !hasMemory) {
    return { ok: true, found: false, features: {}, memory: null, matches: [] };
  }

  let featureMapDoc = null;
  let memoryDoc = null;
  if (hasFeatureMap) {
    featureMapDoc = readRegularJsonFile(featureMapPath, 'feature-map');
    validateFeatureMap(featureMapDoc, resolvedRoot);
  }
  if (hasMemory) {
    memoryDoc = readRegularJsonFile(memoryPath, 'memory');
    validateMemory(memoryDoc);
  }

  const filteredFeatures = {};
  if (featureMapDoc) {
    const allFeatures = featureMapDoc.features;
    let candidateIds = null;
    if (feature !== undefined) {
      candidateIds = new Set();
      if (Object.hasOwn(allFeatures, feature)) {
        candidateIds.add(feature);
        for (const dep of allFeatures[feature].dependencies ?? []) {
          if (Object.hasOwn(allFeatures, dep)) candidateIds.add(dep);
        }
      }
    }
    if (normalizedFile !== null) {
      const fileMatched = new Set();
      for (const [id, feat] of Object.entries(allFeatures)) {
        const candidates = [...feat.files, ...(feat.entrypoints ?? [])];
        if (candidates.some(entry => pathMatches(entry, normalizedFile))) fileMatched.add(id);
      }
      candidateIds = candidateIds === null
        ? fileMatched
        : new Set([...candidateIds].filter(id => fileMatched.has(id)));
    }
    const selectedIds = candidateIds === null ? Object.keys(allFeatures) : [...candidateIds];
    for (const id of selectedIds) filteredFeatures[id] = allFeatures[id];
  }

  let decisions = memoryDoc ? [...memoryDoc.decisions] : [];
  let conventions = memoryDoc ? [...memoryDoc.conventions] : [];
  let knownPitfalls = memoryDoc ? [...memoryDoc.knownPitfalls] : [];

  if (memoryDoc && (feature !== undefined || normalizedFile !== null)) {
    const matchedFeatureIds = new Set(Object.keys(filteredFeatures));
    if (feature !== undefined) matchedFeatureIds.add(feature);
    const matchedFiles = Object.values(filteredFeatures).flatMap(f => f.files);

    if (normalizedFile !== null) {
      decisions = decisions.filter(d => d.feature && matchedFeatureIds.has(d.feature));
      conventions = conventions.filter(c => c.scope === '*' || c.scope === 'global' || pathMatches(c.scope, normalizedFile));
      knownPitfalls = knownPitfalls.filter(p => matchedFeatureIds.has(p.area) || pathMatches(p.area, normalizedFile));
    } else if (feature !== undefined) {
      decisions = decisions.filter(d => d.feature === feature);
      conventions = conventions.filter(c => (
        c.scope === '*' || c.scope === 'global' || c.scope === feature
        || matchedFiles.some(f => pathMatches(c.scope, f))
      ));
      knownPitfalls = knownPitfalls.filter(p => (
        p.area === feature || matchedFiles.some(f => pathMatches(p.area, f))
      ));
    }
  }

  return {
    ok: true,
    found: true,
    featureMapPath: hasFeatureMap ? featureMapPath : null,
    memoryPath: hasMemory ? memoryPath : null,
    features: filteredFeatures,
    decisions,
    conventions,
    knownPitfalls
  };
}

function upsertByKey(existingList, incomingList, keyField, mergeEntry) {
  const result = existingList.map(item => ({ ...item }));
  const indexByKey = new Map(result.map((item, idx) => [item[keyField], idx]));
  for (const incoming of incomingList) {
    if (!isPlainObject(incoming) || typeof incoming[keyField] !== 'string' || !incoming[keyField]) {
      throw new Error(`Invalid entry missing ${keyField}`);
    }
    const key = incoming[keyField];
    if (indexByKey.has(key)) {
      const idx = indexByKey.get(key);
      result[idx] = mergeEntry(result[idx], incoming);
    } else {
      indexByKey.set(key, result.length);
      result.push(mergeEntry(null, incoming));
    }
  }
  return result;
}

function mergePitfall(existing, incoming) {
  if (!existing) return { ...incoming };
  const prevCount = existing.occurrences ?? 1;
  const addCount = incoming.occurrences ?? 1;
  if (!Number.isInteger(addCount) || addCount < 1) {
    throw new Error(`Invalid pitfall occurrences for ${incoming.id}: expected integer >= 1`);
  }
  return {
    ...existing,
    ...incoming,
    lastSeenRunId: incoming.lastSeenRunId !== undefined ? incoming.lastSeenRunId : existing.lastSeenRunId,
    occurrences: prevCount + addCount
  };
}

function updateContext({ root = process.cwd(), kind, input, run, dryRun = false } = {}) {
  if (!CONTEXT_KINDS.includes(kind)) throw new Error(`Unsupported or missing --kind: ${kind}`);
  if (input === undefined || input === '') throw new Error('Missing --input payload');
  const resolvedRoot = resolveRoot(root);
  if (run !== undefined) {
    assertNonEmptyString(run, 'run');
    const loadedRun = loadRun(run);
    if (loadedRun.manifest.root !== resolvedRoot) {
      throw new Error('Run checkout root does not match --root');
    }
  }

  const inputData = typeof input === 'string'
    ? readRegularJsonFile(path.resolve(input), 'input')
    : input;
  if (!isPlainObject(inputData)) throw new Error('Update input must be a JSON object');

  const sddDir = safePath(resolvedRoot, '.sdd');
  const targetFile = safePath(resolvedRoot, `.sdd/${kind}.json`);
  const now = new Date().toISOString();

  if (kind === 'feature-map') {
    if (!isPlainObject(inputData.features)) {
      throw new Error('Feature map update requires an input.features object');
    }
    const existing = fs.existsSync(targetFile)
      ? readRegularJsonFile(targetFile, 'feature-map')
      : { version: 1, updatedAt: now, features: {} };
    if (fs.existsSync(targetFile)) validateFeatureMap(existing, resolvedRoot);

    const mergedFeatures = { ...existing.features };
    const updatedKeys = [];
    for (const [id, patch] of Object.entries(inputData.features)) {
      if (!isPlainObject(patch)) throw new Error(`Invalid feature patch for ${id}`);
      mergedFeatures[id] = Object.hasOwn(existing.features, id)
        ? { ...existing.features[id], ...patch }
        : { ...patch };
      updatedKeys.push(id);
    }
    const nextDoc = { ...existing, version: 1, updatedAt: now, features: mergedFeatures };
    validateFeatureMap(nextDoc, resolvedRoot);
    if (!dryRun) {
      fs.mkdirSync(sddDir, { recursive: true });
      writeJson(targetFile, nextDoc);
    }
    return { ok: true, kind, file: targetFile, updatedKeys };
  }

  const memoryFields = ['decisions', 'conventions', 'knownPitfalls', 'runs'];
  if (!memoryFields.some(field => inputData[field] !== undefined)) {
    throw new Error('Memory update requires at least one of decisions, conventions, knownPitfalls, or runs');
  }
  for (const field of memoryFields) {
    if (inputData[field] !== undefined && !Array.isArray(inputData[field])) {
      throw new Error(`Memory update field ${field} must be an array`);
    }
  }

  const existing = fs.existsSync(targetFile)
    ? readRegularJsonFile(targetFile, 'memory')
    : { version: 1, updatedAt: now, decisions: [], conventions: [], knownPitfalls: [], runs: [] };
  if (fs.existsSync(targetFile)) validateMemory(existing);

  const nextDoc = {
    ...existing,
    version: 1,
    updatedAt: now,
    decisions: inputData.decisions
      ? upsertByKey(existing.decisions, inputData.decisions, 'id', (prev, inc) => ({ ...(prev ?? {}), ...inc }))
      : existing.decisions,
    conventions: inputData.conventions
      ? upsertByKey(existing.conventions, inputData.conventions, 'id', (prev, inc) => ({ ...(prev ?? {}), ...inc }))
      : existing.conventions,
    knownPitfalls: inputData.knownPitfalls
      ? upsertByKey(existing.knownPitfalls, inputData.knownPitfalls, 'id', mergePitfall)
      : existing.knownPitfalls,
    runs: inputData.runs
      ? upsertByKey(existing.runs, inputData.runs, 'runId', (prev, inc) => ({ ...(prev ?? {}), ...inc }))
      : existing.runs
  };

  validateMemory(nextDoc);
  const updatedKeys = memoryFields.filter(field => Array.isArray(inputData[field]) && inputData[field].length > 0);
  if (!dryRun) {
    fs.mkdirSync(sddDir, { recursive: true });
    writeJson(targetFile, nextDoc);
  }
  return { ok: true, kind, file: targetFile, updatedKeys };
}

if (require.main === module) {
  try {
    const args = parseArgs(process.argv.slice(2), ALLOWED_FLAGS);
    let result;
    if (args.action === 'validate') {
      result = validateContext({ file: args.file, kind: args.kind, root: args.root });
    } else if (args.action === 'lookup') {
      result = lookupContext({
        root: args.root,
        feature: args.feature,
        file: args.file,
        kind: args.kind,
        strict: args.strict
      });
    } else if (args.action === 'update') {
      result = updateContext({ root: args.root, kind: args.kind, input: args.input, run: args.run });
    } else {
      throw new Error(`Unsupported or missing --action: ${args.action ?? ''}`);
    }
    console.log(JSON.stringify(result));
  } catch (error) {
    failure(error);
  }
}

module.exports = { validateContext, lookupContext, updateContext };
