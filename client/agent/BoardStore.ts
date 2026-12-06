import { Editor, getSnapshot, loadSnapshot, react, RecordsDiff, TLRecord } from 'tldraw'
import { BoardCommand } from '../../shared/schema/BoardCommand'
import { BoardCommandManager } from './managers/BoardCommandManager'

/** Save a snapshot after this many new commands... */
const SNAPSHOT_EVERY_COMMANDS = 25
/** ...or after this long with unsaved commands. */
const SNAPSHOT_EVERY_MS = 2 * 60_000
const SNAPSHOT_CHECK_MS = 15_000
/** Browsers cap keepalive request bodies at 64 KB. */
const KEEPALIVE_LIMIT = 60_000

/** Read-only holds per editor, so overlapping loads restore the editor's own setting. */
const readonlyHolds = new WeakMap<Editor, { count: number; wasReadonly: boolean }>()

function holdReadonly(editor: Editor) {
	const hold = readonlyHolds.get(editor) ?? { count: 0, wasReadonly: editor.getInstanceState().isReadonly }
	hold.count++
	readonlyHolds.set(editor, hold)
	editor.updateInstanceState({ isReadonly: true })
	return () => {
		hold.count--
		if (hold.count > 0) return
		readonlyHolds.delete(editor)
		editor.updateInstanceState({ isReadonly: hold.wasReadonly })
	}
}

interface StoredBoard {
	snapshot: { rev: number; savedAt: number; document: any } | null
	commands: BoardCommand[]
}

const FLUSH_DEBOUNCE_MS = 250
const MIN_RETRY_MS = 1000
const MAX_RETRY_MS = 30_000
const textEncoder = new TextEncoder()

/**
 * Keeps the board in the local board store. Each command is appended as it is
 * recorded, and a full snapshot is saved periodically. On load, the board is
 * the latest snapshot plus the commands recorded after it, and the command log
 * comes back with it, so revert works on commands from before a reload.
 */
export class BoardStore {
	private persisted = 0
	private queue: BoardCommand[] = []
	private flushing: Promise<boolean> | null = null
	private flushTimer: ReturnType<typeof setTimeout> | null = null
	private retryTimer: ReturnType<typeof setTimeout> | null = null
	private retryDelayMs = MIN_RETRY_MS
	private flushWaiters: Array<(ok: boolean) => void> = []
	private commandsSinceSnapshot = 0
	private lastSnapshotAt = Date.now()
	private snapshotting = false
	private cleanups: (() => void)[] = []
	private disposed = false

	constructor(
		private editor: Editor,
		private commands: BoardCommandManager,
		/** Whether an agent is mid-pass. Its previews are not commands, so no snapshot is taken then. */
		private isAgentBusy: () => boolean,
		private boardId = 'default'
	) {}

	async load(): Promise<void> {
		const { editor } = this
		// Hold edits until the board is back, so nothing lands on the old state.
		const release = holdReadonly(editor)
		try {
			const response = await fetch(`/board/${this.boardId}`)
			if (!response.ok) throw new Error(`Could not load the board (${response.status}).`)
			const stored = (await response.json()) as StoredBoard
			if (this.disposed) return

			if (!stored.snapshot && stored.commands.length === 0) {
				// A new board store starts from the board the browser already has.
				this.watch()
				await this.saveSnapshot()
				return
			}

			const fromRev = stored.snapshot?.rev ?? 0
			const replay = stored.commands
				.filter((command) => command.status === 'applied' && (command.rev ?? 0) > fromRev)
				.sort((a, b) => (a.rev ?? 0) - (b.rev ?? 0))
			// Remote changes are not recorded as new commands.
			editor.store.mergeRemoteChanges(() => {
				if (stored.snapshot) loadSnapshot(editor.store, { document: stored.snapshot.document })
				for (const command of replay) {
					editor.store.applyDiff(withCurrentProps(editor, command.payload as RecordsDiff<TLRecord>))
				}
			})
			this.commands.restore(stored.commands)
			this.persisted = this.commands.getHistory().length
			this.lastSnapshotAt = stored.snapshot?.savedAt ?? 0
			this.commandsSinceSnapshot = replay.length
			this.watch()
			console.info(
				`Loaded the board: snapshot at rev ${fromRev}, ${replay.length} commands replayed, ${stored.commands.length} in the log.`
			)
		} finally {
			release()
		}
	}

	private scheduleFlush(delayMs = FLUSH_DEBOUNCE_MS) {
		if (this.disposed || this.flushTimer) return
		this.flushTimer = setTimeout(() => {
			this.flushTimer = null
			void this.flush()
		}, delayMs)
	}

	private scheduleRetry() {
		if (this.disposed || this.retryTimer) return
		const delay = this.retryDelayMs
		this.retryDelayMs = Math.min(MAX_RETRY_MS, this.retryDelayMs * 2)
		this.retryTimer = setTimeout(() => {
			this.retryTimer = null
			void this.flush()
		}, delay)
	}

	/** Write any commands that are not stored yet. Returns false if persistence failed. */
	flush(): Promise<boolean> {
		if (this.flushTimer) {
			clearTimeout(this.flushTimer)
			this.flushTimer = null
		}
		if (this.retryTimer) {
			clearTimeout(this.retryTimer)
			this.retryTimer = null
		}
		if (this.disposed) return Promise.resolve(false)
		if (this.flushing) {
			return new Promise<boolean>((resolve) => {
				this.flushWaiters.push(resolve)
			})
		}
		if (this.queue.length === 0) return Promise.resolve(true)
		const batch = this.queue.splice(0)
		let ok = false
		this.flushing = this.post('commands', { commands: batch })
			.then(() => {
				ok = true
				this.retryDelayMs = MIN_RETRY_MS
				return true
			})
			.catch((error) => {
				// Keep the batch and retry with bounded backoff.
				this.queue.unshift(...batch)
				console.error('Could not save board commands.', error)
				this.scheduleRetry()
				return false
			})
			.finally(() => {
				this.flushing = null
				const waiters = this.flushWaiters.splice(0)
				if (ok && this.queue.length > 0 && !this.disposed) {
					void this.flush().then((nextOk) => {
						for (const resolve of waiters) resolve(nextOk)
					})
				} else {
					for (const resolve of waiters) resolve(ok)
				}
			})
		return this.flushing
	}

	/** Save a full snapshot at the current revision. Skipped while an agent is mid-pass. */
	async saveSnapshot(): Promise<boolean> {
		if (this.snapshotting || this.disposed || this.isAgentBusy()) return false
		this.snapshotting = true
		try {
			const flushed = await this.flush()
			if (!flushed || this.disposed || this.isAgentBusy()) return false
			// Read the revision and the document together, between commands.
			const rev = this.commands.getRev()
			const { document } = getSnapshot(this.editor.store)
			await this.post('snapshots', { rev, document })
			this.commandsSinceSnapshot = 0
			this.lastSnapshotAt = Date.now()
			return true
		} catch (error) {
			console.error('Could not save a board snapshot.', error)
			return false
		} finally {
			this.snapshotting = false
		}
	}

	dispose() {
		this.disposed = true
		if (this.flushTimer) {
			clearTimeout(this.flushTimer)
			this.flushTimer = null
		}
		if (this.retryTimer) {
			clearTimeout(this.retryTimer)
			this.retryTimer = null
		}
		const waiters = this.flushWaiters.splice(0)
		for (const resolve of waiters) resolve(false)
		for (const cleanup of this.cleanups) cleanup()
		this.cleanups = []
	}

	private watch() {
		this.persisted = Math.min(this.persisted, this.commands.getHistory().length)
		this.cleanups.push(
			react('board store', () => {
				const history = this.commands.getHistory()
				if (history.length <= this.persisted) return
				const added = history.slice(this.persisted)
				this.persisted = history.length
				this.queue.push(...added)
				this.commandsSinceSnapshot += added.filter((command) => command.status === 'applied').length
				this.scheduleFlush()
				if (this.commandsSinceSnapshot >= SNAPSHOT_EVERY_COMMANDS) void this.saveSnapshot()
			})
		)
		const timer = setInterval(() => {
			if (this.commandsSinceSnapshot === 0) return
			if (this.commandsSinceSnapshot >= SNAPSHOT_EVERY_COMMANDS || Date.now() - this.lastSnapshotAt >= SNAPSHOT_EVERY_MS) {
				void this.saveSnapshot()
			}
		}, SNAPSHOT_CHECK_MS)
		this.cleanups.push(() => clearInterval(timer))

		if (typeof window !== 'undefined') {
			const onPageHide = () => {
				void this.flush()
			}
			const onVisibilityChange = () => {
				if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
					void this.flush()
				}
			}
			window.addEventListener('pagehide', onPageHide)
			document?.addEventListener('visibilitychange', onVisibilityChange)
			this.cleanups.push(() => {
				window.removeEventListener('pagehide', onPageHide)
				document?.removeEventListener('visibilitychange', onVisibilityChange)
			})
		}
	}

	private async post(path: 'commands' | 'snapshots', data: unknown) {
		const body = JSON.stringify(data)
		const byteLength = textEncoder.encode(body).length
		const response = await fetch(`/board/${this.boardId}/${path}`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body,
			// A command written just before a reload still reaches the store.
			keepalive: byteLength < KEEPALIVE_LIMIT,
		})
		if (!response.ok) throw new Error(`Board store answered ${response.status}.`)
	}
}

/**
 * Commands in the log hold records as they were when recorded. The snapshot is
 * migrated when it loads, but these records are not, so a shape recorded before
 * a prop was added lacks it. Fill any missing prop from the shape's defaults.
 * This never changes a prop that is there, so it is safe for records that are
 * already current.
 */
function withCurrentProps(editor: Editor, diff: RecordsDiff<TLRecord>): RecordsDiff<TLRecord> {
	const fill = <R extends TLRecord>(record: R): R => {
		if (record.typeName !== 'shape' || !editor.hasShapeUtil(record.type)) return record
		const defaults = editor.getShapeUtil(record.type).getDefaultProps() as Record<string, unknown>
		const props = record.props as Record<string, unknown>
		if (Object.keys(defaults).every((key) => key in props)) return record
		return { ...record, props: { ...defaults, ...props } }
	}
	const added: RecordsDiff<TLRecord>['added'] = {}
	const updated: RecordsDiff<TLRecord>['updated'] = {}
	for (const [id, record] of Object.entries(diff.added)) added[id as TLRecord['id']] = fill(record)
	for (const [id, [from, to]] of Object.entries(diff.updated)) updated[id as TLRecord['id']] = [fill(from), fill(to)]
	return { added, updated, removed: diff.removed }
}
