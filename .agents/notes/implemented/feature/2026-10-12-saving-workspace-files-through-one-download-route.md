# Agent Note: Saving workspace files through one download route

Status: implemented

English | [中文](2026-10-12-saving-workspace-files-through-one-download-route.zh.md)

## Problem

The right Sidebar's Files tab shows a Session's workspace tree, and everything it offers reads: a paged listing, a text preview, byte ranges for the editor. Nothing in that tab gets a file out of the Host, so whoever wants a build artifact, a log, or a whole folder on their own machine retypes it or shells out.

The Remote face cannot carry that exit. [The workspace file service](../../../../packages/api/workspace-files/README.md) answers over JSON-RPC with caps sized for display — `maxBytes`, `maxFileBytes`, `maxLines`, `maxEntries` — and its reads are page- or range-shaped, so a whole file means either inflating a display cap into a transfer cap or looping ranges into a buffer in the tab. A directory means walking the tree through capped listings and rebuilding it in the browser, where the sandbox that decides what counts as inside the workspace is not running.

## Decision

One HTTP route owns the whole-file exit: `GET` and `HEAD` on `/api/workspace.download?sessionId=&path=` — `WORKSPACE_DOWNLOAD_PATH` in `packages/api/workspace-files/src/routes.ts`, and its document-relative form `WORKSPACE_DOWNLOAD_ROUTE` for the browser. The workspace file service registers it itself, inside the connection's auth fence, and mounts it from `ctx.inject(['connection', 'fs', 'sandboxPolicy'], …)` rather than reading the connection service in its constructor. That is not decoration: the web bundle lists this plugin long before `@deepseek-ai/dsh-client-connection`, so a constructor-time `ctx.get('connection')` finds nothing, the route is never registered, and every download fails in the browser while the Host reports no error at all. A composition that never provides a connection keeps the route absent rather than failing at mount, and the Remote namespace serves either way. `src/download.ts` streams the answer: a file is read through `fs.readByteRange` in 256 KiB ranges into a byte-sized `ReadableStream`, a directory is walked with the same `fs.listDir` traversal the tree shows and zipped through fflate's streaming `Zip`, and `HEAD` answers headers without opening a stream at all. The saved name is an RFC 5987 `filename*=UTF-8''` disposition built from the requested path, with a directory's name suffixed `.zip`.

Confinement is shared, not duplicated. `src/scope.ts` resolves the workspace root — live Session header, then persisted stat, then the sandbox workspace root — and the route refuses a path that root does not contain, exactly as the tree refuses to list it, so the download cannot climb out of the workspace in either direction. Entries that are neither file nor directory answer 415 and are skipped inside archives; a symlink is never followed past the root. `maxDownloadBytes` (default 512 MiB) and `maxArchiveEntries` (default 20000) refuse with 413 rather than truncating, and the producer is aborted through `AbortSignal.any([request.signal, producer.signal])`, so a cancelled download stops the walk instead of reading the rest of the folder.

The affordance is the row's secondary press. `packages/client/ui-sidebar-files` opens the shared `Menu` on a file or directory row's `onContextMenu` — 下载 for a file, 下载为 ZIP for a directory — and saves through a synthetic `<a download>` anchor (`src/client/download.ts`) pointed at the document-relative route, so the browser streams to disk itself: no `fetch`, no blob, no base64, and the tab never holds the bytes. Only rows carry the menu; the workspace root itself does not.

## Alternatives considered

**Copy the absolute path, or the file's text, to the clipboard.** A path names a file on the Host, which the reader of a browser session cannot open, and text copy loses every binary file while re-reading the whole file through the display caps. The request was for the bytes, and the choice offered came back as download.

**Drag a tree row out of the page.** A browser drag carries only what the page puts in the `DataTransfer`, and a workspace file is not a local file: the page would have to fetch the bytes first, which is the memory cost below, and what a drop target does with them is not ours to control.

**`fetch` the bytes and hand the browser a blob URL.** The tab holds the whole file, nothing is saved before the last byte arrives, and the browser reports no progress. The anchor form lets the Host stream and the browser own the download.

**Add a `@Remote` method that returns the bytes.** The Remote face is capped, page-shaped JSON; a whole file or archive through it is base64 in memory at both ends with no streaming, and it would open a second transfer path beside the HTTP exit the connection already has. No new Remote method was added, so the generated API catalog is unchanged.

**Zip in the browser.** fflate would join every client bundle, the tree walk would go through capped Remote listings, and the workspace confinement rule would be re-implemented in the one place the sandbox cannot enforce it.

**A separate plugin owning the download route.** The route needs the same `fs`, `sandboxPolicy`, Session scope, and workspace root the file service already resolves; a second plugin would resolve them again and could disagree with the tree about what is inside the workspace.

**A hover button on every row.** The row already carries expand/collapse, the icon, and the path label, and saving is not the tab's primary action; a permanent control on every row competes with them. The context menu was chosen over it.

## Consequences

The Files tab can now hand over anything it can show, one file or one folder at a time, and the download's boundary is the tree's own: one scope function decides both, so the route cannot drift from the listing. The costs are real. `packages/api/workspace-files` gained a runtime dependency (fflate) and a second exit surface beside the Remote face, so its path must stay unique inside the auth fence and its two caps are now deployment configuration, recorded in the config catalog. An archive is a snapshot, not a transaction: a file that changes mid-walk lands in whichever state the walk reached, and a file that vanishes mid-walk is skipped rather than failing the download. A file over the cap is refused, not truncated, so a deployment that ships larger artifacts raises `maxDownloadBytes`. And the workspace root has no save affordance of its own — only tree rows do.

Verification lives with both halves: `packages/api/workspace-files/tests/download.spec.ts` pins the statuses, the disposition, the caps, the cancellation, and full coverage of `download.ts`, `routes.ts`, and `scope.ts`; `tests/download-bridge.host.spec.ts` serves the route through the real `/api` HTTP bridge over a socket, with the file service mounted **before** the connection plugin so the bundle order that hid the route is pinned rather than assumed; and `packages/client/ui-sidebar-files/tests/download.client.spec.ts` with the row-menu cases in `files-body.client.spec.tsx` pin the menu and the anchor.
