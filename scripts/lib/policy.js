'use strict';

const { PolicyError } = require('./errors');

/**
 * Safety policy.
 *
 * IMPORTANT: the policy is read from the real process environment *before* any .env
 * file is loaded, so a .env (possibly shipped by an untrusted repository, or edited by
 * an agent) can never relax it. Only the human, in their own shell, should export:
 *
 *   SAPCC_ALLOW_WRITE=true            enable writes / side effects (default: read-only)
 *   SAPCC_PROD_ENVIRONMENTS=a,b       extra Cloud Portal environment codes treated as production
 *   SAPCC_PROD_HOSTS=abc-p1,...       substrings identifying production HAC hosts
 *   SAPCC_ALLOW_CUSTOM_HOSTS=true     allow hosts outside the SAP-managed domains
 */

const UNKNOWN_ENVIRONMENT = '<unknown>';
const DEFAULT_PROD_ENVIRONMENT = /^(p\d*|prod|production)$/i;
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

const ASK_USER_WRITE = 'Ask the user to export SAPCC_ALLOW_WRITE=true in their own shell (never set it yourself, never put it in .env).';

const list = (value) => (value || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);

function readPolicy(env = process.env) {
  return Object.freeze({
    allowWrite: env.SAPCC_ALLOW_WRITE === 'true',
    allowCustomHosts: env.SAPCC_ALLOW_CUSTOM_HOSTS === 'true',
    prodEnvironments: list(env.SAPCC_PROD_ENVIRONMENTS),
    prodHosts: list(env.SAPCC_PROD_HOSTS),
  });
}

function isProdEnvironment(code, policy) {
  if (code === UNKNOWN_ENVIRONMENT) return true; // cannot tell -> assume production
  const c = String(code).toLowerCase();
  return DEFAULT_PROD_ENVIRONMENT.test(c) || policy.prodEnvironments.includes(c);
}

const violation = (code, message, hint) => ({ code, message, hint });

// ─── URL / TLS validation ──────────────────────────────────────────────────

/** Validates that a credentialed endpoint points to an expected host. Returns the URL. */
function assertAllowedUrl(value, { label, suffixes, allowLoopback = false, policy }) {
  let url;
  try { url = new URL(value); } catch (_) {
    throw new PolicyError([violation('INVALID_URL', `${label} is not a valid URL`, 'Check the value in your .env file.')]);
  }
  const host = url.hostname.toLowerCase();
  const loopback = allowLoopback && LOOPBACK.has(host);
  const fail = (msg) => { throw new PolicyError([violation('HOST_NOT_ALLOWED', `${label}: ${msg}`,
    'Credentials are only sent to SAP-managed hosts. If this is intentional, the user must export SAPCC_ALLOW_CUSTOM_HOSTS=true in their shell.')]); };

  if (url.username || url.password) fail('credentials in the URL are not allowed');
  if (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) fail(`https is required (got ${url.protocol})`);
  if (loopback) return url;

  const sapHost = suffixes.some((s) => host === s || host.endsWith(`.${s}`));
  if (!sapHost && !policy.allowCustomHosts) fail(`host "${host}" is not under ${suffixes.map((s) => `*.${s}`).join(' / ')}`);
  return url;
}

/** Refuses disabled TLS verification against SAP-managed hosts. */
function assertTlsPolicy(env, hostname) {
  if (String(env.HAC_IGNORE_SSL).toLowerCase() !== 'true') return;
  if (hostname.endsWith('.commerce.ondemand.com')) {
    throw new PolicyError([violation('TLS_VERIFICATION_REQUIRED',
      'HAC_IGNORE_SSL=true is not allowed on SAP-managed (*.commerce.ondemand.com) hosts',
      'Fix the certificate chain or proxy instead of disabling TLS verification.')]);
  }
}

// ─── Guards ────────────────────────────────────────────────────────────────

/**
 * @param {{risk:string, environments?:string[], confirmTarget?:string, prodExempt?:boolean}} action
 * @param {Record<string, any>} flags
 */
function evaluatePortalGuards(action, flags, policy) {
  if (action.risk === 'read') return [];
  const violations = [];

  if (!policy.allowWrite) {
    violations.push(violation('WRITE_MODE_REQUIRED', 'This action modifies Cloud Portal resources and write mode is off', ASK_USER_WRITE));
  }

  const prod = (action.environments || []).filter((e) => isProdEnvironment(e, policy));
  if (prod.length && !action.prodExempt && !flags['allow-prod']) {
    violations.push(violation('PROD_APPROVAL_REQUIRED', `Targets production environment(s): ${prod.join(', ')}`,
      'Get explicit user approval for production, then re-run with --allow-prod.'));
  }

  if (action.risk === 'destructive' && flags.confirm !== action.confirmTarget) {
    violations.push(violation('CONFIRM_REQUIRED', 'Destructive or irreversible action requires explicit confirmation',
      `After the user explicitly approves, re-run with --confirm ${action.confirmTarget}`));
  }
  return violations;
}

function evaluateGroovyGuards(scan, flags, policy) {
  const violations = [];
  if (scan.forbidden.length) {
    violations.push(violation('FORBIDDEN_GROOVY', `Forbidden construct(s): ${scan.forbidden.map((f) => f.id).join(', ')}`,
      'These constructs are never allowed through this skill. Rewrite the script without them.'));
  }
  if ((flags.commit || scan.sideEffects.length) && !policy.allowWrite) {
    const why = [flags.commit ? '--commit' : null, ...scan.sideEffects.map((s) => s.id)].filter(Boolean).join(', ');
    violations.push(violation('WRITE_MODE_REQUIRED', `Script writes or has side effects (${why}) and write mode is off`, ASK_USER_WRITE));
  }
  return violations;
}

function evaluateHacHostGuards(hostname, isWrite, flags, policy) {
  const host = hostname.toLowerCase();
  const prod = policy.prodHosts.some((p) => host.includes(p));
  if (isWrite && prod && !flags['allow-prod']) {
    return [violation('PROD_APPROVAL_REQUIRED', `HAC host ${hostname} is marked as production (SAPCC_PROD_HOSTS)`,
      'Get explicit user approval for production, then re-run with --allow-prod.')];
  }
  return [];
}

module.exports = {
  UNKNOWN_ENVIRONMENT, readPolicy, isProdEnvironment, assertAllowedUrl, assertTlsPolicy,
  evaluatePortalGuards, evaluateGroovyGuards, evaluateHacHostGuards,
};
