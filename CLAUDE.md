# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project status

A Manifest V3 browser extension for Chrome and Edge that activates Entra ID PIM roles and PIM for Groups. Built with WXT, Svelte 5 and TypeScript. Tests use Vitest.

## Commands

- `npm install` installs dependencies and runs `wxt prepare` (generates `.wxt/` types).
- `npm run dev` / `npm run dev:edge` start a browser with hot reload.
- `npm run build` / `npm run build:edge` build to `.output/chrome-mv3` / `.output/edge-mv3`.
- `npm run zip` / `npm run zip:edge` package a build.
- `npm run release -- --key <file>` builds and signs a release into `.output/release` (Node 22.18 or later). Pushing a `v*` tag, made by `npm version`, publishes one through `.github/workflows/release.yml`.
- `npm run check` type checks TypeScript and Svelte (svelte-check). There is no separate linter.
- `npm test` runs all tests. Run one Vitest project with `npx vitest run --project unit` (or `ui`), a single file with `npx vitest run tests/policy.test.ts`, or a single test with `npx vitest run -t "parses ISO 8601 durations"`.

Keep TypeScript on 5.x; svelte-check does not support newer major versions yet.

## Architecture

- `src/entrypoints/background.ts` is the service worker. It handles messages from the UI, keyboard commands (`preset-1` to `preset-10`), alarms (refresh, approval polling, expiry reminders) and notification buttons. All API work runs here so it survives the popup closing. It only answers messages from the extension's own pages (`sender.id` and `sender.url`), and on start it closes a job that a stopped service worker left running (`settleInterruptedJob`).
- `src/lib/service.ts` holds the background logic: refresh into a cached `Snapshot`, multi-item activation with step-up and retry, deactivate, reactivate (step-up first, then deactivate and activate for the item's default duration from `duration.ts`), cancel, presets. Activations run one at a time through a promise chain, and each one is a `Job` mirrored to `storage.local` for the progress banner in the UI (`JobBanner.svelte`), which shows only while the job runs and leaves the result to the notification. A token for an authentication context only serves the run that got it (`stepUp` passes the job start as `freshSince`), so Conditional Access with sign-in frequency "every time" can ask for a sign-in on each run; when PIM still refuses that token, the run asks once more for a newer sign-in. MFA tokens are reused across runs, as in PIM itself. `inputs.ts` builds the input for an item; a reactivation renders the saved justification text again, so the date, time and marker are current.
- `src/lib/notifications.ts` builds the desktop notifications. An activation shows a silent progress notice under the id `job|{jobId}` when it starts (setting `notifyOnActivation`) and replaces it with the result under the same id; failures always notify. It also writes the expiry reminder and approval texts and the test notification. `src/lib/format.ts` holds the duration and clock formatting it shares with the UI.
- `src/lib/auth/` does sign-in. `authorize.ts` runs the PKCE code flow in a popup window and catches the redirect via `tabs.onUpdated`. `tokens.ts` redeems and refreshes Microsoft Graph tokens per claims request (MFA or authentication context), sharing one in-flight request per key. Cached tokens keep when they were issued (`issuedAt`), and a caller with `freshSince` skips older ones and only shares a request that keeps to its time. `origin-rule.ts` installs a declarativeNetRequest rule that strips the `Origin` header from token requests, which Entra rejects for native clients; `tokens.ts` installs it once and concurrent requests wait for that same install. `vault.ts` encrypts refresh tokens at rest and queues its writes so they land in order. `hints.ts` replaces known AADSTS errors, such as an unassigned user or a single tenant app without a tenant, with where to fix them.
- `src/lib/api/` talks to Microsoft Graph (`graph.ts`, Entra roles and groups). `http.ts` adds tokens, paging and `$batch`. `policy.ts` parses PIM policy rules and classifies activation errors into requirements to learn. `findClaimValue` reads the authentication context from a claims request that is plain, escaped or percent encoded in a URL.
- `src/lib/sorting.ts` ranks items by privilege and applies the user's drag order. `template.ts` renders justifications and adds the marker. `settings.ts` stores synced settings, favourites, order, presets and per-item defaults in `storage.sync`. It validates the sign-in settings (`signInProblem`, `sanitizeSettings`), so only a tenant, a GUID client id and a redirect on login.microsoftonline.com reach a sign-in URL. Tokens keep the tenant and client they were issued for, so the Settings view asks for a new sign-in when `signInChanged`.
- `src/ui/` is the Svelte UI shared by the popup, side panel and manager tab (`App.svelte` with a `mode` prop: `popup`, `sidepanel` or `tab`). The manager tab (`src/entrypoints/manager/`) shows it in a normal browser tab. The background opens it via `src/lib/manager-tab.ts`, which switches to an open one found through `runtime.getContexts`, so the extension needs no `tabs` permission. `Spinner.svelte` marks work in progress. `Cooldown.svelte` is the line under an item in its first 5 minutes that says PIM cannot deactivate it yet (Reactivate deactivates first) and counts down, with a still clock so it does not read as loading. The popup size is user adjustable (corner grip and Settings sliders) and stored per device in `storage.local` by `src/lib/popup-size.ts`. `state.svelte.ts` mirrors storage into runes state and sends requests to the background via `src/lib/messaging.ts`.
- `wxt.config.ts` builds the manifest: the permissions (no `tabs`), host access to the Microsoft login and Graph hosts only, and a strict CSP for the extension pages (`extensionPagesCsp`). `tests/manifest.test.ts` guards all three. It also holds `RELEASE_KEY` and `UPDATE_URL`, which only release builds add to the manifest.
- Releases: `scripts/release.mjs build` runs WXT's `zip` for production with `RELEASE_KEY` and `UPDATE_URL` added inline, into `.output/chrome-mv3-release`, so it leaves the regular build alone. The key fixes the extension ID at `nhmmmjgfpiohelgiopgbocaeaknhlpen`. A WXT mode of its own would not do: any mode but production switches on WXT's console logging, and WXT then sets NODE_ENV to the mode, so Vite bundles Svelte's development runtime. `release.mjs sign` signs the zip into `.output/release` (zip, `.crx`, `updates.xml`) and needs nothing from `node_modules`. `scripts/crx.ts` packs and verifies CRX3 files with Web Crypto only, and `tests/crx.test.ts` checks it against a CRX that Edge packed. `.github/workflows/release.yml` runs on `v*` tags: one job checks, tests and builds, and only the second job, which installs no packages, gets the `CRX_PRIVATE_KEY` secret and `contents: write` to sign and publish.
- Item keys: `entra:{roleDefinitionId}:{directoryScopeId}`, `group:{groupId}:{accessId}`. Favourites, order, presets and requirement caches use them.

## Tests

- `vitest.config.ts` defines two projects. `unit` runs `tests/*.test.ts` in Node. `ui` runs `tests/ui/` in jsdom with the Svelte plugin and the `browser` resolve condition. `npm run check` type checks the tests too.
- Both use WXT's `fakeBrowser` in place of `wxt/browser`. `tests/setup.ts` resets it before every test and installs `tests/helpers/fake-apis.ts`, which adds the APIs it lacks (commands, notification permission level, side panel, session rules, platform info, `runtime.getContexts`). Reach them in a test through `fakes()`.
- Other helpers: `fetch.ts` stubs `fetch` with Graph style responses, `items.ts` builds items, active entries and snapshots, `jwt.ts` makes unsigned tokens, `fake-indexeddb.ts` backs the vault, `ui.ts` has `render`, `settle`, `click`, `setValue` and `fakeBackground` (answers the UI's runtime messages and records them), and `reactive.svelte.ts` gives `$state` boxes for bindable props.
- `tests/auth-context.test.ts` runs the service through the real token code. Only `fetch`, the sign-in window and the vault are fake: the token endpoint acts like Entra with a sign-in frequency "every time" policy (a new sign-in unless the last one was within 5 minutes), and Graph acts like PIM, which only activates with a token that carries the context. Freeze the clock with `vi.useFakeTimers({ toFake: ['Date'] })`.
- `tests/background.test.ts` mocks the service and wraps each mock with `unhandledVisible`, so a rejection the background fails to catch still fails the run.
- In UI tests, `await settle()` before closing a form. Svelte's `bind:value` reads its getter again after a tick, and that throws once the bound object is gone.

## Working agreement

### Planning phase
- Ask every clarifying question at the start of the project, all at once, before any code is written.
- When given an idea: read the relevant documentation (for example Microsoft Learn for Entra ID PIM and Microsoft Graph), look into optimizations, and pick the best language and stack for the job.
- Then send the user a summary of what will be built and in which language, and wait for their approval.

### Build phase
- Once the plan is approved, build it without asking for further consent or advice.
- Exception: if you disagree with a recommendation or feedback the user gives, raise it with them before implementing it.

### Git
- Commit and push to `main` after every code change.
- Commit messages are a single clear, concise subject line. No body or description.
- Never add Claude as a contributor or co-author (no `Co-Authored-By` trailers or similar attribution).

### Writing style
- Never use em-dashes or other telltale signs of AI-generated text, anywhere: docs, code, comments, commit messages.
