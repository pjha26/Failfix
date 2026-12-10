'use client';
import { useState } from 'react';
import { parsePatch } from 'diff';
import {
  byteLength,
  type AnalysisInput,
  type AnalysisResponse,
} from '@/lib/contracts';

const verificationLabels = {
  'not-run': 'Not run',
  passed: 'Passed',
  'still-failing': 'Still failing',
} as const;

function PatchComparison({ patch }: { patch: string }) {
  const hunks = parsePatch(patch)[0]?.hunks ?? [];
  return (
    <div className="patch-comparison" aria-label="Source comparison">
      {hunks.map((hunk) => (
        <div className="comparison-hunk" key={hunk.oldStart}>
          {(['Before', 'After'] as const).map((side) => {
            const before = side === 'Before';
            const marker = before ? '-' : '+';
            const start = before ? hunk.oldStart : hunk.newStart;
            return (
              <section className="comparison-side" key={side}>
                <h4>{side} <span>Line {Math.max(1, start)}</span></h4>
                <pre className="diff-view" aria-label={side + ' source'} tabIndex={0}>
                  <code>
                    {hunk.lines
                      .filter((line) => line.startsWith(' ') || line.startsWith(marker))
                      .map((line, index) => (
                        <span
                          key={index}
                          className={line.startsWith(marker) ? (before ? 'diff-remove' : 'diff-add') : undefined}
                        >
                          {line || ' '}{'\n'}
                        </span>
                      ))}
                  </code>
                </pre>
              </section>
            );
          })}
        </div>
      ))}
    </div>
  );
}

function download(filename: string, content: string) {
  const url = URL.createObjectURL(
    new Blob([content], { type: 'text/plain;charset=utf-8' }),
  );
  const link = document.createElement('a');
  link.href = url;
  link.download = filename.replace(/[^a-zA-Z0-9_.-]/g, '_');
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ResultPanel({
  result,
  input,
  stale,
  busy,
  savedExample,
  onEvidence,
  onReanalyze,
}: {
  result: AnalysisResponse;
  input: AnalysisInput;
  stale: boolean;
  busy: boolean;
  savedExample: string | null;
  onEvidence: (
    kind: 'source' | 'test' | 'log',
    start: number,
    end: number,
  ) => void;
  onReanalyze?: (expectedBehavior: string) => void;
}) {
  const [view, setView] = useState<'patch' | 'test'>('patch');
  const [compare, setCompare] = useState(false);
  const [copyStatus, setCopyStatus] = useState('');
  const [expectedBehavior, setExpectedBehavior] = useState(
    input.expectedBehavior,
  );
  const [verification, setVerification] =
    useState<keyof typeof verificationLabels>('not-run');
  const { analysis, artifacts } = result;
  const updatedBehavior = expectedBehavior.trim();
  const behaviorTooLong = byteLength(updatedBehavior) > 2048;
  const canReanalyze =
    !busy && !behaviorTooLong && !!updatedBehavior &&
    updatedBehavior !== input.expectedBehavior.trim();
  function downloadReview() {
    if (!artifacts || stale || busy) return;
    const origin = savedExample
      ? 'Hand-authored example'
      : result.origin === 'manual'
        ? 'User-supplied proposal'
        : 'Groq proposal';
    download('failfix-review.txt', [
      'FailFix repair review',
      '',
      `Proposal: ${origin}`,
      `Reference: ${result.requestId}`,
      'Patch applicability: Matches the supplied source',
      `Local test outcome (reported by developer): ${verificationLabels[verification]}`,
      'Verification source: Developer self-report',
      '',
      `Source file: ${input.source.path}`,
      `Original test: ${input.test.path}`,
      `Proposed regression test: ${artifacts.regressionPath}`,
      '',
      'Share with the separately downloaded patch if appropriate.',
      '',
    ].join('\n'));
  }
  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopyStatus('Copied to clipboard.');
    } catch {
      setCopyStatus('Clipboard unavailable. Select the text or use Download.');
    }
  }
  return (
    <div className={`result-content${stale ? ' stale-result' : ''}`}>
      {result.origin === 'manual' && (
        <div className="saved-banner manual-result-banner">
          <strong>User-supplied proposal · validated structure</strong>
          <span>
            No model call was made by FailFix. Review the diagnosis and run
            tests locally.
          </span>
        </div>
      )}
      {savedExample && (
        <div className="saved-banner">
          <strong>Saved example · hand-authored walkthrough</strong>
          <span>This is an illustrative result, not a live Groq response.</span>
        </div>
      )}
      {stale && (
        <div className="stale-banner" role="status">
          Inputs changed. Reanalyze or validate the proposal again before using
          this result. Downloads and evidence links are disabled.
        </div>
      )}
      <div className="result-meta">
        <span className={artifacts ? 'result-badge' : 'context-badge'}>
          {artifacts
            ? 'PROPOSED FIX'
            : analysis.status === 'needs_context'
              ? 'MORE CONTEXT NEEDED'
              : 'OUTSIDE SUPPORTED SCOPE'}
        </span>
        {!savedExample && result.origin !== 'manual' && (
          <span>{(result.durationMs / 1000).toFixed(1)}s</span>
        )}
      </div>
      <h3 className="result-title">
        {artifacts ? 'Here’s what’s happening.' : 'Let’s clarify the problem.'}
      </h3>
      <p className="diagnosis">{analysis.summary}</p>
      {!!analysis.evidence.length && (
        <section className="evidence-section" aria-label="Evidence">
          <h4>FOLLOW THE EVIDENCE</h4>
          {analysis.evidence.map((evidence, index) => (
            <button
              className="evidence"
              disabled={stale}
              key={index}
              onClick={() =>
                onEvidence(evidence.input, evidence.startLine, evidence.endLine)
              }
            >
              <span className="evidence-location">
                {evidence.input}{' '}
                <b>
                  L{evidence.startLine}
                  {evidence.endLine !== evidence.startLine
                    ? `–${evidence.endLine}`
                    : ''}{' '}
                  ↗
                </b>
              </span>
              <span>{evidence.explanation}</span>
            </button>
          ))}
        </section>
      )}
      {!!analysis.questions.length && (
        <section className="questions">
          <h4>What we need</h4>
          <ul>
            {analysis.questions.map((question) => (
              <li key={question}>{question}</li>
            ))}
          </ul>
          {analysis.status === 'needs_context' && !stale && onReanalyze && (
            <form
              className="context-answer"
              onSubmit={(event) => {
                event.preventDefault();
                if (canReanalyze) onReanalyze(updatedBehavior);
              }}
            >
              <label htmlFor="review-expected-behavior">Clarify expected behavior</label>
              <textarea
                id="review-expected-behavior"
                aria-describedby="review-context-help"
                aria-invalid={behaviorTooLong}
                rows={3}
                value={expectedBehavior}
                onChange={(event) => setExpectedBehavior(event.target.value)}
                disabled={busy}
              />
              <p id="review-context-help">
                {behaviorTooLong
                  ? 'Keep the expected behavior within 2048 bytes.'
                  : 'Include the relevant existing behavior and answer the questions in full. Reanalysis sends your inputs and this answer to Groq.'}
              </p>
              <button className="primary-button" disabled={!canReanalyze}>
                Reanalyze with context
              </button>
            </form>
          )}
        </section>
      )}
      {!!analysis.assumptions.length && (
        <details className="assumptions">
          <summary>Assumptions ({analysis.assumptions.length})</summary>
          <ul>
            {analysis.assumptions.map((assumption) => (
              <li key={assumption}>{assumption}</li>
            ))}
          </ul>
        </details>
      )}
      {artifacts && (
        <>
          <div className="patch-validation">
            <span>✓ Patch matches the supplied source</span>
            <span>Tests have not been run here</span>
          </div>
          <div
            className="result-tabs"
            role="tablist"
            aria-label="Proposed changes"
          >
            <button
              role="tab"
              aria-selected={view === 'patch'}
              aria-controls="change-content"
              onClick={() => setView('patch')}
            >
              Source diff
            </button>
            <button
              role="tab"
              aria-selected={view === 'test'}
              aria-controls="change-content"
              onClick={() => setView('test')}
            >
              Regression test
            </button>
          </div>
          <div className="change-heading">
            <span>
              {view === 'patch' ? input.source.path : artifacts.regressionPath}
            </span>
            {view === 'patch' && (
              <button
                className="text-button comparison-toggle"
                aria-pressed={compare && !stale}
                disabled={stale}
                onClick={() => setCompare(!compare)}
              >
                Compare before and after
              </button>
            )}
            <button
              className="text-button"
              disabled={stale}
              onClick={() =>
                copy(
                  view === 'patch' ? artifacts.patch : artifacts.regressionTest,
                )
              }
            >
              Copy {view === 'patch' ? 'patch' : 'test'}
            </button>
          </div>
          {view === 'patch' && compare && !stale ? (
            <div id="change-content">
              <PatchComparison patch={artifacts.patch} />
            </div>
          ) : <pre
            className="diff-view"
            id="change-content"
            tabIndex={0}
            aria-label={
              view === 'patch'
                ? 'Proposed unified patch'
                : 'Proposed regression test'
            }
          >
            <code>
              {view === 'patch'
                ? artifacts.patch.split('\n').map((line, index) => (
                    <span
                      key={index}
                      className={
                        line.startsWith('+') && !line.startsWith('+++')
                          ? 'diff-add'
                          : line.startsWith('-') && !line.startsWith('---')
                            ? 'diff-remove'
                            : line.startsWith('@@')
                              ? 'diff-position'
                              : ''
                      }
                    >
                      {line || ' '}
                      {'\n'}
                    </span>
                  ))
                : artifacts.regressionTest}
            </code>
          </pre>}
          <div className="downloads">
            <button
              className="secondary-button"
              disabled={stale}
              onClick={() => download('failfix.patch', artifacts.patch)}
            >
              ↓ Download patch
            </button>
            <button
              className="text-button"
              disabled={stale}
              onClick={() =>
                download(
                  input.source.path.split('/').pop()!,
                  artifacts.fixedSource,
                )
              }
            >
              Fixed source
            </button>
            <button
              className="text-button"
              disabled={stale}
              onClick={() =>
                download(
                  artifacts.regressionPath.split('/').pop()!,
                  artifacts.regressionTest,
                )
              }
            >
              Regression test
            </button>
          </div>
          <div className="verify-note">
            <strong>Your next step: verify locally.</strong>
            <p>
              Review the diff and regression test, then apply the patch in your
              repository. Run your existing Vitest suite and the new test using
              your project’s normal test command. Don’t overwrite an existing
              file with the regression-test name.
            </p>
            {!stale && (
              <>
                <p>
                  Rerun <code>{input.test.path}</code> and{' '}
                  <code>{artifacts.regressionPath}</code>.
                </p>
                <label className="verification-outcome">
                  Local test outcome
                  <select
                    value={verification}
                    disabled={busy}
                    onChange={(event) =>
                      setVerification(event.target.value as keyof typeof verificationLabels)
                    }
                  >
                    <option value="not-run">Not run</option>
                    <option value="passed">Passed</option>
                    <option value="still-failing">Still failing</option>
                  </select>
                </label>
                <p>The outcome stays in this tab. The review report includes file names and test status.</p>
                <button className="secondary-button" disabled={busy} onClick={downloadReview}>
                  Download review report
                </button>
              </>
            )}
          </div>
        </>
      )}
      <div className="result-bottom">
        <button
          className="text-button"
          disabled={stale}
          onClick={() => copy(analysis.summary)}
        >
          Copy explanation
        </button>
        <span>
          {savedExample
            ? 'Illustrative example'
            : `Reference ${result.requestId.slice(0, 8)}`}
        </span>
      </div>
      <p role="status" className="copy-status">
        {copyStatus}
      </p>
    </div>
  );
}
