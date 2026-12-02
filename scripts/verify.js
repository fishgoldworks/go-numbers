'use strict';
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { candidate, digest, withPackedPackage } = require('./package-consumer');
const { replaceDirectory } = require('./build');
const { root } = require('./package-layout');
const tarball = candidate();
const sha256 = digest(tarball);
process.env.GO_NUMBERS_TARBALL = tarball;
// Source/example/artifact checks use package/. Prepare it from the exact archive
// so a supplied candidate works without an earlier build or stale generated data.
withPackedPackage(({ directory }) => {
  const staged = fs.mkdtempSync(path.join(root, '.go-numbers-build-'));
  try {
    fs.cpSync(path.join(directory, 'node_modules/go-numbers'), staged, { recursive: true });
    const cleanup = replaceDirectory(staged, path.join(root, 'package'));
    if (cleanup) {
      throw new Error('Candidate prepared but previous package backup remains at ' + cleanup.previous, {
        cause: cleanup.error
      });
    }
  } finally {
    fs.rmSync(staged, { recursive: true, force: true });
  }
}, tarball);
const npmCli = process.env.npm_execpath || path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js');
const commands = [
  'lint',
  'format:check',
  'test:syntax',
  'test:docs',
  'coverage',
  'test:types',
  'test:build',
  'test:artifacts',
  'test:runtime',
  'test:tree-shaking',
  'test:oracle',
  'test:mutations'
];
for (const command of commands) {
  const result = spawnSync(process.execPath, [npmCli, 'run', command], { cwd: root, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    process.exitCode = result.status || 1;
    break;
  }
  if (digest(tarball) !== sha256) throw new Error('Candidate changed during verification: ' + tarball);
}
if (!process.exitCode && process.argv.includes('--all')) {
  const result = spawnSync(
    process.execPath,
    [path.join(__dirname, 'test-browser-distribution.cjs'), '--tarball', tarball],
    { cwd: root, stdio: 'inherit' }
  );
  if (result.error) throw result.error;
  if (result.status !== 0) process.exitCode = result.status || 1;
}
if (digest(tarball) !== sha256) throw new Error('Candidate changed during verification: ' + tarball);
if (!process.exitCode) console.log('Verified candidate: ' + tarball + '\nSHA-256: ' + sha256);
