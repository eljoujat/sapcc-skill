'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SCRIPTS = path.join(__dirname, '..', 'scripts');
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(SAPCC_|HAC_|PORTAL_)/.test(k)));

function run(script, args, env = {}) {
  const r = spawnSync(process.execPath, [path.join(SCRIPTS, script), ...args], {
    env: { ...cleanEnv, ...env }, encoding: 'utf8', cwd: require('node:os').tmpdir(), timeout: 20000,
  });
  let json = null;
  try { json = JSON.parse(r.stdout); } catch (_) { /* help output is plain text */ }
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, json };
}

const WRITE = { SAPCC_ALLOW_WRITE: 'true' };

test('portal: unknown flag -> exit 2, no install attempted', () => {
  const r = run('portal.js', ['backups', 'create', 'd1', '--no-databse']);
  assert.equal(r.status, 2);
  assert.equal(r.json.success, false);
  assert.ok(!/installing/i.test(r.stderr));
});

test('portal: write without write mode -> exit 3 with actionable violation', () => {
  const r = run('portal.js', ['builds', 'create', '--branch', 'x', '--name', 'y']);
  assert.equal(r.status, 3);
  assert.equal(r.json.violations[0].code, 'WRITE_MODE_REQUIRED');
});

test('portal: destructive prod action reports all missing approvals', () => {
  const r = run('portal.js', ['backups', 'delete', 'p1', 'bk1']);
  assert.equal(r.status, 3);
  assert.deepEqual(r.json.violations.map((v) => v.code), ['WRITE_MODE_REQUIRED', 'PROD_APPROVAL_REQUIRED', 'CONFIRM_REQUIRED']);
});

test('portal: write mode alone does not unlock prod/destructive', () => {
  const r = run('portal.js', ['backups', 'delete', 'p1', 'bk1'], WRITE);
  assert.equal(r.status, 3);
  assert.deepEqual(r.json.violations.map((v) => v.code), ['PROD_APPROVAL_REQUIRED', 'CONFIRM_REQUIRED']);
});

test('portal: policy cannot be relaxed from a .env file', () => {
  const fs = require('node:fs'); const os = require('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sapcc-'));
  fs.writeFileSync(path.join(dir, '.env'), 'SAPCC_ALLOW_WRITE=true\n');
  const r = run('portal.js', ['builds', 'create', '--branch', 'x', '--name', 'y', '--env-file', path.join(dir, '.env')]);
  assert.equal(r.status, 3);
});

test('portal: --dry-run reports the plan without credentials and exits 0', () => {
  const r = run('portal.js', ['backups', 'delete', 'p1', 'bk1', '--dry-run']);
  assert.equal(r.status, 0);
  assert.equal(r.json.dryRun, true);
  assert.equal(r.json.data.risk, 'destructive');
  assert.equal(r.json.data.confirmTarget, 'bk1');
  assert.equal(r.json.data.wouldBeBlocked, true);
});

test('portal: --help prints usage and exits 0', () => {
  const r = run('portal.js', ['--help']);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /backups delete/);
});

test('execute: unknown flag -> exit 2', () => {
  assert.equal(run('execute.js', ['--type', 'flexsearch', '--qeury', 'x']).status, 2);
});

test('execute: invalid --type / --max-count -> exit 2', () => {
  assert.equal(run('execute.js', ['--type', 'sql', '--query', 'x']).status, 2);
  assert.equal(run('execute.js', ['--type', 'flexsearch', '--query', 'x', '--max-count', 'abc']).status, 2);
});

test('execute: forbidden groovy is blocked even in write mode', () => {
  const r = run('execute.js', ['--type', 'groovy', '--script', "'ls'.execute()"], WRITE);
  assert.equal(r.status, 3);
  assert.equal(r.json.violations[0].code, 'FORBIDDEN_GROOVY');
});

test('execute: --commit and side effects need write mode', () => {
  assert.equal(run('execute.js', ['--type', 'groovy', '--commit', '--script', 'return 1']).status, 3);
  assert.equal(run('execute.js', ['--type', 'groovy', '--script', 'modelService.save(x)']).status, 3);
});

test('execute: --dry-run on a read-only script exits 0 with the scan result', () => {
  const r = run('execute.js', ['--type', 'groovy', '--script', 'return 1', '--dry-run']);
  assert.equal(r.status, 0);
  assert.equal(r.json.dryRun, true);
  assert.equal(r.json.wouldBeBlocked, false);
});

test('execute: --commit is rejected for flexsearch', () => {
  assert.equal(run('execute.js', ['--type', 'flexsearch', '--query', 'x', '--commit']).status, 2);
});
