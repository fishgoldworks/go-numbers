'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { runNodeTests } = require('./lib/test-runner');
const root = path.resolve(__dirname, '..');

process.env.GO_NUMBERS_TARBALL = require('./package-consumer').candidate();
const files = fs
  .readdirSync(path.join(root, 'test'))
  .filter((name) => name.endsWith('.test.js'))
  .sort()
  .map((name) => 'test/' + name);

if (!files.length) throw new Error('No ordinary JavaScript test files were found.');
// Node flags must precede paths; keep compiler fixtures out of runtime discovery.
const args = process.argv.slice(2);
const result = runNodeTests([...args, ...files]);

process.exitCode = result.status ?? 1;
if (result.status === 0 && args.includes('--experimental-test-coverage'))
  require('./lib/coverage-inventory').assertCoverageInventory(result.stdout, root);
