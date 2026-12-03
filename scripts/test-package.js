'use strict';

const { runNodeTests } = require('./lib/test-runner');
const { candidate } = require('./package-consumer');

process.env.GO_NUMBERS_TARBALL = candidate();
const result = runNodeTests([require.resolve('../test/package.test.js')]);

process.exitCode = result.status ?? 1;
