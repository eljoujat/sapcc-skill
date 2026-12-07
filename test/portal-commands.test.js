'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const cmds = require('../scripts/lib/portal-commands');
const { UsageError } = require('../scripts/lib/errors');

const parse = (...argv) => cmds.parseCli(argv);

test('every command declares a valid risk and a usage line', () => {
  for (const [key, def] of Object.entries(cmds.COMMANDS)) {
    assert.ok(['read', 'write', 'destructive'].includes(def.risk) || typeof def.risk === 'function', key);
    assert.equal(typeof def.usage, 'string', key);
    assert.equal(typeof def.run, 'function', key);
  }
});

test('all delete/restore/unassign commands are destructive and have a confirm target', () => {
  const keys = ['builds delete', 'backups delete', 'backups restore', 'endpoints delete', 'certificates delete', 'roles unassign', 'roles assign', 'activities cancel'];
  for (const k of keys) {
    assert.equal(cmds.COMMANDS[k].risk, 'destructive', k);
    assert.equal(typeof cmds.COMMANDS[k].confirmTarget, 'function', k);
  }
});

test('list/get commands are read-only', () => {
  for (const k of ['environments list', 'builds list', 'builds get', 'deployments progress', 'scaling options', 'roles list', 'roles list-users']) {
    assert.equal(cmds.COMMANDS[k].risk, 'read', k);
  }
});

test('aliases resolve (env, deploy, certs, props)', () => {
  assert.equal(parse('env', 'list').key, 'environments list');
  assert.equal(parse('deploy', 'modes').key, 'deployments modes');
  assert.equal(parse('certs', 'list').key, 'certificates list');
  assert.equal(parse('props', 'get', 'd1', 'svc', 'p').key, 'properties get');
});

test('unknown resource/action raises a usage error listing choices', () => {
  assert.throws(() => parse('nope', 'list'), (e) => e instanceof UsageError && /environments/.test(e.detail));
  assert.throws(() => parse('builds', 'explode'), (e) => e instanceof UsageError && /list/.test(e.detail));
});

test('missing resource/action is a usage error; --help and --health-check are recognised', () => {
  assert.throws(() => parse('builds'), UsageError);
  assert.equal(parse('--help').kind, 'help');
  assert.equal(parse().kind, 'help');
  assert.equal(parse('--health-check').kind, 'health');
});

test('unknown flags are rejected (typos cannot silently change behaviour)', () => {
  assert.throws(() => parse('backups', 'create', 'd1', '--no-databse'), (e) => /--no-database/.test(e.detail));
  assert.throws(() => parse('scaling', 'update', 'd1', '--service', 's', '--replica', '4'), UsageError);
});

test('positional arity and code format are validated', () => {
  assert.throws(() => parse('builds', 'get'), UsageError);
  assert.throws(() => parse('builds', 'get', 'a', 'b'), UsageError);
  assert.throws(() => parse('builds', 'get', '../admin'), UsageError);
  assert.equal(parse('builds', 'get', '20240101.1').positionals[0], '20240101.1');
});

test('required flags and enums are validated', () => {
  assert.throws(() => parse('builds', 'create', '--branch', 'x'), (e) => /--name/.test(e.message));
  assert.throws(() => parse('deployments', 'create', '--build-code', 'b', '--environment-code', 'd1', '--db-mode', 'WIPE', '--strategy', 'GREEN'), UsageError);
  const ok = parse('deployments', 'create', '--build-code', 'b', '--environment-code', 'd1', '--db-mode', 'update', '--strategy', 'rolling_update');
  assert.equal(ok.flags['db-mode'], 'UPDATE');
  assert.equal(ok.flags.strategy, 'ROLLING_UPDATE');
});

test('properties set accepts an empty value but requires the flag', () => {
  assert.equal(parse('properties', 'set', 'd1', 'svc', 'p', '--key', 'k', '--value', '').flags.value, '');
  assert.throws(() => parse('properties', 'set', 'd1', 'svc', 'p', '--key', 'k'), UsageError);
});

test('scaling update requires at least one change', () => {
  assert.throws(() => parse('scaling', 'update', 'd1', '--service', 'storefront'), UsageError);
  assert.equal(parse('scaling', 'update', 'd1', '--service', 'storefront', '--replicas', '3').flags.replicas, 3);
  assert.throws(() => parse('scaling', 'update', 'd1', '--service', 's', '--replicas', 'x'), UsageError);
});

test('activities create validates the ISO timestamp', () => {
  assert.throws(() => parse('activities', 'create', 'd1', '--type', 't', '--at', 'tomorrow'), UsageError);
  assert.doesNotThrow(() => parse('activities', 'create', 'd1', '--type', 't', '--at', '2030-01-01T02:00:00Z'));
});

test('certificates create only accepts certificate/key file extensions', () => {
  assert.throws(() => parse('certificates', 'create', '--name', 'n', '--cert-file', '/etc/passwd', '--key-file', 'k.key'), UsageError);
  assert.doesNotThrow(() => parse('certificates', 'create', '--name', 'n', '--cert-file', 'c.pem', '--key-file', 'k.key'));
});

test('describe: environments and confirm targets for guards', () => {
  const del = cmds.describe(parse('backups', 'delete', 'p1', 'bk-1'));
  assert.deepEqual({ risk: del.risk, environments: del.environments, confirmTarget: del.confirmTarget }, { risk: 'destructive', environments: ['p1'], confirmTarget: 'bk-1' });
  const restore = cmds.describe(parse('backups', 'restore', 'p1', 'bk-1'));
  assert.equal(restore.confirmTarget, 'p1');
  const roles = cmds.describe(parse('roles', 'assign', '--username', 'u', '--email', 'u@x.io', '--role', 'ADMIN', '--environments', 'd1, p1'));
  assert.deepEqual(roles.environments, ['d1', 'p1']);
  assert.equal(roles.confirmTarget, 'u');
});

test('describe: deployment risk depends on db mode and decision', () => {
  const init = cmds.describe(parse('deployments', 'create', '--build-code', 'b', '--environment-code', 'd1', '--db-mode', 'INITIALIZE', '--strategy', 'RECREATE'));
  assert.equal(init.risk, 'destructive');
  assert.equal(init.confirmTarget, 'd1');
  const upd = cmds.describe(parse('deployments', 'create', '--build-code', 'b', '--environment-code', 'd1', '--db-mode', 'UPDATE', '--strategy', 'RECREATE'));
  assert.equal(upd.risk, 'write');
  assert.equal(cmds.describe(parse('deployments', 'decision', 'dep1', '--decision', 'REJECT')).risk, 'destructive');
  assert.equal(cmds.describe(parse('deployments', 'decision', 'dep1', '--decision', 'ACCEPT')).risk, 'write');
});

test('backups create is exempt from the production gate', () => {
  assert.equal(cmds.describe(parse('backups', 'create', 'p1')).prodExempt, true);
});
