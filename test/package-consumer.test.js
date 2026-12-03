'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const { withPackedPackage } = require('../scripts/package-consumer');

test('consumer cleanup preserves primary failures, including falsy thrown values', { timeout: 60000 }, () => {
  for (const primary of [new Error('consumer assertion failed'), undefined, null, false, 0, '', NaN]) {
    const cleanup = new Error('consumer cleanup denied');
    const remove = fs.rmSync;
    let directory;
    let caught;

    try {
      withPackedPackage((installed) => {
        directory = installed.directory;
        fs.rmSync = (target, options) => {
          if (target === directory) throw cleanup;

          return remove(target, options);
        };

        throw primary;
      });
    } catch (error) {
      caught = error;
    } finally {
      fs.rmSync = remove;
    }

    try {
      assert.ok(caught instanceof AggregateError);
      assert.equal(caught.errors.length, 2);
      assert.ok(Object.is(caught.errors[0], primary));
      assert.equal(caught.errors[1], cleanup);
      assert.ok(caught.message.includes(directory), 'Retained consumer location must be reported');
      assert.ok(fs.existsSync(directory));
    } finally {
      if (directory) {
        assert.equal(path.dirname(path.resolve(directory)), path.resolve(os.tmpdir()));
        assert.ok(path.basename(directory).startsWith('go-numbers-consumer-'));
        remove(directory, { recursive: true, force: true });
      }
    }
  }
});

test('consumer cleanup reports retained directory after successful verification', () => {
  const cleanup = new Error('consumer cleanup denied');
  const remove = fs.rmSync;
  let directory;
  let caught;

  try {
    withPackedPackage((installed) => {
      directory = installed.directory;
      fs.rmSync = (target, options) => {
        if (target === directory) throw cleanup;

        return remove(target, options);
      };

      return 'verified';
    });
  } catch (error) {
    caught = error;
  } finally {
    fs.rmSync = remove;
  }

  try {
    assert.equal(caught.cause, cleanup);
    assert.ok(caught.message.includes(directory));
  } finally {
    if (directory) {
      assert.equal(path.dirname(path.resolve(directory)), path.resolve(os.tmpdir()));
      assert.ok(path.basename(directory).startsWith('go-numbers-consumer-'));
      remove(directory, { recursive: true, force: true });
    }
  }
});

test('verifier preparation retains primary copy or replacement failures alongside cleanup', () => {
  const file = require.resolve('../scripts/verify');
  const source = fs.readFileSync(file, 'utf8');
  const staged = path.join(os.tmpdir(), '.go-numbers-build-controlled');
  const root = path.join(os.tmpdir(), 'controlled-verifier-project');

  for (const phase of ['copy', 'replace']) {
    const primary =
      phase === 'copy' ? undefined : new AggregateError([new Error('replacement failed')], 'rollback failed');
    const cleanup = new Error('staging cleanup denied');
    let commands = 0;
    const fakeFs = {
      mkdtempSync: () => staged,
      cpSync: () => {
        if (phase === 'copy') throw primary;
      },
      rmSync: () => {
        throw cleanup;
      }
    };
    const dependencies = {
      'node:child_process': {
        spawnSync() {
          commands++;
          throw new Error('Must not run consumer commands');
        }
      },
      'node:fs': fakeFs,
      'node:path': path,
      './package-consumer': {
        candidate: () => 'controlled.tgz',
        digest: () => 'digest',
        withPackedPackage: (callback) => callback({ directory: root })
      },
      './build': {
        replaceDirectory: () => {
          throw primary;
        }
      },
      './package-layout': { root }
    };
    let caught;

    try {
      vm.runInNewContext(
        source,
        { require: (id) => dependencies[id], process: { env: {}, argv: [] }, AggregateError, Error },
        { filename: file, timeout: 5000 }
      );
    } catch (error) {
      caught = error;
    }

    assert.ok(caught instanceof AggregateError);
    assert.ok(Object.is(caught.errors[0], primary));
    assert.equal(caught.errors[1], cleanup);
    assert.ok(caught.message.includes(staged));
    assert.equal(commands, 0);
  }
});

function verifierArguments(args) {
  const file = require.resolve('../scripts/verify');
  const calls = { candidates: 0, commands: [] };
  const root = path.join(os.tmpdir(), 'controlled-verifier-project');
  const dependencies = {
    'node:child_process': {
      spawnSync(_command, commandArgs) {
        calls.commands.push(commandArgs[1] === 'run' ? commandArgs[2] : 'browser');

        return { status: 0 };
      }
    },
    'node:fs': { mkdtempSync: () => root + '-staged', cpSync() {}, rmSync() {} },
    'node:path': path,
    './package-consumer': {
      candidate: () => {
        calls.candidates++;

        return 'controlled.tgz';
      },
      digest: () => 'digest',
      withPackedPackage: (callback) => callback({ directory: root })
    },
    './build': { replaceDirectory() {} },
    './package-layout': { root }
  };

  try {
    vm.runInNewContext(
      fs.readFileSync(file, 'utf8'),
      {
        require: (id) => dependencies[id],
        process: { argv: ['node', file, ...args], execPath: process.execPath, env: {} },
        console: { log() {} },
        AggregateError,
        Error,
        __dirname: path.dirname(file)
      },
      { filename: file, timeout: 5000 }
    );
  } catch (error) {
    calls.error = error;
  }

  return calls;
}

test('verifier rejects malformed flags before selecting or building a candidate', () => {
  for (const args of [
    ['--alll'],
    ['--tarball'],
    ['--tarball', '--all'],
    ['--tarball', 'first.tgz', '--tarball', 'second.tgz']
  ]) {
    const calls = verifierArguments(args);

    assert.match(String(calls.error), /Usage|argument|tarball/i);
    assert.equal(calls.candidates, 0);
    assert.deepEqual(calls.commands, []);
  }
});

test('verifier keeps the shared gate and adds browsers only for the explicit full mode', () => {
  const standard = verifierArguments(['--tarball', 'candidate.tgz']);
  const full = verifierArguments(['--all', '--tarball', 'candidate.tgz']);

  assert.equal(standard.error, undefined);
  assert.equal(full.error, undefined);
  assert.equal(standard.candidates, 1);
  assert.equal(full.candidates, 1);
  assert.ok(standard.commands.includes('lint') && standard.commands.includes('format:check'));
  assert.ok(standard.commands.includes('coverage') && standard.commands.includes('test:mutations'));
  assert.deepEqual(full.commands, [...standard.commands, 'browser']);
});
