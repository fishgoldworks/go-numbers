'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function runNodeTests(args, environment = process.env) {
  for (let index = 0; index < args.length; index++) {
    const option = /^--(?:experimental[-_])?test[-_]isolation(?:=(.*))?$/.exec(args[index]);

    if (option && (option[1] ?? args[index + 1]) !== 'process')
      throw new Error('Test completion checks require process isolation.');
  }

  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'go-numbers-test-completion-'));
  const env = { ...environment, GO_NUMBERS_TEST_COMPLETION: directory };

  // An outer test worker must not turn this independent run into a nested suite.
  delete env.NODE_TEST_CONTEXT;
  const coverage = args.includes('--experimental-test-coverage');
  const informational = args.some((arg) => ['--help', '-h', '--version', '-v'].includes(arg));

  try {
    const result = spawnSync(
      process.execPath,
      [
        '--require',
        path.join(__dirname, 'test-completion.cjs'),
        // Override inherited NODE_OPTIONS; this alias also supports Node 22.16.
        '--experimental-test-isolation=process',
        '--test',
        ...(coverage ? ['--test-reporter=tap'] : []),
        ...args
      ],
      {
        cwd: path.resolve(__dirname, '../..'),
        env,
        stdio: coverage ? ['inherit', 'pipe', 'inherit'] : 'inherit',
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024
      }
    );

    if (result.error) throw result.error;
    if (coverage) process.stdout.write(result.stdout || '');
    if (result.status === 0 && !informational && !fs.readdirSync(directory).length) {
      throw Error('No test cases completed. Check the selected test options.');
    }

    return result;
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

module.exports = { runNodeTests };
