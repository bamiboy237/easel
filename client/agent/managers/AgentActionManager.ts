import { atom, Box, BoxModel, RecordsDiff, structuredClone, TLFrameShape, TLRecord, TLShapeId } from 'tldraw'
import { getCameraFollow } from '../../voice/follow'
import { getAiCursor } from '../aiCursor'
import { getVoiceManager } from '../../voice/VoiceManager'
import { parseAgentAction } from '../../../shared/schema/parseAgentAction'
import { AgentAction } from '../../../shared/types/AgentAction'
import { ChatHistoryItem } from '../../../shared/types/ChatHistoryItem'
import { Streaming } from '../../../shared/types/Streaming'
import { AgentActionUtil, getAgentActionUtilsRecordForMode } from '../../actions/AgentActionUtil'
import { AgentHelpers } from '../../AgentHelpers'
import type { TldrawAgent } from '../TldrawAgent'
import { BaseAgentManager } from './BaseAgentManager'
import type { BoardCommandResult } from './BoardCommandManager'

type RejectedCommandResult = Extract<BoardCommandResult, { status: 'rejected' }>

/** Follow-up passes that rejection notices can start for one user request. */
const MAX_REJECTION_PASSES = 3

/** How long the board outlines protected shapes after the agent bumps into them. */
export const PROTECTED_FLASH_MS = 1600

/** Where the agent is working on the board, and in which frame. */
export interface AgentWork {
	/** Everything the agent has changed in this request, as one box that only grows. */
	bounds: BoxModel
	/** The frame the agent is drawing in, if its work is inside one. */
	frameId: string | null
	frameName: string | null
	/** The shapes the agent has changed in this request so far. */
	shapeIds: string[]
	/** Of those, the ones it created. */
	createdIds: string[]
}

/** How long a change ghost fades on the board. */
export const CHANGE_GHOST_MS = 320

/**
 * What a change ghost marks: a shape an undo removed, a shape a restore
 * brought back, or a shape the agent just created.
 */
export type ChangeGhostKind = 'removed' | 'added' | 'landed'

/** A short fade on the board where a shape left, returned, or landed. */
export interface ChangeGhost {
	id: string
	bounds: { x: number; y: number; w: number; h: number }
	kind: ChangeGhostKind
	startedAt: number
}

/**
 * Manages action-related functionality for the agent.
 * Handles action utils, action execution, and chat history updates for actions.
 */
export class AgentActionManager extends BaseAgentManager {
	/**
	 * A record of the agent's action util instances.
	 * Used by the `getAgentActionUtil` method.
	 */
	private agentActionUtils: Record<AgentAction['_type'], AgentActionUtil<AgentAction>>

	/**
	 * The agent action util instance for the "unknown" action type.
	 *
	 * This is returned by the `getAgentActionUtil` method when the action type
	 * isn't properly specified. This can happen if the model isn't finished
	 * streaming yet or makes a mistake.
	 */
	unknownActionUtil: AgentActionUtil<AgentAction>

	private rejectionPasses = 0
	private rejectionNoticePending = false
	private $protectedFlash = atom<TLShapeId[]>('protected flash', [])
	private protectedFlashTimeout: ReturnType<typeof setTimeout> | null = null
	private protectedFlashStartedAt = 0
	private $changeGhosts = atom<ChangeGhost[]>('change ghosts', [])
	private changeGhostTimeout: ReturnType<typeof setTimeout> | null = null

	/** Where the agent is working on the board during this request, and on what. */
	private $work = atom<AgentWork | null>('agent work', null)

	/**
	 * Plain notes for the user about the current request, such as user text the
	 * agent was stopped from removing. Kept until the next user request.
	 */
	private $notices = atom<string[]>('agent notices', [])

	constructor(agent: TldrawAgent) {
		super(agent)
		this.agentActionUtils = getAgentActionUtilsRecordForMode(
			this.agent,
			agent.mode.getCurrentModeType()
		)
		this.unknownActionUtil = this.agentActionUtils.unknown
	}

	/**
	 * Reset the action manager to its initial state.
	 * Currently no state to reset as action utils are stateless.
	 */
	reset(): void {
		this.rejectionPasses = 0
		this.rejectionNoticePending = false
		this.clearTimers()
		this.$protectedFlash.set([])
		this.$changeGhosts.set([])
	}

	override dispose(): void {
		this.clearTimers()
		super.dispose()
	}

	private clearTimers(): void {
		if (this.protectedFlashTimeout) {
			clearTimeout(this.protectedFlashTimeout)
			this.protectedFlashTimeout = null
		}
		if (this.changeGhostTimeout) {
			clearTimeout(this.changeGhostTimeout)
			this.changeGhostTimeout = null
		}
	}

	/** Called as each request starts. A new user request gets a fresh retry budget. */
	onRequestStart(source: string): void {
		this.rejectionNoticePending = false
		// The agent's own follow-up passes continue the same work, so its place stays.
		if (source !== 'self') {
			this.rejectionPasses = 0
			this.$work.set(null)
			this.$notices.set([])
		}
	}

	/**
	 * Where the agent is changing the board right now, and a short line about the
	 * step, while a request runs. Null before its first change, and after the
	 * request ends.
	 */
	getWork(): AgentWork | null {
		if (!this.agent.requests.isGenerating()) return null
		return this.$work.get()
	}

	/** Notes for the user about the latest request, for the answer card. */
	getNotices(): string[] {
		return this.$notices.get()
	}

	/** Add a note for the user about this request, once. */
	addNotice(text: string) {
		this.$notices.update((notices) => (notices.includes(text) ? notices : [...notices, text]))
	}

	/** The board work of the latest request, kept after it ends until the next one starts. */
	getLastWork(): AgentWork | null {
		return this.$work.get()
	}

	/** Remember the shapes an applied step changed as the agent's working place. */
	private noteWork(changes: RecordsDiff<TLRecord>) {
		const { editor } = this.agent
		const ids = [...Object.keys(changes.added), ...Object.keys(changes.updated)].filter((id) =>
			id.startsWith('shape:')
		) as TLShapeId[]
		const boxes = ids.map((id) => editor.getShapePageBounds(id)).filter((b): b is Box => !!b)
		if (boxes.length === 0) return
		const previous = this.$work.get()
		const shapeIds = [...new Set([...(previous?.shapeIds ?? []), ...ids])]
		const created = Object.keys(changes.added).filter((id) => id.startsWith('shape:'))
		const createdIds = [...new Set([...(previous?.createdIds ?? []), ...created])]
		// The working place grows to hold every change, so it never jumps from shape to shape.
		const bounds = Box.Common(previous ? [Box.From(previous.bounds), ...boxes] : boxes)
		// The work is "in" a frame only while the frame holds all of it. Once the
		// agent draws beyond it, the work is on the board.
		const candidate = this.findWorkFrame(ids) ?? (previous?.frameId ? editor.getShape(previous.frameId as TLShapeId) : undefined)
		const frame =
			candidate &&
			editor.isShapeOfType<TLFrameShape>(candidate, 'frame') &&
			editor.getShapePageBounds(candidate)?.clone().expandBy(8).contains(bounds)
				? candidate
				: undefined
		this.$work.set({
			bounds: bounds.toJson(),
			frameId: frame?.id ?? null,
			frameName: frame?.props.name.trim() || null,
			shapeIds,
			createdIds,
		})
	}

	/**
	 * The AI's cursor moves to each place the agent changes, so the user can
	 * watch it work. A voice conversation steers the same cursor with its cues,
	 * so typed work leaves it to the voice while one runs.
	 */
	private moveCursor(changes: RecordsDiff<TLRecord>) {
		const { editor } = this.agent
		const voice = getVoiceManager(editor)
		if (voice && voice.$status.get() !== 'off') return
		const ids = [...Object.keys(changes.added), ...Object.keys(changes.updated)].filter((id) => id.startsWith('shape:')) as TLShapeId[]
		const boxes = ids.map((id) => editor.getShapePageBounds(id)).filter((b): b is Box => !!b)
		if (boxes.length === 0) return
		const cursor = getAiCursor(editor)
		const last = boxes[boxes.length - 1]
		// The camera follows the agent as it creates, so the user watches it draw,
		// unless they are working. An empty composer that kept focus is not work.
		const active = document.activeElement
		const idle = active instanceof HTMLTextAreaElement && active.closest('.chat-input-container') && !active.value.trim() ? active : null
		getCameraFollow(editor).reveal(last, { idleElement: idle })
		cursor.flyToBox(last)
		// The cursor stays while the agent works, and leaves a moment after it stops.
		cursor.hideAfter(4000)
	}

	/** The frame the changed shapes sit in: a changed frame itself, or the frame holding the first of them. */
	private findWorkFrame(ids: TLShapeId[]) {
		const { editor } = this.agent
		for (const id of ids) {
			const shape = editor.getShape(id)
			if (!shape) continue
			if (shape.type === 'frame') return shape
			const holder = editor.findShapeAncestor(shape, (ancestor) => ancestor.type === 'frame')
			if (holder) return holder
			// The agent may draw over a frame without putting its shapes in it.
			const center = editor.getShapePageBounds(shape)?.center
			const under = center && editor.getCurrentPageShapes().find((frame) => frame.type === 'frame' && editor.getShapePageBounds(frame)?.containsPoint(center))
			if (under) return under
		}
		return undefined
	}

	/** The protected shapes the board outlines briefly after a protected rejection. */
	getProtectedFlash(): TLShapeId[] {
		return this.$protectedFlash.get()
	}

	/** The change ghosts still fading on the board. */
	getChangeGhosts(): ChangeGhost[] {
		return this.$changeGhosts.get()
	}

	/**
	 * Run an undo or restore, and fade the shapes it removed or added so they
	 * do not pop off or on. The change itself is instant; only the overlay fades.
	 */
	showChange<T>(change: () => T): T {
		const before = this.getPageShapeBounds()
		const result = change()
		const after = this.getPageShapeBounds()
		const startedAt = Date.now()
		const ghosts: ChangeGhost[] = []
		for (const [id, bounds] of before) if (!after.has(id)) ghosts.push({ id, bounds, kind: 'removed', startedAt })
		for (const [id, bounds] of after) if (!before.has(id)) ghosts.push({ id, bounds, kind: 'added', startedAt })
		this.addChangeGhosts(ghosts)
		return result
	}

	/**
	 * Give shapes the agent just created a faint outline that fades, so each one
	 * reads as landing rather than popping in. The shapes themselves are already
	 * in place; only the overlay fades.
	 */
	private markLanded(recordIds: string[]) {
		const { editor } = this.agent
		const startedAt = Date.now()
		const landed: ChangeGhost[] = []
		for (const id of recordIds) {
			if (!id.startsWith('shape:')) continue
			const b = editor.getShapePageBounds(id as TLShapeId)
			if (b) landed.push({ id, bounds: { x: b.x, y: b.y, w: b.w, h: b.h }, kind: 'landed', startedAt })
		}
		this.addChangeGhosts(landed)
	}

	/** Show ghosts alongside any still fading, and clear them all once the last one has faded. */
	private addChangeGhosts(ghosts: ChangeGhost[]) {
		if (ghosts.length === 0 || prefersReducedMotion()) return
		const now = Date.now()
		this.$changeGhosts.update((current) => [
			...current.filter((g) => now - g.startedAt < CHANGE_GHOST_MS),
			...ghosts,
		])
		if (this.changeGhostTimeout) clearTimeout(this.changeGhostTimeout)
		this.changeGhostTimeout = setTimeout(() => {
			this.$changeGhosts.set([])
			this.changeGhostTimeout = null
		}, CHANGE_GHOST_MS)
	}

	private getPageShapeBounds() {
		const { editor } = this.agent
		const map = new Map<string, ChangeGhost['bounds']>()
		for (const id of editor.getCurrentPageShapeIds()) {
			const b = editor.getShapePageBounds(id)
			if (b) map.set(id, { x: b.x, y: b.y, w: b.w, h: b.h })
		}
		return map
	}

	/** When the current protected flash started, so the overlay can fade it in and out. */
	getProtectedFlashStartedAt(): number {
		return this.protectedFlashStartedAt
	}

	/**
	 * Rebuild action utils for a specific mode.
	 * Called when the agent's mode changes to ensure mode-specific
	 * action utils are used.
	 *
	 * @param mode - The mode to rebuild utils for.
	 */
	rebuildUtilsForMode(mode: string): void {
		this.agentActionUtils = getAgentActionUtilsRecordForMode(this.agent, mode)
		this.unknownActionUtil = this.agentActionUtils.unknown
	}

	/**
	 * Get an agent action util for a specific action type.
	 *
	 * @param type - The type of action to get the util for.
	 * @returns The action util.
	 */
	getAgentActionUtil(type?: string) {
		const utilType = this.getAgentActionUtilType(type)
		return this.agentActionUtils[utilType]
	}

	/**
	 * Get the util type for a provided action type.
	 * If no util type is found, returns 'unknown'.
	 * @param type - The action type to get the util type for.
	 * @returns The action util type, or 'unknown' if not found.
	 */
	getAgentActionUtilType(type?: string): AgentAction['_type'] {
		if (!type) return 'unknown'
		const util = this.agentActionUtils[type as AgentAction['_type']]
		if (!util) return 'unknown'
		return type as AgentAction['_type']
	}

	/**
	 * Make the agent perform an action.
	 * Applies the action to the editor and tracks it in chat history.
	 * @param action - The action to make the agent do.
	 * @param helpers - The helpers to use for action execution.
	 * @param baseRev - The board revision the agent read before it chose this action.
	 * @returns An object containing the diff of changes made and a promise that resolves when the action completes.
	 */
	act(
		action: Streaming<AgentAction>,
		helpers: AgentHelpers = new AgentHelpers(this.agent),
		baseRev: number = this.agent.commands.getRev()
	): {
		diff: RecordsDiff<TLRecord>
		promise: Promise<void> | null
	} {
		const { editor } = this.agent
		if (action.complete) {
			action = {
				...parseAgentAction(action, this.agent.mode.getCurrentModeType()),
				complete: true,
				time: action.time,
			}
		}
		const util = this.getAgentActionUtil(action._type)
		this.agent.setIsActingOnEditor(true)

		let promise: Promise<void> | null = null
		let diff: RecordsDiff<TLRecord>
		let rejected = false
		let commandId: string | null = null
		try {
			const apply = () => {
				promise = util.applyAction(structuredClone(action), helpers) ?? null
			}
			if (action.complete) {
				const result = this.agent.commands.execute('agent', action._type, apply, {
					baseRev,
					allowedShapeIds: this.agent.getAllowedShapeIds(),
					userText: this.agent.getRequestUserText(),
					...this.agent.getPassIds(),
				})
				diff = result.changes
				if (result.status === 'applied') {
					commandId = result.commandId
					this.markLanded(Object.keys(result.changes.added))
					this.noteWork(result.changes)
					this.moveCursor(result.changes)
				}
				if (result.status === 'rejected') {
					rejected = true
					this.reportRejectedCommand(action._type, result)
				}
			} else {
				diff = this.agent.commands.withoutRecording(() => editor.store.extractingChanges(apply))
				// A streamed preview of the next step: the cursor is already drawing it.
				if (this.agent.requests.isGenerating()) this.moveCursor(diff)
			}
		} catch (error) {
			// always toast the error
			this.agent.onError(error)
			promise = null
			throw error // you may not want to throw in productions
		} finally {
			this.agent.setIsActingOnEditor(false)
		}

		// Add the action to chat history
		if (util.savesToHistory() && !rejected) {
			const historyItem: ChatHistoryItem = {
				type: 'action',
				action,
				diff,
				acceptance: 'pending',
				passId: this.agent.getPassIds().passId,
				commandId,
			}

			this.agent.chat.update((historyItems) => {
				// If there are no items, start off the chat history with the first item
				if (historyItems.length === 0) return [historyItem]

				// Find the last EXTERNAL prompt index (ignore prompts from 'self' which are internal state transitions)
				const lastPromptIndex = historyItems.findLastIndex(
					(item) => item.type === 'prompt' && item.promptSource !== 'self'
				)

				// If the last action is still in progress AND it's after the last external prompt, replace it
				const lastActionHistoryItemIndex = historyItems.findLastIndex(
					(item) => item.type === 'action'
				)
				const lastActionHistoryItem =
					lastActionHistoryItemIndex !== -1 ? historyItems[lastActionHistoryItemIndex] : null
				if (
					lastActionHistoryItem &&
					lastActionHistoryItem.type === 'action' &&
					!lastActionHistoryItem.action.complete &&
					(lastPromptIndex === -1 || lastActionHistoryItemIndex > lastPromptIndex)
				) {
					const newHistoryItems = [...historyItems]
					// Replace the incomplete action with the complete one (timestamp already set above)
					newHistoryItems[lastActionHistoryItemIndex] = historyItem
					return newHistoryItems
				} else {
					// Otherwise, just add the new item to the end of the list
					return [...historyItems, historyItem]
				}
			})
		}

		return { diff, promise }
	}

	/**
	 * Tell the agent that a command was rejected, so that its next pass reads the
	 * current board and works around the change. Rejection notices can start a
	 * few follow-up passes per user request, so an agent that keeps aiming at the
	 * same shapes cannot loop.
	 */
	reportRejectedCommand(type: string, result: RejectedCommandResult) {
		const recordIds = result.reason === 'stale' ? result.staleRecordIds : result.protectedRecordIds
		const ids = recordIds.map((id) => id.replace(/^(shape|binding):/, ''))
		const message =
			result.reason === 'user-text'
				? `Your "${type}" action was rejected and nothing from it was applied, because it would delete or rewrite the user's own words in ${ids.join(', ')}, and their message did not ask for that. Keep every word the user wrote, exactly as it is. You may add to their shapes, or put new text and shapes beside or inside them, but never empty, replace, or delete their text unless they ask. Redo the action without touching their text. In your message, tell the user plainly that you left their text as it was.`
				: result.reason === 'stale'
				? `Your "${type}" action was rejected and nothing from it was applied, because the user changed these shapes after you read the board: ${ids.join(', ')}. Keep the user's changes. Look at the current board before you change those shapes again, and redo the action only if it is still needed. If you already told the user this change was made, correct that in a message now.`
				: `Your "${type}" action was rejected and nothing from it was applied, because it would change, move, or cover the user's own work: ${ids.join(', ')}. Shapes the user made, and frames they drew with everything inside, are theirs. Leave them as they are, and put your work in clear space that does not overlap them. Change the user's work only when they select it or ask you to. If the user's message does ask for this change, send a \`claim_user_shapes\` action with those shape IDs and their exact words, then redo the action. If you already told the user this change was made, correct that in a message now.`
		console.warn(`Rejected ${result.reason} agent command "${type}":`, ids)
		if (result.reason !== 'stale') this.flashProtected(recordIds as TLShapeId[])
		if (result.reason === 'user-text') this.noteKeptText(recordIds as TLShapeId[])

		if (!this.rejectionNoticePending) {
			if (this.rejectionPasses >= MAX_REJECTION_PASSES) {
				console.warn('Rejection notice not sent: this request has used its follow-up passes.')
				return
			}
			this.rejectionPasses++
			this.rejectionNoticePending = true
		}
		this.agent.schedule({ agentMessages: [message], source: 'self' })
	}

	/** Tell the user, in the answer card, which of their words the agent was stopped from changing. */
	private noteKeptText(ids: TLShapeId[]) {
		const { editor } = this.agent
		for (const id of ids) {
			const shape = editor.getShape(id)
			if (!shape) continue
			const text = this.agent.commands.getShapeText(shape).replace(/\s+/g, ' ').trim()
			const quoted = text.length > 40 ? `${text.slice(0, 38)}...` : text
			this.addNotice(
				quoted
					? `I kept your text "${quoted}" as you wrote it. My edit would have removed it, so it was not applied.`
					: 'I kept your text as you wrote it. My edit would have removed it, so it was not applied.'
			)
		}
	}

	private flashProtected(ids: TLShapeId[]) {
		// Stamp the start first: the overlay reads it when the flash list changes.
		this.protectedFlashStartedAt = Date.now()
		this.$protectedFlash.update((current) => [...new Set([...current, ...ids])])
		if (this.protectedFlashTimeout) clearTimeout(this.protectedFlashTimeout)
		this.protectedFlashTimeout = setTimeout(() => {
			this.$protectedFlash.set([])
			this.protectedFlashTimeout = null
		}, PROTECTED_FLASH_MS)
	}
}

function prefersReducedMotion(): boolean {
	return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
}
