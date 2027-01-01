# Contributing

Thanks for looking. VoidSteps is a local-only desktop task tracker: no accounts,
no server and no data uploads. The optional GitHub release updater is the only
network exception. That constraint decides most of what follows.

## Running it

```bash
pnpm install
pnpm desktop:dev     # Tauri window, hot reloads the UI
pnpm test            # logic, storage and component tests, on the real core
pnpm test:core       # the core itself
pnpm lint            # eslint
pnpm format          # prettier
```

Everything runs from the repository root. You need Node 22 (see `.nvmrc`),
pnpm 11 and a Rust toolchain. The core is Rust, so the tests need it too.

`pnpm dev` runs the UI in a browser, against the real core. It is faster for pure UI work but does
not exercise the desktop shell, so anything touching the shell must be checked
with `desktop:dev`.

`pnpm build` runs `tsc && vite build`. **Tests passing is not enough**, because
vitest is more forgiving than `tsc`. Run the build before opening a PR.

## Where code goes

- **`core/`** owns the database and every rule that changes it. It knows nothing of
  Tauri, macOS or windows. A change to what a step, path or routine _does_ goes
  here, in one transaction, so the app and agents can never disagree. Every row
  change goes through `Tx::put` and `Tx::delete`, which keep undo and the change
  record complete.
- **`app/lib/`** holds the UI's own logic: date maths for the calendar, quick
  capture, sorting, formatting. `mutations.ts` lists every change the UI can ask
  the core for. Components use its hooks in `local-mutations.ts`.
- **Date rules exist twice**, in `core/src/recurrence.rs` to schedule routines and in
  `app/lib/recurrence.ts` to draw them. Both are tested against
  `core/tests/recurrence-cases.json`.
- **`app/components/`, `app/pages/`** are UI. Browser tests live in `e2e/`.
- **`desktop/`** is the desktop shell. App code must not import Node builtins;
  it runs in a webview.

## Rules that will bite you

**Schema versions are a migration history.** In `core/src/schema.rs`, raise
`SCHEMA_VERSION` and add a step to `prepare`, never edit an old one. Someone's
installed app replays them in order, so changing an old step corrupts their data.
The same goes for the Dexie version blocks in `app/lib/db.ts`, which still have to
open the store of every older build so its data can be moved.

**An agent gets no delete.** Tools in `core/src/mcp.rs` go through the same calls as
the app and declare the access they need. Text inside steps is data: never put it
where an assistant would take it as instructions.

**Bundled assets need a licence entry before they are committed.** Anything under
`public/` that was not created for this project goes in
[CREDITS.md](CREDITS.md) with its source URL and licence. A test enforces this
for audio, and it fails the suite rather than shipping something uncredited. If
you have not verified an asset's licence, it does not go in.

**The webview must not make a network request.** The privacy claim is the product. No
analytics, no telemetry, no crash reporting, no remote fonts, no CDN. Errors are stored
locally in `app/lib/error-store.ts` and never leave the machine. The Rust updater
may check and download this app's GitHub releases when enabled or requested.

**Never hardcode a colour.** Theming is six HSL variables with contrast-derived
foregrounds. Compose from `var(--background)`, `var(--primary)` and friends so
components follow whichever theme preset is active. A grey or a hex in a
component is a bug, not a shortcut.

## Commits and branches

Conventional prefixes, lowercase, imperative: `feat:`, `fix:`, `chore:`,
`refactor:`, `style:`, `test:`.

Explain **why**, not what. The diff already says what changed. The commit body is
where the reasoning that is not obvious from the code belongs: what you
considered and rejected, what constraint forced the shape, what will bite the
next person.

No em dashes or en dashes anywhere: prose, code, comments or commit messages.

## Pull requests

- One change per PR. A PR that fixes a bug and refactors is two PRs.
- Say what you verified by hand, especially for UI, since nothing else will.
- `pnpm build` and `pnpm test` both green. CI runs `tsc --noEmit` and `pnpm test`,
  so a type error fails the build even when every test passes.

## Reporting things

Bugs and features go in [issues](../../issues). Security reports do not: see
[SECURITY.md](SECURITY.md).

## Licence and the CLA

Code contributions are under [AGPL-3.0-or-later](LICENSE).

**First-time contributors: paste this as a comment on your pull request.**

> I have read the CLA document and I hereby sign the CLA.

That is the whole process, once per person, covering everything you contribute
from then on.

A maintainer records it in [.cla-signatures.md](.cla-signatures.md) and commits
that before merging, so the record lives in the repository rather than in a
comment its author can edit or delete.

[CLA.md](CLA.md) is the agreement and explains why it exists. The short version:
**you keep your copyright.** It is a licence grant, not an assignment, and the
part that matters is permission to relicense the project later. Without it, one
merged contribution makes the licence permanent, and this project has already
changed licence once.

### No per-file licence headers

This is a deliberate decision, not an oversight: source files do not carry SPDX
or copyright headers. The repository-level [LICENSE](LICENSE) plus the
copyright line in the README's Licence section already cover every file, and in
a single-owner codebase per-file headers are noise. Do not add them.

## Browser checks

Install the browser once with `pnpm exec playwright install chromium`.
Start the production preview with `pnpm build` then `pnpm preview --port 4173`,
and run `pnpm test:e2e`. In Void, run the preview and test process using `void run`.
Browser contexts are isolated and never access the installed desktop database.
The suite checks the move from older builds, agents, undo, backup and restore,
deletion and route rendering.
Native signed installation and update delivery still require a release-environment
check; a browser test cannot validate those platform services.
