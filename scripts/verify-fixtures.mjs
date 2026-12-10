import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const project = fileURLToPath(new URL('../', import.meta.url));
export const fixtures = new Map([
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

export function readFixture(id) {
  const base = fixtures.get(id);
  if (!base) throw new Error('Unknown verification fixture.');
  const fixture = path.join(project, 'evals', 'cases', id);
  const input = JSON.parse(readFileSync(path.join(fixture, 'input.json'), 'utf8'));
  const regression = readFileSync(path.join(fixture, 'reviewed-regression.txt'), 'utf8');
  const fixedSource = readFileSync(path.join(fixture, 'reviewed-fix.ts'), 'utf8');
  return { base, input, regression, fixedSource };
}

export function checkStage(fixture, stage, config, source) {
  mkdirSync(path.join(stage, 'src'), { recursive: true });
  mkdirSync(path.join(stage, 'tests'), { recursive: true });
  writeFileSync(path.join(stage, 'src', fixture.base + '.ts'), source);
  writeFileSync(path.join(stage, 'tests', 'original.test.ts'), fixture.input.test.text);
  writeFileSync(path.join(stage, 'tests', 'regression.test.ts'), fixture.regression);
  return runTests(stage, config);
}

export const assertionFailed = (test) =>
  test.status === 'failed' && test.failures.some((message) => message.includes('AssertionError'));

export function baselineReproduced(before) {
  const original = before.suites.find((suite) => suite.file === 'original.test.ts');
  const allTests = before.suites.flatMap((suite) => suite.tests);
  if (allTests.some((test) => test.status !== 'passed' && !assertionFailed(test))) {
    throw new Error('Baseline had a skipped test or a non-assertion error.');
  }
  if (before.exitCode !== (allTests.some(assertionFailed) ? 1 : 0)) {
    throw new Error('Vitest exit code did not match the baseline test results.');
  }
  return original.tests.some(assertionFailed);
}

export function passedAllChecks(stage) {
  return stage.exitCode === 0 && stage.suites.every(
    (suite) => suite.status === 'passed' && suite.tests.every((test) => test.status === 'passed'),
  );
}

function verifyCase(id, directory, config) {
  const fixture = readFixture(id);
  const result = { case: id, status: 'runner_error', before: null, after: null };
  result.before = checkStage(fixture, path.join(directory, id, 'before'), config, fixture.input.source.text);
  if (!baselineReproduced(result.before)) {
    result.status = 'not_reproduced';
    return result;
  }
  result.after = checkStage(fixture, path.join(directory, id, 'after'), config, fixture.fixedSource);
  result.status = passedAllChecks(result.after) ? 'verified' : 'still_failing';
  return result;
}

export function createVerificationRun(prefix) {
  const runs = path.join(project, 'evals', 'runs');
  mkdirSync(runs, { recursive: true });
  const directory = mkdtempSync(path.join(runs, prefix));
  const config = path.join(directory, 'vitest.config.mjs');
  writeFileSync(config, "export default { test: { include: ['tests/*.test.ts'], maxWorkers: 1 } };\n");
  return { directory, config };
}

function main() {
  const args = process.argv.slice(2);
  const requested = args.length ? [...new Set(args)] : [...fixtures.keys()];
  if (requested.some((id) => !fixtures.has(id))) {
    console.error('Usage: npm run eval:verify -- [zero] [boundary] [mutation]');
    process.exitCode = 1;
  } else {
    // shortcut: only checked-in, reviewed fixtures can execute; arbitrary patches need an isolated runner.
    const { directory, config } = createVerificationRun('fixture-verification-');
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
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) main();
