'use strict';

/**
 * Declarative Cloud Portal command table: syntax, validation, risk classification and
 * the call to sapcc-portal-cli. Pure (no network, no dependency) except `run`, which
 * receives an already-built client.
 */

const fs = require('fs');
const path = require('path');
const { parseArgs, GLOBAL_FLAGS } = require('./args');
const { UsageError } = require('./errors');
const { UNKNOWN_ENVIRONMENT } = require('./policy');

const CODE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const CODE_HINT = 'letters, digits, ".", "_" or "-"';
const ISO_8601 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CERT_EXT = new Set(['.pem', '.crt', '.cer', '.key']);

const ALIASES = { env: 'environments', deploy: 'deployments', certs: 'certificates', props: 'properties' };

const str = (extra = {}) => ({ type: 'string', ...extra });
const code = () => str({ pattern: CODE, patternHint: CODE_HINT });
const int = (min = 0) => ({ type: 'int', min });
const enumOf = (...values) => ({ type: 'enum', values });
const bool = () => ({ type: 'boolean' });

const first = (p) => p[0];
const readFile = (p) => fs.readFileSync(path.resolve(p), 'utf8');

function requireCertFiles(flags) {
  for (const key of ['cert-file', 'key-file', 'ca-file']) {
    if (flags[key] && !CERT_EXT.has(path.extname(flags[key]).toLowerCase())) {
      throw new UsageError(`--${key} must point to a ${[...CERT_EXT].join('/')} file`);
    }
  }
}

const COMMANDS = {
  // ── environments ──────────────────────────────────────────────────────────
  'environments list': {
    risk: 'read', usage: 'environments list [--status <s>] [--deployment-status <s>]',
    flags: { status: str(), 'deployment-status': str() },
    run: (c, p, f) => c.listEnvironments({ status: f.status, deploymentStatus: f['deployment-status'] }),
  },

  // ── builds ────────────────────────────────────────────────────────────────
  'builds list': {
    risk: 'read', usage: 'builds list [--top <n>] [--skip <n>] [--order-by <field>]',
    flags: { top: int(), skip: int(), 'order-by': str() },
    run: (c, p, f) => c.listBuilds({ top: f.top, skip: f.skip, orderBy: f['order-by'] }),
  },
  'builds get': { risk: 'read', usage: 'builds get <buildCode>', positionals: ['buildCode'], run: (c, p) => c.getBuild(p[0]) },
  'builds progress': { risk: 'read', usage: 'builds progress <buildCode>', positionals: ['buildCode'], run: (c, p) => c.getBuildProgress(p[0]) },
  'builds create': {
    risk: 'write', usage: 'builds create --branch <b> --name <n> [--application-code <c>]',
    flags: { branch: str(), name: str(), 'application-code': code() }, required: ['branch', 'name'],
    run: (c, p, f) => c.createBuild({ branch: f.branch, name: f.name, applicationCode: f['application-code'] }),
  },
  'builds delete': {
    risk: 'destructive', usage: 'builds delete <buildCode> --confirm <buildCode>', positionals: ['buildCode'],
    confirmTarget: first, run: (c, p) => c.deleteBuild(p[0]),
  },

  // ── deployments ───────────────────────────────────────────────────────────
  'deployments list': {
    risk: 'read', usage: 'deployments list [--build-code <c>] [--environment-code <c>] [--status <s>]',
    flags: { 'build-code': code(), 'environment-code': code(), status: str() },
    run: (c, p, f) => c.listDeployments({ buildCode: f['build-code'], environmentCode: f['environment-code'], status: f.status }),
  },
  'deployments get': { risk: 'read', usage: 'deployments get <deploymentCode>', positionals: ['deploymentCode'], run: (c, p) => c.getDeployment(p[0]) },
  'deployments progress': { risk: 'read', usage: 'deployments progress <deploymentCode>', positionals: ['deploymentCode'], run: (c, p) => c.getDeploymentProgress(p[0]) },
  'deployments modes': { risk: 'read', usage: 'deployments modes', run: (c) => c.getDeploymentModes() },
  'deployments create': {
    risk: (f) => (f['db-mode'] === 'INITIALIZE' ? 'destructive' : 'write'),
    usage: 'deployments create --build-code <c> --environment-code <c> --db-mode <NONE|UPDATE|INITIALIZE> --strategy <ROLLING_UPDATE|RECREATE|GREEN>  (INITIALIZE wipes the DB: needs --confirm <environmentCode>)',
    flags: { 'build-code': code(), 'environment-code': code(), 'db-mode': enumOf('NONE', 'UPDATE', 'INITIALIZE'), strategy: enumOf('ROLLING_UPDATE', 'RECREATE', 'GREEN') },
    required: ['build-code', 'environment-code', 'db-mode', 'strategy'],
    environments: (p, f) => [f['environment-code']], confirmTarget: (p, f) => f['environment-code'],
    run: (c, p, f) => c.createDeployment({ buildCode: f['build-code'], environmentCode: f['environment-code'], databaseUpdateMode: f['db-mode'], strategy: f.strategy }),
  },
  'deployments decision': {
    risk: (f) => (f.decision === 'REJECT' ? 'destructive' : 'write'),
    usage: 'deployments decision <deploymentCode> --decision <ACCEPT|REJECT|PREPARE_CANARY> [--reason <r>]',
    positionals: ['deploymentCode'], flags: { decision: enumOf('ACCEPT', 'REJECT', 'PREPARE_CANARY'), reason: str() }, required: ['decision'],
    confirmTarget: first,
    // The environment is not on the command line: resolved from the deployment at runtime.
    lateEnvironments: async (c, p) => {
      const d = await c.getDeployment(p[0]);
      const env = d && (d.environmentCode || (d.environment && d.environment.code));
      return [env || UNKNOWN_ENVIRONMENT];
    },
    run: (c, p, f) => c.createDeploymentDecision(p[0], { decision: f.decision, reason: f.reason }),
  },

  // ── endpoints ─────────────────────────────────────────────────────────────
  'endpoints list': {
    risk: 'read', usage: 'endpoints list <environmentCode> [--service <s>] [--web-proxy <public|private|nat>]',
    positionals: ['environmentCode'], flags: { service: str(), 'web-proxy': enumOf('public', 'private', 'nat') },
    run: (c, p, f) => c.listEndpoints(p[0], { service: f.service, webProxy: f['web-proxy'] }),
  },
  'endpoints get': { risk: 'read', usage: 'endpoints get <environmentCode> <endpointCode>', positionals: ['environmentCode', 'endpointCode'], run: (c, p) => c.getEndpoint(p[0], p[1]) },
  'endpoints create': {
    risk: 'write', usage: 'endpoints create <environmentCode> --name <n> --domain <d> --protocol <HTTP|HTTPS> --access <ALLOW_ALL|DENY_ALL> --k8s-service <s> [--k8s-version <GREEN|BLUE|UNSPECIFIED>]',
    positionals: ['environmentCode'],
    flags: { name: str(), domain: str(), protocol: enumOf('HTTP', 'HTTPS'), access: enumOf('ALLOW_ALL', 'DENY_ALL'), 'k8s-service': str(), 'k8s-version': enumOf('GREEN', 'BLUE', 'UNSPECIFIED') },
    required: ['name', 'domain', 'protocol', 'access', 'k8s-service'], environments: (p) => [p[0]],
    run: (c, p, f) => c.createEndpoint(p[0], { name: f.name, domainName: f.domain, protocol: f.protocol, access: f.access, k8sService: f['k8s-service'], k8sServiceVersion: f['k8s-version'] || 'UNSPECIFIED' }),
  },
  'endpoints delete': {
    risk: 'destructive', usage: 'endpoints delete <environmentCode> <endpointCode> --confirm <endpointCode>', positionals: ['environmentCode', 'endpointCode'],
    environments: (p) => [p[0]], confirmTarget: (p) => p[1], run: (c, p) => c.deleteEndpoint(p[0], p[1]),
  },

  // ── backups ───────────────────────────────────────────────────────────────
  'backups list': { risk: 'read', usage: 'backups list <environmentCode>', positionals: ['environmentCode'], run: (c, p) => c.listDatabackups(p[0]) },
  'backups get': { risk: 'read', usage: 'backups get <environmentCode> <databackupCode>', positionals: ['environmentCode', 'databackupCode'], run: (c, p) => c.getDatabackup(p[0], p[1]) },
  'backups create': {
    risk: 'write', prodExempt: true, // taking a backup is the safe thing to do before touching prod
    usage: 'backups create <environmentCode> [--description <d>] [--type <QUICK|STANDARD>] [--no-database] [--no-storage]',
    positionals: ['environmentCode'], flags: { description: str(), type: enumOf('QUICK', 'STANDARD'), 'no-database': bool(), 'no-storage': bool() },
    environments: (p) => [p[0]],
    run: (c, p, f) => c.createDatabackup(p[0], { description: f.description, databackupType: f.type || 'STANDARD', includeDatabase: !f['no-database'], includeStorage: !f['no-storage'] }),
  },
  'backups delete': {
    risk: 'destructive', usage: 'backups delete <environmentCode> <databackupCode> --confirm <databackupCode>', positionals: ['environmentCode', 'databackupCode'],
    environments: (p) => [p[0]], confirmTarget: (p) => p[1], run: (c, p) => c.deleteDatabackup(p[0], p[1]),
  },
  'backups restore': {
    risk: 'destructive', usage: 'backups restore <environmentCode> <databackupCode> [--source-environment <c>] --confirm <environmentCode>',
    positionals: ['environmentCode', 'databackupCode'], flags: { 'source-environment': code() },
    environments: (p) => [p[0]], confirmTarget: first,
    run: (c, p, f) => c.createDatarestore(p[0], { databackupCode: p[1], sourceEnvironmentCode: f['source-environment'] }),
  },

  // ── scaling ───────────────────────────────────────────────────────────────
  'scaling get': { risk: 'read', usage: 'scaling get <environmentCode>', positionals: ['environmentCode'], run: (c, p) => c.getScaling(p[0]) },
  'scaling options': { risk: 'read', usage: 'scaling options <environmentCode>', positionals: ['environmentCode'], run: (c, p) => c.getScalingOptions(p[0]) },
  'scaling update': {
    risk: 'write', usage: 'scaling update <environmentCode> --service <s> [--replicas <n>] [--cpu <c>] [--memory <m>] [--memory-scale-factor <f>]',
    positionals: ['environmentCode'],
    flags: { service: str(), replicas: int(0), cpu: str(), memory: str(), 'memory-scale-factor': { type: 'float' } }, required: ['service'],
    validate: (p, f) => {
      if (['replicas', 'cpu', 'memory', 'memory-scale-factor'].every((k) => f[k] === undefined)) {
        throw new UsageError('scaling update needs at least one of --replicas, --cpu, --memory, --memory-scale-factor');
      }
    },
    environments: (p) => [p[0]],
    run: (c, p, f) => c.updateScaling(p[0], { serviceCode: f.service, replicas: f.replicas, requestsCpu: f.cpu, requestsMemory: f.memory, memoryScaleFactor: f['memory-scale-factor'] }),
  },

  // ── certificates ──────────────────────────────────────────────────────────
  'certificates list': { risk: 'read', usage: 'certificates list', run: (c) => c.listCertificates() },
  'certificates get': { risk: 'read', usage: 'certificates get <certificateCode>', positionals: ['certificateCode'], run: (c, p) => c.getCertificate(p[0]) },
  'certificates create': {
    risk: 'write', usage: 'certificates create --name <n> --cert-file <.pem|.crt> --key-file <.key|.pem> [--ca-file <path>] [--description <d>]',
    flags: { name: str(), 'cert-file': str(), 'key-file': str(), 'ca-file': str(), description: str() }, required: ['name', 'cert-file', 'key-file'],
    validate: (p, f) => requireCertFiles(f),
    run: (c, p, f) => c.createCertificate({ name: f.name, certificate: readFile(f['cert-file']), certificateKey: readFile(f['key-file']), caCertificate: f['ca-file'] ? readFile(f['ca-file']) : undefined, description: f.description }),
  },
  'certificates delete': {
    risk: 'destructive', usage: 'certificates delete <certificateCode> --confirm <certificateCode>', positionals: ['certificateCode'],
    confirmTarget: first, run: (c, p) => c.deleteCertificate(p[0]),
  },

  // ── scheduled activities ──────────────────────────────────────────────────
  'activities list': {
    risk: 'read', usage: 'activities list <environmentCode> [--type <t>] [--status <s>]', positionals: ['environmentCode'], flags: { type: str(), status: str() },
    run: (c, p, f) => c.listScheduledActivities(p[0], { activityType: f.type, status: f.status }),
  },
  'activities get': { risk: 'read', usage: 'activities get <environmentCode> <activityCode>', positionals: ['environmentCode', 'activityCode'], run: (c, p) => c.getScheduledActivity(p[0], p[1]) },
  'activities create': {
    risk: 'write', usage: 'activities create <environmentCode> --type <t> --at <ISO-8601 timestamp>', positionals: ['environmentCode'],
    flags: { type: str(), at: str({ pattern: ISO_8601, patternHint: 'ISO-8601 timestamp, e.g. 2030-01-01T02:00:00Z' }) }, required: ['type', 'at'],
    environments: (p) => [p[0]], run: (c, p, f) => c.createScheduledActivity(p[0], { activityType: f.type, scheduledTimestamp: f.at }),
  },
  'activities cancel': {
    risk: 'destructive', usage: 'activities cancel <environmentCode> <activityCode> --confirm <activityCode>', positionals: ['environmentCode', 'activityCode'],
    environments: (p) => [p[0]], confirmTarget: (p) => p[1], run: (c, p) => c.cancelScheduledActivity(p[0], p[1]),
  },

  // ── properties ────────────────────────────────────────────────────────────
  'properties get': { risk: 'read', usage: 'properties get <environmentCode> <serviceCode> <propertyCode>', positionals: ['environmentCode', 'serviceCode', 'propertyCode'], run: (c, p) => c.getProperty(p[0], p[1], p[2]) },
  'properties set': {
    risk: 'write', usage: 'properties set <environmentCode> <serviceCode> <propertyCode> --key <k> --value <v>',
    positionals: ['environmentCode', 'serviceCode', 'propertyCode'], flags: { key: str(), value: str({ allowEmpty: true }) }, required: ['key', 'value'],
    environments: (p) => [p[0]], run: (c, p, f) => c.putProperty(p[0], p[1], p[2], { key: f.key, value: f.value }),
  },

  // ── roles ─────────────────────────────────────────────────────────────────
  'roles list': { risk: 'read', usage: 'roles list', run: (c) => c.listRoles() },
  'roles list-users': { risk: 'read', usage: 'roles list-users', run: (c) => c.listUserRoles() },
  'roles assign': {
    risk: 'destructive', // grants access: treated as privilege change
    usage: 'roles assign --username <u> --email <e> --role <r> --environments <e1,e2,...> --confirm <u>',
    flags: { username: str({ pattern: /^\S+$/, patternHint: 'no whitespace' }), email: str({ pattern: EMAIL, patternHint: 'a valid email address' }), role: str(), environments: str() },
    required: ['username', 'email', 'role', 'environments'],
    environments: (p, f) => splitList(f.environments), confirmTarget: (p, f) => f.username,
    run: (c, p, f) => c.assignUserRole({ username: f.username, email: f.email, role: f.role, environments: splitList(f.environments) }),
  },
  'roles unassign': {
    risk: 'destructive', usage: 'roles unassign --username <u> --role <r> --confirm <u>',
    flags: { username: str({ pattern: /^\S+$/, patternHint: 'no whitespace' }), role: str() }, required: ['username', 'role'],
    confirmTarget: (p, f) => f.username, run: (c, p, f) => c.deleteUserRole({ username: f.username, role: f.role }),
  },
};

function splitList(value) { return String(value).split(',').map((e) => e.trim()).filter(Boolean); }

// ─── Parsing ─────────────────────────────────────────────────────────────────

const RESOURCES = [...new Set(Object.keys(COMMANDS).map((k) => k.split(' ')[0]))];

/**
 * Parses the full argv. Resource and action must be the first two tokens.
 * @returns {{kind:'help'|'health'|'command', ...}}
 */
function parseCli(argv) {
  const head = [];
  if (argv[0] && !argv[0].startsWith('--')) head.push(argv[0]);
  if (head.length && argv[1] && !argv[1].startsWith('--')) head.push(argv[1]);
  const rest = argv.slice(head.length);

  if (head.length < 2) {
    const { positionals, flags } = parseArgs(rest, GLOBAL_FLAGS);
    if (flags.help || (head.length === 0 && !rest.length)) return { kind: 'help' };
    if (flags['health-check'] && head.length === 0 && !positionals.length) return { kind: 'health', flags };
    throw new UsageError('Missing resource/action', 'Usage: node portal.js <resource> <action> [args] [--flags]. Try --help.');
  }

  const resource = ALIASES[head[0]] || head[0];
  const key = `${resource} ${head[1]}`;
  const def = COMMANDS[key];
  if (!def) {
    if (!RESOURCES.includes(resource)) throw new UsageError(`Unknown resource "${head[0]}"`, `Resources: ${RESOURCES.join(', ')}`);
    const actions = Object.keys(COMMANDS).filter((k) => k.startsWith(`${resource} `)).map((k) => k.split(' ')[1]);
    throw new UsageError(`Unknown action "${head[1]}" for ${resource}`, `Actions: ${actions.join(', ')}`);
  }

  const { positionals, flags } = parseArgs(rest, { ...GLOBAL_FLAGS, ...(def.flags || {}) });
  if (flags.help) return { kind: 'help', key, def };

  const names = def.positionals || [];
  if (positionals.length !== names.length) {
    throw new UsageError(`${key} expects ${names.length} positional argument(s)${names.length ? `: ${names.map((n) => `<${n}>`).join(' ')}` : ''}, got ${positionals.length}`, `Usage: ${def.usage}`);
  }
  positionals.forEach((value, i) => {
    if (!CODE.test(value)) throw new UsageError(`Invalid <${names[i]}> "${value}"`, `Expected: ${CODE_HINT}`);
  });
  for (const req of def.required || []) {
    if (flags[req] === undefined) throw new UsageError(`Missing --${req} for ${key}`, `Usage: ${def.usage}`);
  }
  if (def.validate) def.validate(positionals, flags);

  return { kind: 'command', key, def, positionals, flags };
}

/** Facts the policy needs about a parsed command. */
function describe({ def, positionals, flags }) {
  return {
    risk: typeof def.risk === 'function' ? def.risk(flags) : def.risk,
    environments: def.environments ? def.environments(positionals, flags) : [],
    confirmTarget: def.confirmTarget ? def.confirmTarget(positionals, flags) : undefined,
    prodExempt: Boolean(def.prodExempt),
    resolvesEnvironmentAtRuntime: Boolean(def.lateEnvironments),
  };
}

function usageText() {
  const lines = ['Usage: node portal.js <resource> <action> [args] [--flags]', '', 'Global flags: --dry-run  --allow-prod  --confirm <target>  --env-file <path>  --help', ''];
  for (const def of Object.values(COMMANDS)) lines.push(`  ${def.usage}`);
  lines.push('', '  --health-check');
  return lines.join('\n');
}

module.exports = { COMMANDS, parseCli, describe, usageText, UNKNOWN_ENVIRONMENT };
