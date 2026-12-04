'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { candidate, digest, withPackedPackage } = require('./package-consumer');
const { replaceDirectory } = require('./build');
const { root } = require('./package-layout');
const args = process.argv.slice(2);
let hasTarball = false;

for (let index = 0; index < args.length; index++) {
  if (args[index] === '--all') {
    continue;
  }

  if (args[index] === '--tarball' && !hasTarball && args[index + 1] && !args[index + 1].startsWith('--')) {
    hasTarball = true;
    index++;
    continue;
  }

  throw new Error('Usage: verify [--all] [--tarball FILE]; supply each candidate path only once.');
}

const packageRoot = path.join(root, 'package');
const tarball = candidate(undefined, { outsideOutput: packageRoot });
const sha256 = digest(tarball);

process.env.GO_NUMBERS_TARBALL = tarball;
// Source/example/artifact checks use package/. Prepare it from the exact archive
// so a supplied candidate works without an earlier build or stale generated data.
withPackedPackage(({ directory }) => {
  const staged = fs.mkdtempSync(path.join(root, '.go-numbers-build-'));
  let failed = false;
  let failure;

  try {
    fs.cpSync(path.join(directory, 'node_modules/go-numbers'), staged, { recursive: true });
    const cleanup = replaceDirectory(staged, packageRoot);

    if (cleanup) {
      throw new Error('Candidate prepared but previous package backup remains at ' + cleanup.previous, {
        cause: cleanup.error
      });
    }
  } catch (error) {
    failed = true;
    failure = error;
  }

  try {
    fs.rmSync(staged, { recursive: true, force: true });
  } catch (cleanupError) {
    if (failed) {
      throw new AggregateError(
        [failure, cleanupError],
        'Verification preparation and cleanup failed; staging retained at ' + staged,
        { cause: cleanupError }
      );
    }

    throw new Error('Verification staging cleanup failed; staging retained at ' + staged, { cause: cleanupError });
  }

  if (failed) {
    throw failure;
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
