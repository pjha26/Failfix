import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { examples } from '../lib/examples';
import { buildArtifacts } from '../lib/patch';

test('a saved walkthrough exports applicable changes and invalidates stale results', async ({
  page,
}) => {
  await page.goto('/workspace');
  await page.getByRole('button', { name: /Zero is a value/ }).click();
  await page.getByRole('button', { name: 'Open saved walkthrough' }).click();
  await page.getByRole('link', { name: /View findings/ }).click();
  await expect(page.locator('#test-findings')).toBeFocused();
  await expect(
    page.getByText('Saved example · hand-authored walkthrough'),
  ).toBeVisible();
  await expect(page.getByText('Tests have not been run here')).toBeVisible();
  const compare = page.getByRole('button', { name: 'Compare before and after' });
  await compare.click();
  await expect(compare).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByLabel('Before source')).toContainText('return value || 3;');
  await expect(page.getByLabel('After source')).toContainText('return value ?? 3;');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await compare.click();
  await expect(page.getByLabel('Proposed unified patch')).toBeVisible();

  await page.getByLabel('Local test outcome').selectOption('passed');
  const pendingReview = page.waitForEvent('download');
  const reviewButton = page.getByRole('button', { name: 'Download review report' });
  await reviewButton.click();
  const review = await pendingReview;
  expect(review.suggestedFilename()).toBe('failfix-review.txt');
  const report = await readFile((await review.path())!, 'utf8');
  expect(report).toContain('Proposal: Hand-authored example');
  expect(report).toContain('Local test outcome (reported by developer): Passed');
  expect(report).toContain('Original test: tests/retry-count.test.ts');
  expect(report).not.toContain('return value');
  expect(report).not.toContain('AssertionError');
  await page.getByRole('tab', { name: 'Regression test', exact: true }).click();
  await expect(page.getByLabel('Proposed regression test')).toContainText(
    'toBe(0)',
  );
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download patch' }).click();
  const downloaded = await pending;
  const path = await downloaded.path();
  expect(path).toBeTruthy();
  const bytes = await readFile(path!, 'utf8');
  expect(bytes).toBe(
    buildArtifacts(examples[0].input, examples[0].analysis).artifacts!.patch,
  );
  await page.getByRole('button', { name: /source L2/ }).click();
  await expect(page.getByRole('tab', { name: 'Source code' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await page
    .getByRole('textbox', { name: 'Source code', exact: true })
    .fill('export const changed = true;');
  await expect(page.getByRole('link', { name: /View findings/ })).toHaveCount(0);
  await expect(reviewButton).toHaveCount(0);
  await expect(page.getByText(/Inputs changed. Reanalyze/)).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Download patch' }),
  ).toBeDisabled();
});

test('a successful live-response flow is rendered without a saved-example label', async ({
  page,
}) => {
  await page.route('**/api/analyze', (route) =>
    route.fulfill({
      json: {
        ...buildArtifacts(examples[0].input, examples[0].analysis),
        requestId: 'browser-mocked-response',
        durationMs: 1234,
      },
    }),
  );
  await page.goto('/workspace');
  await page.getByRole('button', { name: /Zero is a value/ }).click();
  await page.getByRole('button', { name: 'Analyze failure' }).click();
  await expect(
    page.getByText('Patch matches the supplied source', { exact: false }),
  ).toBeVisible();
  await expect(
    page.getByText('Saved example · hand-authored walkthrough'),
  ).toHaveCount(0);
  await expect(page.getByLabel('Proposed unified patch')).toContainText(
    'return value ?? 3;',
  );
});

test('provider errors preserve input and provide a recovery message', async ({
  page,
}) => {
  await page.route('**/api/analyze', (route) =>
    route.fulfill({
      status: 503,
      json: {
        error: 'Groq is busy. Please try later.',
        requestId: 'test-error',
      },
    }),
  );
  await page.goto('/workspace');
  await page.getByRole('button', { name: /Zero is a value/ }).click();
  await page.getByRole('button', { name: 'Analyze failure' }).click();
  await expect(
    page.getByRole('alert', { name: 'Analysis error' }),
  ).toContainText('Groq is busy');
  await expect(
    page.getByRole('textbox', { name: 'Source code', exact: true }),
  ).toHaveValue(examples[0].input.source.text);
  await expect(
    page.getByRole('button', { name: 'Analyze failure' }),
  ).toBeEnabled();
});

test('a context answer survives an API error and becomes part of the reviewed inputs', async ({ page }) => {
  const analysis = {
    ...examples[0].analysis,
    status: 'needs_context',
    edits: [],
    regressionTest: null,
    questions: ['What should a missing input return?'],
  };
  const requests: (typeof examples)[number]['input'][] = [];
  await page.route('**/api/analyze', (route) => {
    requests.push(route.request().postDataJSON());
    if (requests.length === 1) {
      return route.fulfill({
        json: { analysis, artifacts: null, requestId: 'context', durationMs: 50 },
      });
    }
    if (requests.length === 2) {
      return route.fulfill({ status: 502, json: { error: 'Groq is busy' } });
    }
    return route.fulfill({
      json: {
        ...buildArtifacts(examples[0].input, examples[0].analysis),
        requestId: 'fix-' + requests.length,
        durationMs: 50,
      },
    });
  });
  await page.goto('/workspace');
  await page.getByRole('button', { name: /Zero is a value/ }).click();
  await page.getByRole('button', { name: 'Analyze failure' }).click();
  await expect(
    page.getByText('What should a missing input return?'),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Download patch' }),
  ).toHaveCount(0);
  const answer = page.getByLabel('Clarify expected behavior');
  const reanalyze = page.getByRole('button', { name: 'Reanalyze with context' });
  const clarification = 'Return 3 only for an undefined value. Preserve 0.';
  await expect(reanalyze).toBeDisabled();
  await answer.fill('€'.repeat(683));
  await expect(reanalyze).toBeDisabled();
  await answer.fill(clarification);
  await reanalyze.click();
  await expect(page.getByRole('alert', { name: 'Analysis error' })).toContainText('Groq is busy');
  await expect(answer).toHaveValue(clarification);
  await reanalyze.click();
  await expect(page.getByRole('button', { name: 'Download patch' })).toBeEnabled();
  await expect(page.getByLabel('What should happen?')).toHaveValue(clarification);
  expect(requests[2]).toEqual({ ...requests[0], expectedBehavior: clarification });

  const outcome = page.getByLabel('Local test outcome');
  await expect(outcome).toHaveValue('not-run');
  await outcome.selectOption('passed');
  await expect(outcome).toHaveValue('passed');
  await page.getByRole('button', { name: 'Analyze failure' }).click();
  await expect(outcome).toHaveValue('not-run');
});

test('the workspace fits the viewport and is reachable by keyboard', async ({
  page,
}) => {
  await page.goto('/workspace');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'FailFix home' })).toBeFocused();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.getByRole('button', { name: /hidden side effect/ }).click();
  await page.getByRole('button', { name: 'Open saved walkthrough' }).click();
  await expect(page.getByText('PROPOSED FIX', { exact: true })).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
});

test('evidence selects the exact source line after a CRLF file upload', async ({
  page,
}) => {
  const example = examples[0];
  await page.route('**/api/analyze', async (route) => {
    const input = route.request().postDataJSON();
    await route.fulfill({
      json: {
        ...buildArtifacts(input, example.analysis),
        requestId: 'crlf-review',
        durationMs: 1,
      },
    });
  });
  await page.goto('/workspace?example=zero');
  await page.getByLabel('Open source file').setInputFiles({
    name: 'retry-count.ts',
    mimeType: 'text/plain',
    buffer: Buffer.from(example.input.source.text.replace(/\n/g, '\r\n')),
  });
  await page
    .getByRole('button', { name: 'Analyze failure', exact: false })
    .click();
  await page.getByRole('button', { name: /source L2/ }).click();
  const source = page.getByRole('textbox', {
    name: 'Source code',
    exact: true,
  });
  await expect(source).toBeFocused();
  expect(
    await source.evaluate((el) => {
      const area = el as HTMLTextAreaElement;
      return area.value.slice(area.selectionStart, area.selectionEnd);
    }),
  ).toBe(example.input.source.text.split('\n')[1]);
});
