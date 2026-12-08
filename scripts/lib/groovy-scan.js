'use strict';

/**
 * Best-effort static scan of a Groovy script. NOT a sandbox: Groovy is dynamic and can
 * always evade a regex. Its purpose is to stop accidents and obvious abuse by agents.
 *
 *  - forbidden:   never allowed (process execution, JVM exit, dynamic code loading)
 *  - sideEffects: effects that survive a rolled-back transaction, or writes
 *                 -> require write mode, even without --commit
 */

const FORBIDDEN = [
  { id: 'process-exec', description: 'OS process execution (String.execute, ProcessBuilder, Runtime.exec)',
    pattern: /(['"\]]\s*\.\s*execute\s*\()|\bProcessBuilder\b|\bRuntime\s*\.\s*getRuntime\b/ },
  { id: 'jvm-exit', description: 'System.exit would stop the application server',
    pattern: /\bSystem\s*\.\s*exit\b/ },
  { id: 'dynamic-eval', description: 'Dynamic code evaluation (GroovyShell, Eval)',
    pattern: /\bGroovyShell\b|\bEval\s*\.\s*(me|x|xy|xyz)\b/ },
  { id: 'reflection-load', description: 'Dynamic class loading (Class.forName)',
    pattern: /\bClass\s*\.\s*forName\b/ },
];

const SIDE_EFFECTS = [
  { id: 'model-write', description: 'Persists or removes models (modelService save/remove)',
    pattern: /\.\s*(save|saveAll|remove|removeAll)\s*\(/ },
  { id: 'impex-import', description: 'ImpEx import', pattern: /\bimportService\b|\bImportConfig\b|\bimportData\s*\(/ },
  { id: 'cronjob-run', description: 'Runs a cronjob', pattern: /\bperformCronJob\b|\bcronJobService\b/ },
  { id: 'process-start', description: 'Starts a business process', pattern: /\bbusinessProcessService\b|\bstartProcess\s*\(/ },
  { id: 'solr-index', description: 'Solr indexing operation', pattern: /\bsolrIndexer\w*\b|\bSolrIndexer\w*\b/ },
  { id: 'email', description: 'Sends email', pattern: /\bemailService\b|\bEmailMessage\b/ },
  { id: 'outbound-http', description: 'Outbound network call',
    pattern: /\bnew\s+URL\s*\(|\bRestTemplate\b|\bHttpClient\b|\bHttpURLConnection\b|\bURLConnection\b/ },
  { id: 'file-io', description: 'File system access', pattern: /\bnew\s+File\s*\(|\bFiles\s*\.\s*(write|delete|move|copy)/ },
  { id: 'tx-control', description: 'Manual transaction control', pattern: /\bTransaction\s*\.\s*current\s*\(\s*\)\s*\.\s*(commit|flush)/ },
];

function match(rules, source) {
  return rules.filter((r) => r.pattern.test(source)).map(({ id, description }) => ({ id, description }));
}

function scanGroovy(source) {
  if (typeof source !== 'string' || source === '') return { forbidden: [], sideEffects: [] };
  return { forbidden: match(FORBIDDEN, source), sideEffects: match(SIDE_EFFECTS, source) };
}

module.exports = { scanGroovy };
