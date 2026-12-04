'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');
const { withPackedPackage, npm, digest } = require('../scripts/package-consumer');
const root = path.resolve(__dirname, '..');

for (const kind of ['metadata', 'licence']) {
  test('standalone package checks reject installed ' + kind + ' corruption', { timeout: 90000 }, () => {
    withPackedPackage(({ directory }) => {
      const installed = path.join(directory, 'node_modules/go-numbers');

      if (kind === 'metadata') {
        const file = path.join(installed, 'package.json');
        const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));

        manifest.license = 'UNLICENSED';
        manifest.keywords = [];
        manifest.engines.node = '>=8.1.0';
        manifest.sideEffects = false;
        fs.writeFileSync(file, JSON.stringify(manifest, null, 2) + '\n');
      } else {
        fs.writeFileSync(path.join(installed, 'LICENSE.md'), 'Copyright notice removed from installed package\n');
      }

      const report = JSON.parse(
        npm(['pack', '--ignore-scripts', '--json', '--pack-destination', directory], installed)
      );

      assert.equal(report.length, 1);
      const archive = path.join(directory, report[0].filename);

      fs.writeFileSync(archive + '.json', JSON.stringify({ tarball: path.basename(archive), sha256: digest(archive) }));
      const run = spawnSync(process.execPath, ['scripts/test-package.js', '--tarball', archive], {
        cwd: root,
        encoding: 'utf8',
        timeout: 60000,
        maxBuffer: 4 * 1024 * 1024,
        env: { ...process.env }
      });

      assert.ifError(run.error);
      assert.notEqual(run.status, 0, 'A successful checkout check must not validate corrupted installed ' + kind);
      assert.match(run.stdout + run.stderr, kind === 'metadata' ? /Installed consumer manifest/ : /Installed licence/);
    });
  });
}
