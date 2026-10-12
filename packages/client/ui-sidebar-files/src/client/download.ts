/**
 * The tree's exit for bytes: ask the browser to save one workspace entry.
 *
 * The address is document-relative, so it resolves against the page's own base
 * whatever path the app is served under; the Host registers the absolute form
 * of the same route. Nothing is fetched here: an anchor with `download` lets the
 * browser stream the response to disk, which is the only way a directory of any
 * size leaves the workspace without going through memory.
 * @module @deepseek-ai/dsh-client-ui-sidebar-files/download
 */
import { WORKSPACE_DOWNLOAD_ROUTE } from '@deepseek-ai/dsh-api-workspace-files/routes'
import type { SessionId } from '@deepseek-ai/dsh-session/types'

/** What a download asks for: one file's own bytes, or one directory's archive. */
export type DownloadKind = 'file' | 'directory'

/**
 * The download address for one entry of one session's workspace.
 *
 * The path travels as a query parameter rather than a path segment so a name
 * holding separators, a `#`, or a `%` reaches the Host unchanged.
 * @param sessionId - session whose workspace holds the entry.
 * @param path - the entry's absolute path, as the tree lists it.
 * @returns a document-relative URL for the Host's download route.
 */
export function downloadHref(sessionId: SessionId, path: string): string {
  return `${WORKSPACE_DOWNLOAD_ROUTE}?${new URLSearchParams({ sessionId, path })}`
}

/**
 * The name the browser offers to save under.
 *
 * Only the basename travels: a directory gains `.zip`, because the archive is
 * what arrives and an unpacking tool wants the name to say so.
 * @param path - the entry's path, as the tree lists it.
 * @param kind - whether the entry is a file or a directory.
 * @returns the suggested save name.
 */
export function downloadName(path: string, kind: DownloadKind): string {
  const trimmed = path.replace(/[/\\]+$/u, '')
  const separator = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  const base = trimmed.slice(separator + 1)
  return kind === 'directory' ? `${base}.zip` : base
}

/**
 * Hand one address to the browser as a save.
 *
 * The anchor is created, pressed, and left to the page: a download is not a
 * navigation, and removing the element before the press lands cancels it.
 * @param href - document-relative download address.
 * @param name - the name to suggest saving under.
 */
export function startDownload(href: string, name: string): void {
  const anchor = document.createElement('a')
  anchor.href = href
  anchor.download = name
  anchor.click()
}
