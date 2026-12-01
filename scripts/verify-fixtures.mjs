import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const project = fileURLToPath(new URL('../', import.meta.url));
const fixtures = new Map([
  ['zero', 'retry-count'],
  ['boundary', 'last-item'],
  ['mutation', 'sorted-scores'],
]);

function runTests(directory, config) {
  const output = path.join(directory, 'vitest.json');
  const run = spawnSync(process.execPath, [
    path.join(project, 'node_modules', 'vitest', 'vitest.mjs'),
    'run', '--root', directory, '--config', config,
    '--reporter=json', '--outputFile', output,
  ], {
    cwd: directory,
    env: { ...process.env, GROQ_API_KEY: '' },
    encoding: 'utf8',
    timeout: 30_000,
    windowsHide: true,
  });
  if (run.error) throw run.error;
  if (run.status !== 0 && run.status !== 1) {
    throw new Error('Vitest exited unexpectedly: ' + (run.signal || run.status));
  }
  const report = JSON.parse(readFileSync(output, 'utf8'));
  const suites = report.testResults.map((suite) => ({
    file: path.basename(suite.name),
    status: suite.status,
    tests: suite.assertionResults.map((test) => ({
      name: test.fullName,
      status: test.status,
      failures: test.failureMessages,
    })),
  }));
  if (suites.length !== 2 || suites.some((suite) => !suite.tests.length)) {
    throw new Error('Expected the original and regression suites to run.');
  }
  return { exitCode: run.status, suites };
}

function verifyCase(id, directory, config) {
  const base = fixtures.get(id);
  const fixture = path.join(project, 'evals', 'cases', id);
  const input = JSON.parse(readFileSync(path.join(fixture, 'input.json'), 'utf8'));
  const regression = readFileSync(path.join(fixture, 'reviewed-regression.txt'), 'utf8');
  const fixedSource = readFileSync(path.join(fixture, 'reviewed-fix.ts'), 'utf8');
  const result = { case: id, status: 'runner_error', before: null, after: null };

  for (const phase of ['before', 'after']) {
    const stage = path.join(directory, id, phase);
    mkdirSync(path.join(stage, 'src'), { recursive: true });
    mkdirSync(path.join(stage, 'tests'), { recursive: true });
    writeFileSync(path.join(stage, 'src', base + '.ts'),
      phase === 'before' ? input.source.text : fixedSource);
    writeFileSync(path.join(stage, 'tests', 'original.test.ts'), input.test.text);
    writeFileSync(path.join(stage, 'tests', 'regression.test.ts'), regression);
    result[phase] = runTests(stage, config);

    if (phase === 'before') {
      const original = result.before.suites.find((suite) => suite.file === 'original.test.ts');
      const allTests = result.before.suites.flatMap((suite) => suite.tests);
      const assertionFailed = (test) =>
        test.status === 'failed' && test.failures.some((message) => message.includes('AssertionError'));
      if (allTests.some((test) => test.status !== 'passed' && !assertionFailed(test))) {
        throw new Error('Baseline had a skipped test or a non-assertion error.');
      }
      if (!original?.tests.some(assertionFailed)) {
        result.status = 'not_reproduced';
        return result;
      }
    }
  }

  const passed = result.after.exitCode === 0 && result.after.suites.every(
    (suite) => suite.status === 'passed' && suite.tests.every((test) => test.status === 'passed'),
  );
  result.status = passed ? 'verified' : 'still_failing';
  return result;
}

const args = process.argv.slice(2);
const requested = args.length ? [...new Set(args)] : [...fixtures.keys()];
if (requested.some((id) => !fixtures.has(id))) {
  console.error('Usage: npm run eval:verify -- [zero] [boundary] [mutation]');
  process.exitCode = 1;
} else {
  // shortcut: only checked-in, reviewed fixtures can execute; arbitrary patches need an isolated runner.
  const runs = path.join(project, 'evals', 'runs');
  mkdirSync(runs, { recursive: true });
  const directory = mkdtempSync(path.join(runs, 'fixture-verification-'));
  const config = path.join(directory, 'vitest.config.mjs');
  writeFileSync(config, "export default { test: { include: ['tests/*.test.ts'], maxWorkers: 1 } };\n");
  const cases = requested.map((id) => {
    try {
      return verifyCase(id, directory, config);
    } catch (error) {
      return { case: id, status: 'runner_error', error: error.message };
    }
  });
  const report = path.join(directory, 'report.json');
  writeFileSync(report, JSON.stringify({ mode: 'reviewed-fixtures', cases }, null, 2) + '\n');

  const statuses = (phase) => phase?.suites.map((suite) =>
    suite.file.replace('.test.ts', '') + ': ' + suite.status,
  ).join(', ') || '—';
  console.table(cases.map((entry) => ({
    case: entry.case,
    before: statuses(entry.before),
    after: statuses(entry.after),
    outcome: entry.status,
  })));
  for (const entry of cases) {
    if (entry.error) console.error(entry.case + ': ' + entry.error);
  }
  console.log('Report: ' + report);
  if (cases.some((entry) => entry.status !== 'verified')) process.exitCode = 1;
}
