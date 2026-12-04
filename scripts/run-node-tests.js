'use strict';

const { runNodeTests } = require('./lib/test-runner');

if (!process.argv.slice(2).length) throw new Error('Specify Node test files or options.');
process.exitCode = runNodeTests(process.argv.slice(2)).status ?? 1;
