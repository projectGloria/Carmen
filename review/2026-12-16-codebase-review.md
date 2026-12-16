# Carmen — codebase review, 2026-12-16

Tree reviewed: `main` at `acbf7a0` (v1.2.1), plus the uncommitted `.gitignore` change.

> **Status: all ten findings fixed on 2026-12-16 (not committed yet).** `npm test` passes 345 of 345,
> six full runs in a row. That includes 7 new regression tests in `test/paths.test.mjs`, plus a
> rewrite of the startup-cleanup test so it asserts that a browser's `.part` and `.crdownload`
> files survive.
> Since then: lint passes with 0 errors and 0 warnings, and `npm test` passes 346 of 346.
> The app runs in dev mode with no errors in its session log. Not verified: a real release run.
>
> | # | Fix |
> |---|---|
> | 1 | The release build now runs lint and tests, then `npm run pack` (icons, UI build, then electron-builder), and stages from `release\win-unpacked` |
> | 2 | Startup cleanup deletes only Carmen-named leftovers (`isCarmenLeftover` in the new `src/engine/paths.cjs`) |
> | 3 | Both containment checks use `isInside`, which is based on `path.relative` and so handles drive roots |
> | 4 | `denyPermissions` installs deny-all permission request and check handlers on the default session and on every session created later |
> | 5 | Finalization at quit is capped at 10 s |
> | 6 | IPv6 addresses are checked with `net.BlockList`, which also adds NAT64 and site-local. Hosts are resolved through Chromium's `session.resolveHost`, the resolver `net.fetch` uses, so the check and the request share one host cache. This narrows the rebinding window but does not fully pin the connection to the checked address |
> | 7 | `will-navigate` allows only the app's own `index.html`, and the dev-server URL only when `LF_DEV` is set |
> | 8 | `scanFolderForExisting` is removed, a saved value is dropped on load, and the comment is corrected |
> | 9 | The renderer acknowledges `flush-state` (`flush-state-done`); main waits for the acknowledgement with a 2 s cap instead of sleeping 400 ms |
> | 10 | Added a `!/build/` negation; moved the stale workflow copy to `review/release.yml.pre-gloria`; `paths.cjs` added to `build.files` |
>
> Not done from finding 10: moving the FLAC helpers out of `main.js`. Only the path rules were moved out so far.
>
> Also fixed: `debounce still writes under a steady stream of calls` was flaky before these
> changes, failing about 1 run in 3 under full-suite load. Its timing window is now wide enough.
>
> **Found while running the app (fixed too):**
>
> - **Spotify reads failed in every build.** The renderer fetched `open.spotify.com/embed/...` itself,
>   and Spotify sends no CORS header (checked with curl for the `null` and dev-server origins).
>   Every playlist read failed with "Failed to fetch". Main now fetches those pages: a new
>   `spotify-embed` IPC handler allows only `https://open.spotify.com/embed/{playlist,album,track}/<id>`,
>   with no query and `redirect: 'error'`, and returns the status and Retry-After so the existing
>   backoff still applies. `src/ui/engine.js` adapts that result to the `fetch` shape.
>   Checked inside Electron against Spotify, and with a new test for the allowlist.
> - **Lint warning** (`require-atomic-updates`, `getNetworkGuard`): it now caches the import promise.
> - **`npm audit`: 20 → 13 findings.** `npm audit fix` updated Electron 44.3.0 → 44.12.2 (security
>   fixes), Vite 8.2.2 → 8.4.4, and cross-spawn, undici, brace-expansion, source-map-js and fast-uri.
>   None of the 13 left ships in the app (`npm audit --omit=dev`: 0). They are all inside electron-builder 26:
>   twelve moderate, plus `tar` (high) through `app-builder-lib`. npm's only offer is a downgrade to
>   electron-builder 25, which is not worth taking for build-time-only findings.

## Scope and method

- **Read in full or near-full:** `main.js` (3,227 lines), `src/engine/controller.mjs` (queue, chain and transfer paths), `network-guard.mjs`, `providers.mjs`, `catalog-http.mjs`, the scorer injection in `matching.mjs`, the `worker.mjs` attempt and injection paths, `.github/workflows/*`, `package.json`, `vite.config.mjs`, `eslint.config.mjs`, and the CSP in `src/ui/index.html`.
- **Read in part (targeted greps):** the React UI (`src/ui/**`), `renderer-integration.mjs`, `electron-bridge.mjs`, the cascades, and `scripts/`.
- **Commands run:** `npm test` passed all 338 tests. `npm run lint` could not run because `node_modules/` is not installed here, so CI (`npm ci`) is the only place lint runs.
- **Checked by running code:** the drive-root path bug (finding 3), with Node's `path`. Release history was checked with `gh release list`: v1.2.0 is the latest release, and v1.2.1 was never published.

## Verdict

The engine is in good shape. It has real separation from Electron, a large and meaningful test suite, atomic state writes, log scrubbing, bounded network reads and a single-instance lock. Most of the 2026-11-12 audit has been fixed (see the status table at the end).

What is left falls into three groups:
- **The release pipeline is broken.** It cannot currently produce a working build.
- **One cleanup routine can delete files Carmen does not own.**
- **Two path checks fail when the download folder is a drive root.**

None of these is caught by the tests, because all three live in `main.js` and CI config, which the tests do not cover.

## Findings

| # | Severity | Where | Finding |
|---|---|---|---|
| 1 | High | `.github/workflows/release.yml:61-73` | The release build stages a folder that never exists, and it skips building the UI |
| 2 | High | `main.js:715-737` | Startup cleanup deletes other apps' `.part` / `.crdownload` files from the user's Downloads folder |
| 3 | High | `main.js:1189`, `main.js:2451` | When the download folder is a drive root (`D:\`), every playlist folder collapses |
| 4 | Medium | `main.js` (no handler anywhere) | Third-party pages in the webviews are granted every permission they request |
| 5 | Medium | `main.js:3171` | Quit can hang for up to ~90 s waiting on artwork fetches during finalization |
| 6 | Low | `network-guard.mjs:57`, `main.js:2242` | SSRF guard: the check and the fetch resolve DNS separately, and non-canonical IPv6 loopback passes |
| 7 | Low | `main.js:2887` | Main-window `will-navigate` allows any `file:` URL into a Node-enabled context |
| 8 | Low | `main.js:684`, `main.js:1106-1112` | The `scanFolderForExisting` setting is dead: it is forced on, and a comment says the opposite |
| 9 | Low | `main.js:3176` | The final queue snapshot relies on a fixed 400 ms sleep |
| 10 | Low | `.gitignore` (uncommitted), `.github/workflows/` | `build/` is ignored twice even though its icons are tracked, and a stale `release.yml.pre-gloria` is still in the folder |

### 1. Release workflow cannot produce a working build (High)

```yaml
- name: Build Electron app
  run: npx electron-builder --win --x64 --dir --publish never
- name: Stage application payload
  run: Copy-Item "dist\win-unpacked\*" "stage\" -Recurse -Force
```

There are two separate defects:

- **The staged folder never exists.** `package.json` sets `build.directories.output` to `"release"`, so electron-builder writes `release\win-unpacked\`, not `dist\win-unpacked\`. `dist/` is Vite's output folder. With `$ErrorActionPreference = "Stop"`, the copy step fails. This is consistent with v1.2.1 having never been published. The old workflow (`release.yml.pre-gloria:100`) used `release/win-unpacked`.
- **The UI is never built.** The step calls `electron-builder` directly instead of `npm run pack`, so `npm run icons` and `npm run build:ui` never run. `dist/**/*` is in `build.files`, but on a clean runner it is empty. Fixing only the path would therefore ship an app that opens to the "Interface not built yet" page (`main.js:2875`).

The old workflow also ran `npm run lint` and `npm test` before packaging. The new one does not, so a release can ship code that fails its own tests.

**Fix:** replace the build step with `npm run lint`, then `npm test`, then `npm run pack`, and stage from `release\win-unpacked\*`.

### 2. Startup cleanup deletes files Carmen does not own (High)

`cleanLeftoverPartFiles(downloadPath)` walks the whole download folder recursively. It deletes any file matching `\.(part|crdownload)$` whose modification time is older than the session start. `downloadPath` defaults to `app.getPath('downloads')`, the user's real Downloads folder. Browsers use that folder too:
- Firefox keeps in-progress and paused downloads as `*.part`.
- Chrome and Edge keep them as `*.crdownload`.

So launching Carmen two seconds after a browser download was paused permanently deletes that partial download. This happens in any subfolder, with no prompt.

**Fix:** only delete names Carmen creates, namely the `.carmen-<uuid>.flac…`, `.arttmp` and `cover.*.tmp` patterns already listed. If Chromium's intermediate file for a Carmen transfer is a `.crdownload`, match it by the `.carmen-` prefix, not by extension alone.

### 3. Drive-root download folder breaks folder layout (High)

Both containment checks build `root + path.sep`. For a drive root, `path.resolve('D:\\')` is `D:\`, so the prefix becomes `D:\\` and no child path ever matches. I verified this:

```
root "D:\\"   candidate "D:\\Artist\\Album"   startsWith(root + sep) → false
```

The effect differs at each call site:
- **`folderFor` (`main.js:1189`)** returns `D:\_` for every folder name. Every playlist, profile and report is merged into one `_` folder, and `_carmen.json` reports overwrite each other's scope.
- **`handleWillDownload` (`main.js:2451`)** logs `download.path.rejected` and drops every file directly in `D:\`.

Choosing a whole external drive as the music folder is a common setup. `open-path` (`main.js:2026`) already handles this correctly with an `endsWith(sep)` check.

**Fix:** use one helper everywhere, based on `path.relative` (as `profile-output.mjs:17` already does), or reuse the `isUnder` logic from `open-path`.

### 4. No permission handler for webview content (Medium)

Nothing calls `session.setPermissionRequestHandler` or `setPermissionCheckHandler`. Electron's default **grants** every permission request: notifications, geolocation, media (camera and microphone), clipboard, MIDI, and so on.

The worker webviews load lucida.to, monochrome.st and whatever ads those pages pull in, all in `defaultSession`. The `web-contents-created` hardening already denies popups and strips preloads, but permissions are the remaining gap.

**Fix:** deny everything. The app needs none of these permissions.

### 5. Quit can wait a long time on finalization (Medium)

`flushAllState` runs `await Promise.all([...finalizingDownloads])` with no time limit. Finalization can include `ensureDownloadArtwork`, which calls `safeFetchImage`. That allows 15 s per hop and up to 6 hops, so about 90 s worst case, plus the artwork rewrite and identity checks. Every other step in the quit path has a time limit, but this one does not.

**Fix:** race this step against a timer, as the artwork flush already does. Downloads still being finalized will then be retried through `transfers.json`.

### 6. SSRF guard: DNS rebinding and IPv6 forms (Low; SEC-03 is still partly open)

- **Separate DNS lookups.** `isSafePublicHost` resolves the hostname, and then `net.fetch` resolves it again on its own. A low-TTL record can return a public address to the check and `127.0.0.1` to the fetch.
- **Non-canonical IPv6.** `isPrivateIp` compares IPv6 addresses as strings, so `0:0:0:0:0:0:0:1` and `0::1` pass as public.

The impact is limited because only artwork goes through this path, and responses must be `image/*` and size-capped.

**Fix:** normalise IPv6 by parsing it (for example with `net.BlockList`), and connect to the resolved address directly, or accept the residual risk and document it.

### 7. `file:` navigation in the main window (Low)

The main window runs with `nodeIntegration: true` and `contextIsolation: false`, and `will-navigate` allows any `file:` URL. Today nothing navigates it. However, a drag-and-drop of an `.html` file onto the window is a `file:` navigation into a Node-enabled context.

**Fix:** allow only the exact built `index.html` URL.

### 8. `scanFolderForExisting` is a dead setting (Low)

`loadState` forces the setting back to `true`, so turning it off has no effect. The comment block above `checkDownloaded` says the folder scan "is off by default", which is no longer true. Either remove the setting or honour it, and correct the comment.

### 9. The final queue snapshot is timed, not acknowledged (Low)

On quit, the main process sends `flush-state` and then sleeps for 400 ms before collecting writes. A busy renderer, such as one with a large queue to serialise, can miss that window. A reply-based handshake (`invoke` / `handle`) would make the queue snapshot certain.

### 10. Housekeeping (Low)

- **`.gitignore` (uncommitted change):** `build/` is now ignored twice, by `build/` at line 79 and by `**/build/` at line 106. `build/icon.ico`, `icon.png` and `tray.png` are tracked, so they keep working. But a new asset added under `build/` (the electron-builder resources folder) would be silently left out of commits. Add a `!build/` negation in the repo-specific section.
- **`.github/workflows/release.yml.pre-gloria`:** GitHub never runs this file. It is useful only as a reference, so move it out of `workflows/` or delete it.
- **`main.js` size:** at 3,227 lines it still holds logging, state, IPC, FLAC validation, transfers, the tray and quit handling. The path and FLAC helpers (`folderFor`, `safeBaseName`, `isCompleteFlacFile`, `hasEmbeddedArtwork`) are pure functions and are the easiest candidates to move into `src/engine/`. That would put findings 2 and 3 within reach of the test suite.

## Status of the 2026-11-12 audit

| ID | Status |
|---|---|
| SEC-01 `open-path` runs arbitrary files | **Fixed.** Directories only, under allowed roots |
| SEC-02 `openExternal` with any scheme | **Fixed.** `http:` and `https:` only |
| SEC-03 SSRF via DNS | **Partly fixed.** DNS-resolving guard added; rebinding window remains (finding 6) |
| BUG-01 hard link fails on non-NTFS | **Fixed.** Falls back to an exclusive copy on `EXDEV`, `ENOTSUP` or `EPERM` |
| BUG-02 / BUG-03 duplicate IPC handlers | **Fixed.** Each channel is registered once |

## What is done well

- The engine is free of Electron and tested in plain Node (338 tests). The scorer that gets injected into pages is generated from the tested functions, and minification is disabled to protect that.
- **State writes:** each file has its own serialised write lane with temp-file-and-rename, and debouncing has a `maxWait` so writes cannot be put off forever.
- **Logs:** secrets are scrubbed as they are written, signed URLs are redacted, and console spam is throttled per page.
- **Downloads:** every live transfer has its own path; finished files are promoted with an exclusive link or copy; partial transfers can be resumed after a restart.
- **Manifest pruning:** pruning refuses to run when most of the library appears to be missing.
- **Network reads:** they are bounded everywhere, with size caps, timeouts and `redirect: 'error'` or manual redirect handling.

## Suggested order

1. Finding 1 (release). Without it, nothing else can ship.
2. Findings 2 and 3. Both are small, local fixes that each deserve a regression test.
3. Findings 4 and 5.
4. The rest, when convenient.
