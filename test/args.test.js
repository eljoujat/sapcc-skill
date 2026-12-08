'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseArgs } = require('../scripts/lib/args');
const { UsageError } = require('../scripts/lib/errors');

const SPEC = {
  name: { type: 'string' },
  top: { type: 'int', min: 0 },
  factor: { type: 'float' },
  force: { type: 'boolean' },
  mode: { type: 'enum', values: ['UPDATE', 'NONE'] },
  code: { type: 'string', pattern: /^[a-z0-9-]+$/ },
  value: { type: 'string', allowEmpty: true },
};

test('parses positionals, strings, booleans and numbers', () => {
  const { positionals, flags } = parseArgs(['a', '--name', 'x', '--top', '5', '--force', 'b', '--factor', '1.5'], SPEC);
  assert.deepEqual(positionals, ['a', 'b']);
  assert.deepEqual(flags, { name: 'x', top: 5, force: true, factor: 1.5 });
});

test('supports --flag=value form', () => {
  const { flags } = parseArgs(['--name=--weird'], SPEC);
  assert.equal(flags.name, '--weird');
});

test('rejects unknown flags and suggests the closest one', () => {
  assert.throws(() => parseArgs(['--nme', 'x'], SPEC), (e) => e instanceof UsageError && /--name/.test(e.detail));
});

test('rejects a string flag without a value', () => {
  assert.throws(() => parseArgs(['--name'], SPEC), UsageError);
  assert.throws(() => parseArgs(['--name', '--force'], SPEC), UsageError);
});

test('rejects empty strings unless allowEmpty', () => {
  assert.throws(() => parseArgs(['--name', ''], SPEC), UsageError);
  assert.equal(parseArgs(['--value', ''], SPEC).flags.value, '');
});

test('rejects invalid or out-of-range integers', () => {
  assert.throws(() => parseArgs(['--top', 'abc'], SPEC), UsageError);
  assert.throws(() => parseArgs(['--top', '1.5'], SPEC), UsageError);
  assert.throws(() => parseArgs(['--top', '-1'], SPEC), UsageError);
});

test('rejects non numeric floats', () => {
  assert.throws(() => parseArgs(['--factor', 'x'], SPEC), UsageError);
});

test('enums are case-insensitive and normalised, invalid values list choices', () => {
  assert.equal(parseArgs(['--mode', 'update'], SPEC).flags.mode, 'UPDATE');
  assert.throws(() => parseArgs(['--mode', 'bogus'], SPEC), (e) => /UPDATE, NONE/.test(e.detail));
});

test('enforces patterns', () => {
  assert.throws(() => parseArgs(['--code', '../etc'], SPEC), UsageError);
  assert.equal(parseArgs(['--code', 'p1'], SPEC).flags.code, 'p1');
});

test('rejects duplicated flags and boolean with value', () => {
  assert.throws(() => parseArgs(['--name', 'a', '--name', 'b'], SPEC), UsageError);
  assert.throws(() => parseArgs(['--force=yes'], SPEC), UsageError);
});

test('"--" ends flag parsing', () => {
  const { positionals } = parseArgs(['--', '--name'], SPEC);
  assert.deepEqual(positionals, ['--name']);
});
