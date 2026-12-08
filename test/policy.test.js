'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const policy = require('../scripts/lib/policy');
const { PolicyError } = require('../scripts/lib/errors');

const base = policy.readPolicy({});

test('readPolicy: everything is locked down by default', () => {
  assert.equal(base.allowWrite, false);
  assert.equal(base.allowCustomHosts, false);
  assert.deepEqual(base.prodEnvironments, []);
});

test('readPolicy: only the exact string "true" enables write mode', () => {
  assert.equal(policy.readPolicy({ SAPCC_ALLOW_WRITE: 'true' }).allowWrite, true);
  for (const v of ['1', 'yes', 'TRUE', '', undefined]) {
    assert.equal(policy.readPolicy({ SAPCC_ALLOW_WRITE: v }).allowWrite, false);
  }
});

test('readPolicy: parses comma separated lists', () => {
  const p = policy.readPolicy({ SAPCC_PROD_ENVIRONMENTS: 'live, Main ', SAPCC_PROD_HOSTS: 'abc-p1' });
  assert.deepEqual(p.prodEnvironments, ['live', 'main']);
  assert.deepEqual(p.prodHosts, ['abc-p1']);
});

test('isProdEnvironment: default heuristics, custom list and unknown', () => {
  for (const c of ['p1', 'prod', 'Production', 'p']) assert.equal(policy.isProdEnvironment(c, base), true, c);
  for (const c of ['d1', 's1', 'staging', 'dev']) assert.equal(policy.isProdEnvironment(c, base), false, c);
  assert.equal(policy.isProdEnvironment('live', policy.readPolicy({ SAPCC_PROD_ENVIRONMENTS: 'live' })), true);
  assert.equal(policy.isProdEnvironment(policy.UNKNOWN_ENVIRONMENT, base), true);
});

const hacOpts = { label: 'HAC_URL', suffixes: ['commerce.ondemand.com'], allowLoopback: true, policy: base };

test('assertAllowedUrl: accepts SAP CCv2 https hosts and loopback for HAC', () => {
  assert.doesNotThrow(() => policy.assertAllowedUrl('https://backoffice.abc-d1.model-t.cc.commerce.ondemand.com/hac', hacOpts));
  assert.doesNotThrow(() => policy.assertAllowedUrl('https://localhost:9002/hac', hacOpts));
  assert.doesNotThrow(() => policy.assertAllowedUrl('http://localhost:9002/hac', hacOpts));
});

test('assertAllowedUrl: rejects lookalike, http, userinfo, garbage', () => {
  for (const u of [
    'https://commerce.ondemand.com.evil.com/hac',
    'https://evilcommerce.ondemand.com/hac',
    'http://backoffice.x.commerce.ondemand.com/hac',
    'https://user:pw@backoffice.x.commerce.ondemand.com/hac',
    'https://evil.example.com',
    'not a url',
  ]) {
    assert.throws(() => policy.assertAllowedUrl(u, hacOpts), PolicyError, u);
  }
});

test('assertAllowedUrl: custom hosts need explicit opt-in but still require https', () => {
  const open = { ...hacOpts, allowLoopback: false, policy: policy.readPolicy({ SAPCC_ALLOW_CUSTOM_HOSTS: 'true' }) };
  assert.doesNotThrow(() => policy.assertAllowedUrl('https://hac.internal.example.com', open));
  assert.throws(() => policy.assertAllowedUrl('http://hac.internal.example.com', open), PolicyError);
});

test('assertTlsPolicy: refuses disabled TLS verification on SAP-managed hosts', () => {
  assert.throws(() => policy.assertTlsPolicy({ HAC_IGNORE_SSL: 'true' }, 'backoffice.x.commerce.ondemand.com'), PolicyError);
  assert.doesNotThrow(() => policy.assertTlsPolicy({ HAC_IGNORE_SSL: 'true' }, 'localhost'));
  assert.doesNotThrow(() => policy.assertTlsPolicy({ HAC_IGNORE_SSL: 'false' }, 'backoffice.x.commerce.ondemand.com'));
});

const codes = (violations) => violations.map((v) => v.code);

test('evaluatePortalGuards: reads are always allowed', () => {
  assert.deepEqual(policy.evaluatePortalGuards({ risk: 'read', environments: ['p1'] }, {}, base), []);
});

test('evaluatePortalGuards: writes need write mode', () => {
  const v = policy.evaluatePortalGuards({ risk: 'write', environments: ['d1'] }, {}, base);
  assert.deepEqual(codes(v), ['WRITE_MODE_REQUIRED']);
  assert.match(v[0].hint, /ask the user/i);
  const writable = policy.readPolicy({ SAPCC_ALLOW_WRITE: 'true' });
  assert.deepEqual(policy.evaluatePortalGuards({ risk: 'write', environments: ['d1'] }, {}, writable), []);
});

test('evaluatePortalGuards: production requires --allow-prod', () => {
  const writable = policy.readPolicy({ SAPCC_ALLOW_WRITE: 'true' });
  const def = { risk: 'write', environments: ['p1'] };
  assert.deepEqual(codes(policy.evaluatePortalGuards(def, {}, writable)), ['PROD_APPROVAL_REQUIRED']);
  assert.deepEqual(policy.evaluatePortalGuards(def, { 'allow-prod': true }, writable), []);
  assert.deepEqual(policy.evaluatePortalGuards({ ...def, prodExempt: true }, {}, writable), []);
});

test('evaluatePortalGuards: destructive actions need --confirm <target>', () => {
  const writable = policy.readPolicy({ SAPCC_ALLOW_WRITE: 'true' });
  const def = { risk: 'destructive', environments: ['d1'], confirmTarget: 'bk-1' };
  assert.deepEqual(codes(policy.evaluatePortalGuards(def, {}, writable)), ['CONFIRM_REQUIRED']);
  assert.deepEqual(codes(policy.evaluatePortalGuards(def, { confirm: 'other' }, writable)), ['CONFIRM_REQUIRED']);
  assert.deepEqual(policy.evaluatePortalGuards(def, { confirm: 'bk-1' }, writable), []);
});

test('evaluatePortalGuards: reports every violation at once', () => {
  const def = { risk: 'destructive', environments: ['p1'], confirmTarget: 'p1' };
  assert.deepEqual(codes(policy.evaluatePortalGuards(def, {}, base)), ['WRITE_MODE_REQUIRED', 'PROD_APPROVAL_REQUIRED', 'CONFIRM_REQUIRED']);
});

test('evaluateGroovyGuards: forbidden constructs are always blocked', () => {
  const writable = policy.readPolicy({ SAPCC_ALLOW_WRITE: 'true' });
  const scan = { forbidden: [{ id: 'process-exec', description: 'x' }], sideEffects: [] };
  assert.deepEqual(codes(policy.evaluateGroovyGuards(scan, {}, writable)), ['FORBIDDEN_GROOVY']);
});

test('evaluateGroovyGuards: commit or side effects need write mode', () => {
  const clean = { forbidden: [], sideEffects: [] };
  assert.deepEqual(policy.evaluateGroovyGuards(clean, {}, base), []);
  assert.deepEqual(codes(policy.evaluateGroovyGuards(clean, { commit: true }, base)), ['WRITE_MODE_REQUIRED']);
  const effects = { forbidden: [], sideEffects: [{ id: 'model-save', description: 'x' }] };
  assert.deepEqual(codes(policy.evaluateGroovyGuards(effects, {}, base)), ['WRITE_MODE_REQUIRED']);
  const writable = policy.readPolicy({ SAPCC_ALLOW_WRITE: 'true' });
  assert.deepEqual(policy.evaluateGroovyGuards(effects, { commit: true }, writable), []);
});

test('evaluateHacHostGuards: writes on production hosts need --allow-prod', () => {
  const p = policy.readPolicy({ SAPCC_PROD_HOSTS: 'abc-p1' });
  assert.deepEqual(codes(policy.evaluateHacHostGuards('backoffice.abc-p1.model-t.cc.commerce.ondemand.com', true, {}, p)), ['PROD_APPROVAL_REQUIRED']);
  assert.deepEqual(policy.evaluateHacHostGuards('backoffice.abc-p1.model-t.cc.commerce.ondemand.com', true, { 'allow-prod': true }, p), []);
  assert.deepEqual(policy.evaluateHacHostGuards('backoffice.abc-p1.model-t.cc.commerce.ondemand.com', false, {}, p), []);
  assert.deepEqual(policy.evaluateHacHostGuards('backoffice.abc-d1.model-t.cc.commerce.ondemand.com', true, {}, p), []);
});

test('PolicyError carries all violations', () => {
  const err = new PolicyError([{ code: 'A', message: 'm1', hint: 'h' }, { code: 'B', message: 'm2', hint: 'h' }]);
  assert.equal(err.violations.length, 2);
  assert.match(err.message, /m1; m2/);
});
