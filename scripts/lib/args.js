'use strict';

const { UsageError } = require('./errors');

/** Flags accepted by every command of both CLIs. */
const GLOBAL_FLAGS = Object.freeze({
  help: { type: 'boolean' },
  'dry-run': { type: 'boolean' },
  'env-file': { type: 'string' },
  json: { type: 'boolean' }, // no-op: output is always JSON
  'allow-prod': { type: 'boolean' },
  confirm: { type: 'string' },
  'health-check': { type: 'boolean' },
});

function distance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return row[b.length];
}

function suggest(name, names) {
  const close = names.filter((n) => distance(name, n) <= 2 || n.startsWith(name) || name.startsWith(n));
  return close.length
    ? `Did you mean: ${close.map((n) => `--${n}`).join(', ')}?`
    : `Valid flags: ${names.map((n) => `--${n}`).join(', ')}`;
}

function coerce(name, def, raw) {
  switch (def.type) {
    case 'string':
      if (raw === '' && !def.allowEmpty) throw new UsageError(`Flag --${name} must not be empty`);
      if (def.pattern && !def.pattern.test(raw)) {
        throw new UsageError(`Invalid value for --${name}: "${raw}"`, def.patternHint ? `Expected: ${def.patternHint}` : null);
      }
      return raw;
    case 'int': {
      if (!/^-?\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) throw new UsageError(`Flag --${name} expects an integer, got "${raw}"`);
      const n = Number(raw);
      if (def.min !== undefined && n < def.min) throw new UsageError(`Flag --${name} must be >= ${def.min}`);
      if (def.max !== undefined && n > def.max) throw new UsageError(`Flag --${name} must be <= ${def.max}`);
      return n;
    }
    case 'float': {
      const n = Number(raw);
      if (raw.trim() === '' || !Number.isFinite(n)) throw new UsageError(`Flag --${name} expects a number, got "${raw}"`);
      return n;
    }
    case 'enum': {
      const match = def.values.find((v) => v.toLowerCase() === raw.toLowerCase());
      if (!match) throw new UsageError(`Invalid value for --${name}: "${raw}"`, `Allowed: ${def.values.join(', ')}`);
      return match;
    }
    default:
      throw new Error(`Unsupported flag type "${def.type}" for --${name}`);
  }
}

/**
 * Strict argv parser. Unknown flags, missing values and bad values throw UsageError.
 * @param {string[]} argv
 * @param {Record<string, {type:string}>} spec
 */
function parseArgs(argv, spec) {
  const positionals = [];
  const flags = {};

  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (tok === '--') { positionals.push(...argv.slice(i + 1)); break; }
    if (!tok.startsWith('--')) { positionals.push(tok); continue; }

    const eq = tok.indexOf('=');
    const name = eq === -1 ? tok.slice(2) : tok.slice(2, eq);
    const def = spec[name];
    if (!def) throw new UsageError(`Unknown flag --${name}`, suggest(name, Object.keys(spec)));
    if (Object.prototype.hasOwnProperty.call(flags, name)) throw new UsageError(`Flag --${name} given more than once`);

    if (def.type === 'boolean') {
      if (eq !== -1) throw new UsageError(`Flag --${name} does not take a value`);
      flags[name] = true;
      continue;
    }

    let raw;
    if (eq !== -1) {
      raw = tok.slice(eq + 1);
    } else {
      raw = argv[i + 1];
      if (raw === undefined || raw.startsWith('--')) throw new UsageError(`Flag --${name} requires a value`);
      i++;
    }
    flags[name] = coerce(name, def, raw);
  }

  return { positionals, flags };
}

module.exports = { parseArgs, GLOBAL_FLAGS };
