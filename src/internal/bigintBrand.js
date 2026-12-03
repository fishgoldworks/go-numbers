'use strict';

// Keep BigInt syntax isolated: older CommonJS hosts can skip this module.
// A literal finds the intrinsic even when the optional global is unavailable.
const prototype = Object.getPrototypeOf(0n);
let method;

// Use only own data methods: inherited Object methods do not test the brand,
// and looking up a replacement accessor would execute caller code at import.
for (const name of ['valueOf', 'toString', 'toLocaleString']) {
  const descriptor = Object.getOwnPropertyDescriptor(prototype, name);

  if (descriptor && typeof descriptor.value === 'function') {
    method = descriptor.value;
    break;
  }
}

// Null distinguishes missing brand intrinsics from a host without BigInt syntax.
module.exports = method ? Function.prototype.call.bind(method) : null;
