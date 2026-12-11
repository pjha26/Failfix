# Operations and beta deployment

## Free beta on Render

1. In the Render dashboard, create a [Blueprint](https://render.com/docs/infrastructure-as-code) from the FailFix GitHub repository on `main`. The repository's [render.yaml](../render.yaml) defines a Free Node web service that binds to Render's port and checks `/api/health`.
2. Confirm the Free plan during setup. Automatic deploys are off so you can promote a tested commit from the dashboard. The build checks the production lockfile for known moderate or higher vulnerabilities before compiling. Render supplies the default HTTPS origin. For a custom domain, set `APP_ORIGIN` before rebuilding.
3. Open the assigned URL and test a saved walkthrough, a manual proposal, and a build investigation before inviting testers. Use public or nonconfidential inputs. Anyone with the link can access this configuration.

The default beta pauses live Groq analysis. Saved walkthroughs, manual proposal review, and the Build Desk work without a provider key or an invite.

### Enable live analysis for invited testers

1. Generate a random shared code with `node -e "console.log(require('node:crypto').randomBytes(24).toString('base64url'))"`.
2. Set `ANALYSIS_BETA_CODE` and `GROQ_API_KEY` as server-side environment variables, enable live analysis with `ANALYSIS_ENABLED=true`, and redeploy. Update the Blueprint's setting in your deployment if it manages the pause switch. Render installations with a missing or malformed invite code keep live analysis paused.
3. Share the code privately. Testers enter it in the Test Desk. It stays in browser memory and is sent to the FailFix server with each live analysis request. To revoke existing invites, replace the shared code and redeploy.

Set a provider-side budget and use a low `ANALYSIS_SESSION_LIMIT` for the beta. The process-local limiter resets on restart and cannot enforce a total spend cap. The shared code controls access to live analysis. All other beta workflows remain accessible via the site URL.

Render's [Free tier](https://render.com/docs/free) sleeps after 15 minutes of inactivity. Expect a cold start when the next tester opens the site.

## Environment

| Variable                   | Purpose                                                                                           |
| -------------------------- | ------------------------------------------------------------------------------------------------- |
| `GROQ_API_KEY`             | Required for live calls; developer API key, server-side only                                      |
| `GROQ_MODEL`               | Defaults to `openai/gpt-oss-20b`; must be eligible for the account                                |
| `ANALYSIS_ENABLED`         | Set exactly `false` to pause live analysis                                                        |
| `ANALYSIS_BETA_CODE`       | Shared server-side invite, 32–128 URL-safe characters. Required for live analysis on Render. |
| `ANALYSIS_SESSION_LIMIT`   | Positive integer accepted-analysis ceiling per process; defaults to 100                           |
| `TRUSTED_CLIENT_IP_HEADER` | Optional; configure only after verifying that the host overwrites it with a single trustworthy IP |

Do not share `.env.local`, print keys, or put keys in `NEXT_PUBLIC_*` variables. The key-check script loads `.env.local` locally. CI needs no API key.

Create a Groq key in the [Groq Console](https://console.groq.com/keys), store it only in ignored `.env.local`, and select a model supporting strict structured outputs. If a key is pasted into chat or a tracked file, revoke it and replace it. Once configured, run `npm run check:api` to test the model list and a tiny real structured response. This checks connectivity/schema compatibility, not debugging quality. Use the [evaluation runner](evaluation.md) for the six first-party cases, recording every attempt and reviewing generated code before local functional checks. Do not run newly generated code before reviewing it.

## Host requirements

- Node.js runtime compatible with the locked dependencies.
- Installation `npx --yes npm@11.6.4 ci`, build `npm run build`, start `npm start`.
- HTTPS, server-side environment secrets, outbound HTTPS to api.groq.com, health route `/api/health`.
- Timeout long enough for a 90-second provider deadline plus app overhead. A host with a shorter limit needs an explicitly shorter app deadline or a different hosting configuration.
- Exactly one process and one replica for the current in-memory limiter. Do not treat Next.js's `maxDuration` declaration as proof a selected host allows that duration.
- Confirm same-origin checks with the real public URL behind the host's proxy. Configure request origin using documented host behavior if needed; do not blindly trust forwarded headers.

By default only the global concurrency/allowance controls apply. Configure `TRUSTED_CLIENT_IP_HEADER` only with a host-verified single IP header. Client-supplied or comma-separated forwarded values are not usable identity. Once trusted, the per-client allowance is five accepted analyses per ten minutes.

In-memory counters reset after restart and are separate across processes. The 100-analysis default is not a daily billing cap; up to two provider calls may occur for one analysis. Before scaling or accepting substantial traffic, add shared/durable limits and provider-side usage controls. Do not add replicas with the current limiter.

## Deployment smoke checks

1. Health and the workspace respond over HTTPS.
2. Each saved walkthrough loads and downloads correctly.
3. In the default beta, confirm live analysis is disabled and a manual proposal produces a downloadable patch. On an installation that explicitly enables Groq, run a live check using first-party code.
4. Provider access errors retain inputs and show a safe message.
5. Cross-origin requests, oversized bodies, concurrency pressure, and the operator kill switch behave correctly.
6. No key appears in built browser assets or the repository. Logs contain no input/output code.
7. Recheck the dependency audit and record any unresolved advisories.

## Troubleshooting

- `API_NOT_CONFIGURED`: add the developer key and restart the local app.
- `API_ACCESS`: check account eligibility, model availability, and key validity with the provider. Never copy the key into a bug report.
- `INVALID_OUTPUT` / `INVALID_PATCH`: the model result failed validation. Improve the expected-behavior description or reduce the example; no patch was accepted.
- `INCOMPLETE_OUTPUT`: the output budget was exhausted or the response did not complete. Do not use a partial patch. Revisit the configured budget after measuring the case.
- `PROVIDER_BUSY`: wait and retry manually; the app already permits one 503 retry.
- `RATE_LIMITED`: wait for concurrency/per-client capacity or inspect the process allowance. Do not restart solely to bypass usage controls.
- npm `edgesOut` crash: use the tested `npx --yes npm@11.6.4 ci` instead of npm 11.5.2.
- Browser tests without Chromium: install the Playwright browser, or set `PLAYWRIGHT_CHANNEL=chrome` when Chrome is installed. Use `npm.cmd` for forwarded CLI arguments in PowerShell if npm's wrapper consumes them.

## Public origin

Set `APP_ORIGIN` before the production build when using a custom public HTTPS origin. Render supplies `RENDER_EXTERNAL_URL` for its default hostname. On other hosts without either setting, request origin checks use the request protocol and Host header. Forwarded-host headers are ignored. The configured public origin also supplies canonical links, social card URLs, and the sitemap. Builds without a public HTTPS origin discourage indexing. Rebuild after changing domains.

## Groq compatibility and free-tier limits

The adapter uses native `groq-sdk` Chat Completions rather than the old OpenAI SDK Responses path. Requests use `messages`, `response_format.json_schema` with `strict: true`, and `max_completion_tokens: 6000`. GPT-OSS models use low reasoning effort; no `store` field or model tools are sent. The SDK automatic retries are disabled. The application retries one explicit 503, but never retries a 429, authentication failure, or model/schema configuration error automatically.

The 64 KiB application input ceiling is not a promise that an account quota can accept the request. Start with the small first-party examples. Check current token/request limits in the Groq account; a large prompt plus reserved completion budget can exhaust a free-tier token allowance. The app does not upgrade plans or switch to a paid provider automatically.

`API_NOT_CONFIGURED` means GROQ_API_KEY is missing; `API_ACCESS` indicates a key or permissions problem; `PROVIDER_CONFIGURATION` means the selected model/request was not accepted. Full output still passes local Zod, evidence, and exact-source patch checks. A successful key check does not establish diagnosis accuracy.

Official references: [SDK libraries](https://console.groq.com/docs/libraries), [structured outputs and supported models](https://console.groq.com/docs/structured-outputs), [rate limits](https://console.groq.com/docs/rate-limits), and [data controls](https://console.groq.com/docs/your-data).
