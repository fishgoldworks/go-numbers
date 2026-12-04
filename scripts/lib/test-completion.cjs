'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Consume the marker in test workers so ordinary child forks remain unaffected.
const completionDirectory = process.env.GO_NUMBERS_TEST_COMPLETION;

if (process.env.NODE_TEST_CONTEXT && completionDirectory) {
  delete process.env.GO_NUMBERS_TEST_COMPLETION;
  const { after, beforeEach } = require('node:test');
  const originalExit = process.exit;
  let started = false;
  let completed = false;
  let reported = false;

  function rejectIncompleteExit() {
    if (!reported) {
      reported = true;
      console.error('Test execution incomplete: ' + process.argv[1] + ' exited before natural completion.');
    }

    if (!Number(process.exitCode)) process.exitCode = 1;
  }

  process.exit = function (...args) {
    // Let the native exitCode setter validate arguments before reporting failure.
    if (args.length) process.exitCode = args[0];
    rejectIncompleteExit();

    return Reflect.apply(originalExit, this, [process.exitCode]);
  };

  beforeEach(() => {
    started = true;
  });
  after(() => {
    completed = true;
  });
  process.once('exit', () => {
    if (!completed) rejectIncompleteExit();
    if (completed && started && !reported) {
      fs.writeFileSync(path.join(completionDirectory, String(process.pid)), '');
    }
  });
}
