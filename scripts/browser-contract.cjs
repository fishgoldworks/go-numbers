'use strict';

// Shared behaviour contract runs inside each loader/browser realm.
function checkBrowserContract(api, document) {
  function check(actual, expected) {
    if (!Object.is(actual, expected)) throw Error('Unexpected result: ' + JSON.stringify({ actual, expected }));
  }

  for (const name of [
    'EPSILON',
    'MAX_SAFE_INTEGER',
    'MIN_SAFE_INTEGER',
    'MAX_VALUE',
    'MIN_VALUE',
    'NEGATIVE_INFINITY',
    'POSITIVE_INFINITY',
    'NaN'
  ])
    check(api[name], Number[name]);
  for (const [name, input, expected] of [
    ['isInteger', 2, true],
    ['isSafeInteger', 9007199254740992, false],
    ['isInfinite', Infinity, true],
    ['isEven', -4, true],
    ['isOdd', -3, true],
    ['isPositive', Infinity, true],
    ['isNegative', -1, true],
    ['isZero', -0, true],
    ['isZeroOrPositive', 0, true],
    ['isZeroOrNegative', 1, false],
    ['isNaN', NaN, true],
    ['parse', 'width:12px', 12],
    ['extractNumber', 'width:12px', 12],
    ['parseStrict', '1e3', 1000],
    ['parseFinite', '1.25', 1.25],
    ['parseSafeInteger', '12', 12],
    ['getInteger', -1.2, -2],
    ['getFraction', -1.25, 0.25]
  ])
    check(api[name](input), expected);
  check(api.extractNumber, api.parse);
  check(api.round(1.005, 2), 1.01);
  check(api.ceil(1.001, 2), 1.01);
  check(api.floor(-1.001, 2), -1.01);
  check(api.isInRange(3, 0, 5), true);
  check(api.isInRange(5, 0, 5, { includeMax: false }), false);
  check(api.roundTo(1.375, 0.25), 1.5);
  check(api.roundTo(-0.1, 1), -0);
  check(api.roundTo(1e308, 3e-308), 1e308);
  check(api.modulo(-Number.MIN_VALUE, 1), 1 - Number.EPSILON / 2);
  const unsupported = Object(1n);
  let forbiddenReads = 0;

  Object.defineProperty(unsupported, 'toString', {
    get() {
      forbiddenReads++;
      throw Error('BigInt box was coerced');
    }
  });
  check(api.parse(unsupported, false), false);
  check(
    api.parseFinite(
      {
        get toString() {
          forbiddenReads++;
          throw Error('safe parser converted input');
        }
      },
      null
    ),
    null
  );
  check(forbiddenReads, 0);
  let rejected = false;

  try {
    api.roundTo(1, 0);
  } catch (error) {
    rejected = error instanceof RangeError;
  }

  check(rejected, true);
  check(api.clamp(10, 0, 5), 5);
  check(api.isFinite('3'), false);
  check(api.isFinite(3), true);
  check(api.modulo(-1, 5), 4);

  let reads = 0;

  check(
    api.isClose(1, 1.1, {
      get absoluteTolerance() {
        reads++;

        return 0.5;
      },
      relativeTolerance: 0
    }),
    true
  );
  check(reads, 1);
  const failure = new Error('config failure');
  let caught;

  try {
    api.isClose(1, 1, {
      get relativeTolerance() {
        throw failure;
      }
    });
  } catch (error) {
    caught = error;
  }

  if (caught !== failure) throw Error('getter failure identity');
  if (typeof document !== 'undefined') {
    const frame = document.createElement('iframe');

    document.body.appendChild(frame);
    try {
      check(api.isOdd(new frame.contentWindow.Number(-3)), true);
      check(api.parseFinite(new frame.contentWindow.String('1.25')), 1.25);
    } finally {
      frame.remove();
    }

    check(api.isFinite(document.all), false);
    check(api.parse(document.all, 'missing'), 'missing');

    // HTMLAllCollection is an object even though typeof reports 'undefined'.
    // Use detached, empty documents so only our supported own keys are present.
    function hostOptions() {
      const detached = document.implementation.createHTMLDocument('');

      while (detached.firstChild) detached.firstChild.remove();
      const options = detached.all;

      check(typeof options, 'undefined');
      check(options === undefined, false);

      return options;
    }

    const rangeOptions = hostOptions();

    check(api.isInRange(10, 0, 10, rangeOptions), true);
    Object.defineProperty(rangeOptions, 'includeMax', { value: false });
    check(api.isInRange(10, 0, 10, rangeOptions), false);
    check(api.isInRange(0, 0, 10, rangeOptions), true);
    const closeOptions = hostOptions();

    check(api.isClose(0, 1, closeOptions), false);
    let hostReads = 0;

    Object.defineProperty(closeOptions, 'absoluteTolerance', {
      get() {
        check(this, closeOptions);
        hostReads++;

        return 2;
      }
    });
    check(api.isClose(0, 1, closeOptions), true);
    check(hostReads, 1);
    Object.defineProperty(closeOptions, 'relativeTolerance', {
      get() {
        throw failure;
      }
    });
    caught = undefined;
    try {
      api.isClose(1, 1, closeOptions);
    } catch (error) {
      caught = error;
    }

    check(caught, failure);
    Object.defineProperty(rangeOptions, 'unknown', {
      get() {
        throw Error('unknown option getter must not run');
      }
    });
    caught = undefined;
    try {
      api.isInRange(10, 0, 10, rangeOptions);
    } catch (error) {
      caught = error;
    }

    check(caught instanceof TypeError, true);
    const parseInput = hostOptions();
    let conversionReads = 0;
    let conversions = 0;

    Object.defineProperty(parseInput, 'toString', {
      configurable: true,
      get() {
        conversionReads++;

        return function () {
          check(this, parseInput);
          check(arguments.length, 0);
          conversions++;

          return '12.5';
        };
      }
    });
    for (const [name, expected] of [
      ['parse', 12.5],
      ['extractNumber', 12.5],
      ['parseStrict', 12.5],
      ['getInteger', 12],
      ['getFraction', 0.5]
    ])
      check(api[name](parseInput), expected);
    check(conversionReads, 5);
    check(conversions, 5);
    Object.defineProperty(parseInput, 'toString', {
      get() {
        throw failure;
      }
    });
    caught = undefined;
    try {
      api.parseStrict(parseInput);
    } catch (error) {
      caught = error;
    }

    check(caught, failure);
  }

  return true;
}

checkBrowserContract.example = [true, 125, null, 0.345];
module.exports = checkBrowserContract;
