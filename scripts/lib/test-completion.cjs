'use strict';

// Consume the marker in test workers so ordinary child forks remain unaffected.
if (process.env.NODE_TEST_CONTEXT && process.env.GO_NUMBERS_TEST_COMPLETION === '1') {
  delete process.env.GO_NUMBERS_TEST_COMPLETION;
  const { after } = require('node:test');
  const originalExit = process.exit;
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

  after(() => {
    completed = true;
  });
  process.once('exit', () => {
    if (!completed) rejectIncompleteExit();
  });
}
