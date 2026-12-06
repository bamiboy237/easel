import { react } from 'tldraw'
import { PersistedAgentState, TldrawAgent } from '../TldrawAgent'
import { BaseAgentAppManager } from './BaseAgentAppManager'

/**
 * The key prefix used for localStorage persistence.
 */
const STORAGE_PREFIX = 'tldraw-agent-app'

/**
 * The persisted state for the entire app.
 * Contains state for all agents.
 */
export interface PersistedAppState {
	agents: Record<string, PersistedAgentState>
}

const SAVE_DEBOUNCE_MS = 500
const EMPTY_DIFF = { added: {}, updated: {}, removed: {} }

/**
 * Manager for app-level state persistence.
 *
 * Coordinates loading and saving agent state to localStorage.
 * Calls agent-level serializeState() and loadState() methods
 * to handle the actual state serialization/deserialization.
 */
export class AgentAppPersistenceManager extends BaseAgentAppManager {
	/**
	 * Whether we're currently loading state to prevent premature saves.
	 */
	private isLoadingState = false

	/**
	 * Cleanup function for the agents list watcher.
	 */
	private agentsListCleanup: (() => void) | null = null

	/**
	 * Cleanup functions for per-agent state watchers, keyed by agent ID.
	 */
	private agentWatcherCleanupFns = new Map<string, () => void>()
	private saveTimer: ReturnType<typeof setTimeout> | null = null
	private pageHideCleanup: (() => void) | null = null

	/**
	 * Check if state is currently being loaded.
	 */
	getIsLoadingState(): boolean {
		return this.isLoadingState
	}

	/**
	 * Serialize the current app state for persistence.
	 */
	serializeState(): PersistedAppState {
		const agents = this.app.agents.getAgents()

		return {
			agents: agents.reduce(
				(acc, agent) => {
					const serialized = agent.serializeState()
					acc[agent.id] = {
						...serialized,
						chatHistory: serialized.chatHistory?.map((item) =>
							item.type === 'action' ? { ...item, diff: EMPTY_DIFF } : item
						),
					}
					return acc
				},
				{} as Record<string, PersistedAgentState>
			),
		}
	}

	/**
	 * Load app state from localStorage.
	 * Call this after the app is initialized.
	 * Creates agents for all persisted agent IDs that don't already exist.
	 */
	loadState() {
		this.isLoadingState = true

		try {
			const appState = this.loadValue<PersistedAppState>('state')
			if (!appState) {
				this.isLoadingState = false
				return
			}

			// Create agents for all persisted IDs (createAgent returns existing if already exists)
			for (const agentId of Object.keys(appState.agents)) {
				this.app.agents.createAgent(agentId)
			}

			// Load state for each agent
			const agents = this.app.agents.getAgents()
			agents.forEach((agent) => {
				const agentState = appState.agents[agent.id]
				if (agentState) {
					agent.loadState(agentState)
				}
			})
		} catch (e) {
			console.error('Failed to load app state:', e)
		} finally {
			this.isLoadingState = false
		}
	}

	/**
	 * Start auto-saving app state changes.
	 * Call this after loadState() to avoid saving during load.
	 * Reactively watches the agents list and all agent state.
	 */
	startAutoSave() {
		// Watch for changes to the agents list and set up per-agent watchers
		this.agentsListCleanup = react('agents list', () => {
			const agents = this.app.agents.getAgents()
			const currentAgentIds = new Set(agents.map((a) => a.id))

			// Set up watchers for new agents
			for (const agent of agents) {
				if (!this.agentWatcherCleanupFns.has(agent.id)) {
					const cleanup = this.createAgentStateWatcher(agent)
					this.agentWatcherCleanupFns.set(agent.id, cleanup)
				}
			}

			// Clean up watchers for removed agents
			for (const id of this.agentWatcherCleanupFns.keys()) {
				if (!currentAgentIds.has(id)) {
					const cleanup = this.agentWatcherCleanupFns.get(id)
					if (cleanup) {
						cleanup()
					}
					this.agentWatcherCleanupFns.delete(id)
				}
			}

			// Save when agent list changes (if not loading)
			if (!this.isLoadingState) {
				this.scheduleSave()
			}
		})

		if (typeof window !== 'undefined' && !this.pageHideCleanup) {
			const flushNow = () => {
				if (this.saveTimer) {
					clearTimeout(this.saveTimer)
					this.saveTimer = null
					this.saveState()
				}
			}
			window.addEventListener('pagehide', flushNow)
			this.pageHideCleanup = () => window.removeEventListener('pagehide', flushNow)
		}
	}

	/**
	 * Create a reactive watcher for a single agent's state.
	 */
	private createAgentStateWatcher(agent: TldrawAgent): () => void {
		return react(`${agent.id} state`, () => {
			// Access reactive state to trigger on changes
			agent.chat.getHistory()
			agent.chatOrigin.getOrigin()
			agent.todos.getTodos()
			agent.context.getItems()
			agent.modelName.getModelName()
			agent.debug.getDebugFlags()

			// Save if not currently loading
			if (!this.isLoadingState) {
				this.scheduleSave()
			}
		})
	}

	private scheduleSave() {
		if (this.saveTimer) clearTimeout(this.saveTimer)
		this.saveTimer = setTimeout(() => {
			this.saveTimer = null
			if (!this.isLoadingState) this.saveState()
		}, SAVE_DEBOUNCE_MS)
	}

	/**
	 * Save the current app state to localStorage.
	 */
	private saveState() {
		const agents = this.app.agents.getAgents()
		// Don't save if no agents exist (e.g., during dispose)
		if (agents.length === 0) {
			return
		}
		const appState = this.serializeState()
		this.saveValue('state', appState)
	}

	/**
	 * Stop auto-saving and clean up watchers.
	 */
	stopAutoSave() {
		if (this.saveTimer) {
			clearTimeout(this.saveTimer)
			this.saveTimer = null
		}
		if (this.pageHideCleanup) {
			this.pageHideCleanup()
			this.pageHideCleanup = null
		}
		if (this.agentsListCleanup) {
			this.agentsListCleanup()
			this.agentsListCleanup = null
		}
		for (const cleanup of this.agentWatcherCleanupFns.values()) {
			cleanup()
		}
		this.agentWatcherCleanupFns.clear()
	}

	/**
	 * Reset the manager to its initial state.
	 */
	reset() {
		this.stopAutoSave()
		this.isLoadingState = false
	}

	/**
	 * Dispose of the persistence manager.
	 */
	override dispose() {
		this.stopAutoSave()
		super.dispose()
	}

	// --- Helper methods ---

	private storageKey(key: string): string {
		const prefix = this.app.boardId === 'default' ? STORAGE_PREFIX : `${STORAGE_PREFIX}:${this.app.boardId}`
		return `${prefix}:${key}`
	}

	/**
	 * Load a value from localStorage.
	 */
	private loadValue<T>(key: string): T | null {
		const localStorage = globalThis.localStorage
		if (!localStorage) return null

		try {
			const fullKey = this.storageKey(key)
			const stored = localStorage.getItem(fullKey)
			if (stored) {
				return JSON.parse(stored) as T
			}
		} catch {
			console.warn(`Couldn't load ${key} from localStorage`)
		}

		return null
	}

	/**
	 * Save a value to localStorage.
	 */
	private saveValue<T>(key: string, value: T): void {
		const localStorage = globalThis.localStorage
		if (!localStorage) return

		try {
			const fullKey = this.storageKey(key)
			localStorage.setItem(fullKey, JSON.stringify(value))
		} catch {
			console.warn(`Couldn't save ${key} to localStorage`)
		}
	}
}
