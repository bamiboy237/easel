import type { OpenAIReasoningEffort } from '../../shared/models'
import { cancelWidgetJobs, runningWidgetJobs } from '../shapes/widget/jobs'
import { cancelVideoJobs, runningVideoJobs } from '../shapes/video/jobs'
import { atom, Editor, RecordsDiff, reverseRecordsDiff, structuredClone, TLRecord, TLShapeId } from 'tldraw'
import { convertTldrawShapeToFocusedShape } from '../../shared/format/convertTldrawShapeToFocusedShape'
import { AgentModelName } from '../../shared/models'
import { AgentAction } from '../../shared/types/AgentAction'
import { AgentInput } from '../../shared/types/AgentInput'
import { AgentPrompt, BaseAgentPrompt } from '../../shared/types/AgentPrompt'
import { AgentRequest } from '../../shared/types/AgentRequest'
import { ChatHistoryItem, ChatHistoryPromptItem } from '../../shared/types/ChatHistoryItem'
import { ContextItem } from '../../shared/types/ContextItem'
import { PromptPart } from '../../shared/types/PromptPart'
import { Streaming } from '../../shared/types/Streaming'
import { TodoItem } from '../../shared/types/TodoItem'
import { AgentHelpers } from '../AgentHelpers'
import { getRequestedShapeIds } from './getRequestedShapeIds'
import { getModeNode } from '../modes/AgentModeChart'
import { AgentModeType } from '../modes/AgentModeDefinitions'
import { getPromptPartUtilsRecord, PromptPartUtil } from '../parts/PromptPartUtil'
import { AgentActionManager } from './managers/AgentActionManager'
import { AgentAsideManager } from './managers/AgentAsideManager'
import { AgentInkManager } from './managers/AgentInkManager'
import { AgentMarkManager } from './managers/AgentMarkManager'
import { AgentChatManager } from './managers/AgentChatManager'
import { AgentChatOriginManager } from './managers/AgentChatOriginManager'
import { AgentContextManager } from './managers/AgentContextManager'
import { AgentDebugFlags, AgentDebugManager } from './managers/AgentDebugManager'
import { AgentFrameFillManager } from './managers/AgentFrameFillManager'
import { AgentLintManager } from './managers/AgentLintManager'
import { AgentModelNameManager } from './managers/AgentModelNameManager'
import { AgentModeManager } from './managers/AgentModeManager'
import { AgentRequestManager } from './managers/AgentRequestManager'
import { AgentTodoManager } from './managers/AgentTodoManager'
import { AgentToolGroupsManager } from './managers/AgentToolGroupsManager'
import { AgentUserActionTracker } from './managers/AgentUserActionTracker'
import { BoardCommandManager } from './managers/BoardCommandManager'

/**
 * The persisted state of an agent.
 * Used for saving and loading agent state.
 */
export interface PersistedAgentState {
	chatHistory?: ChatHistoryItem[]
	chatOrigin?: { x: number; y: number }
	todoList?: TodoItem[]
	contextItems?: ContextItem[]
	modelName?: AgentModelName
	debugFlags?: AgentDebugFlags
}

/**
 * How the latest user request ended, for the answer card. Null while it runs,
 * and when it finished normally.
 * - failed: the agent could not finish, such as when the model could not be
 *   reached. `landed` says whether any of its work is on the board.
 * - stopped: the user pressed Stop.
 */
export type RequestOutcome =
	| { status: 'failed'; message: string; landed: boolean; request: string }
	| { status: 'stopped'; landed: boolean }

/** The plain words for an error that ended a request, never the raw error text. */
export function describeRequestError(error: unknown, landed: boolean): string {
	const text = error instanceof Error ? `${error.name} ${error.message}` : String(error)
	const unreachable = /network|fetch|connection|ECONNREFUSED|socket|Load failed|\((?:502|503|504)\)|TypeError/i.test(text)
	if (unreachable) {
		return landed
			? 'I lost the connection to the model partway through. What I drew so far is still on the board.'
			: 'I could not reach the model, so nothing changed on the board.'
	}
	return landed
		? 'Something went wrong partway through. What I drew so far is still on the board.'
		: 'Something went wrong, so nothing changed on the board.'
}

export interface TldrawAgentOptions {
	/** The editor to associate the agent with. */
	editor: Editor
	commands: BoardCommandManager
	/** A key used to differentiate the agent from other agents. */
	id: string
	/** A callback for when an error occurs. */
	onError: (e: any) => void
}

/**
 * An agent that can be prompted to edit the canvas.
 * Access the agent via `useAgent()` hook from TldrawAgentAppProvider,
 * or via `AgentAppAgentsManager.getAgent(editor)`.
 *
 * @example
 * ```tsx
 * const agent = useAgent()
 * agent.prompt('Draw a snowman')
 * ```
 */
export class TldrawAgent {
	/** The editor associated with this agent. */
	editor: Editor

	commands: BoardCommandManager

	/** An id to differentiate the agent from other agents. */
	id: string

	/** A callback for when an error occurs. */
	onError: (e: any) => void

	// ==================== Managers ====================

	/** The action manager associated with this agent. */
	actions: AgentActionManager

	/** The chat manager associated with this agent. */
	chat: AgentChatManager

	/** The chat origin manager associated with this agent. */
	chatOrigin: AgentChatOriginManager

	/** The context manager associated with this agent. */
	context: AgentContextManager

	/** The debug manager associated with this agent. */
	debug: AgentDebugManager

	/** The frame fill manager, which fills a map's frames one request at a time. */
	frames: AgentFrameFillManager

	/** Asides: short detours from the main work, with the plan kept for later. */
	aside: AgentAsideManager

	/** The marks the user draws to ask about parts of the board. */
	marks: AgentMarkManager

	/** The ink the agent draws in on this board. */
	ink: AgentInkManager

	/** The lint manager associated with this agent. */
	lints: AgentLintManager

	/** The mode manager associated with this agent. */
	mode: AgentModeManager

	/** The model name manager associated with this agent. */
	modelName: AgentModelNameManager

	/** The request manager associated with this agent. */
	requests: AgentRequestManager

	/** The todo manager associated with this agent. */
	todos: AgentTodoManager

	/** The tool groups this conversation has loaded. */
	toolGroups: AgentToolGroupsManager

	/** The user action tracker associated with this agent. */
	userAction: AgentUserActionTracker

	// ==================== Prompt Part Utils ====================

	/**
	 * A record of the agent's prompt part util instances.
	 * Used by the `getPromptPartUtil` method.
	 */
	promptPartUtils: Record<PromptPart['type'], PromptPartUtil<PromptPart>>

	/**
	 * Get a prompt part util for a specific part type.
	 *
	 * @param type - The type of part to get the util for.
	 * @returns The part util.
	 */
	getPromptPartUtil(type: PromptPart['type']) {
		return this.promptPartUtils[type]
	}

	/**
	 * Create a new tldraw agent.
	 */
	constructor({ editor, commands, id, onError }: TldrawAgentOptions) {
		this.editor = editor
		this.commands = commands
		this.id = id
		this.onError = onError

		// Initialize managers
		// Note: mode must be initialized before actions, since actions depends on mode
		this.mode = new AgentModeManager(this)
		this.actions = new AgentActionManager(this)
		this.chat = new AgentChatManager(this)
		this.chatOrigin = new AgentChatOriginManager(this)
		this.context = new AgentContextManager(this)
		this.debug = new AgentDebugManager(this)
		this.frames = new AgentFrameFillManager(this)
		this.aside = new AgentAsideManager(this)
		this.marks = new AgentMarkManager(this)
		this.ink = new AgentInkManager(this)
		this.lints = new AgentLintManager(this)
		this.modelName = new AgentModelNameManager(this)
		this.requests = new AgentRequestManager(this)
		this.todos = new AgentTodoManager(this)
		this.toolGroups = new AgentToolGroupsManager(this)
		this.userAction = new AgentUserActionTracker(this)

		// Note: Agent registration is handled by AgentAppAgentsManager.createAgent()

		// Initialize prompt part utils
		this.promptPartUtils = getPromptPartUtilsRecord(this)

		// Start recording user actions
		this.userAction.startRecording()
	}

	// ==================== State Persistence ====================

	/**
	 * Serialize the agent's state to a plain object for persistence.
	 * This is called by the app-level persistence manager to save agent state.
	 */
	serializeState(): PersistedAgentState {
		return {
			chatHistory: this.chat.getHistory(),
			chatOrigin: this.chatOrigin.getOrigin(),
			todoList: this.todos.getTodos(),
			contextItems: this.context.getItems(),
			modelName: this.modelName.getModelName(),
			debugFlags: this.debug.getDebugFlags(),
		}
	}

	/**
	 * Load previously persisted state into the agent.
	 * This is called by the app-level persistence manager to restore agent state.
	 *
	 * @param state - The persisted state to load.
	 */
	loadState(state: PersistedAgentState) {
		if (state.chatHistory) {
			this.chat.setHistory(state.chatHistory)
		}
		if (state.chatOrigin) {
			this.chatOrigin.setOrigin(state.chatOrigin)
		}
		if (state.todoList) {
			this.todos.setTodos(state.todoList)
		}
		if (state.contextItems) {
			this.context.setItems(state.contextItems)
		}
		if (state.modelName) {
			this.modelName.setModelName(state.modelName, 'persisted')
		}
		if (state.debugFlags) {
			this.debug.setDebugFlags(state.debugFlags)
		}
	}

	/**
	 * Dispose of the agent by cancelling requests and stopping listeners.
	 */
	dispose() {
		this.cancel()
		this.userAction.dispose()

		// Dispose all managers
		this.actions.dispose()
		this.aside.dispose()
		this.frames.dispose()
		this.marks.dispose()
		this.ink.dispose()
		this.chat.dispose()
		this.chatOrigin.dispose()
		this.context.dispose()
		this.debug.dispose()
		this.lints.dispose()
		this.mode.dispose()
		this.modelName.dispose()
		this.requests.dispose()
		this.todos.dispose()
		this.toolGroups.dispose()

		// Note: Agent removal from registry is handled by AgentAppAgentsManager.deleteAgent()
	}

	/**
	 * Ref-counted nesting depth for editor mutations made by the agent, so
	 * nested acting scopes never prematurely clear the guard while preventing agent
	 * edits from being recorded as user actions.
	 */
	private actingDepth = 0

	/** The board revision that the most recent request read. */
	private lastBaseRev = 0

	/** How the latest user request ended, for the answer card. */
	private $outcome = atom<RequestOutcome | null>('request outcome', null)

	/** The latest request the user made, so a failed one can be tried again. */
	private lastUserRequest: AgentRequest | null = null

	/** How the latest user request ended, or null while it runs or when it finished normally. */
	getOutcome(): RequestOutcome | null {
		return this.$outcome.get()
	}

	/** Forget how the last request ended, as when the user closes its card. */
	clearOutcome() {
		this.$outcome.set(null)
	}

	/**
	 * Try the latest user request again after it failed or was stopped. When
	 * some of its work already landed, the agent continues from the board
	 * instead of starting over, so nothing is drawn twice.
	 */
	retry() {
		const request = this.lastUserRequest
		const outcome = this.getOutcome()
		if (!request || this.requests.isGenerating()) return
		this.$outcome.set(null)
		const landed = outcome?.landed ?? false
		const note = landed
			? '\n\n(Your previous attempt at this request stopped partway. Its finished work is on the board: keep it, do not redo it, and finish the rest.)'
			: ''
		this.prompt({
			...request,
			agentMessages: request.agentMessages.map((m, i) => (i === request.agentMessages.length - 1 ? m + note : m)),
			bounds: request.bounds,
			source: 'user',
		})
	}

	/** Get the board revision that the most recent request read. */
	getLastBaseRev(): number {
		return this.lastBaseRev
	}

	/**
	 * Protected shapes the current user request asked for. The agent's own
	 * follow-up passes keep the shapes the user request named.
	 */
	private allowedShapeIds: ReadonlySet<TLShapeId> = new Set()

	/** Get the protected shapes the agent may change for the current user request. */
	getAllowedShapeIds(): ReadonlySet<TLShapeId> {
		return this.allowedShapeIds
	}

	/** A reasoning effort for every request, for measuring; null uses the policy. */
	reasoningEffortOverride: OpenAIReasoningEffort | null = null

	/** The user's own words in the current user request, kept through follow-up passes. */
	private requestUserText = ''

	/** Get the user's own words in the current user request. */
	getRequestUserText(): string {
		return this.requestUserText
	}

	/**
	 * Let the agent change protected shapes for the rest of the current user
	 * request. The caller checks that the user asked for it.
	 */
	allowShapeIds(ids: Iterable<TLShapeId>) {
		this.allowedShapeIds = new Set([...this.allowedShapeIds, ...ids])
	}

	/** True after the agent asked the user a question, until the next request starts. */
	private waitingForAnswer = false

	/** Stop after this action and wait for the user to answer the agent's question. */
	waitForAnswer() {
		this.waitingForAnswer = true
	}

	/**
	 * True when the rest of the current response should be dropped, for example
	 * after the agent starts an aside: the next pass works with the aside's space.
	 */
	private endResponse = false

	/** Drop the rest of the current response after this action. */
	endResponseEarly() {
		this.endResponse = true
	}

	/** Passes started because a response reached the output limit, for the current user request. */
	private continuationPasses = 0

	/** Whether the agent asked a question and is waiting for the user's answer. */
	isWaitingForAnswer(): boolean {
		return this.waitingForAnswer
	}

	/** The current pass, one per model request, and the user request it belongs to. */
	private passId: string | undefined
	private requestId: string | undefined

	/** Get the IDs that tag this pass's commands in the command log. */
	getPassIds(): { passId?: string; requestId?: string } {
		return { passId: this.passId, requestId: this.requestId }
	}

	/**
	 * Revert one finished agent pass, or every pass of a request, and keep newer
	 * human work. This does not stop the agent: cancel does that.
	 */
	revert(scope: { passId?: string; requestId?: string }) {
		return this.commands.revert(this.commands.getAgentCommandIds(scope))
	}

	/**
	 * Get whether the agent is currently acting on the editor.
	 * @returns true if the agent is currently acting, false otherwise.
	 */
	getIsActingOnEditor(): boolean {
		return this.actingDepth > 0
	}

	/**
	 * Set whether the agent is currently acting on the editor.
	 * @param value - true to enter an acting scope, false to leave it.
	 */
	setIsActingOnEditor(value: boolean): void {
		this.actingDepth = Math.max(0, this.actingDepth + (value ? 1 : -1))
	}

	// ==================== Request Handling ====================

	/**
	 * Get a full prompt based on a request.
	 *
	 * @param request - The request to use for the prompt.
	 * @param helpers - The helpers to use.
	 * @returns The fully assembled prompt.
	 */
	async preparePrompt(
		request: AgentRequest,
		helpers: AgentHelpers,
		{ signal }: { signal?: AbortSignal } = {}
	): Promise<AgentPrompt> {
		const { promptPartUtils } = this

		// Get available prompt part types from the current mode
		const modeDefinition = this.mode.getCurrentModeDefinition()
		if (!modeDefinition.active) {
			throw new Error(
				`Fairy is not in an active mode so can't act right now. Current mode: ${modeDefinition.type}`
			)
		}

		const availablePromptPartTypes = modeDefinition.parts
		const parts = await Promise.all(
			availablePromptPartTypes.map(async (promptPartType) => {
				if (signal?.aborted) return null
				const util = promptPartUtils[promptPartType]
				if (!util) throw new Error(`Prompt part util not found for part type: ${promptPartType}`)
				return util.getPart(structuredClone(request), helpers)
			})
		)
		if (signal?.aborted) {
			throw new DOMException('Aborted', 'AbortError')
		}

		const transformedParts = parts.filter((part): part is PromptPart => !!part)
		return Object.fromEntries(transformedParts.map((part) => [part.type, part])) as AgentPrompt
	}

	/**
	 * Prompt the agent to edit the canvas.
	 *
	 * @example
	 * ```tsx
	 * const agent = useAgent()
	 * agent.prompt('Draw a cat')
	 * ```
	 *
	 * ```tsx
	 * agent.prompt({
	 *   message: 'Draw a cat in this area',
	 *   bounds: {
	 *     x: 0,
	 *     y: 0,
	 *     w: 300,
	 *     h: 400,
	 *   },
	 * })
	 * ```
	 *
	 * @returns A promise for when the agent has finished its work.
	 */
	async prompt(input: AgentInput, { nested = false }: { nested?: boolean } = {}) {
		if (this.requests.isGenerating() && !nested) {
			throw new Error('Agent is already prompting. Please wait for the current prompt to finish.')
		}

		if (this.getIsActingOnEditor()) {
			throw new Error(
				"Agent is already acting. It's illegal to prompt an agent during an action. Please use schedule instead."
			)
		}

		this.requests.setIsPrompting(true)

		try {
			const request = this.requests.getFullRequestFromInput(input)
			const startingNode = this.mode.getCurrentModeNode()
			startingNode.onPromptStart?.(this, request)

			let requestSucceeded = false
			try {
				await this.request(request)
				requestSucceeded = true
			} catch (e) {
				console.error('Error data:', e)
				const landed = this.actions.getLastWork() !== null
				const asked = this.lastUserRequest ? [...this.lastUserRequest.userMessages, ...this.lastUserRequest.agentMessages][0] ?? '' : ''
				const quoted = asked.length > 90 ? `${asked.slice(0, 88)}...` : asked
				this.$outcome.set({ status: 'failed', message: describeRequestError(e, landed), landed, request: quoted ? `Your request: "${quoted}"` : '' })
			}

			const pending = this.requests.getScheduledRequest()
			const interruptedByUser = pending?.source === 'user'

			// The agent asked a question: nothing else runs until the user answers (unless a new user interrupt arrived).
			if (this.waitingForAnswer && !interruptedByUser) {
				this.requests.clearScheduledRequest()
				this.mode.setMode('idling')
				return
			}

			if (requestSucceeded && !interruptedByUser) {
				let modeChanged = true
				while (!this.requests.getScheduledRequest() && modeChanged) {
					modeChanged = false
					const currentModeType = this.mode.getCurrentModeType()
					const currentModeNode = this.mode.getCurrentModeNode()
					currentModeNode.onPromptEnd?.(this, request) // in case onPromptEnd switches modes
					const newModeType = this.mode.getCurrentModeType()
					if (newModeType !== currentModeType) {
						modeChanged = true
					}
				}
			}

			// If there's still no scheduled request, quit
			const scheduledRequest = this.requests.getScheduledRequest()
			const eventualModeType = this.mode.getCurrentModeType()
			const eventualModeDefinition = this.mode.getCurrentModeDefinition()
			if (!scheduledRequest) {
				if (requestSucceeded && eventualModeDefinition.active) {
					throw new Error(
						`Agent is not allowed to become inactive during the active mode: ${eventualModeType}`
					)
				}
				return
			}

			// If there *is* a scheduled request, append continuation data if present
			const resolvedData = await Promise.all(scheduledRequest.data)
			if (resolvedData.length > 0) {
				this.chat.push({
					type: 'continuation',
					data: resolvedData,
				})
			}

			// Handle the scheduled request and clear it
			this.requests.clearScheduledRequest()
			await this.prompt(scheduledRequest, { nested: true })
		} finally {
			if (!nested) {
				this.requests.setIsPrompting(false)
				this.requests.setCancelFn(null)
			}
		}
	}

	/**
	 * Send a single request to the agent and handle its response.
	 *
	 * Note: This method does not chain multiple requests together. For a full
	 * agentic system, use the `prompt` method.
	 *
	 * Most developers will not want to use this method directly. It's mostly
	 * used internally by the `prompt` method, but can also be useful for
	 * carrying out evals.
	 *
	 * @param input - The input to form the request from.
	 * @returns A promise for when the request is complete and a cancel function
	 * to abort the request.
	 */
	async request(input: AgentInput) {
		const request = this.requests.getFullRequestFromInput(input)

		// Interrupt any currently active request
		if (this.requests.getActiveRequest() !== null) {
			this.cancel()
		}
		this.requests.setActiveRequest(request)

		try {
			const { promise, cancel } = this.requestAgentActions(request)
			this.requests.setCancelFn(cancel)
			return await promise
		} catch (error) {
			if (this.requests.getActiveRequest() === request) this.cancel()
			throw error
		} finally {
			if (this.requests.getActiveRequest() === request) this.requests.clearActiveRequest()
		}
	}

	/**
	 * Schedule further work for the agent to do after this request has finished.
	 * What you schedule will get merged with the currently scheduled request, if there is one.
	 *
	 * @example
	 * ```tsx
	 * // Add an instruction
	 * agent.schedule('Add more detail.')
	 * ```
	 *
	 * @example
	 * ```tsx
	 * // Move the viewport
	 * agent.schedule({
	 *  bounds: { x: 0, y: 0, w: 100, h: 100 },
	 * })
	 * ```
	 *
	 * @example
	 * ```tsx
	 * // Add data to the request
	 * agent.schedule({ data: [value] })
	 * ```
	 */
	schedule(input: AgentInput) {
		const scheduledRequest = this.requests.getScheduledRequest()

		// If there's no request scheduled yet, schedule one
		if (!scheduledRequest) {
			this._schedule(input)
			return
		}

		const newRequest = this.requests.getPartialRequestFromInput(input)

		this._schedule({
			// Append to properties where possible
			agentMessages: [...scheduledRequest.agentMessages, ...(newRequest.agentMessages ?? [])],
			userMessages: [...scheduledRequest.userMessages, ...(newRequest.userMessages ?? [])],
			data: [...scheduledRequest.data, ...(newRequest.data ?? [])],

			// Override specific properties
			bounds: newRequest.bounds ?? scheduledRequest.bounds,
			contextItems: [...scheduledRequest.contextItems, ...(newRequest.contextItems ?? [])],
			source: newRequest.source ?? scheduledRequest.source ?? 'self',
		})
	}

	/**
	 * Manually override what the agent should do next.
	 *
	 * @example
	 * ```tsx
	 * agent.setScheduledRequest('Add more detail.')
	 * ```
	 *
	 * @example
	 * ```tsx
	 * agent.setScheduledRequest({
	 *  message: 'Add more detail to this area.',
	 *  bounds: { x: 0, y: 0, w: 100, h: 100 },
	 * })
	 * ```
	 *
	 * @example
	 * ```tsx
	 * // Cancel the scheduled request
	 * agent.setScheduledRequest(null)
	 * ```
	 *
	 * @param input - What to set the scheduled request to, or null to cancel
	 * the scheduled request.
	 */
	private _schedule(input: AgentInput | null) {
		if (input === null) {
			this.requests.clearScheduledRequest()
			return
		}

		const partialRequest = this.requests.getPartialRequestFromInput(input)
		partialRequest.source = partialRequest.source ?? 'self' // when scheduling, we want the default source to be 'self' if none is provided
		const request = this.requests.getFullRequestFromInput(partialRequest)

		const isCurrentlyActive = this.requests.isGenerating()

		if (isCurrentlyActive) {
			this.requests.setScheduledRequest(request)
		} else {
			this.prompt(request)
		}
	}

	/**
	 * Interrupt the agent and set their mode.
	 * Optionally, schedule a request.
	 */
	interrupt({ input, mode }: { input: AgentInput | null; mode?: AgentModeType }) {
		this.requests.cancel()
		this.todos.reset()
		this.context.clear()
		if (mode) {
			this.mode.setMode(mode)
		}
		if (input !== null) {
			this.schedule(input)
		}
	}

	// ==================== Cancel & Reset ====================

	/**
	 * Cancel the agent's current prompt, if one is active.
	 */
	cancel() {
		const activeRequest = this.requests.getActiveRequest()

		if (activeRequest) {
			const modeType = this.mode.getCurrentModeType()
			const modeNode = getModeNode(modeType)
			modeNode.onPromptCancel?.(this, activeRequest)

			const newModeDefinition = this.mode.getCurrentModeDefinition()
			if (newModeDefinition.active) {
				throw new Error(
					`Agent is not allowed to become inactive during the active mode: ${this.mode.getCurrentModeType()}`
				)
			}
		}

		this.requests.cancel()
		this.frames.reset()
	}

	/**
	 * The user stops the agent: its current request and its background work,
	 * such as widgets and animations still being made. A new request interrupting an old one
	 * calls cancel instead, which leaves background work running.
	 */
	stop() {
		const working = this.requests.isGenerating() || runningWidgetJobs.get().size > 0 || runningVideoJobs.get().size > 0
		this.cancel()
		cancelWidgetJobs()
		cancelVideoJobs()
		if (working) this.$outcome.set({ status: 'stopped', landed: this.actions.getLastWork() !== null })
	}

	/**
	 * Reset the agent's chat and memory.
	 * Cancel the current request if there's one active.
	 */
	reset() {
		this.cancel()

		// Reset all managers
		this.actions.reset()
		this.aside.reset()
		this.marks.reset()
		this.chat.reset()
		this.chatOrigin.reset()
		this.context.reset()
		this.lints.reset()
		this.mode.reset()
		this.requests.reset()
		this.todos.reset()
		this.toolGroups.reset()
		this.userAction.reset()
	}

	// ==================== Request Helpers ====================

	/**
	 * Send a request to the agent and handle its response.
	 *
	 * This is a helper function that is used internally by the agent.
	 */
	private requestAgentActions(request: AgentRequest) {
		const { editor } = this

		// Add user prompt to chat history
		const promptHistoryItem: ChatHistoryPromptItem = {
			type: 'prompt',
			promptSource: request.source,
			agentFacingMessage: request.agentMessages.join('\n'),
			userFacingMessage: request.userMessages.length > 0 ? request.userMessages.join('\n') : null,
			contextItems: structuredClone(request.contextItems),
			selectedShapes: this.editor
				.getSelectedShapes()
				.map((shape) => convertTldrawShapeToFocusedShape(this.editor, structuredClone(shape))),
		}
		this.chat.push(promptHistoryItem)

		const requestedShapeIds = getRequestedShapeIds(this.editor, request)
		this.allowedShapeIds =
			request.source === 'self'
				? new Set([...this.allowedShapeIds, ...requestedShapeIds])
				: requestedShapeIds
		if (request.source !== 'self') {
			this.requestUserText = [...request.agentMessages, ...request.userMessages].join('\n')
			if (request.source === 'user') this.lastUserRequest = request
			this.$outcome.set(null)
		}
		this.actions.onRequestStart(request.source)
		this.marks.onRequestStart(request.source, request.agentMessages)
		this.waitingForAnswer = false
		this.endResponse = false
		if (request.source !== 'self') this.continuationPasses = 0
		this.passId = crypto.randomUUID()
		if (request.source !== 'self' || !this.requestId) this.requestId = crypto.randomUUID()

		let cancelled = false
		const controller = new AbortController()
		const signal = controller.signal
		// A map frame's fill may already be written: it was asked for while an
		// earlier frame was placed, and is applied with the same helpers.
		const prefetch = request.source === 'self' ? this.frames.takePrefetch(request.agentMessages) : null
		if (prefetch) signal.addEventListener('abort', () => prefetch.controller.abort('Cancelled by user'))
		const helpers = prefetch?.helpers ?? new AgentHelpers(this)

		const modeDefinition = this.mode.getCurrentModeDefinition()
		if (!modeDefinition.active) {
			this.cancel()
			throw new Error(
				`Agent is not in an active mode so cannot take actions. Current mode: ${modeDefinition.type}`
			)
		}

		const availableActions = modeDefinition.actions

		const requestPromise = (async () => {
			// The prompt reads the board at this revision, so every command from
			// this response is checked against it.
			const baseRev = prefetch?.baseRev ?? this.commands.getRev()
			this.lastBaseRev = baseRev
			const prompt = prefetch?.prompt ?? (await this.preparePrompt(request, helpers, { signal }))
			let incompleteDiff: RecordsDiff<TLRecord> | null = null
			const actionPromises: Promise<void>[] = []
			let completedActions = 0
			try {
				for await (const action of this.streamAgentActions({ prompt, signal, response: prefetch?.response })) {
					// After a question, the rest of the response waits for the answer.
					if (cancelled || this.waitingForAnswer || this.endResponse) break

					// Set acting flag BEFORE editor.run so user action tracker ignores all changes
					// including diff reverts that happen before act() is called
					this.setIsActingOnEditor(true)
					try {
						this.commands.withoutRecording(() => editor.run(
							() => {
								const actionUtilType = this.actions.getAgentActionUtilType(action._type)
								const actionUtil = this.actions.getAgentActionUtil(action._type)

								// If the action is not in the mode's available actions, skip it
								if (!availableActions.includes(actionUtilType)) {
									return
								}

								// If there was a diff from an incomplete action, revert it so that we can reapply the action
								// This must happen BEFORE sanitize so we're working with clean state
								if (incompleteDiff) {
									const inversePrevDiff = reverseRecordsDiff(incompleteDiff)
									editor.store.applyDiff(inversePrevDiff)
									// Track the inverse diff to update created shapes tracking
									this.lints.trackShapesFromDiff(inversePrevDiff)
									incompleteDiff = null
								}

								// Sanitize the agent's action
								const transformedAction = actionUtil.sanitizeAction(action, helpers)
								if (!transformedAction) {
									return
								}

								// Apply the action to the app and editor
								const { diff, promise } = this.actions.act(transformedAction, helpers, baseRev)
								if (transformedAction.complete) completedActions++

								if (promise) {
									actionPromises.push(promise)
								}

								// Track shapes from diff for both complete and incomplete actions
								this.lints.trackShapesFromDiff(diff)

								// If the action is incomplete, save the diff so that we can revert it in the future
								if (transformedAction.complete) {
									// Log completed action if debug logging is enabled
									this.debug.logCompletedAction(transformedAction)
								} else {
									incompleteDiff = diff
								}
							},
							{
								ignoreShapeLock: true,
								history: 'ignore',
							}
						))
					} finally {
						this.setIsActingOnEditor(false)
					}
				}
				// The rest of a response after a question is not needed.
				if (this.waitingForAnswer || this.endResponse) controller.abort('Response ended early')
				await Promise.all(actionPromises)
			} catch (e) {
				if (e === 'Cancelled by user' || (e instanceof Error && e.name === 'AbortError')) {
					for (const p of actionPromises) void p.catch(() => {})
					return
				}
				// The response reached the output limit. Its finished actions are on the
				// board, so continue in a new pass instead of stopping the run.
				if (isOutputLimitError(e) && this.continuationPasses < MAX_CONTINUATION_PASSES) {
					this.continuationPasses++
					await Promise.all(actionPromises)
					this.schedule({
						agentMessages: [
							completedActions > 0
								? `Your last response reached the output limit after ${completedActions} finished actions, which are on the board. Continue from where you stopped. Do not redo finished work. Keep this response shorter: fewer, larger steps, and stop at a natural break.`
								: 'Your last response reached the output limit before it finished any action, so nothing was drawn. Plan less before acting: start drawing right away with the first few main shapes, keep this response short, and leave detail for later passes.',
						],
						source: 'self',
					})
					return
				}
				for (const p of actionPromises) void p.catch(() => {})
				this.onError(e)
				throw e
			} finally {
				// A half-streamed action is a preview, never a command, so a cancelled
				// or broken stream takes it back off the board.
				if (incompleteDiff) {
					const preview = reverseRecordsDiff(incompleteDiff)
					this.setIsActingOnEditor(true)
					try {
						this.commands.withoutRecording(() =>
							editor.run(() => editor.store.applyDiff(preview), {
								ignoreShapeLock: true,
								history: 'ignore',
							})
						)
					} finally {
						this.setIsActingOnEditor(false)
					}
					this.lints.trackShapesFromDiff(preview)
					incompleteDiff = null
				}
			}
		})()

		const cancel = () => {
			cancelled = true
			controller.abort('Cancelled by user')
		}

		return { promise: requestPromise, cancel }
	}

	/**
	 * Stream a response from the model.
	 * Act on the model's events as they come in.
	 *
	 * This is a helper function that is used internally by the agent.
	 */
	private async *streamAgentActions({
		prompt,
		signal,
		response,
	}: {
		prompt: BaseAgentPrompt
		signal: AbortSignal
		/** A response already asked for, such as a prefetched map frame. */
		response?: Promise<Response>
	}): AsyncGenerator<Streaming<AgentAction>> {
		const fetchWithRetry = async () => {
			const delays = [500, 1500]
			for (let attempt = 0; ; attempt++) {
				const res = await fetch('/stream', {
					method: 'POST',
					body: JSON.stringify(prompt),
					headers: { 'Content-Type': 'application/json' },
					signal,
				})
				if (res.ok || attempt >= delays.length || ![429, 502, 503, 504].includes(res.status)) {
					return res
				}
				await res.body?.cancel().catch(() => {})
				const retryAfterHeader = res.headers.get('Retry-After')
				const retryAfterMs =
					retryAfterHeader && /^\d+$/.test(retryAfterHeader.trim())
						? Math.min(10_000, Math.max(250, Number(retryAfterHeader.trim()) * 1000))
						: delays[attempt]
				await new Promise<void>((resolve, reject) => {
					if (signal.aborted) {
						reject(signal.reason ?? new DOMException('Aborted', 'AbortError'))
						return
					}
					const timer = setTimeout(() => {
						signal.removeEventListener('abort', onAbort)
						resolve()
					}, retryAfterMs)
					const onAbort = () => {
						clearTimeout(timer)
						signal.removeEventListener('abort', onAbort)
						reject(signal.reason ?? new DOMException('Aborted', 'AbortError'))
					}
					signal.addEventListener('abort', onAbort, { once: true })
				})
			}
		}

		const res = response ? await response : await fetchWithRetry()

		if (!res.ok) {
			throw new Error(`Agent request failed (${res.status}).`)
		}

		if (!res.body) {
			throw Error('No body in response')
		}

		const reader = res.body.getReader()
		const decoder = new TextDecoder()
		let buffer = ''

		const parseEvent = (block: string): Streaming<AgentAction> | null => {
			const dataLines = block
				.split(/\r?\n/)
				.filter((line) => line.startsWith('data:'))
				.map((line) => line.slice(5).trimStart())
			if (dataLines.length === 0) return null
			const data = JSON.parse(dataLines.join('\n'))
			if ('error' in data) {
				throw new Error(data.error)
			}
			return data as Streaming<AgentAction>
		}

		try {
			while (true) {
				const { value, done } = await reader.read()
				if (done) break

				buffer += decoder.decode(value, { stream: true })
				const events = buffer.split(/\r?\n\r?\n/)
				buffer = events.pop() || ''

				for (const event of events) {
					const parsed = parseEvent(event)
					if (parsed) yield parsed
				}
			}

			buffer += decoder.decode()
			if (buffer.trim()) {
				for (const event of buffer.split(/\r?\n\r?\n/)) {
					const parsed = parseEvent(event)
					if (parsed) yield parsed
				}
			}
		} finally {
			reader.releaseLock()
		}
	}
}

/** Output-limit continuations allowed for one user request. */
const MAX_CONTINUATION_PASSES = 3

function isOutputLimitError(error: unknown) {
	return error instanceof Error && error.message.includes('did not finish (length)')
}
