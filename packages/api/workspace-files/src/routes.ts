/**
 * The absolute pathname the Host registers the workspace download under, and
 * the document-relative form the browser addresses it by; see
 * .agents/notes/implemented/architecture/2026-09-14-web-document-relative-app-routes.md.
 *
 * Browser-safe: this module carries constants only, so a browser bundle names
 * the route without pulling the Host's filesystem or archive code along.
 * @module @deepseek-ai/dsh-api-workspace-files/routes
 */

/** Absolute registration path for the file and directory download route. */
export const WORKSPACE_DOWNLOAD_PATH = '/api/workspace.download'

/** Browser-relative form of {@link WORKSPACE_DOWNLOAD_PATH}. */
export const WORKSPACE_DOWNLOAD_ROUTE = WORKSPACE_DOWNLOAD_PATH.slice(1)
