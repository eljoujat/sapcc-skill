'use strict';

/** Process exit codes shared by execute.js and portal.js. */
const EXIT = Object.freeze({ OK: 0, ERROR: 1, USAGE: 2, POLICY: 3 });

/** Invalid command line (unknown flag, bad value, missing argument...). */
class UsageError extends Error {
  constructor(message, detail = null) {
    super(message);
    this.name = 'UsageError';
    this.detail = detail;
  }
}

/** The request was understood but refused by the safety policy. */
class PolicyError extends Error {
  /** @param {{code:string,message:string,hint?:string}[]} violations */
  constructor(violations) {
    super(`Blocked by safety policy: ${violations.map((v) => v.message).join('; ')}`);
    this.name = 'PolicyError';
    this.violations = violations;
  }
}

module.exports = { EXIT, UsageError, PolicyError };
