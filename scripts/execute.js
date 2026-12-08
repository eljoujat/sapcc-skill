#!/usr/bin/env node
'use strict';

/**
 * sapcc-skill – execute.js
 *
 * HAC entry point: Groovy scripts and FlexibleSearch queries via sapcc-hac-client.
 * READ-ONLY BY DEFAULT: writes need SAPCC_ALLOW_WRITE=true exported by the user's shell.
 *
 * Usage:
 *   node execute.js --type flexsearch --query "SELECT {pk} FROM {Product}"
 *   node execute.js --type groovy --file script.groovy [--commit]
 *   cat script.groovy | node execute.js --type groovy --file -
 *   node execute.js --health-check
 *
 * Exit codes: 0 ok · 1 error (incl. script failure) · 2 usage error · 3 blocked by safety policy
 */

const path = require('path');
const fs = require('fs');
const { parseArgs, GLOBAL_FLAGS } = require('./lib/args');
const { UsageError, PolicyError } = require('./lib/errors');
const { scanGroovy } = require('./lib/groovy-scan');
const policyLib = require('./lib/policy');
const { print, fail } = require('./lib/cli');

const SPEC = {
  ...GLOBAL_FLAGS,
  type: { type: 'enum', values: ['groovy', 'flexsearch'] },
  query: { type: 'string' },
  script: { type: 'string' },
  file: { type: 'string' },
  commit: { type: 'boolean' },
  'max-count': { type: 'int', min: 1, max: 10000 },
  locale: { type: 'string', pattern: /^[A-Za-z]{2,3}([_-][A-Za-z]{2,4})?$/, patternHint: 'e.g. en, fr, en_US' },
  user: { type: 'string' },
  'script-type': { type: 'enum', values: ['groovy', 'beanshell'] },
};

const USAGE = `Usage:
  node execute.js --type flexsearch --query "<FlexibleSearch>" [--max-count N] [--locale L] [--user U]
  node execute.js --type groovy (--file <path|-> | --script "<code>") [--commit]
  node execute.js --health-check

Flags: --dry-run  --allow-prod  --env-file <path>  --script-type <groovy|beanshell>  --help
Read-only by default. --commit / side effects need SAPCC_ALLOW_WRITE=true (exported by the user).`;

function readGroovySource(flags) {
  if (flags.script !== undefined && flags.file !== undefined) throw new UsageError('Use either --script or --file, not both');
  if (flags.script !== undefined) return flags.script;
  if (flags.file === '-') return fs.readFileSync(0, 'utf8');
  if (flags.file !== undefined) {
    const resolved = path.resolve(flags.file);
    if (!fs.existsSync(resolved)) throw new UsageError(`Groovy file not found: ${resolved}`);
    return fs.readFileSync(resolved, 'utf8');
  }
  throw new UsageError('Missing --script or --file for groovy');
}

function checkInputs(flags) {
  if (!flags.type) throw new UsageError('Missing --type', 'Use --type groovy | --type flexsearch');
  if (flags.type === 'flexsearch') {
    if (!flags.query) throw new UsageError('Missing --query for flexsearch');
    for (const f of ['commit', 'script', 'file', 'script-type']) {
      if (flags[f] !== undefined) throw new UsageError(`--${f} is only valid with --type groovy`);
    }
  } else {
    for (const f of ['query', 'max-count', 'locale', 'user']) {
      if (flags[f] !== undefined) throw new UsageError(`--${f} is only valid with --type flexsearch`);
    }
  }
}

async function main() {
  // Snapshot the policy BEFORE any .env is loaded: a .env can never relax it.
  const policy = policyLib.readPolicy(process.env);
  const { positionals, flags } = parseArgs(process.argv.slice(2), SPEC);
  if (positionals.length) throw new UsageError(`Unexpected argument "${positionals[0]}"`, 'All inputs are passed as --flags. Try --help.');
  if (flags.help) { console.log(USAGE); return; }

  // ── Phase 1: validation and policy (no install, no network) ──────────────
  let source = null;
  let scan = { forbidden: [], sideEffects: [] };
  let violations = [];
  if (!flags['health-check']) {
    checkInputs(flags);
    if (flags.type === 'groovy') {
      source = readGroovySource(flags);
      scan = scanGroovy(source);
      violations = policyLib.evaluateGroovyGuards(scan, flags, policy);
    }
  }

  if (flags['dry-run']) {
    print({ success: true, dryRun: true, type: flags.type || 'health-check', commit: Boolean(flags.commit), scan, violations, wouldBeBlocked: violations.length > 0 });
    return;
  }
  if (violations.length) throw new PolicyError(violations);

  // ── Phase 2: dependencies, credentials, endpoint policy ──────────────────
  const { ensureDeps, loadEnv } = require('./lib/deps');
  ensureDeps({ pkg: 'sapcc-hac-client', stampName: '.sapcc-hac-installed', tag: 'sapcc-skill' });
  const envLoaded = loadEnv({ envFilePath: flags['env-file'], debugVar: 'HAC_DEBUG', tag: 'sapcc-skill' });

  if (process.env.HAC_URL) {
    const url = policyLib.assertAllowedUrl(process.env.HAC_URL, { label: 'HAC_URL', suffixes: ['commerce.ondemand.com'], allowLoopback: true, policy });
    policyLib.assertTlsPolicy(process.env, url.hostname);
    const isWrite = Boolean(flags.commit) || scan.sideEffects.length > 0;
    const hostViolations = policyLib.evaluateHacHostGuards(url.hostname, isWrite, flags, policy);
    if (hostViolations.length) throw new PolicyError(hostViolations);
  }
  if (String(process.env.HAC_IGNORE_SSL).toLowerCase() === 'true') {
    process.stderr.write('[sapcc-skill] WARNING: TLS certificate verification is disabled (HAC_IGNORE_SSL=true).\n');
  }

  let createClient;
  try {
    ({ createClient } = require(require.resolve('sapcc-hac-client', { paths: [__dirname, path.join(__dirname, '..'), process.cwd()] })));
  } catch (_) {
    const e = new Error('sapcc-hac-client not found after auto-install attempt.');
    e.detail = `Run manually: cd ${path.join(__dirname, '..')} && npm install`;
    throw e;
  }

  let client;
  try { client = createClient(); } catch (e) {
    e.detail = 'Set HAC_URL, HAC_USERNAME and HAC_PASSWORD in your .env file.';
    throw e;
  }

  // ── Phase 3: execution ───────────────────────────────────────────────────
  if (flags['health-check']) {
    try { await client.authenticate(); } catch (e) { throw new Error(`Health check failed: ${e.message}`); }
    print({ success: true, message: 'Authentication successful', hacUrl: process.env.HAC_URL, username: process.env.HAC_USERNAME, envLoaded });
    return;
  }

  let result;
  try {
    result = flags.type === 'flexsearch'
      ? await client.executeFlexSearch(flags.query, { maxCount: flags['max-count'] || 200, user: flags.user || 'admin', locale: flags.locale || 'en' })
      : await client.executeGroovy(source, { commit: Boolean(flags.commit), scriptType: flags['script-type'] || 'groovy' });
  } catch (e) {
    throw new Error(`${flags.type === 'flexsearch' ? 'FlexSearch' : 'Groovy'} execution error: ${e.message}`);
  }

  print(result);
  if (result && result.success === false) process.exitCode = 1;
}

main().catch(fail);
