'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');
const root = path.resolve(__dirname, '..');

function fixture(source, options = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'go-numbers-runner-'));

  try {
    fs.cpSync(path.join(root, 'scripts'), path.join(directory, 'scripts'), { recursive: true });
    fs.writeFileSync(
      path.join(directory, 'scripts/package-consumer.js'),
      'exports.candidate = () => "unused-fixture.tgz";\n'
    );
    fs.mkdirSync(path.join(directory, 'test'));
    fs.writeFileSync(path.join(directory, 'child.cjs'), 'process.exit(0);\n');
    if (source !== null) fs.writeFileSync(path.join(directory, 'test/probe.test.js'), source);
    if (options.extraTest) fs.writeFileSync(path.join(directory, 'test/extra.test.js'), options.extraTest);
    fs.mkdirSync(path.join(directory, 'src'));
    fs.writeFileSync(path.join(directory, 'src/active.js'), 'module.exports = () => 1;\n');
    fs.writeFileSync(path.join(directory, 'index.js'), "module.exports = require('./src/active.js');\n");
    fs.writeFileSync(path.join(directory, 'index.mjs'), "export { default } from './index.js';\n");
    if (options.missingModule)
      fs.writeFileSync(path.join(directory, 'src/unmeasured.js'), 'module.exports = () => 2;\n');
    for (const name of ['src/temp', 'src/nested/.tmp']) {
      fs.mkdirSync(path.join(directory, name), { recursive: true });
      fs.writeFileSync(path.join(directory, name, 'experiment.js'), 'local experiment, not a module');
    }

    const env = { ...process.env };

    delete env.NODE_TEST_CONTEXT;
    delete env.NODE_V8_COVERAGE;
    if (options.nodeOptions) env.NODE_OPTIONS = options.nodeOptions;
    const args = options.coverage
      ? [
          '--experimental-test-coverage',
          '--test-coverage-include=index.js',
          '--test-coverage-include=index.mjs',
          '--test-coverage-include=src/**/*.js',
          '--test-coverage-exclude=src/**/temp/**',
          '--test-coverage-exclude=src/**/.tmp/**',
          '--test-coverage-lines=100',
          '--test-coverage-branches=100',
          '--test-coverage-functions=100'
        ]
      : [];
    const script = options.focused ? 'scripts/run-node-tests.js' : 'scripts/test.js';
    const files = options.focused ? ['test/*.test.js'] : [];
    const run = spawnSync(process.execPath, [script, ...args, ...(options.extraArgs || []), ...files], {
      cwd: directory,
      env,
      encoding: 'utf8',
      timeout: 15000
    });

    assert.ifError(run.error);

    return run;
  } finally {
    assert.equal(path.dirname(path.resolve(directory)), path.resolve(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('go-numbers-runner-'));
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

for (const [label, source] of [
  ['before registration', 'process.exit(0);'],
  ['inside a callback', "require('node:test')('uncompleted', () => process.exit(0));"],
  [
    'inside cleanup',
    "const { test, after } = require('node:test'); test('completed', () => {}); after(() => process.exit(0));"
  ],
  [
    'during beforeExit',
    "require('node:test')('completed', () => {}); process.once('beforeExit', () => process.exit(0));"
  ]
])
  test('ordinary tests reject early zero exit ' + label, () => {
    const run = fixture(source);

    assert.notEqual(run.status, 0, 'an interrupted test worker must not produce a green suite');
  });

test('ordinary tests preserve natural completion, skips, todos and ordinary child exits', () => {
  const run = fixture(
    "const { test, after } = require('node:test'); const assert = require('node:assert/strict'); test('pass', () => assert.equal(require('node:child_process').spawnSync(process.execPath, ['-e', 'process.exit(0)']).status, 0)); test('ordinary fork', async () => { const child = require('node:child_process').fork(require('node:path').join(__dirname, '../child.cjs'), [], {stdio:'ignore'}); const [code] = await require('node:events').once(child, 'exit'); assert.equal(code, 0); }); after(async () => { await new Promise(setImmediate); }); test.skip('skip', () => {}); test.todo('todo');"
  );

  assert.equal(run.status, 0, run.stdout + run.stderr);
});

test('ordinary tests propagate actual assertion failures and reject an empty discovery', () => {
  assert.notEqual(fixture("require('node:test')('failure', () => { throw Error('required failure'); });").status, 0);
  const empty = fixture(null);

  assert.notEqual(empty.status, 0, 'an empty test discovery must not pass');
  assert.match(empty.stderr, /No ordinary JavaScript test files/);
});

test('focused tests accept a partial name match and reject zero executed cases', () => {
  const source = "require('node:test')('first case', () => {});";
  const options = { focused: true, extraTest: "require('node:test')('second case', () => {});" };
  const selected = fixture(source, { ...options, extraArgs: ['--test-name-pattern=^second case$'] });

  assert.equal(selected.status, 0, selected.stdout + selected.stderr);
  const missing = fixture(source, { ...options, extraArgs: ['--test-name-pattern=^missing case$'] });

  assert.notEqual(missing.status, 0, missing.stdout + missing.stderr);
  assert.match(missing.stdout + missing.stderr, /No test cases completed/);
});

const covered =
  "require('node:test')('covered sources', async () => { const a = require('../index.js'); const b = await import('../index.mjs'); require('node:assert/strict').equal(a() + b.default(), 2); });";

test('coverage rejects an entirely unmeasured maintained module despite otherwise 100% totals', () => {
  const run = fixture(covered, { coverage: true, missingModule: true });

  assert.notEqual(run.status, 0, 'Node only measures loaded files; missing modules must invalidate coverage');
  assert.match(run.stdout + run.stderr, /Missing source coverage entry.*unmeasured/);
});

test('coverage accepts complete source measurements and excludes nested experiments', () => {
  const run = fixture(covered, { coverage: true });

  assert.equal(run.status, 0, run.stdout + run.stderr);
});

test('test isolation overrides cannot bypass completion checks through native flag aliases', () => {
  for (const extraArgs of [
    ['--test-isolation=none'],
    ['--experimental-test-isolation', 'none'],
    ['--test_isolation=none'],
    ['--experimental_test_isolation=none']
  ]) {
    const run = fixture('process.exit(0);', { extraArgs });

    assert.notEqual(run.status, 0, 'disabled isolation must not bypass the worker completion guard');
  }
});

test('inherited disabled isolation cannot bypass completion checks', () => {
  const run = fixture('process.exit(0);', { nodeOptions: '--experimental-test-isolation=none' });

  assert.notEqual(run.status, 0, 'the independent runner must retain guarded worker isolation');
});
