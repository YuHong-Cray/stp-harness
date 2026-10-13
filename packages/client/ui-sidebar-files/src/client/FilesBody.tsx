/**
 * The file tree's body: the session's workspace root, listed one level at a time.
 *
 * Everything the tree keeps lives in its store, keyed by tab; everything it asks
 * for goes through its injected face. The component itself only decides what to
 * draw for each absolute path and what a click means: a directory toggles, a
 * file opens through the owner's `tabActions` for a `file:` viewer to claim, and
 * anything else is shown but refuses to open. A secondary press on a file or
 * directory row opens a menu that saves it — the file's own bytes, or the
 * directory as an archive the Host packs — because the tree otherwise shows a
 * workspace the reader can look at but cannot take away. The header uses the
 * shared PathLabel for the root, followed by reload and workspace directory
 * actions.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { DragEvent as ReactDragEvent, ReactNode } from 'react'
import clsx from 'clsx'
import type { RemoteFailure } from '@deepseek-ai/dsh-api-remotes/client'
import type {
  PropsLocale, PropsRenderSlots, PropsRuntime, PropsStore, TranslateNS,
} from '@deepseek-ai/dsh-client-ui-slots'
import {
  FileTypeIcon, IconDownloadOutlineRegular, IconFolderCloseRegular, IconFolderOpenRegular, Menu, Tooltip, classifyFileType,
  IconRefreshOutlineRegular, IconPauseOutlineRegular, IconPlayOutlineRegular, PathLabel,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { fileAddressFor } from '@deepseek-ai/dsh-util-workspace-path'
import type { WorkspaceDirectoryEntry } from '@deepseek-ai/dsh-api-workspace-files/types'
import { childPath } from './face.ts'
import type { FilesInjected } from './face.ts'
import type { DownloadKind } from './download.ts'
import type {} from './locales.ts'
import type { FilesTabState, createFilesStore } from './store.ts'
import css from './FilesBody.module.css'

/** The body's composed props: the tab it draws, its store, its face, and its copy. */
export type FilesBodyProps =
  & PropsRuntime<'sidebar.right.pane.tab'>
  & PropsRenderSlots<'sidebar.right.tab.files.actions'>
  & PropsStore<ReturnType<typeof createFilesStore>>
  & FilesInjected
  & PropsLocale<'sidebarFiles'>

/** Natural, case-insensitive name order, so `file2` precedes `file10`. */
const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

/**
 * Order one level's entries for display: directories first, then everything
 * else, each group by name. The endpoint's order is a listing fact; this is the
 * reader's.
 * @param entries - the listing as the endpoint returned it.
 * @returns a new array, directories first, then by name within each group.
 */
export function orderEntries(entries: readonly WorkspaceDirectoryEntry[]): WorkspaceDirectoryEntry[] {
  return [...entries].sort((left, right) => {
    const group = Number(right.type === 'directory') - Number(left.type === 'directory')
    return group !== 0 ? group : byName.compare(left.name, right.name)
  })
}

/**
 * Say why a directory could not be listed, in terms of the directory.
 * @param t - namespace-bound translate.
 * @param failure - the settled Remote failure.
 * @returns the line to show under the directory.
 */
export function failureLine(t: TranslateNS<'sidebarFiles'>, failure: RemoteFailure): string {
  switch (failure.code) {
    case 'workspace-file/not-found': return t('error.notFound')
    case 'workspace-file/outside-workspace': return t('error.outsideWorkspace')
    case 'workspace-file/not-directory': return t('error.notDirectory')
    // Carrier and unclassified host failures reach the reader as themselves:
    // this tree knows nothing useful to add to a transport-level message.
    default: return t('error.unavailable', { message: failure.message })
  }
}

/**
 * Members of a drop that are directories. A directory drop yields a `File`
 * indistinguishable from an empty file, so the entry API is the only source of
 * that fact; browsers without it report no directories.
 */
function droppedDirectories(dataTransfer: DataTransfer, files: readonly File[]): ReadonlySet<File> {
  const directories = new Set<File>()
  let fileIndex = 0
  for (const item of dataTransfer.items) {
    if (item.kind !== 'file') continue
    const file = files[fileIndex++]
    if (typeof item.webkitGetAsEntry !== 'function') continue
    if (item.webkitGetAsEntry()?.isDirectory !== true) continue
    if (file !== undefined) directories.add(file)
  }
  return directories
}

/**
 * The leaf name of one dropped file, sanitized so separators never cross into a
 * subdirectory and blank / relative-leaf names fall back to a neutral one.
 */
function safeName(name: string): string {
  const leaf = name.replace(/[/\\]/g, '/').split('/').filter(Boolean).pop()?.trim() ?? ''
  if (leaf === '' || leaf === '.' || leaf === '..') return 'file'
  return leaf
}

/** What every level shares: the tab's tree and the three gestures. */
interface TreeContext {
  readonly state: FilesTabState
  readonly onToggle: (parent: string, path: string) => void
  readonly onOpen: (path: string) => void
  /** Open the save menu for one row, anchored to the row that was pressed. */
  readonly onMenu: (anchor: HTMLElement, path: string, kind: DownloadKind) => void
  readonly t: TranslateNS<'sidebarFiles'>
}

/** The row a save menu belongs to, and what it would save. */
interface RowMenu {
  /** Absolute path of the entry to save. */
  readonly path: string
  /** Whether the entry is a file or a directory. */
  readonly kind: DownloadKind
}

/** One entry's row, and its children when it is an expanded directory. */
function Entry({ parent, entry, tree }: { parent: string; entry: WorkspaceDirectoryEntry; tree: TreeContext }): ReactNode {
  const path = childPath(parent, entry.name)
  if (entry.type === 'directory') {
    const expanded = tree.state.expanded.includes(path)
    return (
      <li
        className={css.item}
        data-files-entry="directory"
        data-files-path={path}
        // The native menu is replaced rather than joined, and the press stops
        // here: an expanded directory's row holds its children's rows, so a
        // bubbling press would open the menu for the ancestor instead.
        onContextMenu={(event) => {
          event.preventDefault()
          event.stopPropagation()
          tree.onMenu(event.currentTarget, path, 'directory')
        }}
      >
        <button type="button" className={css.row} aria-expanded={expanded} onClick={() => { tree.onToggle(parent, path) }}>
          {expanded ? <IconFolderOpenRegular className={css.icon} /> : <IconFolderCloseRegular className={css.icon} />}
          <span className={css.name}>{entry.name}</span>
        </button>
        {expanded && <ul className={css.level}><Level path={path} tree={tree} /></ul>}
      </li>
    )
  }
  if (entry.type === 'file') {
    return (
      <li
        className={css.item}
        data-files-entry="file"
        data-files-path={path}
        onContextMenu={(event) => {
          event.preventDefault()
          event.stopPropagation()
          tree.onMenu(event.currentTarget, path, 'file')
        }}
      >
        <button type="button" className={css.row} onClick={() => { tree.onOpen(path) }}>
          <FileTypeIcon kind={classifyFileType(entry.name)} size={16} className={css.fileIcon} />
          <span className={css.name}>{entry.name}</span>
        </button>
      </li>
    )
  }
  return (
    <li className={css.item} data-files-entry="other" data-files-path={path}>
      <span className={clsx(css.row, css.other)} aria-disabled="true" title={tree.t('entry.other')}>
        <span className={css.name}>{entry.name}</span>
      </span>
    </li>
  )
}

/** One directory's rows: its state while listing, its entries once listed. */
function Level({ path, tree }: { path: string; tree: TreeContext }): ReactNode {
  const { state, t } = tree
  const level = state.levels[path]
  if (level === undefined || level.kind === 'loading') {
    return <li className={css.note} data-files-row="loading">{t('loading')}</li>
  }
  if (level.kind === 'failed') {
    return (
      <li className={css.note} data-files-row="failed" data-files-code={level.failure.code}>
        {failureLine(t, level.failure)}
      </li>
    )
  }
  const entries = orderEntries(level.level.entries)
  return (
    <>
      {level.failure !== undefined && <li className={css.note} data-files-row="failed">{failureLine(t, level.failure)}</li>}
      {entries.length === 0 && <li className={css.note} data-files-row="empty">{t('empty')}</li>}
      {entries.map(entry => <Entry key={entry.name} parent={path} entry={entry} tree={tree} />)}
      {level.level.truncated && <li className={css.note} data-files-row="truncated">{t('truncated')}</li>}
    </>
  )
}

/** The file tree's body: the workspace root and whatever the reader has opened under it. */
export function FilesBody({
  useTabInfo, sessionId, useSessions, useStore, actions,
  start, refresh, setAutoRefresh, toggle, download, upload, t, renderSlot,
}: FilesBodyProps): ReactNode {
  const { tab } = useTabInfo()
  useEffect(() => tab.actions.bindCommands({ refresh: () => { refresh(tab.id) } }), [tab.actions, tab.id, refresh])
  const { signal, actions: tabActions } = tab
  const cwd = useSessions(sessions => sessions.byId[sessionId]?.cwd)
  const state = useStore(store => store.byTab[tab.id])
  const bodyRef = useRef<HTMLDivElement>(null)
  const scrollTopRef = useRef(0)
  // Come back where the reader was: loaded levels outlive the body in the
  // store, so a remounted tree lays out at its full height before this runs
  // and the stored offset re-lands exactly. A fresh tree stores 0.
  const seeded = state !== undefined
  useLayoutEffect(() => {
    const body = bodyRef.current
    if (seeded && body !== null) {
      body.scrollTop = state.scrollTop
      scrollTopRef.current = body.scrollTop
    }
  }, [seeded])
  // Scrolling only moves the ref; the store hears about it once, on unmount,
  // so a scroll neither re-renders the tree nor writes after the owner's
  // abort has forgotten the bucket.
  useEffect(() => () => {
    if (seeded && !signal.aborted) actions.scrolled(tab.id, scrollTopRef.current)
  }, [seeded, signal, tab.id, actions])
  useEffect(() => {
    // A bucket gone because the record aborted must not be re-seeded by a
    // component that has not unmounted yet.
    if (state !== undefined || cwd === undefined || signal.aborted) return
    start(tab.id, cwd, signal)
  }, [state, cwd, tab.id, signal, start])
  // One save menu at a time, anchored to the row that was pressed. The rect is
  // read through a ref by a stable callback: the portaled list re-measures its
  // anchor every frame while it is open, and a new function each render would
  // restart that tracking whenever anything else in the tree changes.
  const [rowMenu, setRowMenu] = useState<RowMenu | undefined>(undefined)
  const rowAnchorRef = useRef<HTMLElement | null>(null)
  /* v8 ignore next -- the list mounts only from a press, and the press sets this ref first. */
  const rowAnchorRect = useCallback((): DOMRect | null => rowAnchorRef.current?.getBoundingClientRect() ?? null, [])

  // A file drag is tracked by wholesale enter/leave so a child entering does not
  // flicker the drop zone: the depth counter nets the nested enter/leave pairs,
  // and the zone clears only when the last one leaves.
  const [dropActive, setDropActive] = useState(false)
  const dragDepthRef = useRef(0)
  // How many dropped files the tree is writing right now, and how many failed.
  const [uploading, setUploading] = useState(0)
  const [uploadFailures, setUploadFailures] = useState(0)

  // React's synthetic DragEvent always carries a dataTransfer; a file drag is
  // the only transfer that should arm the drop zone.
  const fileTransfer = (event: ReactDragEvent): DataTransfer | null => {
    const dataTransfer = event.dataTransfer
    if (!dataTransfer.types.includes('Files')) return null
    return dataTransfer
  }
  const onDragEnter = (event: ReactDragEvent): void => {
    if (fileTransfer(event) === null) return
    event.preventDefault()
    dragDepthRef.current += 1
    setDropActive(true)
  }
  const onDragOver = (event: ReactDragEvent): void => {
    const dataTransfer = fileTransfer(event)
    if (dataTransfer === null) return
    event.preventDefault()
    dataTransfer.dropEffect = 'copy'
  }
  const onDragLeave = (event: ReactDragEvent): void => {
    if (fileTransfer(event) === null) return
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
    if (dragDepthRef.current === 0) setDropActive(false)
  }
  // Write each accepted file into the workspace root, then reload the tree.
  const uploadFiles = async (files: readonly File[], root: string): Promise<void> => {
    setUploading(files.length)
    setUploadFailures(0)
    let failures = 0
    for (const file of files) {
      try {
        const data = new Uint8Array(await file.arrayBuffer())
        const result = await upload(childPath(root, safeName(file.name)), data, signal)
        if (!result.ok) failures += 1
      } catch {
        failures += 1
      }
    }
    setUploading(0)
    setUploadFailures(failures)
    refresh(tab.id)
  }
  // A dropped folder's `File` reports as an empty file, so the tree only
  // accepts files: a directory drop is refused and left to the user to open.
  const onDrop = (event: ReactDragEvent): void => {
    const dataTransfer = fileTransfer(event)
    if (dataTransfer === null) return
    event.preventDefault()
    dragDepthRef.current = 0
    setDropActive(false)
    if (state === undefined) return
    const files = [...dataTransfer.files]
    const directories = droppedDirectories(dataTransfer, files)
    const accepted = files.filter(file => !directories.has(file))
    if (accepted.length === 0) return
    void uploadFiles(accepted, state.root)
  }

  if (cwd === undefined) {
    return (
      <div className={css.status} data-files-state="no-workspace">
        <p className={css.statusLine}>{t('noWorkspace')}</p>
      </div>
    )
  }
  if (state === undefined) return null
  const tree: TreeContext = {
    state,
    onToggle: (parent, path) => { toggle(tab.id, parent, path, state.expanded, signal) },
    // Every row is under the tree's root, so its address is session-relative.
    onOpen: (path) => { tabActions.openResource(fileAddressFor(sessionId, state.root, path)) },
    onMenu: (anchor, path, kind) => {
      rowAnchorRef.current = anchor
      setRowMenu({ path, kind })
    },
    t,
  }
  const reload = (): void => {
    refresh(tab.id)
  }
  return (
    <div
      className={css.root}
      data-files-state="tree"
      data-files-root={state.root}
      data-files-drop={dropActive ? 'active' : undefined}
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <div className={css.header}>
        <PathLabel path={state.root} className={css.path} data-files-path />
        <span hidden>
          <button type="button" className={css.tool} aria-label={t('autoRefresh')}
            aria-pressed={state.autoRefresh} data-files-auto-refresh
            title={t(state.autoRefresh ? 'autoRefresh.disable' : 'autoRefresh.enable')}
            onClick={() => { setAutoRefresh(tab.id, !state.autoRefresh) }}>
            {state.autoRefresh ? <IconPauseOutlineRegular /> : <IconPlayOutlineRegular />}
          </button>
        </span>
        <Tooltip label={t('reload')} shortcutKeys={tab.refreshShortcut?.keys} side="bottom" delayMs={500}>
          <button
            type="button"
            className={css.tool}
            aria-label={t('reload')}
            aria-keyshortcuts={tab.refreshShortcut?.aria}
            data-files-reload
            onClick={reload}
          >
            <IconRefreshOutlineRegular />
          </button>
        </Tooltip>
        {renderSlot('sidebar.right.tab.files.actions', {
          absolutePath: state.root,
        })}
      </div>
      <div
        ref={bodyRef}
        className={css.body}
        data-files-body
        onScroll={(event) => { scrollTopRef.current = event.currentTarget.scrollTop }}
      >
        <ul className={css.level}><Level path={state.root} tree={tree} /></ul>
      </div>
      {dropActive && (
        <div className={css.dropOverlay} data-files-drop-overlay>
          <span className={css.dropHint}>{t('upload.dropHint')}</span>
        </div>
      )}
      {(uploading > 0 || uploadFailures > 0) && (
        <div className={css.uploadStatus} data-files-upload-status>
          {uploading > 0
            ? t('upload.progress', { count: String(uploading) })
            : t('upload.failed', { count: String(uploadFailures) })}
        </div>
      )}
      {/* Mounted only while a row is pressed, and portaled so the tree's own
          scroll box cannot clip the list. The list holds one row, so the press
          that mounted it names the entry this hand saves. */}
      {rowMenu !== undefined && (
        <Menu
          open
          anchor={null}
          portal
          compact
          autoFocus
          getAnchorRect={rowAnchorRect}
          items={[{
            id: 'download',
            label: t(rowMenu.kind === 'directory' ? 'menu.downloadArchive' : 'menu.download'),
            icon: <IconDownloadOutlineRegular />,
          }]}
          onSelect={() => {
            download(rowMenu.path, rowMenu.kind)
            setRowMenu(undefined)
          }}
          onClose={() => { setRowMenu(undefined) }}
        />
      )}
    </div>
  )
}
