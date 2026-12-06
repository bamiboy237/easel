import { Atom, atom } from 'tldraw'
import {
	AgentModelName,
	AgentModelProvider,
	DEFAULT_MODEL_NAME,
	getAgentModelDefinition,
	isValidModelName,
} from '../../../shared/models'
import type { TldrawAgent } from '../TldrawAgent'
import { BaseAgentManager } from './BaseAgentManager'

export interface ServerModelConfig {
	configuredProviders?: AgentModelProvider[]
	defaultModel?: AgentModelName
}

type ModelSelectionSource = 'default' | 'persisted' | 'user'

/**
 * Manages the model name selection for an agent.
 * The model name determines which AI model is used to generate responses.
 */
export class AgentModelNameManager extends BaseAgentManager {
	/**
	 * An atom containing the model name that the user has selected.
	 * This gets passed through to prompts unless manually overridden.
	 */
	private $modelName: Atom<AgentModelName>
	private defaultModelName: AgentModelName = DEFAULT_MODEL_NAME
	private selectionSource: ModelSelectionSource = 'default'

	/**
	 * Creates a new model name manager for the given agent.
	 * Initializes with the default model name.
	 */
	constructor(agent: TldrawAgent) {
		super(agent)
		this.$modelName = atom<AgentModelName>('modelName', DEFAULT_MODEL_NAME)
	}

	/**
	 * Get the current model name.
	 * @returns The currently selected model name.
	 */
	getModelName(): AgentModelName {
		return this.$modelName.get()
	}

	/**
	 * Set the model name.
	 * @param modelName - The model name to set.
	 * @param source - Whether the update came from persisted state or an explicit user choice.
	 */
	setModelName(modelName: AgentModelName, source: Exclude<ModelSelectionSource, 'default'> = 'user'): void {
		// A persisted selection from an older version may name a model that no
		// longer exists. Fall back to the default rather than holding an unknown
		// model name that would later fail when sent to the worker.
		const valid = isValidModelName(modelName)
		this.$modelName.set(valid ? modelName : this.defaultModelName)
		this.selectionSource = valid ? source : 'default'
	}

	/**
	 * Apply server-configured provider defaults so fresh sessions (or stale
	 * persisted selections for unconfigured providers) default cleanly to an
	 * available provider such as Mistral / DeepSeek.
	 */
	applyServerConfig(config: ServerModelConfig): void {
		if (config.defaultModel && isValidModelName(config.defaultModel)) {
			this.defaultModelName = config.defaultModel
		}
		if (this.selectionSource === 'default') {
			this.$modelName.set(this.defaultModelName)
			return
		}
		if (this.selectionSource === 'persisted' && config.configuredProviders && config.configuredProviders.length > 0) {
			const currentProvider = getAgentModelDefinition(this.getModelName()).provider
			if (!config.configuredProviders.includes(currentProvider)) {
				this.$modelName.set(this.defaultModelName)
				this.selectionSource = 'default'
			}
		}
	}

	/**
	 * Reset the model name manager to its initial state.
	 * Sets the model name back to the active default.
	 */
	reset(): void {
		this.$modelName.set(this.defaultModelName)
		this.selectionSource = 'default'
	}
}
