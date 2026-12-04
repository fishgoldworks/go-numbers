'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const loadApi = require('../scripts/lib/load-api');

test('diagnostic loading honours directory entries despite adjacent file collisions', () => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'go-numbers-loader-'));
  const directory = path.join(temporary, 'package');

  fs.mkdirSync(directory);
  fs.writeFileSync(directory + '.json', '{"wrong":true}');
  fs.writeFileSync(directory + '.js', 'module.exports = { wrong: true };');
  fs.writeFileSync(path.join(directory, 'package.json'), '{"main":"api.cjs"}');
  fs.writeFileSync(path.join(directory, 'api.cjs'), 'module.exports = { value: 12 };');

  try {
    assert.deepEqual(loadApi(directory), { value: 12 });
    assert.deepEqual(loadApi(path.join(directory, 'api.cjs')), { value: 12 });
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
});

test('diagnostic loading supports index fallback and propagates actual load failures', () => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'go-numbers-loader-'));

  fs.writeFileSync(path.join(temporary, 'index.js'), 'module.exports = { value: 24 };');
  fs.writeFileSync(path.join(temporary, 'broken.cjs'), 'throw new Error("fixture load failed");');

  try {
    assert.deepEqual(loadApi(temporary), { value: 24 });
    assert.throws(() => loadApi(path.join(temporary, 'missing')), { code: 'ENOENT' });
    assert.throws(() => loadApi(path.join(temporary, 'broken.cjs')), /fixture load failed/);
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
});
