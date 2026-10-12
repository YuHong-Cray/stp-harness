/**
 * Resolve the header-derived workspace scope one Session's calls are based on.
 *
 * The same resolution backs the Typert lookup every `workspaceFiles` call runs
 * through and the download route, which addresses a Session by id in a query
 * string and has no lookup of its own. Keeping it in one place is what stops
 * the two from disagreeing about which Session is known and what its root is.
 * @module @deepseek-ai/dsh-api-workspace-files/scope
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import type {} from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-persistence'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { WorkspaceFileScope } from './index.ts'

/**
 * Resolve one Session id to the workspace root its file calls are based on.
 *
 * A live Session answers first; a cold one is read from its stored header,
 * which is enough to name a root without loading the event body. A Session
 * neither place knows has no scope, and the caller refuses the request.
 * @param ctx - Host context carrying the session store, its persistence, and the sandbox policy.
 * @param sessionId - Session identity received on the wire.
 * @returns the scope, or `undefined` when no Session of that id is known.
 */
export async function resolveWorkspaceFileScope(
  ctx: Context,
  sessionId: SessionId,
): Promise<WorkspaceFileScope | undefined> {
  const live = ctx.get('sessions')?.get(sessionId)?.header
  const stored = live === undefined ? await ctx.get('sessionPersistence')?.stat(sessionId) : undefined
  const header = live ?? stored?.header
  if (header === undefined) return undefined
  return { sessionId, workspaceRoot: header.cwd ?? ctx.sandboxPolicy.workspaceRoot }
}
