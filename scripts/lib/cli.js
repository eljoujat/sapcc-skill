'use strict';

const { EXIT, UsageError, PolicyError } = require('./errors');

function print(obj) { console.log(JSON.stringify(obj, null, 2)); }

/** Prints the error as JSON and sets the matching exit code (no abrupt process.exit). */
function fail(err) {
  if (err instanceof UsageError) {
    print({ success: false, error: err.message, ...(err.detail ? { detail: err.detail } : {}) });
    process.exitCode = EXIT.USAGE;
  } else if (err instanceof PolicyError) {
    print({ success: false, error: err.message, violations: err.violations });
    process.exitCode = EXIT.POLICY;
  } else {
    print({ success: false, error: err.message, ...(err.detail ? { detail: err.detail } : {}) });
    process.exitCode = EXIT.ERROR;
  }
}

module.exports = { print, fail };
