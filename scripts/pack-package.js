'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { build } = require('./build');
const { npm, digest } = require('./package-consumer');
const { root } = require('./package-layout');

async function pack() {
  const directory = await build();
  const destination = path.join(root, 'artifacts');

  fs.mkdirSync(destination, { recursive: true });
  const staged = fs.mkdtempSync(path.join(destination, '.pack-'));
  const output = path.join(staged, 'output');
  const previous = path.join(staged, 'previous');
  const saved = [];
  const installed = [];
  let keepRecovery = false;
  let failed = false;
  let failure;
  let tarball;
  let record;

  try {
    fs.mkdirSync(output);
    fs.mkdirSync(previous);
    const metadata = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'));
    const filename = metadata.name.replace(/^@/, '').replace(/\//g, '-') + '-' + metadata.version + '.tgz';
    const reports = JSON.parse(
      npm(['pack', '--ignore-scripts', '--dry-run=false', '--json', '--pack-destination', output], directory)
    );

    if (!Array.isArray(reports) || reports.length !== 1 || reports[0]?.filename !== filename)
      throw new Error('npm pack must report exactly one fresh archive: ' + filename);
    const packed = path.join(output, filename);

    if (!fs.lstatSync(packed).isFile()) throw new Error('Packed archive must be a regular file: ' + packed);
    tarball = path.join(destination, filename);
    record = { tarball: filename, sha256: digest(packed) };
    fs.writeFileSync(packed + '.json', JSON.stringify(record, null, 2) + '\n');
    // Two files cannot be replaced atomically. Retain both previous files until
    // the new pair is installed, and restore them on ordinary filesystem errors.
    const names = [filename, filename + '.json'];

    for (const name of names) {
      const target = path.join(destination, name);
      let stat;

      try {
        stat = fs.lstatSync(target);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }

      if (stat) {
        if (!stat.isFile()) throw new Error('Candidate target must be a regular file: ' + target);
        fs.renameSync(target, path.join(previous, name));
        saved.push(name);
      }
    }

    for (const name of names) {
      fs.renameSync(path.join(output, name), path.join(destination, name));
      installed.push(name);
    }
  } catch (error) {
    failed = true;
    failure = error;
    const recoveryErrors = [];

    for (const name of installed.reverse()) {
      try {
        fs.unlinkSync(path.join(destination, name));
      } catch (recoveryError) {
        recoveryErrors.push(recoveryError);
      }
    }

    for (const name of saved.reverse()) {
      try {
        fs.renameSync(path.join(previous, name), path.join(destination, name));
      } catch (recoveryError) {
        recoveryErrors.push(recoveryError);
      }
    }

    if (recoveryErrors.length) {
      keepRecovery = true;
      failure = new AggregateError(
        [error, ...recoveryErrors],
        'Candidate rollback failed; recovery files retained at ' + staged
      );
    }
  }

  if (!keepRecovery) {
    try {
      fs.rmSync(staged, { recursive: true, force: true });
    } catch (cleanupError) {
      if (failed)
        failure = new AggregateError([failure, cleanupError], 'Packing and staging cleanup failed at ' + staged);
      else
        console.warn(
          'Candidate installed at ' + tarball + '; staging cleanup failed at ' + staged + ': ' + String(cleanupError)
        );
    }
  }

  if (failed) throw failure;
  console.log(JSON.stringify(record));

  return tarball;
}

if (require.main === module)
  pack().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
module.exports = { pack };
