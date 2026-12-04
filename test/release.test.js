'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { build } = require('../scripts/build');
const { consumerFiles } = require('../scripts/package-layout');
const root = path.resolve(__dirname, '..');

async function fixture(check) {
  // A .tmp ancestor must not exclude the maintained files inside this project.
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'go-numbers-release-'));
  const directory = path.join(temporary, '.tmp', 'project');

  fs.mkdirSync(directory, { recursive: true });
  try {
    for (const file of new Set([...consumerFiles, 'src', 'package.json', 'scripts'])) {
      fs.mkdirSync(path.dirname(path.join(directory, file)), { recursive: true });
      fs.cpSync(path.join(root, file), path.join(directory, file), { recursive: true });
    }

    return await check(directory);
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}

test('build excludes nested experiments while preserving their source files', async () => {
  await fixture(async (directory) => {
    for (const relative of ['src/temp/probe.js', 'src/internal/.tmp/probe.d.ts']) {
      fs.mkdirSync(path.dirname(path.join(directory, relative)), { recursive: true });
      fs.writeFileSync(path.join(directory, relative), 'local experiment');
    }

    await build(directory);
    for (const relative of ['src/temp/probe.js', 'src/internal/.tmp/probe.d.ts']) {
      assert.equal(fs.existsSync(path.join(directory, 'package', relative)), false, relative + ' was shipped');
      assert.equal(fs.readFileSync(path.join(directory, relative), 'utf8'), 'local experiment');
    }

    assert.equal(require(path.join(directory, 'package/index.js')).roundTo(1.375, 0.25), 1.5);
  });
});

test('build regenerates stale documentation from the maintained templates', async () => {
  await fixture(async (directory) => {
    fs.writeFileSync(path.join(directory, 'README.md'), 'stale README');
    await build(directory);
    const readme = fs.readFileSync(path.join(directory, 'package/README.md'), 'utf8');

    assert.match(readme, /# Go Numbers/);
    assert.equal(readme, fs.readFileSync(path.join(root, 'README.md'), 'utf8'));
  });
});

test('build rejects experiments imported into a browser bundle before replacing output', async () => {
  await fixture(async (directory) => {
    fs.mkdirSync(path.join(directory, 'src/temp'));
    fs.writeFileSync(path.join(directory, 'src/temp/secret.js'), "globalThis.experimentalMarker = 'private data';");
    fs.appendFileSync(path.join(directory, 'index.js'), "\nrequire('./src/temp/secret');\n");
    fs.mkdirSync(path.join(directory, 'package'));
    fs.writeFileSync(path.join(directory, 'package/previous.txt'), 'previous complete output');
    await assert.rejects(() => build(directory), /Reserved experiment directory/);
    assert.equal(fs.readFileSync(path.join(directory, 'package/previous.txt'), 'utf8'), 'previous complete output');
    delete globalThis.experimentalMarker;
  });
});

test('the browser command rejects a mismatched candidate record before installing', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'go-numbers-browser-record-'));

  try {
    const tarball = path.join(directory, 'candidate.tgz');

    fs.writeFileSync(tarball, 'not an archive');
    fs.writeFileSync(tarball + '.json', JSON.stringify({ sha256: 'incorrect' }));
    const result = require('node:child_process').spawnSync(
      process.execPath,
      ['scripts/test-browser-distribution.cjs', '--tarball', tarball],
      { cwd: root, encoding: 'utf8', timeout: 30000 }
    );

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /digest does not match/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('browser README validation rejects wrong-version links and script URLs', () => {
  const { browserExample } = require('../scripts/browser-example.cjs');
  const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
  const metadata = require('../package.json');
  const prefix = 'https://cdn.jsdelivr.net/npm/go-numbers@' + metadata.version + '/';

  assert.ok(browserExample(readme, metadata).includes('./dist/go-numbers.min.js'));
  assert.throws(
    () =>
      browserExample(
        readme.replace(prefix, prefix.replace(metadata.version, metadata.version + '-wrong-version')),
        metadata
      ),
    /Incorrect candidate CDN link/
  );
  assert.throws(
    () => browserExample(readme.replace('<script src="' + prefix, '<script src="https://example.invalid/'), metadata),
    /exact candidate/
  );
});

test('the browser command honours an explicitly supplied environment candidate', () => {
  const result = require('node:child_process').spawnSync(process.execPath, ['scripts/test-browser-distribution.cjs'], {
    cwd: root,
    encoding: 'utf8',
    timeout: 30000,
    env: { ...process.env, GO_NUMBERS_TARBALL: path.join(os.tmpdir(), 'absent-go-numbers-candidate.tgz') }
  });

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Supplied tarball does not exist/);
});

for (const variant of ['direct path', 'directory alias', 'link chain through output', 'external hard link']) {
  test('the verifier checks a retained archive reached by ' + variant, async () => {
    await fixture(async (directory) => {
      const output = path.join(directory, 'package');
      const outside = path.join(directory, 'outside');
      const probe = path.join(directory, 'npm-cli.js');

      fs.mkdirSync(output);
      fs.mkdirSync(outside);
      fs.writeFileSync(probe, "console.error('NPM_STARTED'); process.exit(79);\n");
      const env = { ...process.env };

      for (const name of Object.keys(env)) if (name.toLowerCase() === 'npm_execpath') delete env[name];
      env.npm_execpath = probe;
      const original = path.join(variant === 'link chain through output' ? outside : output, 'candidate.tgz');
      const bytes = 'retained archive fixture';

      fs.writeFileSync(original, bytes);
      fs.writeFileSync(
        original + '.json',
        JSON.stringify({ tarball: 'candidate.tgz', sha256: require('../scripts/package-consumer').digest(original) })
      );
      const record = fs.readFileSync(original + '.json');
      const alias = path.join(directory, 'alias');
      let retained = original;

      if (variant === 'directory alias') {
        fs.symlinkSync(output, alias, 'junction');
        retained = path.join(alias, 'candidate.tgz');
      } else if (variant === 'link chain through output') {
        fs.symlinkSync(outside, path.join(output, 'forward'), 'junction');
        fs.symlinkSync(path.join(output, 'forward'), alias, 'junction');
        retained = path.join(alias, 'candidate.tgz');
      } else if (variant === 'external hard link') {
        retained = path.join(outside, 'candidate.tgz');
        fs.linkSync(original, retained);
      }

      const args = ['scripts/verify.js'];

      if (variant === 'direct path') args.push('--tarball', retained);
      else env.GO_NUMBERS_TARBALL = retained;
      const result = require('node:child_process').spawnSync(process.execPath, args, {
        cwd: directory,
        env,
        encoding: 'utf8',
        timeout: 30000
      });

      assert.ifError(result.error);
      assert.notEqual(result.status, 0);
      if (variant === 'external hard link') {
        assert.match(result.stderr, /NPM_STARTED/);
      } else {
        assert.match(result.stderr, /outside the generated package directory/);
        assert.doesNotMatch(result.stdout + result.stderr, /NPM_STARTED/);
      }

      assert.equal(fs.readFileSync(original, 'utf8'), bytes);
      assert.deepEqual(fs.readFileSync(original + '.json'), record);
    });
  });
}

test('the verifier prepares the supplied archive before checks in fresh or stale workspaces', async () => {
  const { candidate, digest } = require('../scripts/package-consumer');
  const archive = candidate();
  const expectedDigest = digest(archive);
  const npmCli =
    process.env.npm_execpath || path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js');

  await fixture(async (directory) => {
    // If the verifier rebuilds from source instead of preparing the archive,
    // this deliberately unusable source entry makes that regression visible.
    fs.writeFileSync(path.join(directory, 'index.js'), "throw new Error('source must not be rebuilt');\n");
    const probe = path.join(directory, 'npm-probe.cjs');

    fs.writeFileSync(
      probe,
      [
        "const fs = require('node:fs'), path = require('node:path');",
        "if (process.argv[2] === 'install') {",
        "  const r = require('node:child_process').spawnSync(process.execPath, [process.env.REAL_NPM_CLI, ...process.argv.slice(2)], { stdio: 'inherit' });",
        '  if (r.error) throw r.error;',
        '  process.exit(r.status ?? 1);',
        '}',
        "if (!fs.existsSync(path.join(process.cwd(), 'package/index.js'))) process.exit(74);",
        "const api = require(path.join(process.cwd(), 'package/index.js'));",
        'if (api.parseStrict("12.5") !== 12.5) process.exit(75);',
        '// Stop at the first validation stage; only archive preparation is under test.',
        'process.exit(73);'
      ].join('\n')
    );
    for (const stale of [false, true]) {
      if (stale) {
        fs.mkdirSync(path.join(directory, 'package'), { recursive: true });
        fs.writeFileSync(path.join(directory, 'package/index.js'), "throw new Error('stale package used');\n");
      }

      // Windows treats environment names case-insensitively. Remove inherited
      // spellings before adding the probe so child_process cannot prefer a real
      // NPM_EXECPATH over our lower-case npm_execpath in a plain environment map.
      const env = { ...process.env, NPM_EXECPATH: npmCli, REAL_NPM_CLI: npmCli };

      for (const name of Object.keys(env)) if (name.toLowerCase() === 'npm_execpath') delete env[name];
      env.npm_execpath = probe;
      const result = require('node:child_process').spawnSync(
        process.execPath,
        ['scripts/verify.js', '--tarball', archive],
        { cwd: directory, encoding: 'utf8', timeout: 30000, env }
      );

      assert.ifError(result.error);
      assert.equal(result.status, 73, `${stale ? 'stale' : 'fresh'} workspace\n${result.stdout}\n${result.stderr}`);
      assert.equal(digest(archive), expectedDigest, 'the supplied archive must not be replaced');
    }
  });
});

test('the transferred TypeScript gate requires a unique producer digest before installing', async () => {
  const { candidate, digest, withPackedPackage } = require('../scripts/package-consumer');
  const original = candidate();
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'go-numbers-transferred-types-'));

  try {
    const archive = path.join(directory, path.basename(original));
    const sidecar = archive + '.json';

    fs.copyFileSync(original, archive);
    const sha256 = digest(archive);
    const record = JSON.stringify({ tarball: path.basename(archive), sha256 });
    const check = (callback) => withPackedPackage(callback, archive, { requireDigest: true });
    const unexpected = () => assert.fail('Unverified archive reached the TypeScript checks');

    assert.throws(() => check(unexpected), /missing.*digest record/);
    for (const invalid of ['{', JSON.stringify({ sha256 }), JSON.stringify({ tarball: path.basename(archive) })]) {
      fs.writeFileSync(sidecar, invalid);
      assert.throws(() => check(unexpected), /Malformed.*digest record/);
    }

    fs.writeFileSync(sidecar, record.replace(sha256, '0'.repeat(64)));
    assert.throws(() => check(unexpected), /digest does not match/);
    fs.writeFileSync(sidecar, record);
    for (const extra of ['other.tgz', 'other.tgz.json']) {
      const file = path.join(directory, extra);

      fs.writeFileSync(file, 'ambiguous delivery');
      assert.throws(() => check(unexpected), /exactly one archive and matching digest record/);
      fs.unlinkSync(file);
    }

    check((installed) => {
      assert.equal(installed.tarball, archive);
      assert.equal(installed.sha256, sha256);
      assert.equal(require(path.join(installed.directory, 'node_modules', 'go-numbers')).parseStrict('12.5'), 12.5);
    });
    assert.throws(
      () => check(() => fs.appendFileSync(archive, 'changed after install')),
      /changed during verification/
    );
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
