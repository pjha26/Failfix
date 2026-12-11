import { createHash, timingSafeEqual } from 'node:crypto';

const inviteHeader = 'x-failfix-beta-code';
const validCode = /^[A-Za-z0-9_-]{32,128}$/;

export type AnalysisMode = 'paused' | 'invite' | 'open';

export function analysisMode(): AnalysisMode {
  if (process.env.ANALYSIS_ENABLED === 'false') return 'paused';
  const code = process.env.ANALYSIS_BETA_CODE?.trim();
  if (code) return validCode.test(code) ? 'invite' : 'paused';
  return process.env.RENDER === 'true' || process.env.RENDER_EXTERNAL_URL
    ? 'paused'
    : 'open';
}

export function matchesAnalysisInvite(request: Request) {
  const expected = process.env.ANALYSIS_BETA_CODE?.trim() ?? '';
  const provided = request.headers.get(inviteHeader) ?? '';
  if (!validCode.test(expected) || !validCode.test(provided)) return false;
  const hash = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(hash(provided), hash(expected));
}
