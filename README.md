# VoidSteps

A local-only desktop task tracker. Paths, steps, routines and reminders, with a
focus timer, notes, analytics and a graph view.

Everything lives on your machine. There is no account and no server. The app
makes exactly one kind of network request, a version check against its own
GitHub releases, which you can switch off in Settings. Nothing about you or your
data is ever sent by the app. Your data leaves the device in two ways, both of
them yours to choose: a backup file you make, or an agent you connect.

Free, and complete. Nothing is gated, greyed out, or waiting behind an upgrade
prompt.

## Install

macOS `.dmg`, signed and notarized. Builds are not public yet.

Windows is not built yet. The app has no platform-specific code, so it is a
packaging and testing gap rather than a porting one, but an untested installer
is not worth shipping. Build it yourself with `pnpm desktop:build` in the
meantime.

## Repository layout

```
core/              the database and every rule that changes it (Rust, SQLite)
  src/rules.rs         what each change means, and its activity history
  src/schema.rs        every table and field; add a version, never edit one
  src/mcp.rs           what an agent can see and do
app/               the UI: React 19 + Vite + Tailwind
  lib/core.ts          calls into the core, and live queries on it
  lib/mutations.ts     every change the UI can make, typed
  lib/snapshot.ts      the one backup and restore format
  lib/db.ts            device-only media and errors, and the store that
                       builds before the core used
  lib/recurrence.ts    routine scheduling, in a shifted-UTC frame
desktop/           the Tauri shell (Rust)
dev/               lets the browser build and the tests use the real core
public/            static assets, all credited in CREDITS.md
```

Build and tool configuration lives at the repository root, so `pnpm` commands
run from anywhere in the tree without changing directory first.

## Development

You need Node 22 (see `.nvmrc`), pnpm 11, and a Rust toolchain.

```bash
pnpm install
pnpm desktop:dev     # Tauri window, hot reloads the UI
pnpm test            # logic, storage and component tests, on the real core
pnpm test:core       # the core itself
pnpm lint            # eslint
pnpm format          # prettier
```

`pnpm dev` runs the UI in a browser against the real core, which is faster for
UI work but does not exercise the desktop shell. Each browser profile gets its
own database. Development builds of the desktop app also keep their own, so
neither ever touches the data of the app you have installed.

## Building a release

```bash
pnpm desktop:build
```

Output lands in `desktop/target/release/bundle/`. macOS builds are unsigned
unless the Apple Developer ID variables are set, and an unsigned build is
quarantined on any machine that did not compile it. To test one locally:

```bash
xattr -dr com.apple.quarantine <path to .app>
```

Every merge to `main` releases itself: a `feat` commit bumps the minor version,
anything else bumps the patch, and a merge holding only `docs`, `ci`, `chore`
or `test` commits ships nothing. CI then builds, signs and notarizes macOS and
publishes the release, see `.github/workflows/auto-release.yml` and
`release.yml`.

## Storage and privacy

Data sits in one SQLite file in the app's data folder. On macOS that is
`~/Library/Application Support/com.devvoid.voidsteps/voidsteps.db`. It is never
uploaded, because there is nowhere to upload it to. Wallpapers, focus audio and
an imported font stay in the webview's own storage.

Three consequences worth knowing:

- **Updating from 0.6 or older moves your data once.** A full backup is written to
  `backups/` beside the file first, every row is compared after, and the old
  store is left as it was. If anything fails, the app says so and changes nothing.
- **A backup file is your only recovery path.** Settings has backup and restore,
  and both use the same format described in `app/lib/snapshot.ts`.
- **An older version does not see the new file.** It opens the data as it was
  before the move. Carry newer changes back with a backup file.

## Working with an agent

Claude Code, or any other assistant that speaks MCP, can work with your steps. It
is off until you turn it on in Settings, under Agents. There you choose whether
it may only read or also change things, and copy the command that connects it:

```bash
claude mcp add --scope user voidsteps -- "/Applications/VoidSteps.app/Contents/MacOS/voidsteps" mcp
```

It can see your steps, paths, history and tracked time. With your permission it
can also add and edit steps and paths, set a step's status and run timers. It
cannot delete anything, and it never sees notes, reminders or routines. What it
changes carries its name in the step's history and can be undone in the app.

VoidSteps opens no port and sends nothing. The assistant starts the program on
your machine and talks to it directly, also when the app is closed. **What an
assistant reads does go to the service that runs it**, such as Anthropic for
Claude Code, under your agreement with them.

## History

VoidSteps was a web app with accounts and server sync until August 2026, when it
became a local-only desktop app. Accounts, the server and the sync engine were
removed rather than disabled. Multi-device sync is expected to return later as a
separate, paid feature, rebuilt rather than resumed; the app itself stays free.

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) covers running it, where code goes, and the
rules that will bite you (schema versions, the no-network constraint, the asset
licence rule). Also: [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) and, for anything
security-shaped, [SECURITY.md](SECURITY.md) rather than a public issue.

First-time contributors agree to the [CLA](CLA.md) in their pull request. You keep
your copyright; it is a licence grant, not an assignment.

## Licence

Copyright (C) 2026 Aneesh Bhat

**Code is licensed under AGPL-3.0-or-later.** See [LICENSE](LICENSE). You may use,
modify and redistribute it, including commercially. If you distribute a modified
build, or run a modified version as a service others use over a network (a sync
server, for example), you must offer its source under the same licence.
Releases up to v0.6.1 were published under GPL-3.0-or-later.

**Bundled assets are not AGPL.** The five focus-mode tracks are CC0 1.0 Universal by
[HoliznaCC0](https://freemusicarchive.org/music/holiznacc0/public-domain-lofi). They
carry their own terms and are not covered by the code licence. Every bundled asset,
its source and its licence are listed in [CREDITS.md](CREDITS.md).

**VoidSteps and the Void mark are trademarks**, and the licence does not grant
rights to them. A fork is welcome; a fork trading under this name is not.
