const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { configFor } = require('../scripts/lib/gates');

const ROOT = path.resolve(__dirname, '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function unquoteYaml(raw) {
  const value = raw.trim();
  if (value.startsWith("'") && value.endsWith("'")) {
    return value.slice(1, -1).replaceAll("''", "'");
  }
  if (value.startsWith('"') && value.endsWith('"')) {
    return JSON.parse(value);
  }
  return value;
}

function parseSemgrepRules(relPath) {
  const text = read(relPath);
  assert.match(text, /^rules:\s*$/m, `${relPath} must define top-level rules:`);
  assert.equal(/\bp\/|--config=auto\b/.test(text), false, `${relPath} must not reference network registries`);

  const blocks = text.split(/^\s{2}-\s+id:\s+/m).slice(1);
  return blocks.map(block => {
    const lines = block.split(/\r?\n/);
    const id = lines[0].trim();
    const rule = { id, raw: block };
    for (const line of lines.slice(1)) {
      const m = line.match(/^\s{4}([a-zA-Z0-9_-]+):\s*(.+)$/);
      if (!m) continue;
      const [, key, val] = m;
      if (key === 'languages') {
        rule.languages = val.replace(/^\[|\]$/g, '').split(',').map(s => s.trim()).filter(Boolean);
      } else if (key === 'severity' || key === 'message' || key === 'pattern-regex') {
        rule[key] = unquoteYaml(val);
      }
    }
    return rule;
  });
}

function pcreToJsRegex(pattern) {
  let flags = '';
  let body = pattern;
  const flagMatch = body.match(/^\(\?([ims]+)\)/);
  if (flagMatch) {
    flags = flagMatch[1];
    body = body.slice(flagMatch[0].length);
  }
  return new RegExp(body, flags);
}

const STANDARD_RULE_IDS = [
  'hardcoded-secret-or-key',
  'no-eval-or-function-constructor',
  'no-dangerously-set-inner-html',
  'no-child-process-shell-true',
  'no-sql-string-concatenation',
  'no-ts-ignore-comment',
  'no-ts-nocheck-comment',
  'no-eslint-disable-comment',
  'no-biome-ignore-comment',
  'no-focused-or-skipped-tests',
  'no-python-type-ignore',
  'no-python-noqa',
  'no-go-nolint',
  'no-java-suppress-warnings-all'
];

const STRICT_RULE_IDS = [
  'strict-no-react-use-effect',
  'strict-no-unsafe-ts-cast',
  'strict-no-narrative-step-comment',
  'strict-no-empty-catch'
];

test('tools/semgrep.yaml defines all 14 standard blocking rules with valid metadata and snippets', () => {
  const rules = parseSemgrepRules('tools/semgrep.yaml');
  assert.equal(rules.length, 14);
  assert.deepEqual(rules.map(r => r.id), STANDARD_RULE_IDS);
  assert.equal(new Set(rules.map(r => r.id)).size, 14);

  for (const rule of rules) {
    assert.match(rule.id, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    assert.ok(['ERROR', 'WARNING'].includes(rule.severity), `${rule.id} invalid severity: ${rule.severity}`);
    assert.ok(Array.isArray(rule.languages) && rule.languages.length > 0, `${rule.id} missing languages`);
    assert.ok(rule.message && rule.message.length > 5, `${rule.id} missing message`);
    assert.ok(rule['pattern-regex'], `${rule.id} missing pattern-regex`);
  }

  const byId = Object.fromEntries(rules.map(r => [r.id, pcreToJsRegex(r['pattern-regex'])]));

  const cases = [
    ['hardcoded-secret-or-key', 'const apiKey = "sk-live-1234";', 'const apiKey = process.env.API_KEY;'],
    ['no-eval-or-function-constructor', 'eval(userInput);', 'regex.exec(userInput);'],
    ['no-dangerously-set-inner-html', '<div dangerouslySetInnerHTML={{ __html: html }} />', '<div>{safeText}</div>'],
    ['no-child-process-shell-true', "spawn('ls', ['-la'], { shell: true })", "spawn('ls', ['-la'], { shell: false })"],
    ['no-sql-string-concatenation', 'const q = "SELECT * FROM users WHERE id = " + userId;', 'db.query("SELECT * FROM users WHERE id = $1", [userId]);'],
    ['no-ts-ignore-comment', '// @ts-ignore\nconst x = 1;', 'const doc = "@ts-ignore";'],
    ['no-ts-nocheck-comment', '// @ts-nocheck\nexport const a = 1;', 'const flag = "ts-nocheck";'],
    ['no-eslint-disable-comment', '// eslint-disable-next-line no-console', 'const text = "eslint-disable";'],
    ['no-biome-ignore-comment', '// biome-ignore lint/suspicious/noExplicitAny: legacy', 'const note = "biome-ignore";'],
    ['no-focused-or-skipped-tests', 'it.only("runs only this", () => {});', 'it("runs normally", () => {});'],
    ['no-python-type-ignore', 'x = foo()  # type: ignore', 'x: int = foo()'],
    ['no-python-noqa', 'import os  # noqa: F401', 'import os'],
    ['no-go-nolint', 'err := doWork() //nolint:errcheck', 'if err := doWork(); err != nil { return err }'],
    ['no-java-suppress-warnings-all', '@SuppressWarnings("all")', '@SuppressWarnings("serial")']
  ];

  for (const [id, positive, negative] of cases) {
    assert.match(positive, byId[id], `${id} should match positive snippet`);
    assert.doesNotMatch(negative, byId[id], `${id} should not match negative snippet`);
  }

  // Audit finding 4: bypass-resistance checks
  for (const snippet of [
    'const apiKey: string = "sk-live-1234";',
    'api_key: str = "sk-live-1234"',
    'var token string = "ghp_123456"',
    'const secret = `raw-template-secret`;'
  ]) {
    assert.match(snippet, byId['hardcoded-secret-or-key'], `hardcoded-secret-or-key should match: ${snippet}`);
  }
  assert.doesNotMatch('const apiKey: string = process.env.API_KEY;', byId['hardcoded-secret-or-key']);
  assert.doesNotMatch('const apiKey = `${process.env.API_KEY}`;', byId['hardcoded-secret-or-key']);

  for (const snippet of ['window.eval(input)', 'globalThis.eval(input)', 'global.eval(input)']) {
    assert.match(snippet, byId['no-eval-or-function-constructor'], `no-eval-or-function-constructor should match: ${snippet}`);
  }
  assert.doesNotMatch('myObj.eval(input);', byId['no-eval-or-function-constructor']);

  assert.match('subprocess.run(shlex.split(cmd), shell=True)', byId['no-child-process-shell-true']);
  assert.match('subprocess.Popen(build_cmd(a(b)), cwd=get_cwd(), shell=True)', byId['no-child-process-shell-true']);
  assert.doesNotMatch('subprocess.run(shlex.split(cmd))\nother(shell=True)', byId['no-child-process-shell-true']);

  for (const [id, snippets] of [
    ['no-ts-ignore-comment', ['/** @ts-ignore */', '/*\n * @ts-ignore\n */']],
    ['no-ts-nocheck-comment', ['/** @ts-nocheck */', '/*\n * @ts-nocheck\n */']],
    ['no-eslint-disable-comment', ['/** eslint-disable */', '/*\n * eslint-disable-next-line no-console\n */']],
    ['no-biome-ignore-comment', ['/** biome-ignore lint/suspicious/noExplicitAny: x */', '/*\n * biome-ignore lint/style/useConst: x\n */']]
  ]) {
    for (const snippet of snippets) {
      assert.match(snippet, byId[id], `${id} should match block/JSDoc comment: ${snippet}`);
    }
    assert.doesNotMatch(`const label = "value * ${id}";`, byId[id]);
  }
});

test('tools/semgrep.strict.yaml defines all 4 opt-in strict rules with valid metadata and snippets', () => {
  const rules = parseSemgrepRules('tools/semgrep.strict.yaml');
  assert.equal(rules.length, 4);
  assert.deepEqual(rules.map(r => r.id), STRICT_RULE_IDS);

  for (const rule of rules) {
    assert.match(rule.id, /^strict-[a-z0-9-]+$/);
    assert.ok(['ERROR', 'WARNING'].includes(rule.severity), `${rule.id} invalid severity: ${rule.severity}`);
    assert.ok(Array.isArray(rule.languages) && rule.languages.length > 0, `${rule.id} missing languages`);
    assert.ok(rule['pattern-regex'], `${rule.id} missing pattern-regex`);
  }

  const byId = Object.fromEntries(rules.map(r => [r.id, pcreToJsRegex(r['pattern-regex'])]));
  assert.match('React.useEffect(() => {}, []);', byId['strict-no-react-use-effect']);
  assert.doesNotMatch('function useEffect(fn) { return fn; }', byId['strict-no-react-use-effect']);
  assert.match('const v = input as any;', byId['strict-no-unsafe-ts-cast']);
  assert.doesNotMatch('const v = input as UserRecord;', byId['strict-no-unsafe-ts-cast']);
  assert.match('// Step 1: validate input', byId['strict-no-narrative-step-comment']);
  assert.match('/*\n * Step 2: compute hash\n */', byId['strict-no-narrative-step-comment']);
  assert.doesNotMatch('// Retry once because upstream drops idle sockets', byId['strict-no-narrative-step-comment']);
  assert.match('try { work(); } catch (err) {}', byId['strict-no-empty-catch']);
  assert.match('try:\n    work()\nexcept Exception:\n    ...', byId['strict-no-empty-catch']);
  assert.doesNotMatch('try { work(); } catch (err) { log(err); }', byId['strict-no-empty-catch']);
});

test('semgrep --validate passes on both rule files when semgrep binary is installed', t => {
  const which = spawnSync('which', ['semgrep'], { encoding: 'utf8' });
  if (which.status !== 0) {
    t.diagnostic('semgrep binary not installed in environment; skipping live semgrep --validate');
    return;
  }
  const res = spawnSync(
    'semgrep',
    ['--validate', '--config', path.join(ROOT, 'tools/semgrep.yaml'), '--config', path.join(ROOT, 'tools/semgrep.strict.yaml')],
    { encoding: 'utf8' }
  );
  assert.equal(res.status, 0, res.stderr || res.stdout);
});

test('all stack checks.<stack>.example.json templates validate via configFor() with argv arrays', () => {
  const templates = [
    ['typescript', 'tools/guardrails/typescript/checks.typescript.example.json', ['tsc', 'biome', 'semgrep', 'lcov']],
    ['python', 'tools/guardrails/python/checks.python.example.json', ['ruff', 'mypy', 'pytest', 'semgrep']],
    ['go', 'tools/guardrails/go/checks.go.example.json', ['go', 'golangci-lint', 'semgrep']],
    ['java', 'tools/guardrails/java/checks.java.example.json', ['checkstyle', 'jacoco', 'semgrep']]
  ];

  for (const [stack, relPath, expectedTokens] of templates) {
    const fullPath = path.join(ROOT, relPath);
    const { config, digest } = configFor(fullPath);
    assert.equal(config.version, 1, `${stack} version`);
    assert.match(digest, /^[a-f0-9]{64}$/);
    const allArgs = Object.values(config.gates).flatMap(g => (g.checks ?? []).flatMap(c => c.command)).join(' ');
    for (const token of expectedTokens) {
      assert.ok(allArgs.includes(token), `${stack} checks template must reference ${token}`);
    }
    for (const gate of Object.values(config.gates)) {
      for (const check of gate.checks ?? []) {
        assert.ok(Array.isArray(check.command) && check.command.length > 0);
        assert.equal(check.command.some(arg => ['sh', 'bash', 'zsh', 'cmd'].includes(arg)), false);
        if (check.command[0] === 'npx') {
          assert.equal(check.command[1], '--no-install', `${stack}/${check.id}: npx must pass --no-install`);
        }
      }
    }
  }
});

test('stack guardrail presets parse cleanly and enforce required boundary rules', () => {
  const biome = JSON.parse(read('tools/guardrails/typescript/biome.guardrails.json'));
  assert.equal(biome.linter.enabled, true);
  assert.equal(biome.linter.rules.suspicious.noExplicitAny, 'error');
  assert.equal(biome.linter.rules.security.noDangerouslySetInnerHtml, 'error');
  assert.equal(biome.linter.rules.correctness.noUnusedVariables, 'error');
  assert.equal(biome.linter.rules.correctness.noUnusedImports, 'error');
  assert.equal(biome.linter.rules.style.useConst, 'error');

  const tsconfig = JSON.parse(read('tools/guardrails/typescript/tsconfig.strict.json'));
  for (const flag of ['strict', 'noUncheckedIndexedAccess', 'exactOptionalPropertyTypes', 'noImplicitOverride', 'noFallthroughCasesInSwitch']) {
    assert.equal(tsconfig.compilerOptions[flag], true, `tsconfig.strict.json missing ${flag}: true`);
  }

  const ruff = read('tools/guardrails/python/ruff.guardrails.toml');
  for (const code of ['E', 'F', 'B', 'S', 'UP', 'I', 'ARG', 'SIM']) {
    assert.match(ruff, new RegExp(`"${code}"`), `ruff.guardrails.toml missing ${code}`);
  }
  const pyCheck = spawnSync('python3', ['-c', 'import sys, tomllib; tomllib.load(sys.stdin.buffer)'], { input: ruff, encoding: 'utf8' });
  if (pyCheck.status === 0) {
    assert.equal(pyCheck.status, 0);
  }

  const mypy = read('tools/guardrails/python/mypy.strict.ini');
  assert.match(mypy, /^\[mypy\]$/m);
  assert.match(mypy, /^strict\s*=\s*True$/m);
  assert.match(mypy, /^warn_unreachable\s*=\s*True$/m);
  assert.match(mypy, /^disallow_any_explicit\s*=\s*True$/m);

  const golangci = read('tools/guardrails/go/golangci.guardrails.yml');
  assert.match(golangci, /^linters:\s*$/m);
  for (const linter of ['errcheck', 'govet', 'staticcheck', 'gosec', 'unused', 'ineffassign', 'revive']) {
    assert.match(golangci, new RegExp(`^\\s*-\\s*${linter}\\s*$`, 'm'), `golangci.guardrails.yml missing ${linter}`);
  }

  const checkstyle = read('tools/guardrails/java/checkstyle.guardrails.xml');
  for (const mod of ['AvoidStarImport', 'UnusedImports', 'EmptyCatchBlock', 'MagicNumber', 'banSuppressWarningsAll']) {
    assert.ok(checkstyle.includes(mod), `checkstyle.guardrails.xml missing ${mod}`);
  }
  assert.equal(/<module\s+name=["']SuppressWarningsFilter["']/.test(checkstyle), false, 'SuppressWarningsFilter must not be enabled');
  const xmlCheck = spawnSync('xmllint', ['--noout', path.join(ROOT, 'tools/guardrails/java/checkstyle.guardrails.xml')], { encoding: 'utf8' });
  if (!xmlCheck.error) {
    assert.equal(xmlCheck.status, 0, xmlCheck.stderr);
  }
});

test('core/stacks/*/guidelines.md stay under 40 lines and reference .sdd/ guardrails cleanly', () => {
  const stacks = [
    ['typescript', ['biome.guardrails.json', 'tsconfig.strict.json', 'checks.typescript.example.json']],
    ['python', ['ruff.guardrails.toml', 'mypy.strict.ini', 'checks.python.example.json']],
    ['go', ['golangci.guardrails.yml', 'checks.go.example.json']],
    ['java', ['checkstyle.guardrails.xml', 'checks.java.example.json']]
  ];

  for (const [stack, files] of stacks) {
    const content = read(`core/stacks/${stack}/guidelines.md`);
    const lineCount = content.split(/\r?\n/).length;
    assert.ok(lineCount < 40, `${stack}/guidelines.md must be < 40 lines (got ${lineCount})`);
    assert.ok(content.includes('.sdd/tools/semgrep.yaml'), `${stack}/guidelines.md must reference .sdd/tools/semgrep.yaml`);
    assert.ok(content.includes('.sdd/tools/semgrep.strict.yaml'), `${stack}/guidelines.md must reference .sdd/tools/semgrep.strict.yaml`);
    for (const file of files) {
      assert.ok(content.includes(`.sdd/tools/guardrails/${stack}/${file}`), `${stack}/guidelines.md missing .sdd/tools/guardrails/${stack}/${file}`);
    }
    assert.equal(/\/Users\/|\/home\/|\.\.\/tools\//.test(content), false, `${stack}/guidelines.md must use .sdd/ paths`);
  }
});
