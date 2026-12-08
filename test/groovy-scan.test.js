'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { scanGroovy } = require('../scripts/lib/groovy-scan');

const ids = (list) => list.map((x) => x.id);

test('read-only scripts are clean', () => {
  const r = scanGroovy("def ps = spring.getBean('productService'); return ps.getProductForCode(cv, 'X')?.name");
  assert.deepEqual(r, { forbidden: [], sideEffects: [] });
});

test('flags model persistence as side effect', () => {
  assert.deepEqual(ids(scanGroovy('modelService.save(p)').sideEffects), ['model-write']);
  assert.deepEqual(ids(scanGroovy('modelService.removeAll(list)').sideEffects), ['model-write']);
});

test('flags imports, cronjobs, processes, solr, mail, outbound http, files, transactions', () => {
  const cases = {
    'importService.importData(cfg)': 'impex-import',
    'cronJobService.performCronJob(cj, true)': 'cronjob-run',
    'businessProcessService.startProcess(p)': 'process-start',
    'solrIndexerService.updateIndex()': 'solr-index',
    'emailService.send(m)': 'email',
    "new URL('http://x').text": 'outbound-http',
    'new RestTemplate()': 'outbound-http',
    "new File('/tmp/a').text = 'x'": 'file-io',
    'Transaction.current().commit()': 'tx-control',
  };
  for (const [src, id] of Object.entries(cases)) {
    assert.ok(ids(scanGroovy(src).sideEffects).includes(id), `${src} -> ${id}`);
  }
});

test('forbids process execution and dynamic code loading', () => {
  const cases = {
    "'ls'.execute()": 'process-exec',
    "['sh','-c','id'].execute()": 'process-exec',
    'new ProcessBuilder("ls")': 'process-exec',
    'Runtime.getRuntime().exec("ls")': 'process-exec',
    'System.exit(0)': 'jvm-exit',
    'new GroovyShell().evaluate(x)': 'dynamic-eval',
    'Eval.me("1")': 'dynamic-eval',
    'Class.forName("a.B")': 'reflection-load',
  };
  for (const [src, id] of Object.entries(cases)) {
    assert.ok(ids(scanGroovy(src).forbidden).includes(id), `${src} -> ${id}`);
  }
});

test('does not hide code behind comment-like strings', () => {
  const r = scanGroovy("println 'http://a'; modelService.save(x)");
  assert.ok(ids(r.sideEffects).includes('model-write'));
});

test('empty or non-string input is clean', () => {
  assert.deepEqual(scanGroovy(''), { forbidden: [], sideEffects: [] });
  assert.deepEqual(scanGroovy(undefined), { forbidden: [], sideEffects: [] });
});
