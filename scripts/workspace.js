#!/usr/bin/env node
const { spawnSync } = require('node:child_process');
const { fs, path, os, hash, readJson, writeJson, safePath, contents, loadRun, parseArgs, failure } = require('./lib/run');

const ALLOWED_FLAGS = ['action', 'run', 'isolation', 'harness', 'parent', 'role', 'slot', 'files', 'slots', 'order', 'dry-run'];
const ISOLATION_MODES = ['auto', 'worktree', 'disjoint'];
const HARNESSES = ['opencode', 'claude-code', 'antigravity', 'cursor', 'windsurf'];
const SLOT_RE = /^[a-zA-Z0-9_-]+$/;

function runGit(cwd, args, encoding = 'utf8') {
  return spawnSync('git', args, { cwd, shell: false, encoding });
}

function normalizeRelative(root, file) {
  const abs = safePath(root, file);
  return path.relative(root, abs).split(path.sep).join('/');
}

function pathsOverlap(a, b) {
  const cleanA = a.replace(/\/+$/, '');
  const cleanB = b.replace(/\/+$/, '');
  return cleanA === cleanB || cleanA.startsWith(`${cleanB}/`) || cleanB.startsWith(`${cleanA}/`);
}

function resolveIsolation({ directory, isolation = 'auto' } = {}) {
  if (!directory) throw new Error('Missing --run directory');
  if (!ISOLATION_MODES.includes(isolation)) {
    throw new Error(`Unsupported --isolation mode: ${isolation}`);
  }
  const run = loadRun(directory);
  if (isolation === 'disjoint') {
    return { ok: true, mode: 'disjoint', root: run.manifest.root, headSha: null };
  }
  const inside = runGit(run.manifest.root, ['rev-parse', '--is-inside-work-tree']);
  const isGitWorkTree = !inside.error && inside.status === 0 && inside.stdout.trim() === 'true';
  const headRes = isGitWorkTree ? runGit(run.manifest.root, ['rev-parse', '--verify', 'HEAD']) : null;
  const hasHead = Boolean(headRes && !headRes.error && headRes.status === 0 && headRes.stdout.trim());
  const headSha = hasHead ? headRes.stdout.trim() : null;

  if (isolation === 'worktree' && (!isGitWorkTree || !hasHead)) {
    throw new Error('Git worktree isolation requires a Git work tree with a valid HEAD commit');
  }
  return {
    ok: true,
    mode: isGitWorkTree && hasHead ? 'worktree' : 'disjoint',
    root: run.manifest.root,
    headSha
  };
}

function parseSlotsInput(slots) {
  if (slots === undefined) throw new Error('Missing --slots input');
  let parsed = slots;
  if (typeof slots === 'string') {
    const trimmed = slots.trim();
    if (!trimmed) throw new Error('Empty --slots input');
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      parsed = JSON.parse(trimmed);
    } else {
      const resolved = path.resolve(trimmed);
      if (!fs.existsSync(resolved) || fs.lstatSync(resolved).isSymbolicLink() || !fs.statSync(resolved).isFile()) {
        throw new Error(`Invalid --slots file: ${slots}`);
      }
      parsed = readJson(resolved);
    }
  }
  if (Array.isArray(parsed)) {
    return parsed.map(entry => {
      if (!entry || typeof entry !== 'object' || typeof entry.slot !== 'string' || !Array.isArray(entry.files)) {
        throw new Error('Each slot entry must provide { slot, files }');
      }
      return [entry.slot, entry.files];
    });
  }
  if (parsed && typeof parsed === 'object') {
    return Object.entries(parsed).map(([slot, files]) => {
      if (!Array.isArray(files)) throw new Error(`Files for slot ${slot} must be an array`);
      return [slot, files];
    });
  }
  throw new Error('Invalid --slots payload');
}

function checkDisjoint({ directory, slots } = {}) {
  if (!directory) throw new Error('Missing --run directory');
  const run = loadRun(directory);
  const entries = parseSlotsInput(slots).map(([slot, files]) => {
    if (!SLOT_RE.test(slot)) throw new Error(`Invalid slot identifier: ${slot}`);
    const normalized = [...new Set(files.map(file => normalizeRelative(run.manifest.root, file)))];
    return [slot, normalized];
  });

  const conflicts = [];
  const exactMap = new Map();
  for (const [slot, files] of entries) {
    for (const file of files) {
      if (!exactMap.has(file)) exactMap.set(file, new Set());
      exactMap.get(file).add(slot);
    }
  }
  for (const [file, slotSet] of exactMap.entries()) {
    if (slotSet.size > 1) conflicts.push({ file, slots: [...slotSet].sort() });
  }

  if (!conflicts.length) {
    for (let i = 0; i < entries.length; i++) {
      for (let j = i + 1; j < entries.length; j++) {
        const [slotA, filesA] = entries[i];
        const [slotB, filesB] = entries[j];
        for (const a of filesA) {
          for (const b of filesB) {
            if (a !== b && pathsOverlap(a, b)) {
              conflicts.push({ file: a.length >= b.length ? a : b, slots: [slotA, slotB].sort() });
            }
          }
        }
      }
    }
  }

  if (conflicts.length) {
    return {
      ok: false,
      status: 'BLOCKED',
      mode: 'disjoint',
      message: 'Overlapping file ownership across parallel slots',
      conflicts
    };
  }
  return { ok: true, mode: 'disjoint', conflicts: [] };
}

function loadWorkspaces(run, defaultMode = null, headSha = null) {
  const file = safePath(run.directory, 'workspaces.json');
  if (!fs.existsSync(file)) {
    return { file, data: { version: 1, runId: run.manifest.runId, mode: defaultMode, headSha, slots: {} } };
  }
  const data = readJson(file);
  if (data.version !== 1 || data.runId !== run.manifest.runId || !data.slots || typeof data.slots !== 'object') {
    throw new Error('Invalid workspaces.json for run');
  }
  return { file, data };
}

function attachWorktreeToSessionIfPresent(run, { harness, parent, role, slot, worktree }) {
  const sessionsFile = safePath(run.directory, 'sessions.json');
  if (!fs.existsSync(sessionsFile)) return;
  const registry = readJson(sessionsFile);
  if (registry.runId !== run.manifest.runId) throw new Error('Session registry belongs to another run');
  const key = JSON.stringify([harness, parent, role, slot]);
  if (registry.sessions?.[key]) {
    registry.sessions[key] = { ...registry.sessions[key], worktree };
    writeJson(sessionsFile, registry);
  }
}

function syncBaselineIntoWorktree(run, worktreePath, assignedFiles) {
  const beforeDir = path.join(run.directory, 'before');
  for (const rel of assignedFiles) {
    const target = safePath(worktreePath, rel);
    const beforeData = contents(beforeDir, rel);
    if (beforeData === null) {
      if (fs.existsSync(target)) fs.unlinkSync(target);
    } else {
      const current = fs.existsSync(target) ? fs.readFileSync(target) : null;
      if (!current || !current.equals(beforeData)) {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, beforeData);
      }
    }
  }
}

function createWorktree({ directory, harness, parent, role, slot, files, isolation = 'auto' } = {}) {
  if (!directory) throw new Error('Missing --run directory');
  const run = loadRun(directory);
  if (typeof slot !== 'string' || !SLOT_RE.test(slot)) throw new Error('Invalid or missing --slot');
  if (!HARNESSES.includes(harness) || typeof parent !== 'string' || !parent.trim()) {
    throw new Error('Valid --harness and --parent required');
  }
  const { roles } = readJson(path.join(__dirname, '../core/roles.json'));
  if (roles[role]?.kind !== 'writer') throw new Error(`Role must be a writer: ${role}`);
  if (!Array.isArray(files) || !files.length) throw new Error('Explicit baseline-captured --files list required');

  const assignedFiles = [...new Set(files.map(f => normalizeRelative(run.manifest.root, f)))];
  for (const rel of assignedFiles) {
    if (!Object.hasOwn(run.manifest.files, rel)) {
      throw new Error(`Assigned file is not captured in baseline: ${rel}`);
    }
  }

  const resolved = resolveIsolation({ directory: run.directory, isolation });
  const { file: workspacesFile, data: workspaces } = loadWorkspaces(run, resolved.mode, resolved.headSha);
  if (workspaces.mode && workspaces.mode !== resolved.mode) {
    throw new Error(`Workspace mode mismatch: existing ${workspaces.mode} vs ${resolved.mode}`);
  }
  workspaces.mode = resolved.mode;

  const existing = workspaces.slots[slot];
  if (existing && existing.status === 'reconciled') {
    throw new Error(`Slot ${slot} is already reconciled; run cleanup before creating a new worktree`);
  }
  if (existing && existing.status === 'active') {
    if (existing.role !== role || existing.harness !== harness || existing.parent !== parent) {
      throw new Error(`Slot ${slot} is already active under another owner (${existing.harness}/${existing.parent}/${existing.role})`);
    }
    if (JSON.stringify([...existing.assignedFiles].sort()) !== JSON.stringify([...assignedFiles].sort())) {
      throw new Error(`Slot ${slot} already active with different assigned files`);
    }
    if (resolved.mode === 'worktree') {
      const expected = safePath(run.directory, path.join('worktrees', slot));
      if (!fs.existsSync(expected) || fs.lstatSync(expected).isSymbolicLink() || !fs.statSync(expected).isDirectory()) {
        throw new Error(`Registered worktree missing or invalid for slot: ${slot}`);
      }
      const realWt = fs.realpathSync(expected);
      attachWorktreeToSessionIfPresent(run, { harness, parent, role, slot, worktree: realWt });
      return { ok: true, action: 'reuse', mode: 'worktree', slot, worktree: realWt, assignedFiles: existing.assignedFiles };
    }
    return { ok: true, action: 'reuse', mode: 'disjoint', slot, worktree: null, assignedFiles: existing.assignedFiles };
  }

  if (resolved.mode === 'disjoint') {
    const slotMap = {};
    for (const [k, v] of Object.entries(workspaces.slots)) {
      if (v.status === 'active') slotMap[k] = v.assignedFiles;
    }
    slotMap[slot] = assignedFiles;
    const disjointRes = checkDisjoint({ directory: run.directory, slots: slotMap });
    if (!disjointRes.ok) {
      throw new Error(`Disjoint ownership conflict for slot ${slot}: ${JSON.stringify(disjointRes.conflicts)}`);
    }
    workspaces.slots[slot] = { worktree: null, assignedFiles, role, harness, parent, status: 'active' };
    writeJson(workspacesFile, workspaces);
    return { ok: true, action: 'create', mode: 'disjoint', slot, worktree: null, assignedFiles };
  }

  const worktreesDir = safePath(run.directory, 'worktrees');
  fs.mkdirSync(worktreesDir, { recursive: true });
  const worktreePath = safePath(run.directory, path.join('worktrees', slot));
  if (fs.existsSync(worktreePath)) throw new Error(`Worktree path already exists: ${worktreePath}`);

  const headSha = workspaces.headSha ?? resolved.headSha;
  workspaces.headSha = headSha;
  const addRes = runGit(run.manifest.root, ['worktree', 'add', '--detach', worktreePath, headSha]);
  if (addRes.error || addRes.status !== 0) {
    throw new Error(`git worktree add failed: ${addRes.error?.message ?? addRes.stderr}`);
  }

  const realWt = fs.realpathSync(worktreePath);
  syncBaselineIntoWorktree(run, realWt, assignedFiles);
  workspaces.slots[slot] = { worktree: realWt, assignedFiles, role, harness, parent, status: 'active' };
  writeJson(workspacesFile, workspaces);
  attachWorktreeToSessionIfPresent(run, { harness, parent, role, slot, worktree: realWt });
  return { ok: true, action: 'create', mode: 'worktree', slot, worktree: realWt, headSha, assignedFiles };
}

function parsePorcelainZ(buffer) {
  const entries = [];
  const raw = buffer.toString('utf8');
  const tokens = raw.split('\0');
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token) continue;
    const status = token.slice(0, 2);
    const filePath = token.slice(3);
    if (filePath) entries.push({ status, path: filePath });
    if (status[0] === 'R' || status[0] === 'C') {
      const origPath = tokens[++i];
      if (origPath) entries.push({ status, path: origPath });
    }
  }
  return entries;
}

function verifyScope({ directory, slot, files } = {}) {
  if (!directory) throw new Error('Missing --run directory');
  const run = loadRun(directory);
  if (typeof slot !== 'string' || !SLOT_RE.test(slot)) throw new Error('Invalid or missing --slot');
  const { data: workspaces } = loadWorkspaces(run);
  const entry = workspaces.slots[slot];
  if (!entry || entry.status !== 'active') throw new Error(`No active workspace slot: ${slot}`);

  const allowedList = files && files.length
    ? files.map(f => normalizeRelative(run.manifest.root, f))
    : entry.assignedFiles;
  if (files && files.length && allowedList.some(f => !entry.assignedFiles.includes(f))) {
    throw new Error('--files subset includes paths not assigned to this slot');
  }
  const allowedSet = new Set(allowedList);

  if (workspaces.mode === 'disjoint') {
    const changed = Object.entries(run.manifest.files)
      .filter(([rel, meta]) => {
        const after = contents(run.manifest.root, rel);
        return (after === null ? null : hash(after)) !== meta.hash;
      })
      .map(([rel]) => rel);
    const violations = changed.filter(rel => !allowedSet.has(rel));
    if (violations.length) return { ok: false, status: 'BLOCKED', slot, violations };
    return { ok: true, slot, changedFiles: changed.filter(rel => allowedSet.has(rel)) };
  }

  const expectedPath = safePath(run.directory, path.join('worktrees', slot));
  if (!fs.existsSync(expectedPath) || fs.lstatSync(expectedPath).isSymbolicLink()) {
    throw new Error(`Invalid worktree directory for slot: ${slot}`);
  }
  const wtReal = fs.realpathSync(expectedPath);
  if (workspaces.headSha) {
    const wtHead = runGit(wtReal, ['rev-parse', '--verify', 'HEAD']);
    if (wtHead.error || wtHead.status !== 0 || wtHead.stdout.trim() !== workspaces.headSha) {
      return {
        ok: false,
        status: 'BLOCKED',
        slot,
        violations: ['HEAD'],
        message: `Worktree HEAD changed from baseline ${workspaces.headSha}`
      };
    }
  }
  const statusRes = spawnSync('git', ['status', '--porcelain=v1', '-uall', '-z'], {
    cwd: wtReal,
    shell: false,
    encoding: null
  });
  if (statusRes.error || statusRes.status !== 0) {
    throw new Error(`git status failed in worktree: ${statusRes.error?.message ?? String(statusRes.stderr)}`);
  }

  const entries = parsePorcelainZ(statusRes.stdout);
  const violations = [];
  const changedFiles = [];
  for (const item of entries) {
    const rel = item.path.split(path.sep).join('/');
    let symlinkViolation = false;
    try {
      safePath(wtReal, rel);
    } catch {
      symlinkViolation = true;
    }
    if (symlinkViolation || !allowedSet.has(rel)) {
      if (!violations.includes(rel)) violations.push(rel);
    } else if (!changedFiles.includes(rel)) {
      changedFiles.push(rel);
    }
  }

  if (violations.length) return { ok: false, status: 'BLOCKED', slot, violations };
  return { ok: true, slot, changedFiles };
}

function threeWayMergeBuffers(baseBuf, currentBuf, slotBuf) {
  if (currentBuf === null || slotBuf === null) {
    if (currentBuf === null && slotBuf === null) return { ok: true, merged: null };
    return { ok: false };
  }
  if (currentBuf.equals(slotBuf)) return { ok: true, merged: slotBuf };
  if (baseBuf === null) return { ok: false };
  if (baseBuf.includes(0) || currentBuf.includes(0) || slotBuf.includes(0)) return { ok: false };

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdd-merge-'));
  try {
    const baseFile = path.join(tmpDir, 'base');
    const curFile = path.join(tmpDir, 'current');
    const slotFile = path.join(tmpDir, 'slot');
    fs.writeFileSync(baseFile, baseBuf);
    fs.writeFileSync(curFile, currentBuf);
    fs.writeFileSync(slotFile, slotBuf);
    const mergeRes = spawnSync('git', ['merge-file', '-p', curFile, baseFile, slotFile], {
      shell: false,
      encoding: null
    });
    if (mergeRes.error || mergeRes.status !== 0) return { ok: false };
    return { ok: true, merged: mergeRes.stdout };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function parseBooleanFlag(value, defaultVal = false) {
  if (value === undefined) return defaultVal;
  if (typeof value === 'boolean') return value;
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new Error(`Invalid boolean flag value: ${value}`);
}

function reconcileWorktrees({ directory, order, dryRun = false } = {}) {
  if (!directory) throw new Error('Missing --run directory');
  const run = loadRun(directory);
  const dryRunMode = parseBooleanFlag(dryRun, false);
  const { file: workspacesFile, data: workspaces } = loadWorkspaces(run);
  if (workspaces.mode !== 'worktree') {
    return { ok: true, mode: workspaces.mode ?? 'disjoint', reconciled: [], changedFiles: [] };
  }

  const slotOrder = (Array.isArray(order) ? order : String(order ?? '').split(','))
    .map(s => s.trim())
    .filter(Boolean);
  if (!slotOrder.length) throw new Error('Explicit --order=<slot1,slot2,...> required for reconcile');
  if (new Set(slotOrder).size !== slotOrder.length) throw new Error('Duplicate slot in --order');

  const activeSlots = Object.entries(workspaces.slots)
    .filter(([, meta]) => meta.status === 'active')
    .map(([name]) => name);
  for (const name of activeSlots) {
    if (!slotOrder.includes(name)) throw new Error(`Active slot missing from --order: ${name}`);
  }
  for (const name of slotOrder) {
    if (!workspaces.slots[name] || workspaces.slots[name].status !== 'active') {
      throw new Error(`Slot in --order is not an active worktree slot: ${name}`);
    }
  }

  const slotChanges = [];
  for (const slot of slotOrder) {
    const scopeRes = verifyScope({ directory: run.directory, slot });
    if (!scopeRes.ok) {
      return {
        ok: false,
        status: 'BLOCKED',
        slot,
        violations: scopeRes.violations,
        message: `Scope violation in slot ${slot}`
      };
    }
    const wtReal = fs.realpathSync(safePath(run.directory, path.join('worktrees', slot)));
    const netChanged = [];
    for (const rel of scopeRes.changedFiles) {
      const wtTarget = safePath(wtReal, rel);
      const wtData = fs.existsSync(wtTarget) ? fs.readFileSync(wtTarget) : null;
      const wtHash = wtData === null ? null : hash(wtData);
      if (wtHash !== run.manifest.files[rel].hash) {
        netChanged.push({ rel, data: wtData });
      }
    }
    slotChanges.push({ slot, files: netChanged });
  }

  // Pre-flight check: verify root files haven't been modified after baseline capture
  for (const { slot, files } of slotChanges) {
    for (const { rel } of files) {
      const rootData = contents(run.manifest.root, rel);
      const rootHash = rootData === null ? null : hash(rootData);
      if (rootHash !== run.manifest.files[rel].hash) {
        return {
          ok: false,
          status: 'CONFLICT',
          slot,
          files: [rel],
          message: `Root checkout modified after baseline capture: ${rel}`
        };
      }
    }
  }

  // Stage all patches in memory using 3-way merge before mutating run.manifest.root
  const beforeDir = path.join(run.directory, 'before');
  const staged = new Map();
  for (const { slot, files } of slotChanges) {
    for (const { rel, data: slotData } of files) {
      const baseData = contents(beforeDir, rel);
      if (!staged.has(rel)) {
        staged.set(rel, slotData);
        continue;
      }
      const merge = threeWayMergeBuffers(baseData, staged.get(rel), slotData);
      if (!merge.ok) {
        return {
          ok: false,
          status: 'CONFLICT',
          slot,
          files: [rel],
          message: `Overlapping conflict in ${rel} while reconciling slot ${slot}`
        };
      }
      staged.set(rel, merge.merged);
    }
  }

  const changedFiles = [...staged.keys()];
  if (dryRunMode) {
    return { ok: true, dryRun: true, reconciled: slotOrder, changedFiles };
  }

  const backups = new Map();
  for (const rel of changedFiles) {
    backups.set(rel, contents(run.manifest.root, rel));
  }
  try {
    for (const [rel, nextData] of staged.entries()) {
      const target = safePath(run.manifest.root, rel);
      if (nextData === null) {
        if (fs.existsSync(target)) fs.unlinkSync(target);
      } else {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, nextData);
      }
    }
  } catch (error) {
    for (const [rel, origData] of backups.entries()) {
      const target = safePath(run.manifest.root, rel);
      if (origData === null) {
        if (fs.existsSync(target)) fs.unlinkSync(target);
      } else {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, origData);
      }
    }
    throw error;
  }

  for (const slot of slotOrder) {
    workspaces.slots[slot].status = 'reconciled';
  }
  writeJson(workspacesFile, workspaces);
  return { ok: true, reconciled: slotOrder, changedFiles };
}

function cleanupWorktrees({ directory, slot } = {}) {
  if (!directory) throw new Error('Missing --run directory');
  const run = loadRun(directory);
  const workspacesFile = safePath(run.directory, 'workspaces.json');
  if (!fs.existsSync(workspacesFile)) return { ok: true, removed: [] };
  const workspaces = readJson(workspacesFile);
  if (workspaces.runId !== run.manifest.runId) throw new Error('Invalid workspaces.json for run');

  let targetSlots;
  if (slot !== undefined) {
    if (typeof slot !== 'string' || !SLOT_RE.test(slot)) throw new Error(`Invalid slot: ${slot}`);
    if (!workspaces.slots?.[slot]) throw new Error(`Unknown workspace slot: ${slot}`);
    targetSlots = [slot];
  } else {
    targetSlots = Object.keys(workspaces.slots ?? {});
  }

  const worktreesDir = safePath(run.directory, 'worktrees');
  const realWorktreesDir = fs.existsSync(worktreesDir) ? fs.realpathSync(worktreesDir) : worktreesDir;
  const removed = [];

  for (const name of targetSlots) {
    const entry = workspaces.slots[name];
    if (entry.worktree) {
      const expectedPath = safePath(run.directory, path.join('worktrees', name));
      const candidate = entry.worktree;
      if (fs.existsSync(candidate)) {
        if (fs.lstatSync(candidate).isSymbolicLink()) {
          throw new Error(`Refusing symlink worktree outside safety boundary: ${candidate}`);
        }
        const realCandidate = fs.realpathSync(candidate);
        const rel = path.relative(realWorktreesDir, realCandidate);
        if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel) || realCandidate !== expectedPath) {
          throw new Error(`Refusing to remove path outside <run>/worktrees/: ${candidate}`);
        }
        if (workspaces.mode === 'worktree') {
          runGit(run.manifest.root, ['worktree', 'remove', '--force', realCandidate]);
        }
        if (fs.existsSync(realCandidate)) {
          fs.rmSync(realCandidate, { recursive: true, force: true });
        }
      }
      removed.push(name);
    }
    entry.status = 'cleaned';
  }

  if (workspaces.mode === 'worktree') {
    runGit(run.manifest.root, ['worktree', 'prune']);
  }
  writeJson(workspacesFile, workspaces);
  return { ok: true, removed };
}

if (require.main === module) {
  try {
    const args = parseArgs(process.argv.slice(2), ALLOWED_FLAGS);
    let result;
    if (args.action === 'resolve-mode') {
      result = resolveIsolation({ directory: args.run, isolation: args.isolation });
    } else if (args.action === 'check-disjoint') {
      result = checkDisjoint({ directory: args.run, slots: args.slots });
    } else if (args.action === 'create') {
      result = createWorktree({
        directory: args.run,
        harness: args.harness,
        parent: args.parent,
        role: args.role,
        slot: args.slot,
        files: args.files?.split(','),
        isolation: args.isolation
      });
    } else if (args.action === 'verify-scope') {
      result = verifyScope({ directory: args.run, slot: args.slot, files: args.files?.split(',') });
    } else if (args.action === 'reconcile') {
      result = reconcileWorktrees({
        directory: args.run,
        order: args.order?.split(','),
        dryRun: args['dry-run']
      });
    } else if (args.action === 'cleanup') {
      result = cleanupWorktrees({ directory: args.run, slot: args.slot });
    } else {
      throw new Error(`Unsupported or missing --action: ${args.action ?? ''}`);
    }
    console.log(JSON.stringify(result));
    if (result.ok === false || result.status === 'BLOCKED' || result.status === 'CONFLICT') {
      process.exitCode = 1;
    }
  } catch (error) {
    failure(error);
  }
}

module.exports = {
  resolveIsolation,
  checkDisjoint,
  createWorktree,
  verifyScope,
  reconcileWorktrees,
  cleanupWorktrees
};
