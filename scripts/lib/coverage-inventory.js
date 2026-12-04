'use strict';

const fs = require('node:fs');
const path = require('node:path');

function assertCoverageInventory(report, root) {
  const start = report.lastIndexOf('# start of coverage report');
  const end = start < 0 ? -1 : report.indexOf('# end of coverage report', start);

  if (start < 0 || end < 0) throw new Error('Missing or malformed coverage report.');
  const covered = new Set();
  const directories = [];

  for (const line of report.slice(start, end).split(/\r?\n/)) {
    const match = /^#( +)([^|]+?)\s+\|([^|]*)\|([^|]*)\|([^|]*)\|/.exec(line);

    if (!match) continue;
    const [, spaces, rawName] = match;
    const name = rawName.trim();
    const columns = match.slice(3).map((column) => column.trim());
    const directory = columns.every((column) => column === '');
    const measured = columns.every((column) => /^\d+(?:\.\d+)?$/.test(column) && Number(column) <= 100);

    if (!directory && !measured) continue;
    const depth = spaces.length;

    if (depth === 1 && name === 'all files' && measured) continue;
    while (directories.length && directories[directories.length - 1].depth >= depth) directories.pop();
    const fullName = [...directories.map((entry) => entry.name), name].join('/');

    if (directory) directories.push({ depth, name });
    else covered.add(fullName);
  }

  const expected = ['index.js', 'index.mjs'];

  function collect(relative) {
    for (const entry of fs.readdirSync(path.join(root, relative), { withFileTypes: true })) {
      const name = relative + '/' + entry.name;

      if (entry.isDirectory()) {
        if (!['temp', '.tmp'].includes(entry.name)) collect(name);
      } else if (entry.isFile() && entry.name.endsWith('.js')) expected.push(name);
    }
  }

  collect('src');
  for (const name of expected) if (!covered.has(name)) throw new Error('Missing source coverage entry: ' + name);
}

module.exports = { assertCoverageInventory };
