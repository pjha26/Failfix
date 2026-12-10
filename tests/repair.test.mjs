import { expect, it } from 'vitest';
import { examples } from '../lib/examples';
import { buildArtifacts } from '../lib/patch';
import { repairCase } from '../scripts/repair-fixtures.mjs';
import { createVerificationRun } from '../scripts/verify-fixtures.mjs';

it('sends a failed independent assertion once and verifies the revision', async () => {
  const seen = [];
  const run = createVerificationRun('repair-test-');
  const result = await repairCase('zero', run, async (input) => {
    seen.push(input);
    const analysis = {
      ...examples[0].analysis,
      edits: [{
        original: 'return value || 3;',
        replacement: seen.length === 1 ? 'return value ?? 0;' : 'return value ?? 3;',
      }],
    };
    return { data: buildArtifacts(input, analysis) };
  });

  expect(seen).toHaveLength(2);
  expect(seen[1].source).toEqual(seen[0].source);
  expect(seen[1].test).toEqual(seen[0].test);
  expect(seen[1].log).toEqual(seen[0].log);
  expect(seen[1].expectedBehavior).toContain('AssertionError');
  expect(seen[1].expectedBehavior).toMatch(/expected \+?0 to be 3/);
  expect(result.attempts.map((attempt) => attempt.status)).toEqual([
    'still_failing',
    'verified',
  ]);
  expect(result.status).toBe('verified');
}, 60_000);

it('records an out-of-set proposal without running or retrying it', async () => {
  const run = createVerificationRun('repair-test-');
  const result = await repairCase('zero', run, async (input) => ({
    data: buildArtifacts(input, {
      ...examples[0].analysis,
      edits: [{ original: 'return value || 3;', replacement: 'return 102;' }],
    }),
  }));

  expect(result.status).toBe('outside_reviewed_candidates');
  expect(result.attempts).toHaveLength(1);
  expect(result.attempts[0].tests).toBeUndefined();
}, 30_000);
