'use strict';

const fs = require('node:fs');
const path = require('node:path');

function loadApi(location) {
  const target = path.resolve(location);
  // Resolve from inside a directory so an adjacent package.json cannot shadow it.
  const entry = fs.statSync(target).isDirectory() ? require.resolve('./', { paths: [target] }) : target;

  return require(entry);
}

module.exports = loadApi;
