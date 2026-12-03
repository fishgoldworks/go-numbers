'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');
const { digest } = require('../scripts/package-consumer');
const filename = require.resolve('../scripts/pack-package');
const localRequire = createRequire(filename);
const metadata = require('../package.json');
const archiveName = metadata.name + '-' + metadata.version + '.tgz';
const npmCli = process.env.npm_execpath || path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js');

function npm(args, cwd, extraEnv = {}) {
  const result = spawnSync(process.execPath, [npmCli, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 30000,
    env: { ...process.env, ...extraEnv }
  });

  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);

  return result.stdout;
}

async function fixture(check) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'go-numbers-packing-'));
  const built = path.join(directory, 'package');
  const destination = path.join(directory, 'artifacts');

  fs.mkdirSync(built);
  fs.mkdirSync(destination);
  fs.writeFileSync(
    path.join(built, 'package.json'),
    JSON.stringify({ name: metadata.name, version: metadata.version })
  );
  fs.writeFileSync(path.join(built, 'index.js'), "module.exports = 'new candidate';\n");
  const tarball = path.join(destination, archiveName);
  const oldArchive = Buffer.from('retained previous candidate');
  const oldRecord = JSON.stringify({ tarball: archiveName, sha256: 'previous candidate record' });

  fs.writeFileSync(tarball, oldArchive);
  fs.writeFileSync(tarball + '.json', oldRecord);
  fs.writeFileSync(path.join(destination, 'unrelated.txt'), 'retained artifact');
  const warnings = [];

  function load(overrides = {}) {
    const module = { exports: {} };
    const wrapper = vm.runInThisContext(
      '(function(require,module,exports,console){' + fs.readFileSync(filename, 'utf8') + '\n})',
      { filename }
    );
    const requireDependency = (id) => {
      if (id === 'node:fs') {
        return overrides.fs || fs;
      }

      if (id === './build') {
        return { build: async () => built };
      }

      if (id === './package-layout') {
        return { root: directory };
      }

      if (id === './package-consumer') {
        return { npm: overrides.npm || npm, digest };
      }

      return localRequire(id);
    };

    wrapper(requireDependency, module, module.exports, {
      log() {},
      warn: (message) => warnings.push(message),
      error() {}
    });

    return module.exports.pack;
  }

  function unchanged() {
    assert.deepEqual(fs.readFileSync(tarball), oldArchive);
    assert.equal(fs.readFileSync(tarball + '.json', 'utf8'), oldRecord);
    assert.equal(fs.readFileSync(path.join(destination, 'unrelated.txt'), 'utf8'), 'retained artifact');
  }

  try {
    return await check({ directory, built, destination, tarball, load, unchanged, warnings });
  } finally {
    assert.equal(path.dirname(path.resolve(directory)), path.resolve(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('go-numbers-packing-'));
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

test('packing creates fresh bytes even when npm dry-run is inherited', async () => {
  await fixture(async ({ directory, built, destination, tarball, load }) => {
    // A real older npm archive makes a false successful reuse observable.
    npm(['pack', '--ignore-scripts', '--dry-run=false', '--json', '--pack-destination', destination], built);
    const previous = digest(tarball);

    fs.writeFileSync(path.join(built, 'index.js'), "module.exports = 'fresh candidate';\n");
    const packed = await load({ npm: (args, cwd) => npm(args, cwd, { npm_config_dry_run: 'true' }) })();

    assert.equal(packed, tarball);
    assert.notEqual(digest(packed), previous, 'a successful pack must not reuse the older archive');
    const record = JSON.parse(fs.readFileSync(packed + '.json', 'utf8'));

    assert.deepEqual(record, { tarball: archiveName, sha256: digest(packed) });
    const consumer = path.join(directory, 'consumer');

    fs.mkdirSync(consumer);
    fs.writeFileSync(path.join(consumer, 'package.json'), '{"private":true}');
    npm(
      ['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', '--package-lock=false', packed],
      consumer
    );
    assert.equal(require(path.join(consumer, 'node_modules/go-numbers')), 'fresh candidate');
    assert.equal(fs.readFileSync(path.join(destination, 'unrelated.txt'), 'utf8'), 'retained artifact');
  });
});

test('packing preserves the previous archive and record if record staging fails', async () => {
  await fixture(async ({ load, unchanged }) => {
    const failure = new Error('record write denied');
    const io = {
      ...fs,
      writeFileSync(target, ...args) {
        if (target.endsWith('.tgz.json')) throw failure;

        return fs.writeFileSync(target, ...args);
      }
    };

    await assert.rejects(load({ fs: io }), (error) => error === failure);
    unchanged();
  });
});

test('packing creates the first candidate without previous files', async () => {
  await fixture(async ({ destination, tarball, load }) => {
    fs.unlinkSync(tarball);
    fs.unlinkSync(tarball + '.json');
    assert.equal(await load()(), tarball);
    assert.equal(JSON.parse(fs.readFileSync(tarball + '.json', 'utf8')).sha256, digest(tarball));
    assert.deepEqual(fs.readdirSync(destination).sort(), [archiveName, archiveName + '.json', 'unrelated.txt'].sort());
  });
});

test('packing rejects a successful npm report with no fresh archive', async () => {
  await fixture(async ({ load, unchanged }) => {
    const report = () => JSON.stringify([{ filename: archiveName }]);

    await assert.rejects(load({ npm: report }));
    unchanged();
  });
});

test('packing restores both previous files when installing the second file fails', async () => {
  await fixture(async ({ destination, load, unchanged }) => {
    const failure = new Error('record activation denied');
    const io = {
      ...fs,
      renameSync(from, to) {
        if (from.endsWith('.tgz.json') && path.dirname(from).endsWith('output') && path.dirname(to) === destination)
          throw failure;

        return fs.renameSync(from, to);
      }
    };

    await assert.rejects(load({ fs: io }), (error) => error === failure);
    unchanged();
    assert.deepEqual(fs.readdirSync(destination).sort(), [archiveName, archiveName + '.json', 'unrelated.txt'].sort());
  });
});

test('packing retains recovery files and both errors when rollback fails', async () => {
  await fixture(async ({ destination, load }) => {
    const activation = new Error('record activation denied');
    const restoration = new Error('archive restoration denied');
    const io = {
      ...fs,
      renameSync(from, to) {
        if (from.endsWith('.tgz.json') && path.dirname(from).endsWith('output') && path.dirname(to) === destination)
          throw activation;
        if (path.dirname(from).endsWith('previous') && from.endsWith('.tgz')) throw restoration;

        return fs.renameSync(from, to);
      }
    };

    await assert.rejects(load({ fs: io }), (error) => {
      assert.deepEqual(error.errors, [activation, restoration]);
      assert.match(error.message, /retained at/);

      return true;
    });
    const stage = fs.readdirSync(destination).find((name) => name.startsWith('.pack-'));

    assert.ok(stage, 'a failed rollback must retain the previous bytes');
    assert.equal(
      fs.readFileSync(path.join(destination, stage, 'previous', archiveName), 'utf8'),
      'retained previous candidate'
    );
  });
});

test('packing does not replace a directory occupying a candidate target', async () => {
  await fixture(async ({ tarball, load }) => {
    fs.unlinkSync(tarball + '.json');
    fs.mkdirSync(tarball + '.json');
    fs.writeFileSync(path.join(tarball + '.json', 'keep.txt'), 'user data');
    await assert.rejects(load(), /regular file/);
    assert.equal(fs.readFileSync(tarball, 'utf8'), 'retained previous candidate');
    assert.equal(fs.readFileSync(path.join(tarball + '.json', 'keep.txt'), 'utf8'), 'user data');
  });
});

test('packing cleanup failure after activation reports the retained stage without failing the candidate', async () => {
  await fixture(async ({ tarball, load, warnings }) => {
    const cleanup = new Error('stage cleanup denied');
    const io = {
      ...fs,
      rmSync(target, ...args) {
        if (path.basename(target).startsWith('.pack-')) throw cleanup;

        return fs.rmSync(target, ...args);
      }
    };

    assert.equal(await load({ fs: io })(), tarball);
    assert.equal(JSON.parse(fs.readFileSync(tarball + '.json', 'utf8')).sha256, digest(tarball));
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /stage cleanup denied/);
    assert.match(warnings[0], /\.pack-/);
  });
});

test('packing preserves a falsy failure alongside a staging cleanup failure', async () => {
  await fixture(async ({ load, unchanged }) => {
    const cleanup = new Error('stage cleanup denied');
    const io = {
      ...fs,
      rmSync() {
        throw cleanup;
      }
    };

    await assert.rejects(
      load({
        fs: io,
        npm() {
          throw undefined;
        }
      }),
      (error) => {
        assert.deepEqual(error.errors, [undefined, cleanup]);

        return true;
      }
    );
    unchanged();
  });
});

for (const failure of [undefined, null, false, 0, '']) {
  test('packing preserves a thrown ' + String(failure) + ' value and the previous candidate', async () => {
    await fixture(async ({ load, unchanged }) => {
      let rejected = false;

      try {
        await load({
          npm() {
            throw failure;
          }
        })();
      } catch (error) {
        rejected = true;
        assert.equal(error, failure);
      }

      assert.equal(rejected, true);
      unchanged();
    });
  });
}
