import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { boundedJson, inspectResponse, optionsFrom } from './evaluate-ai.mjs';
import {
  assertionFailed,
  baselineReproduced,
  checkStage,
  createVerificationRun,
  fixtures,
  passedAllChecks,
  readFixture,
} from './verify-fixtures.mjs';

// Only these checked-in expressions can be selected for execution. Include
// plausible incorrect repairs so independent tests can reject regressions.
const reviewedAlternatives = {
  zero: ['value === undefined ? 3 : value', 'value !== undefined ? value : 3', 'value ?? 0'],
  boundary: ['items.at(-1)', 'items.at(0)'],
  mutation: ['scores.slice().sort((a, b) => b - a)', '[...scores].sort((a, b) => a - b)'],
};

function normalized(source) {
  return source.trim().split(/\r?\n/).map((line) => line.trim()).join('\n');
}

function reviewedCandidate(id, fixture, proposedSource) {
  const candidates = [
    fixture.fixedSource,
    ...reviewedAlternatives[id].map((expression) =>
      fixture.input.source.text.replace(/  return [^\n]+;/, '  return ' + expression + ';'),
    ),
  ];
  return candidates.find((candidate) => normalized(candidate) === normalized(proposedSource));
}

export async function repairCase(id, run, propose) {
  const fixture = readFixture(id);
  const stage = (name, source) =>
    checkStage(fixture, path.join(run.directory, id, name), run.config, source);
  const result = { case: id, status: 'not_reproduced', before: null, attempts: [] };
  result.before = stage('before', fixture.input.source.text);
  if (!baselineReproduced(result.before)) return result;

  let input = fixture.input;
  for (let index = 1; index <= 2; index++) {
    const { data, ...metadata } = await propose(input);
    const attempt = { number: index, ...metadata, status: 'request_failed' };
    result.attempts.push(attempt);
    if (!data) {
      result.status = attempt.status;
      break;
    }
    try {
      inspectResponse(input, data);
    } catch {
      attempt.status = 'invalid_proposal';
      result.status = attempt.status;
      break;
    }

    if (data.artifacts) attempt.proposedSource = data.artifacts.fixedSource;
    const source = data.artifacts && reviewedCandidate(id, fixture, attempt.proposedSource);
    if (!source) {
      attempt.status = data.artifacts ? 'outside_reviewed_candidates' : data.analysis.status;
      result.status = attempt.status;
      break;
    }

    attempt.tests = stage('attempt-' + index, source);
    if (passedAllChecks(attempt.tests)) {
      attempt.status = 'verified';
      result.status = attempt.status;
      break;
    }
    const failures = attempt.tests.suites.flatMap((suite) => suite.tests)
      .filter(assertionFailed)
      .flatMap((test) => test.failures.map((message) => {
        const assertion = message.slice(message.indexOf('AssertionError')).split(/\r?\n\s*at\s/)[0];
        return test.name + ': ' + assertion;
      }));
    attempt.status = failures.length ? 'still_failing' : 'test_error';
    result.status = attempt.status;
    if (!failures.length || index === 2) break;

    input = {
      ...fixture.input,
      expectedBehavior: fixture.input.expectedBehavior +
        '\nThe previous candidate failed verification. Revise the original source.\n' +
        'Previous source:\n' + source +
        '\nFailed Vitest assertions:\n' + failures.join('\n').slice(0, 900),
    };
  }
  return result;
}

async function requestProposal(baseUrl, input) {
  const started = Date.now();
  try {
    const response = await fetch(baseUrl + '/api/analyze', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        Connection: 'close',
      },
      body: JSON.stringify(input),
      redirect: 'error',
      signal: AbortSignal.timeout(105_000),
    });
    const data = await boundedJson(response);
    const count = response.headers.get('x-failfix-tokens');
    return {
      data: response.ok ? data : null,
      errorCode: response.ok ? null : (
        typeof data?.code === 'string' && /^[A-Z_]{1,64}$/.test(data.code)
          ? data.code
          : 'HTTP_' + response.status
      ),
      model: response.headers.get('x-failfix-model'),
      promptHash: response.headers.get('x-failfix-prompt-sha256'),
      tokens: count && /^\d+$/.test(count) ? Number(count) : null,
      elapsedMs: Date.now() - started,
    };
  } catch {
    return { data: null, errorCode: 'REQUEST_OR_RESPONSE_FAILED', elapsedMs: Date.now() - started };
  }
}

async function main() {
  const args = process.argv.slice(2);
  const options = optionsFrom(args.includes('--case') || args.some((arg) => arg.startsWith('--case=')) ? args : [
    ...args, ...[...fixtures.keys()].flatMap((id) => ['--case', id]),
  ]);
  if (options.help || !options.live) {
    console.log('Usage: npm run eval:repair -- --live [--case zero] [--base-url http://127.0.0.1:3000]');
    return;
  }
  if (options.repeat !== 1 || options.cases.some((id) => !fixtures.has(id))) {
    throw new Error('Choose zero, boundary, or mutation. Each runs once with at most one revision.');
  }
  const health = await fetch(options.baseUrl + '/api/health', {
    headers: { Connection: 'close' },
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  });
  if (!health.ok || (await boundedJson(health)).service !== 'failfix') {
    throw new Error('Start FailFix at the loopback URL before running live repair.');
  }

  const run = createVerificationRun('repair-loop-');
  const report = path.join(run.directory, 'report.json');
  const cases = [];
  console.log('Report: ' + report);
  for (const id of options.cases) {
    try {
      const result = await repairCase(id, run, (input) => requestProposal(options.baseUrl, input));
      cases.push(result);
      console.log(id + ': ' + result.status + ' (' + result.attempts.length + ' proposal requests)');
    } catch (error) {
      cases.push({ case: id, status: 'runner_error', error: error.message });
      console.error(id + ': ' + error.message);
    }
    writeFileSync(report, JSON.stringify({ mode: 'reviewed-fixture-repair', cases }, null, 2) + '\n');
  }
  if (cases.some((entry) => entry.status !== 'verified')) process.exitCode = 1;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
