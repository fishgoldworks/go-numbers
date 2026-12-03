'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { before, after, test } = require('node:test');
const { chromium, firefox, webkit } = require('playwright');
const contract = require('./browser-contract.cjs');
const directory = process.env.GO_BROWSER_PACKAGE || path.resolve(__dirname, '../package');
const filenames = ['go-numbers.js', 'go-numbers.min.js'];
let server;
let address;

before(async () => {
  const metadata = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'));
  const example = require('./browser-example.cjs').browserExample(
    fs.readFileSync(path.join(directory, 'README.md'), 'utf8'),
    metadata
  );
  const scripts = new Map(
    filenames.map((name) => ['/dist/' + name, fs.readFileSync(path.join(directory, 'dist', name))])
  );

  server = http.createServer((request, response) => {
    if (scripts.has(request.url)) {
      response.setHeader('Content-Type', 'text/javascript');
      response.end(scripts.get(request.url));
    } else if (request.url === '/' || request.url.startsWith('/example/')) {
      response.setHeader('Content-Type', 'text/html');
      response.end(
        '<!doctype html><html><head><base href="/"></head><body>' +
          (request.url.startsWith('/example/')
            ? example.replace('./dist/go-numbers.min.js', './dist/' + request.url.split('/').pop())
            : '') +
          '</body></html>'
      );
    } else {
      response.writeHead(404);
      response.end();
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  address = 'http://127.0.0.1:' + server.address().port;
});
after(async () => {
  if (server) await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
});
async function isolate(page, errors) {
  await page.route('**/*', async (route) => {
    if (new URL(route.request().url()).origin === address) await route.continue();
    else {
      errors.push('External request blocked: ' + route.request().url());
      await route.abort();
    }
  });
}

for (const [name, engine] of Object.entries({ chromium, firefox, webkit })) {
  test(name + ': standalone bundles and documented script-tag example', async (t) => {
    const browser = await engine.launch();

    t.diagnostic(name + ' ' + browser.version());
    try {
      for (const filename of filenames)
        for (const profile of [
          'native',
          'no-bigint',
          'no-symbol',
          'no-proxy',
          'no-collections',
          'no-bigint-views',
          'combined',
          'brand-fallback-combined'
        ])
          await t.test(filename + ': optional capabilities ' + profile, async () => {
            const page = await browser.newPage();

            try {
              const errors = [];

              page.on('pageerror', (error) => errors.push(error.message));
              await isolate(page, errors);
              await page.goto(address);
              assert.equal(
                await page.evaluate(
                  ({ state, source, contractSource }) => {
                    const document = globalThis.document;

                    // Playwright itself requires collections. Keep them absent
                    // for the entire bundle/contract, then restore before its
                    // transport serialises the result or an original error.
                    const restore = [];

                    function replace(target, key, value, remove = false) {
                      const descriptor = Object.getOwnPropertyDescriptor(target, key);

                      restore.push(() => {
                        if (descriptor) {
                          Object.defineProperty(target, key, descriptor);
                        } else {
                          delete target[key];
                        }
                      });

                      if (remove) {
                        delete target[key];
                      } else {
                        target[key] = value;
                      }
                    }

                    try {
                      const combined = state === 'combined' || state === 'brand-fallback-combined';

                      if (state === 'brand-fallback-combined') {
                        const prototype = Object.getPrototypeOf(0n);

                        replace(prototype, 'valueOf', undefined, true);
                        replace(prototype, 'toString', undefined, true);
                      }

                      if (state === 'no-bigint' || combined) {
                        replace(globalThis, 'BigInt', undefined);
                      }

                      if (state === 'no-symbol' || combined) {
                        replace(globalThis, 'Symbol', undefined);
                      }

                      if (state === 'no-proxy' || combined) {
                        replace(globalThis, 'Proxy', undefined);
                      }

                      if (state === 'no-collections' || combined) {
                        for (const key of ['Map', 'Set', 'WeakMap', 'WeakSet']) {
                          replace(globalThis, key, undefined);
                        }
                      }

                      if (state === 'no-bigint-views' || combined) {
                        replace(globalThis, 'BigInt64Array', undefined);
                        replace(globalThis, 'BigUint64Array', undefined);
                        for (const key of ['getBigInt64', 'getBigUint64', 'setBigInt64', 'setBigUint64']) {
                          replace(DataView.prototype, key, undefined);
                        }
                      }

                      replace(globalThis, 'module', null);

                      const script = document.createElement('script');

                      script.textContent = source;
                      document.head.appendChild(script);

                      // Both strings come from the trusted candidate/test files.
                      const verify = (0, eval)('(' + contractSource + ')');

                      return verify(globalThis.goNumbers, document);
                    } finally {
                      for (let index = restore.length - 1; index >= 0; index--) {
                        restore[index]();
                      }
                    }
                  },
                  {
                    state: profile,
                    source: fs.readFileSync(path.join(directory, 'dist', filename), 'utf8'),
                    contractSource: contract.toString()
                  }
                ),
                true
              );
              assert.deepEqual(errors, []);
            } finally {
              await page.close();
            }
          });
      for (const filename of filenames)
        for (const profile of ['undefined', 'deleted', 'accessors', 'unavailable'])
          await t.test(filename + ': BigInt brand methods ' + profile, async () => {
            const page = await browser.newPage();

            try {
              const errors = [];

              page.on('pageerror', (error) => errors.push(error.message));
              await isolate(page, errors);
              await page.addInitScript((state) => {
                const box = Object(9007199254740993n);

                globalThis.forbiddenBigIntReads = 0;
                const fail = () => {
                  globalThis.forbiddenBigIntReads++;
                  throw new Error('BigInt conversion hook or tag was read');
                };

                Object.defineProperties(box, {
                  toString: { get: fail },
                  [Symbol.toStringTag]: { get: fail }
                });
                globalThis.retainedBigIntBox = box;
                for (const key of ['valueOf', 'toString']) {
                  if (state === 'deleted' || state === 'unavailable') delete BigInt.prototype[key];
                  else if (state === 'accessors') Object.defineProperty(BigInt.prototype, key, { get: fail });
                  else BigInt.prototype[key] = undefined;
                }

                if (state === 'unavailable') delete BigInt.prototype.toLocaleString;
              }, profile);
              await page.goto(address);
              await page.addScriptTag({ url: address + '/dist/' + filename });
              if (profile !== 'unavailable') {
                assert.equal(await page.evaluate('(' + contract.toString() + ')(goNumbers, document)'), true);
                assert.equal(
                  await page.evaluate(() => globalThis.goNumbers.parse(globalThis.retainedBigIntBox, 'missing')),
                  'missing'
                );
              } else {
                assert.deepEqual(
                  await page.evaluate(() => {
                    const api = globalThis.goNumbers;
                    let failures = 0;

                    for (const name of ['parse', 'parseStrict', 'extractNumber', 'getInteger', 'getFraction']) {
                      for (const value of [globalThis.retainedBigIntBox, { toString: () => '12.5' }]) {
                        try {
                          api[name](value);
                        } catch (error) {
                          if (error instanceof TypeError) failures++;
                          else throw error;
                        }
                      }
                    }

                    return [
                      failures,
                      api.parseStrict(new Number(12.5)),
                      api.parseFinite('12.5'),
                      api.parseSafeInteger('12'),
                      api.isInRange(1, 0, 2),
                      api.isClose(1, 1),
                      api.roundTo(0.15, 0.1),
                      api.modulo(-1, 5)
                    ];
                  }),
                  [10, 12.5, 12.5, 12, true, true, 0.2, 4]
                );
              }

              assert.equal(await page.evaluate(() => globalThis.forbiddenBigIntReads), 0);
              assert.deepEqual(errors, []);
            } finally {
              await page.close();
            }
          });
      for (const filename of filenames)
        await t.test('README example: ' + filename, async () => {
          const page = await browser.newPage();

          try {
            const errors = [];

            page.on('pageerror', (error) => errors.push(error.message));
            await isolate(page, errors);
            await page.goto(address + '/example/' + filename);
            assert.deepEqual(errors, []);
            assert.deepEqual(await page.evaluate('result'), contract.example);
          } finally {
            await page.close();
          }
        });
    } finally {
      await browser.close();
    }
  });
}
