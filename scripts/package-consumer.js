'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');

function run(command, args, cwd) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    timeout: 120000,
    maxBuffer: 10 * 1024 * 1024,
    env: { ...process.env, npm_config_update_notifier: 'false' }
  });

  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed (${result.status})\n${result.stdout}\n${result.stderr}`);
  }

  return result.stdout;
}

function npm(args, cwd) {
  // npm supplies its JS entry in scripts, which also avoids Windows .cmd spawning.
  if (process.env.npm_execpath && path.basename(process.env.npm_execpath) === 'npm-cli.js') {
    return run(process.execPath, [process.env.npm_execpath, ...args], cwd);
  }

  const sibling = path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js');

  if (fs.existsSync(sibling)) {
    return run(process.execPath, [sibling, ...args], cwd);
  }

  // Direct node --test invocation on Unix, outside an npm script.
  return run('npm', args, cwd);
}

function runNode(directory, source, esm = false) {
  const file = path.join(directory, esm ? 'consumer.mjs' : 'consumer.cjs');

  fs.writeFileSync(file, source);

  return run(process.execPath, [file], directory);
}

function suppliedTarball(args = process.argv.slice(2)) {
  const index = args.indexOf('--tarball');

  if (index >= 0) {
    if (!args[index + 1] || args[index + 1].startsWith('--')) throw new Error('--tarball requires a path');

    return path.resolve(args[index + 1]);
  }

  return process.env.GO_NUMBERS_TARBALL ? path.resolve(process.env.GO_NUMBERS_TARBALL) : undefined;
}

function checkTarball(tarball) {
  if (!fs.existsSync(tarball) || !fs.statSync(tarball).isFile())
    throw new Error('Supplied tarball does not exist: ' + tarball);
  const record = tarball + '.json';

  if (fs.existsSync(record)) {
    const metadata = JSON.parse(fs.readFileSync(record, 'utf8'));

    if (metadata.tarball && metadata.tarball !== path.basename(tarball))
      throw new Error('Supplied candidate record does not name the supplied tarball: ' + tarball);
    if (metadata.sha256 !== digest(tarball))
      throw new Error('Supplied tarball digest does not match its candidate record: ' + tarball);
  }

  return tarball;
}

function digest(tarball) {
  return require('node:crypto').createHash('sha256').update(fs.readFileSync(tarball)).digest('hex');
}

function assertOutsideOutput(archive, directory) {
  const output = path.resolve(directory);
  const resolvedOutput = path.join(fs.realpathSync(path.dirname(output)), path.basename(output));
  const separator = process.platform === 'win32' ? /[\\/]/ : '/';

  function assertOutside(file, boundary) {
    const relative = path.relative(boundary, file);

    if (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)) {
      throw new Error('Retained candidate must be outside the generated package directory: ' + output);
    }
  }

  for (const file of [archive, archive + '.json']) {
    assertOutside(file, output);
    let current = path.parse(file).root;
    const pending = file.slice(current.length).split(separator);
    let followed = 0;

    // realpath alone would skip a link target that enters the output and
    // then follows another link out. Replacing the output breaks that chain.
    while (pending.length) {
      const part = pending.shift();

      if (!part || part === '.') continue;
      current = path.join(current, part);
      assertOutside(current, resolvedOutput);
      const info = fs.lstatSync(current, { throwIfNoEntry: false });

      if (!info) break;
      if (!info.isSymbolicLink()) continue;
      if (++followed > 64) throw new Error('Too many symbolic links in retained candidate path: ' + file);
      const target = fs.readlinkSync(current);
      const targetRoot = path.parse(target).root;

      current = targetRoot || path.dirname(current);
      pending.unshift(...target.slice(targetRoot.length).split(separator));
    }
  }
}

function candidate(tarball = suppliedTarball(), { outsideOutput } = {}) {
  if (tarball) {
    if (outsideOutput) assertOutsideOutput(tarball, outsideOutput);

    return checkTarball(tarball);
  }

  run(process.execPath, [path.join(__dirname, 'pack-package.js')], root);

  return path.join(
    root,
    'artifacts',
    require('../package.json').name + '-' + require('../package.json').version + '.tgz'
  );
}

function transferredCandidate(archive) {
  const sidecar = archive + '.json';

  if (!fs.lstatSync(sidecar, { throwIfNoEntry: false })?.isFile()) {
    throw new Error('Transferred candidate is missing its digest record: ' + sidecar);
  }

  if (!fs.lstatSync(archive, { throwIfNoEntry: false })?.isFile()) {
    throw new Error('Supplied tarball does not exist: ' + archive);
  }

  const entries = fs.readdirSync(path.dirname(archive)).filter((file) => /\.tgz(?:\.json)?$/i.test(file));

  if (entries.length !== 2) throw new Error('Expected exactly one archive and matching digest record');
  let metadata;

  try {
    metadata = JSON.parse(fs.readFileSync(sidecar, 'utf8'));
  } catch (error) {
    throw new Error('Malformed transferred candidate digest record: ' + sidecar, { cause: error });
  }

  if (
    metadata?.tarball !== path.basename(archive) ||
    typeof metadata.sha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(metadata.sha256)
  ) {
    throw new Error('Malformed transferred candidate digest record: ' + sidecar);
  }

  const sha256 = digest(archive);

  if (metadata.sha256 !== sha256) {
    throw new Error('Supplied tarball digest does not match its candidate record: ' + archive);
  }

  return { archive, sha256 };
}

/** Install the exact candidate; an explicit missing candidate never triggers packing. */
function withPackedPackage(callback, tarball = suppliedTarball(), { requireDigest = false } = {}) {
  const selected = requireDigest ? transferredCandidate(tarball) : { archive: candidate(tarball) };
  const { archive, sha256 = digest(archive) } = selected;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'go-numbers-consumer-'));
  let failed = false;
  let failure;
  let result;

  try {
    fs.writeFileSync(
      path.join(directory, 'package.json'),
      JSON.stringify({ name: 'go-numbers-consumer', private: true })
    );
    npm(
      ['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', '--package-lock=false', archive],
      directory
    );
    assertDigest();
    const installed = path.join(directory, 'node_modules/go-numbers');
    const files = [];

    function collect(relative = '') {
      for (const entry of fs.readdirSync(path.join(installed, relative), { withFileTypes: true })) {
        const name = relative ? relative + '/' + entry.name : entry.name;

        if (entry.isDirectory()) collect(name);
        else files.push({ path: name });
      }
    }

    collect();
    console.log('Candidate SHA-256: ' + sha256);
    result = callback({ directory, manifest: { files }, tarball: archive, sha256 });
    assertDigest();
  } catch (error) {
    failed = true;
    failure = error;
  }

  try {
    fs.rmSync(directory, { recursive: true, force: true });
  } catch (cleanupError) {
    if (failed) {
      throw new AggregateError(
        [failure, cleanupError],
        'Installed consumer verification and cleanup failed; temporary consumer retained at ' + directory,
        { cause: cleanupError }
      );
    }

    throw new Error('Installed consumer cleanup failed; temporary consumer retained at ' + directory, {
      cause: cleanupError
    });
  }

  if (failed) {
    throw failure;
  }

  return result;
  function assertDigest() {
    if (digest(archive) !== sha256) throw new Error('Supplied tarball changed during verification: ' + archive);
  }
}

module.exports = { withPackedPackage, runNode, run, npm, suppliedTarball, checkTarball, candidate, digest };
