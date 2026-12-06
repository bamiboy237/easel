import { ANNOTATION_BINDING } from '../../shapes/AnnotationBindingUtil'
import { whileRestoringRecords } from '../restoring'
import {
	atom,
	Box,
	Editor,
	RecordsDiff,
	reverseRecordsDiff,
	squashRecordDiffs,
	TLBinding,
	TLRecord,
	TLShape,
	TLShapeId,
} from 'tldraw'
import {
	BoardCommand,
	BoardCommandSchema,
	CommandOrigin,
	CommandOriginSchema,
} from '../../../shared/schema/BoardCommand'

function emptyChanges(): RecordsDiff<TLRecord> {
	return { added: {}, updated: {}, removed: {} }
}

export interface ExecuteOptions {
	/** The board revision the command was based on. Required for agent commands. */
	baseRev?: number
	/**
	 * Protected shapes the current request asked the agent to change: selected,
	 * added as context, or named in the request. Shapes inside them count too.
	 */
	allowedShapeIds?: ReadonlySet<string>
	/**
	 * The user's own words in the request an AI command serves. They decide
	 * whether the command may delete or rewrite text in the user's shapes: only
	 * when the words ask for that, such as "rename" or "fix the typo".
	 */
	userText?: string
	/** The agent pass the command came from, one per model request. */
	passId?: string
	/** The user request the pass belongs to, shared by its follow-up passes. */
	requestId?: string
	/** For a revert or restore, the commands it undid and the records it kept. */
	revertedCommandIds?: string[]
	keptRecordIds?: string[]
}

/** A record a revert left as it is, and why. */
export interface KeptRecord {
	id: string
	/**
	 * - `edited`: a later human command changed it.
	 * - `connected`: the user bound their own shape to it.
	 * - `deleted`: a later command deleted it, so there is nothing to restore.
	 */
	reason: 'edited' | 'connected' | 'deleted'
}

export interface RevertResult {
	/** The command the revert recorded, or null when there was nothing to change. */
	commandId: string | null
	kept: KeptRecord[]
}

export type BoardCommandResult =
	| { status: 'applied'; commandId: string | null; changes: RecordsDiff<TLRecord> }
	| {
			status: 'rejected'
			reason: 'stale'
			changes: RecordsDiff<TLRecord>
			staleRecordIds: string[]
	  }
	| {
			status: 'rejected'
			reason: 'protected' | 'user-text'
			changes: RecordsDiff<TLRecord>
			protectedRecordIds: string[]
	  }

/** Who created a shape. Stored in `shape.meta.createdBy`, so it persists with the board. */
export type ShapeCreator = 'user' | 'agent' | 'voice'

export function getShapeCreator(shape: TLShape): ShapeCreator | undefined {
	const creator = shape.meta.createdBy
	return creator === 'user' || creator === 'agent' || creator === 'voice' ? creator : undefined
}

type ShapeLookup = (id: string) => TLShape | undefined

/**
 * Command types that only change how shapes look, not what they say, such as
 * redrawing the agent's shapes in the ink the user picked. They are recorded
 * and undoable, but they are not human edits: they do not keep agent work on
 * the board when it is reverted, and they do not make agent commands stale.
 */
export const PRESENTATION_COMMAND_TYPES = new Set(['agent-ink'])

/**
 * Whether a command is a person's own edit. Agent and voice commands are both
 * the AI's work: the voice model's changes are checked and reverted like the
 * agent's, and never count as newer human work.
 */
function isHumanCommand(origin: string, type: string) {
	return origin === 'user' && !PRESENTATION_COMMAND_TYPES.has(type)
}

/** Agent and voice commands: the AI's work, checked for stale targets and protected regions. */
export function isAiOrigin(origin: CommandOrigin): boolean {
	return origin === 'agent' || origin === 'voice'
}

// Shapes that only touch at an edge do not overlap.
const OVERLAP_TOLERANCE = 2

function sameValue(a: unknown, b: unknown): boolean {
	if (a === b) return true
	if (typeof a === 'number' && typeof b === 'number') return Number.isNaN(a) && Number.isNaN(b)
	if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
	if (Array.isArray(a) || Array.isArray(b)) {
		if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
		for (let i = 0; i < a.length; i++) {
			if (!sameValue(a[i], b[i])) return false
		}
		return true
	}
	const objA = a as Record<string, unknown>
	const objB = b as Record<string, unknown>
	const keysA = Object.keys(objA)
	const keysB = Object.keys(objB)
	if (keysA.length !== keysB.length) return false
	for (const key of keysA) {
		if (!Object.prototype.hasOwnProperty.call(objB, key)) return false
		if (!sameValue(objA[key], objB[key])) return false
	}
	return true
}

/**
 * Shape types whose edits are checked field by field, so a person and the agent
 * can change different parts of one shape at once: the user drags a scene's
 * slider while the agent adds an object to it. Other shapes are checked whole.
 */
const FIELD_LEVEL_TYPES: ReadonlySet<string> = new Set(['scene', 'widget', 'animation'])

/** Separates the keys of a field path. Keys are names and ids, which never hold it. */
const PATH_SEPARATOR = '\u001f'

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === 'object' && !Array.isArray(value)
}

/**
 * The fields that differ between two versions of a record, as paths into nested
 * objects. Arrays and other values compare whole. An empty path is the whole record.
 */
function changedPaths(a: unknown, b: unknown, prefix = ''): string[] {
	if (sameValue(a, b)) return []
	if (!isPlainObject(a) || !isPlainObject(b)) return [prefix]
	const paths: string[] = []
	for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
		paths.push(...changedPaths(a[key], b[key], prefix ? `${prefix}${PATH_SEPARATOR}${key}` : key))
	}
	return paths
}

/** Whether two field paths touch the same data: equal, or one inside the other. */
function pathsOverlap(a: string, b: string): boolean {
	return (
		a === b || a === '' || b === '' || a.startsWith(b + PATH_SEPARATOR) || b.startsWith(a + PATH_SEPARATOR)
	)
}

/**
 * Three-way merge for one record: take each property back to `before` when the
 * reverted change set it and nothing changed it since. Properties changed
 * since keep their current value. Returns the merged record and whether any
 * property kept a newer value.
 */
function mergeBack<R extends TLRecord>(before: R, after: R, current: R): { record: R; keptNewer: boolean } {
	let keptNewer = false
	const mergeLevel = (b: any, a: any, c: any, depth = 0): any => {
		const result = { ...c }
		const keys = new Set([...Object.keys(b ?? {}), ...Object.keys(a ?? {})])
		for (const key of keys) {
			if (depth === 0 && (key === 'id' || key === 'typeName')) continue
			if (sameValue(b?.[key], a?.[key])) continue
			if (sameValue(c?.[key], a?.[key])) {
				if (b && key in b) result[key] = b[key]
				else delete result[key]
			} else if (
				(depth > 0 || key === 'props' || key === 'meta') &&
				isPlainObject(c?.[key]) &&
				isPlainObject(b?.[key]) &&
				isPlainObject(a?.[key])
			) {
				// Merge nested objects key by key, so a reverted change to one part
				// keeps newer changes to the others, such as a user's slider value.
				// Only when the object existed on both sides: an object the reverted
				// change added, and someone changed since, is kept whole below.
				result[key] = mergeLevel(b?.[key], a?.[key], c[key], depth + 1)
			} else {
				keptNewer = true
			}
		}
		return result
	}
	return { record: mergeLevel(before, after, current) as R, keptNewer }
}

/**
 * A merge can take a parameter's range back while keeping the user's newer
 * value, such as a max of 10 with a value of 150. Bring such values back into
 * range, for shapes that keep sliders: scenes (a map) and graphs and
 * simulations (a list).
 */
function clampParameterValues<R extends TLRecord>(record: R): R {
	const props = (record as { props?: Record<string, unknown> }).props
	if (!props) return record
	const clamp = (p: unknown) => {
		if (!isPlainObject(p)) return p
		const { value, min, max } = p as { value?: unknown; min?: unknown; max?: unknown }
		if (typeof value !== 'number' || typeof min !== 'number' || typeof max !== 'number') return p
		return value < min || value > max ? { ...p, value: Math.min(max, Math.max(min, value)) } : p
	}
	const next = { ...props }
	if (isPlainObject(props.params)) {
		next.params = Object.fromEntries(Object.entries(props.params).map(([k, p]) => [k, clamp(p)]))
	}
	if (Array.isArray(props.parameters)) next.parameters = props.parameters.map(clamp)
	// A new record only when a value moved, so an unchanged record stays the same object.
	return sameValue(next, props) ? record : ({ ...record, props: next } as R)
}

function overlaps(a: Box, b: Box): boolean {
	const w = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX)
	const h = Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY)
	return w > OVERLAP_TOLERANCE && h > OVERLAP_TOLERANCE
}

export class BoardCommandManager {
	private history = atom<readonly BoardCommand[]>('board commands', [])
	private rev = 0
	/** The last revision at which a user command changed each record. */
	private humanRevs = new Map<string, number>()
	/** The last revision at which a person deleted each record. */
	private humanRemovedRevs = new Map<string, number>()
	/** For field-level shapes, the last revision a person changed each field. */
	private humanPathRevs = new Map<string, Map<string, number>>()
	private pendingUserChanges = emptyChanges()
	private recordingDepth = 0
	/** The origin of the command being executed, used to stamp the shapes it creates. */
	private executingOrigin: CommandOrigin | null = null
	/** Off while a revert restores records, so restored shapes keep their original creator. */
	private stampsCreator = true
	private cleanups: (() => void)[] = []

	constructor(private editor: Editor) {
		const { store } = editor
		// Stamp each new shape with its creator. Remote changes, such as a loaded
		// board, keep what they have. A shape that already has a creator keeps it,
		// so undo and redo do not change who owns a shape.
		this.cleanups.push(
			store.sideEffects.registerBeforeCreateHandler('shape', (shape, source) => {
				if (source !== 'user' || !this.stampsCreator || getShapeCreator(shape)) return shape
				const createdBy: ShapeCreator =
					this.recordingDepth > 0 ? (this.executingOrigin ?? 'agent') : 'user'
				return { ...shape, meta: { ...shape.meta, createdBy } }
			})
		)
		for (const type of store.scopedTypes.document) {
			this.cleanups.push(
				store.sideEffects.registerAfterCreateHandler(type, (record, source) => {
					if (source !== 'user' || this.recordingDepth > 0) return
					this.collect({ added: { [record.id]: record }, updated: {}, removed: {} })
				}),
				store.sideEffects.registerAfterChangeHandler(type, (before, after, source) => {
					if (source !== 'user' || this.recordingDepth > 0) return
					const updated: RecordsDiff<TLRecord>['updated'] = {}
					updated[before.id] = [before, after]
					this.collect({ added: {}, updated, removed: {} })
				}),
				store.sideEffects.registerAfterDeleteHandler(type, (record, source) => {
					if (source !== 'user' || this.recordingDepth > 0) return
					this.collect({ added: {}, updated: {}, removed: { [record.id]: record } })
				})
			)
		}
		this.cleanups.push(
			store.sideEffects.registerOperationCompleteHandler(() => {
				const changes = this.pendingUserChanges
				this.pendingUserChanges = emptyChanges()
				this.record('user', 'document-change', changes)
			})
		)
	}

	getHistory(): readonly BoardCommand[] {
		return this.history.get()
	}

	/**
	 * Replace the log with commands loaded from the board store, after the board
	 * itself was rebuilt from them. Revisions and stale checks continue from there.
	 */
	restore(commands: readonly unknown[]) {
		const restored: BoardCommand[] = []
		for (const command of commands) {
			const parsed = BoardCommandSchema.safeParse(command)
			if (parsed.success) restored.push(parsed.data)
			else console.warn('Skipped a stored command that does not match the schema.', parsed.error)
		}
		let maxRev = 0
		for (const command of restored) {
			if ((command.rev ?? 0) > maxRev) maxRev = command.rev!
		}
		this.rev = maxRev
		this.humanRevs.clear()
		this.humanPathRevs.clear()
		this.humanRemovedRevs.clear()
		for (const command of restored) {
			if (command.status !== 'applied' || !isHumanCommand(command.origin, command.type)) continue
			this.noteHumanChange(command.payload as RecordsDiff<TLRecord>, command.rev!)
		}
		this.history.set(restored)
	}

	/** The current board revision. It increases by one with each applied command. */
	getRev(): number {
		return this.rev
	}

	/**
	 * Run a command and record it. An agent or voice command is rejected, with its
	 * changes rolled back, when either check fails:
	 * - Stale: a user command changed one of its records after its base revision.
	 * - Protected: it changes, moves, or deletes a shape the user owns, or places a
	 *   shape over one, and the current request did not ask for that.
	 */
	execute(
		origin: CommandOrigin,
		type: string,
		apply: () => void,
		{
			baseRev,
			allowedShapeIds = new Set(),
			passId,
			requestId,
			revertedCommandIds,
			keptRecordIds,
			userText = '',
		}: ExecuteOptions = {}
	): BoardCommandResult {
		CommandOriginSchema.parse(origin)
		if (!type) throw new Error('A board command must have a type.')
		if (isAiOrigin(origin) && baseRev === undefined) {
			throw new Error(`An ${origin} command must carry the board revision it was based on.`)
		}
		const checksProtection = isAiOrigin(origin)
		const previousOrigin = this.executingOrigin
		this.executingOrigin = origin
		let changes: RecordsDiff<TLRecord>
		try {
			changes = this.withoutRecording(() => this.editor.store.extractingChanges(apply))
		} finally {
			this.executingOrigin = previousOrigin
		}
		const rollBack = () =>
			this.withoutRecording(() =>
				this.editor.store.applyDiff(reverseRecordsDiff(changes), { runCallbacks: false })
			)

		const staleRecordIds = baseRev === undefined ? [] : this.getStaleRecordIds(changes, baseRev)
		if (staleRecordIds.length > 0) {
			rollBack()
			this.record(origin, type, changes, { baseRev, passId, requestId, reason: 'stale', staleRecordIds })
			return { status: 'rejected', reason: 'stale', changes: emptyChanges(), staleRecordIds }
		}

		const getUpdatedOverlapsBefore = (candidates: Map<TLShapeId, TLShape[]>): Set<string> => {
			const beforePairs = new Set<string>()
			if (candidates.size === 0 || Object.keys(changes.updated).length === 0) return beforePairs
			const beforeRootBounds = new Map<string, Box | undefined>()
			this.withoutRecording(() => {
				this.editor.store.applyDiff(reverseRecordsDiff(changes), { runCallbacks: false })
				try {
					for (const [id, candidateRoots] of candidates) {
						const beforeBounds = this.editor.getShapePageBounds(id)
						if (!beforeBounds) continue
						for (const root of candidateRoots) {
							let rootBounds = beforeRootBounds.get(root.id)
							if (!beforeRootBounds.has(root.id)) {
								rootBounds = this.editor.getShapePageBounds(root)
								beforeRootBounds.set(root.id, rootBounds)
							}
							if (rootBounds && overlaps(beforeBounds, rootBounds)) {
								beforePairs.add(`${id}|${root.id}`)
							}
						}
					}
				} finally {
					this.editor.store.applyDiff(changes, { runCallbacks: false })
				}
			})
			return beforePairs
		}

		const protectedRecordIds = checksProtection
			? this.getProtectedViolations(changes, allowedShapeIds, getUpdatedOverlapsBefore)
			: []
		if (protectedRecordIds.length > 0) {
			rollBack()
			this.record(origin, type, changes, {
				baseRev,
				passId,
				requestId,
				reason: 'protected',
				protectedRecordIds,
			})
			return { status: 'rejected', reason: 'protected', changes: emptyChanges(), protectedRecordIds }
		}

		// Even where the request allows changes to the user's shapes, the AI adds to
		// their words and never removes or rewrites them unasked.
		const textRecordIds = checksProtection ? this.getUserTextViolations(changes, userText) : []
		if (textRecordIds.length > 0) {
			rollBack()
			this.record(origin, type, changes, {
				baseRev,
				passId,
				requestId,
				reason: 'user-text',
				protectedRecordIds: textRecordIds,
			})
			return { status: 'rejected', reason: 'user-text', changes: emptyChanges(), protectedRecordIds: textRecordIds }
		}

		const commandId = this.record(origin, type, changes, {
			baseRev,
			passId,
			requestId,
			revertedCommandIds,
			keptRecordIds,
		})
		return { status: 'applied', commandId, changes }
	}

	/**
	 * The applied agent and voice commands from one pass, or from every pass of
	 * one request. A voice turn is a pass of its own, with a `voice-` id.
	 */
	getAgentCommandIds({ passId, requestId }: { passId?: string; requestId?: string }): string[] {
		return this.getHistory()
			.filter(
				(command) =>
					command.status === 'applied' &&
					isAiOrigin(command.origin) &&
					((passId !== undefined && command.passId === passId) ||
						(requestId !== undefined && command.requestId === requestId))
			)
			.map((command) => command.commandId)
	}

	/**
	 * Undo applied commands, and keep newer human work. Runs as one user command
	 * of the given type, built from the command log. For each record the commands
	 * touched:
	 * - Nothing changed it since: it goes back to its earlier version.
	 * - A later command changed some of its properties: only the properties
	 *   nobody changed since go back.
	 * - A shape the commands created that the user has since edited, or bound
	 *   their own shape to, stays.
	 * Shapes that move into a deleted container keep their place on the page.
	 * Reverting a revert restores the work it undid, the same way.
	 */
	revert(commandIds: readonly string[], type: 'revert' | 'restore' = 'revert'): RevertResult {
		const { editor } = this
		const ids = new Set(commandIds)
		const history = this.getHistory()
		const reverted = history.filter((c) => ids.has(c.commandId) && c.status === 'applied')
		if (reverted.length === 0) return { commandId: null, kept: [] }

		const touches = (command: BoardCommand, id: string) =>
			id in command.payload.added || id in command.payload.updated || id in command.payload.removed
		const lastRev = new Map<string, number>()
		for (const command of reverted) {
			for (const id of [command.payload.added, command.payload.updated, command.payload.removed].flatMap(Object.keys)) {
				lastRev.set(id, Math.max(lastRev.get(id) ?? 0, command.rev ?? 0))
			}
		}
		let firstRev = Infinity
		for (const c of reverted) {
			const r = c.rev ?? 0
			if (r < firstRev) firstRev = r
		}
		if (!Number.isFinite(firstRev)) firstRev = 0
		const laterHumanEdits = history.filter(
			(c) =>
				c.status === 'applied' &&
				!ids.has(c.commandId) &&
				isHumanCommand(c.origin, c.type) &&
				c.type !== 'revert' &&
				c.type !== 'restore'
		)
		// Other reverts and restores are not edits, so reverting passes in any order
		// gives the same result.
		const humanChangedSince = (id: string, rev: number) =>
			laterHumanEdits.some((c) => (c.rev ?? 0) > rev && touches(c, id))

		const diff = squashRecordDiffs(reverted.map((c) => c.payload as RecordsDiff<TLRecord>))
		const kept: KeptRecord[] = []
		const toDelete: TLShapeId[] = []
		const toRemove: TLRecord['id'][] = []
		const toPut: TLRecord[] = []
		const restoreShapes: TLShape[] = []
		const restoreOthers: TLRecord[] = []

		const keptAddedShapes = new Set<string>()
		const addedRecords = Object.values(diff.added)
		for (const record of addedRecords) {
			if (record.typeName !== 'shape') continue
			const current = editor.store.get(record.id)
			if (!current || current.typeName !== 'shape') continue
			if (humanChangedSince(record.id, lastRev.get(record.id) ?? firstRev)) {
				kept.push({ id: record.id, reason: 'edited' })
				keptAddedShapes.add(record.id)
				continue
			}
			const connected = editor
				.getBindingsInvolvingShape(current.id)
				.some((binding: TLBinding) => !(binding.id in diff.added) && humanChangedSince(binding.id, firstRev))
			if (connected) {
				kept.push({ id: record.id, reason: 'connected' })
				keptAddedShapes.add(record.id)
				continue
			}
			toDelete.push(current.id)
		}

		const deletingSet = new Set<string>(toDelete)
		for (const record of addedRecords) {
			if (record.typeName === 'shape') continue
			const current = editor.store.get(record.id)
			if (!current) continue
			if (humanChangedSince(record.id, lastRev.get(record.id) ?? firstRev)) {
				kept.push({ id: record.id, reason: 'edited' })
				continue
			}
			if (current.typeName === 'binding') {
				const binding = current as TLBinding
				if (
					shouldPreserveAddedBinding({
						fromId: binding.fromId,
						toId: binding.toId,
						fromExists: editor.store.has(binding.fromId),
						toExists: editor.store.has(binding.toId),
						deletingIds: deletingSet,
						keptAddedShapeIds: keptAddedShapes,
					})
				) {
					continue
				}
			}
			toRemove.push(current.id)
		}

		for (const [before, after] of Object.values(diff.updated)) {
			const current = editor.store.get(after.id)
			if (!current) {
				kept.push({ id: after.id, reason: 'deleted' })
				continue
			}
			const { record, keptNewer } = mergeBack(before, after, current)
			if (keptNewer && humanChangedSince(after.id, lastRev.get(after.id) ?? firstRev)) {
				kept.push({ id: after.id, reason: 'edited' })
			}
			const clamped = clampParameterValues(record)
			if (!sameValue(clamped, current)) toPut.push(clamped)
		}

		for (const record of Object.values(diff.removed)) {
			if (editor.store.has(record.id)) continue
			if (record.typeName === 'shape') restoreShapes.push(record)
			else restoreOthers.push(record)
		}

		const apply = () => {
			whileRestoringRecords(() => editor.run(
				() => {
					const restoring = new Set<string>(restoreShapes.map((shape) => shape.id))
					const pageId = editor.getCurrentPageId()
					// Restore deleted shapes first, so updates and bindings can refer to them.
					if (restoreShapes.length > 0) {
						editor.store.put(
							restoreShapes.map((shape) =>
								restoring.has(shape.parentId) || editor.store.has(shape.parentId)
									? shape
									: { ...shape, parentId: pageId }
							)
						)
					}
					if (toPut.length > 0) {
						editor.store.put(
							toPut.map((record) => {
								if (record.typeName !== 'shape') return record
								return restoring.has(record.parentId) || editor.store.has(record.parentId)
									? record
									: { ...record, parentId: pageId }
							})
						)
					}
					if (toDelete.length > 0) {
						// Keep shapes that are not being reverted, such as the user's own note
						// inside an agent frame, where they are on the page.
						const deleting = new Set<string>(toDelete)
						for (const id of toDelete) {
							const survivors = editor.getSortedChildIdsForParent(id).filter((child) => !deleting.has(child))
							if (survivors.length === 0) continue
							let target = editor.getShape(id)?.parentId
							while (target && deleting.has(target)) target = editor.getShape(target as TLShapeId)?.parentId
							editor.reparentShapes(survivors, target ?? editor.getCurrentPageId())
						}
						editor.deleteShapes(toDelete)
					}
					const leftover = toRemove.filter((id) => editor.store.has(id))
					if (leftover.length > 0) editor.store.remove(leftover)
					const others = restoreOthers.filter((record) => {
						if (record.typeName !== 'binding') return true
						const binding = record as TLBinding
						return editor.store.has(binding.fromId) && editor.store.has(binding.toId)
					})
					if (others.length > 0) editor.store.put(others)
				},
				{ ignoreShapeLock: true, history: 'ignore' }
			))
		}

		this.stampsCreator = false
		let result: BoardCommandResult
		try {
			result = this.execute('user', type, apply, {
				revertedCommandIds: reverted.map((c) => c.commandId),
				keptRecordIds: kept.map((k) => k.id),
			})
		} finally {
			this.stampsCreator = true
		}
		const commandId = result.status === 'applied' ? result.commandId : null
		return { commandId, kept }
	}

	/**
	 * The shape that protects a shape from agent changes, or undefined. A shape is
	 * protected when the user created it, or when it sits inside a frame the user
	 * created. A frame the user draws is their region.
	 */
	getProtector(id: string, lookup: ShapeLookup = this.currentShape): TLShape | undefined {
		const shape = lookup(id)
		if (!shape) return undefined
		let protector = getShapeCreator(shape) === 'user' ? shape : undefined
		for (let parent = lookup(shape.parentId); parent; parent = lookup(parent.parentId)) {
			if (parent.type === 'frame' && getShapeCreator(parent) === 'user') protector = parent
		}
		return protector
	}

	// Preview updates and their replacements are not separate commands.
	withoutRecording<T>(apply: () => T): T {
		this.recordingDepth++
		try {
			return apply()
		} finally {
			this.recordingDepth--
		}
	}

	dispose() {
		for (const cleanup of this.cleanups) cleanup()
		this.cleanups = []
	}

	private currentShape: ShapeLookup = (id) => {
		const record = this.editor.store.get(id as TLShapeId)
		return record?.typeName === 'shape' ? record : undefined
	}

	private isAllowed(id: string, allowed: ReadonlySet<string>, lookup: ShapeLookup): boolean {
		if (allowed.size === 0) return false
		for (let shape = lookup(id); shape; shape = lookup(shape.parentId)) {
			if (allowed.has(shape.id)) return true
		}
		return false
	}

	/**
	 * The protected shapes an agent shape may not cover: user-created shapes that are
	 * not inside a user frame, and user frames. A shape inside a user frame is covered
	 * by its frame.
	 */
	private getProtectedRoots(allowed: ReadonlySet<string>): TLShape[] {
		const lookup = this.currentShape
		return this.editor.getCurrentPageShapes().filter((shape) => {
			if (this.getProtector(shape.id) !== shape) return false
			return !this.isAllowed(shape.id, allowed, lookup)
		})
	}

	/**
	 * True when a change to an annotation, a mark or a thread, came from following
	 * its target: one of the shapes it is bound to, or a shape holding one, changed
	 * in the same command, and the annotation itself only moved or was resized. A
	 * command that moves an annotation without touching its targets, or edits it in
	 * any other way, such as a new color, is still checked.
	 */
	private followedTarget(prev: TLShape, next: TLShape, changes: RecordsDiff<TLRecord>): boolean {
		const changed = (shapeId: string) => shapeId in changes.updated || shapeId in changes.removed
		const targetChanged = this.editor
			.getBindingsFromShape(next.id, ANNOTATION_BINDING)
			.some(
				(binding) =>
					changed(binding.toId) ||
					// A target also moves when a shape holding it, such as a frame, moves.
					this.editor.getShapeAncestors(binding.toId).some((ancestor) => changed(ancestor.id))
			)
		return targetChanged && onlyMovedOrResized(prev, next)
	}

	/** The protected shapes an agent command would change, move, delete, or cover. */
	private getProtectedViolations(
		changes: RecordsDiff<TLRecord>,
		allowed: ReadonlySet<string>,
		getUpdatedOverlapsBefore: (candidates: Map<TLShapeId, TLShape[]>) => ReadonlySet<string>
	): string[] {
		const { editor } = this
		const after = this.currentShape
		const updated = changes.updated as Record<string, [TLRecord, TLRecord]>
		const removed = changes.removed as Record<string, TLRecord>
		const before: ShapeLookup = (id) => {
			const record =
				updated[id]?.[0] ??
				removed[id] ??
				(id in changes.added ? undefined : editor.store.get(id as TLShapeId))
			return record?.typeName === 'shape' ? record : undefined
		}
		const violations = new Set<string>()
		const check = (id: string, lookup: ShapeLookup): 'clear' | 'allowed' | 'violated' => {
			const protector = this.getProtector(id, lookup)
			if (!protector) return 'clear'
			if (this.isAllowed(id, allowed, lookup)) return 'allowed'
			violations.add(protector.id)
			return 'violated'
		}

		const placed: TLShapeId[] = []
		for (const record of Object.values(changes.removed)) {
			if (record.typeName === 'shape') check(record.id, before)
		}
		for (const record of Object.values(changes.added)) {
			if (record.typeName !== 'shape') continue
			if (check(record.id, after) !== 'violated') placed.push(record.id)
		}
		for (const [prev, next] of Object.values(changes.updated)) {
			if (next.typeName !== 'shape' || prev.typeName !== 'shape') continue
			// A mark or thread that followed its target in this same command is not an edit.
			if (this.followedTarget(prev as TLShape, next as TLShape, changes)) continue
			// Check both before and after protection (even allowed shapes cannot move into unallowed regions).
			const beforeStatus = check(next.id, before)
			const afterStatus = check(next.id, after)
			if (beforeStatus !== 'violated' && afterStatus !== 'violated') {
				placed.push(next.id)
			}
			// Moving a shape moves what is inside it.
			const moved =
				prev.x !== next.x ||
				prev.y !== next.y ||
				prev.rotation !== next.rotation ||
				prev.parentId !== next.parentId
			if (!moved) continue
			for (const id of editor.getShapeAndDescendantIds([next.id])) {
				if (id !== next.id) check(id, after)
			}
		}

		// Covering protected shapes: a new shape, or an edited one that newly overlaps.
		const roots = this.getProtectedRoots(allowed)
		if (placed.length > 0 && roots.length > 0) {
			const rootBounds = new Map<string, Box | undefined>(
				roots.map((root) => [root.id, editor.getShapePageBounds(root)])
			)
			const updatedOverlapCandidates = new Map<TLShapeId, TLShape[]>()
			for (const id of placed) {
				const bounds = editor.getShapePageBounds(id)
				if (!bounds) continue
				const ancestors = new Set(editor.getShapeAncestors(id).map((shape) => shape.id))
				const bound = new Set<string>(
					editor.getBindingsFromShape(id, 'arrow').map((binding) => binding.toId)
				)
				const isUpdated = id in changes.updated
				for (const root of roots) {
					if (root.id === id || ancestors.has(root.id) || bound.has(root.id)) continue
					const other = rootBounds.get(root.id)
					if (!other || !overlaps(bounds, other)) continue
					if (isUpdated) {
						const list = updatedOverlapCandidates.get(id)
						if (list) list.push(root)
						else updatedOverlapCandidates.set(id, [root])
					} else {
						violations.add(root.id)
					}
				}
			}
			if (updatedOverlapCandidates.size > 0) {
				const overlapsBefore = getUpdatedOverlapsBefore(updatedOverlapCandidates)
				for (const [id, candidateRoots] of updatedOverlapCandidates) {
					for (const root of candidateRoots) {
						if (!overlapsBefore.has(`${id}|${root.id}`)) violations.add(root.id)
					}
				}
			}
		}
		return [...violations]
	}

	/**
	 * The user's shapes whose text an AI command would delete or rewrite without
	 * being asked: a change that drops any of the user's words, or deleting a
	 * shape of theirs that holds text. Adding words around theirs is fine.
	 */
	private getUserTextViolations(changes: RecordsDiff<TLRecord>, userText: string): string[] {
		const violations: string[] = []
		const editsText = asksToEditText(userText)
		const deletes = asksToDelete(userText)
		for (const [prev, next] of Object.values(changes.updated)) {
			if (prev.typeName !== 'shape' || next.typeName !== 'shape') continue
			if (getShapeCreator(prev as TLShape) !== 'user' || editsText) continue
			const before = normalizeText(this.getShapeText(prev as TLShape))
			if (!before) continue
			const after = normalizeText(this.getShapeText(next as TLShape))
			if (!after.includes(before)) violations.push(prev.id)
		}
		for (const record of Object.values(changes.removed)) {
			if (record.typeName !== 'shape' || getShapeCreator(record as TLShape) !== 'user' || deletes) continue
			if (normalizeText(this.getShapeText(record as TLShape))) violations.push(record.id)
		}
		return violations
	}

	/** The words a shape shows: its label or text, or a frame's name. */
	getShapeText(shape: TLShape): string {
		const props = shape.props as { name?: unknown; text?: unknown }
		if (shape.type === 'frame') return typeof props.name === 'string' ? props.name : ''
		try {
			const text = this.editor.getShapeUtil(shape).getText(shape)
			if (typeof text === 'string') return text
		} catch {
			// A shape type without text.
		}
		return typeof props.text === 'string' ? props.text : ''
	}

	private collect(changes: RecordsDiff<TLRecord>) {
		this.pendingUserChanges = squashRecordDiffs([this.pendingUserChanges, changes])
	}

	/** Remember which records, and for field-level shapes which fields, a person changed. */
	private noteHumanChange(changes: RecordsDiff<TLRecord>, rev: number) {
		for (const id of [...Object.keys(changes.added), ...Object.keys(changes.removed)]) {
			this.humanRevs.set(id, rev)
			this.humanPathRevs.delete(id)
		}
		for (const id of Object.keys(changes.removed)) this.humanRemovedRevs.set(id, rev)
		for (const [id, [before, after]] of Object.entries(changes.updated)) {
			this.humanRevs.set(id, rev)
			if (!FIELD_LEVEL_TYPES.has((after as { type?: string }).type ?? '')) continue
			const paths = this.humanPathRevs.get(id) ?? new Map<string, number>()
			for (const path of changedPaths(before, after)) paths.set(path, rev)
			this.humanPathRevs.set(id, paths)
		}
	}

	/**
	 * The records an agent command would change that a person changed after the
	 * command's base revision. For field-level shapes, only a change to the same
	 * fields counts, so the user's slider drag does not reject the agent's edit to
	 * another part of the scene.
	 */
	private getStaleRecordIds(changes: RecordsDiff<TLRecord>, baseRev: number): string[] {
		// Creating a record is stale only when a person deleted a record with that
		// id after the agent read the board: the agent would bring back what they
		// removed. A person touching a streaming preview of a new shape does not
		// count, since the preview was never a record the agent read.
		const recreated = Object.keys(changes.added).filter((id) => (this.humanRemovedRevs.get(id) ?? -1) > baseRev)
		const ids = [...Object.keys(changes.updated), ...Object.keys(changes.removed)]
		return recreated.concat(ids.filter((id) => {
			if ((this.humanRevs.get(id) ?? -1) <= baseRev) return false
			const update = changes.updated[id as TLRecord['id']]
			const humanPaths = this.humanPathRevs.get(id)
			if (!update || !humanPaths || !FIELD_LEVEL_TYPES.has((update[1] as { type?: string }).type ?? '')) return true
			const agentPaths = changedPaths(update[0], update[1])
			return agentPaths.some((path) =>
				[...humanPaths].some(([humanPath, rev]) => rev > baseRev && pathsOverlap(path, humanPath))
			)
		}))
	}

	private record(
		origin: CommandOrigin,
		type: string,
		changes: RecordsDiff<TLRecord>,
		{
			baseRev,
			passId,
			requestId,
			reason,
			staleRecordIds,
			protectedRecordIds,
			revertedCommandIds,
			keptRecordIds,
		}: {
			baseRev?: number
			passId?: string
			requestId?: string
			reason?: 'stale' | 'protected' | 'user-text'
			staleRecordIds?: string[]
			protectedRecordIds?: string[]
			revertedCommandIds?: string[]
			keptRecordIds?: string[]
		} = {}
	) {
		const { store } = this.editor
		const isDocumentRecord = (record: TLRecord) => store.scopedTypes.document.has(record.typeName)
		const rejected = reason !== undefined
		const payload = {
			added: Object.fromEntries(
				Object.entries(changes.added).filter(([, record]) => isDocumentRecord(record))
			),
			updated: Object.fromEntries(
				Object.entries(changes.updated).filter(([, [, after]]) => isDocumentRecord(after))
			),
			removed: Object.fromEntries(
				Object.entries(changes.removed).filter(([, record]) => isDocumentRecord(record))
			),
		}
		const ids = [payload.added, payload.updated, payload.removed].flatMap(Object.keys)
		if (ids.length === 0) return null
		const command = BoardCommandSchema.parse({
			commandId: crypto.randomUUID(),
			origin,
			type,
			status: rejected ? 'rejected' : 'applied',
			rev: rejected ? null : this.rev + 1,
			baseRev,
			passId,
			requestId,
			reason,
			staleRecordIds,
			protectedRecordIds,
			revertedCommandIds,
			keptRecordIds,
			payload,
			createdAt: Date.now(),
		})
		if (!rejected) {
			if (isAiOrigin(origin)) {
				for (const record of Object.values(command.payload.added)) {
					store.schema.validateRecord(store, record, 'createRecord', null)
				}
				for (const [before, after] of Object.values(command.payload.updated)) {
					store.schema.validateRecord(store, after, 'updateRecord', before)
				}
			}
			this.rev++
			if (isHumanCommand(origin, type)) {
				this.noteHumanChange(command.payload as RecordsDiff<TLRecord>, this.rev)
			}
		}
		this.history.update((history) => [...history, command])
		return command.commandId
	}
}


/** The props a resize may change on a mark's stroke; every other prop must stay. */
const RESIZE_PROPS = new Set(['segments', 'scale', 'scaleX', 'scaleY'])

/** True when a shape changed only its position, or its size by a resize. */
function onlyMovedOrResized(prev: TLShape, next: TLShape): boolean {
	const { x: _px, y: _py, props: prevProps, ...prevRest } = prev
	const { x: _nx, y: _ny, props: nextProps, ...nextRest } = next
	if (!sameValue(prevRest, nextRest)) return false
	const a = prevProps as Record<string, unknown>
	const b = nextProps as Record<string, unknown>
	for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
		if (!RESIZE_PROPS.has(key) && !sameValue(a[key], b[key])) return false
	}
	return true
}

function normalizeText(text: string): string {
	return text.replace(/\s+/g, ' ').trim().toLowerCase()
}

/** Words that ask for a change to existing text, not only additions. */
const EDIT_TEXT_WORDS =
	/\b(re-?name|re-?title|re-?label|re-?word|re-?write|re-?phrase|replace|edit|correct|typos?|spelling|shorten|simplify|translate|reformat|capitali[sz]e|delete|remove|erase|(?:fix|clear|change|update) (?:the |its |this |that |my |their |these )?(?:typos?|spelling|text|label|title|name|wording|words|caption|heading)s?)\b/i

/** Words that ask to delete a shape. */
const DELETE_WORDS =
	/\b(delete|remove|erase|get rid of|throw away|clear (?:the )?(?:board|canvas|everything|all|shapes?|drawings?|selections?)|drop (?:the |this |that |these |those )?(?:shapes?|box(?:es)?|circles?|nodes?|labels?|arrows?|notes?|drawings?|frames?|items?|selections?))\b/i

export function asksToEditText(userText: string): boolean {
	return EDIT_TEXT_WORDS.test(userText)
}

export function asksToDelete(userText: string): boolean {
	return DELETE_WORDS.test(userText)
}

export function shouldPreserveAddedBinding({
	fromId,
	toId,
	fromExists,
	toExists,
	deletingIds,
	keptAddedShapeIds,
}: {
	fromId: string
	toId: string
	fromExists: boolean
	toExists: boolean
	deletingIds: ReadonlySet<string>
	keptAddedShapeIds: ReadonlySet<string>
}): boolean {
	return (
		(keptAddedShapeIds.has(fromId) || keptAddedShapeIds.has(toId)) &&
		fromExists &&
		!deletingIds.has(fromId) &&
		toExists &&
		!deletingIds.has(toId)
	)
}
