export type AgentModelName = keyof typeof AGENT_MODEL_DEFINITIONS
export type AgentModelProvider = 'openai' | 'anthropic' | 'google' | 'mistral' | 'meta' | 'chatgpt'

/** Adaptive-thinking mode passed to the Anthropic provider. */
export type AnthropicThinking = 'adaptive' | 'disabled'

/** Effort level passed to the Anthropic provider (Opus 4.6+/Sonnet 4.6+; not supported on Haiku 4.5). */
export type AnthropicEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

/** Reasoning effort passed to OpenAI / Mistral providers. */
export type OpenAIReasoningEffort = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'

/** Thinking level passed to the Google provider. */
export type GeminiThinkingLevel = 'low' | 'medium' | 'high'

interface BaseAgentModelDefinition {
	name: AgentModelName
	id: string

	/**
	 * Whether the model accepts a prefilled assistant turn to force the JSON start.
	 * Opus 4.6+ and Sonnet 4.6+ reject last-assistant-turn prefills (400).
	 */
	supportsPrefill: boolean

	/**
	 * Whether the model accepts a `temperature` sampling parameter.
	 * Opus 4.7+ and Sonnet 5 removed `temperature`/`top_p`/`top_k` (sending them is a 400).
	 */
	supportsTemperature: boolean
}

export interface AnthropicModelDefinition extends BaseAgentModelDefinition {
	provider: 'anthropic'
	thinking: AnthropicThinking
	/** Effort level; omit for models that don't support it (e.g. Haiku 4.5). */
	effort?: AnthropicEffort
}

export interface GoogleModelDefinition extends BaseAgentModelDefinition {
	provider: 'google'
	thinkingLevel: GeminiThinkingLevel
}

export interface OpenAIModelDefinition extends BaseAgentModelDefinition {
	provider: 'openai'
	reasoningEffort: OpenAIReasoningEffort
}

export interface MistralModelDefinition extends BaseAgentModelDefinition {
	provider: 'mistral'
	reasoningEffort: OpenAIReasoningEffort
}

export interface MetaModelDefinition extends BaseAgentModelDefinition {
	provider: 'meta'
}

export interface ChatGPTModelDefinition extends BaseAgentModelDefinition {
	provider: 'chatgpt'
	reasoningEffort: OpenAIReasoningEffort
}

export type AgentModelDefinition =
	| AnthropicModelDefinition
	| GoogleModelDefinition
	| OpenAIModelDefinition
	| MistralModelDefinition
	| MetaModelDefinition
	| ChatGPTModelDefinition

export const AGENT_MODEL_DEFINITIONS = {
	// Mistral API models (supports DeepSeek, Mistral Large, and GLM)
	'deepseek-v4-1-flash': {
		name: 'deepseek-v4-1-flash',
		id: 'deepseek-v4-1-flash-1017',
		provider: 'mistral',
		supportsPrefill: false,
		supportsTemperature: false,
		reasoningEffort: 'low',
	},
	'mistral-large-4': {
		name: 'mistral-large-4',
		id: 'mistral-large-4',
		provider: 'mistral',
		supportsPrefill: false,
		supportsTemperature: false,
		reasoningEffort: 'medium',
	},
	'zai-glm-5-4': {
		name: 'zai-glm-5-4',
		id: 'zai-glm-5-4',
		provider: 'mistral',
		supportsPrefill: false,
		supportsTemperature: false,
		reasoningEffort: 'high',
	},

	// Meta models
	'muse-wonder-1.0': {
		name: 'muse-wonder-1.0',
		id: 'muse-wonder-1.0',
		provider: 'meta',
		supportsPrefill: false,
		supportsTemperature: false,
	},

	// ChatGPT plan models, served through chatgpt/helper.ts
	// Terra billed to the ChatGPT plan instead of the API key.
	'gpt-6.1-terra-plan': {
		name: 'gpt-6.1-terra-plan',
		id: 'gpt-6.1-terra',
		provider: 'chatgpt',
		supportsPrefill: false,
		supportsTemperature: false,
		reasoningEffort: 'medium',
	},
	'gpt-6.1-sol': {
		name: 'gpt-6.1-sol',
		id: 'gpt-6.1-sol',
		provider: 'chatgpt',
		supportsPrefill: false,
		supportsTemperature: false,
		reasoningEffort: 'medium',
	},

	// Anthropic models
	'claude-opus-5': {
		name: 'claude-opus-5',
		id: 'claude-opus-5',
		provider: 'anthropic',
		supportsPrefill: false,
		supportsTemperature: false,
		thinking: 'adaptive',
		effort: 'medium',
	},

	'claude-sonnet-5': {
		name: 'claude-sonnet-5',
		id: 'claude-sonnet-5',
		provider: 'anthropic',
		supportsPrefill: false,
		supportsTemperature: false,
		thinking: 'adaptive',
		effort: 'low',
	},

	'claude-haiku-4-5': {
		name: 'claude-haiku-4-5',
		id: 'claude-haiku-4-5',
		provider: 'anthropic',
		supportsPrefill: true,
		supportsTemperature: true,
		thinking: 'disabled',
	},

	// Google models
	'gemini-3.8-flash': {
		name: 'gemini-3.8-flash',
		id: 'gemini-3.8-flash',
		provider: 'google',
		supportsPrefill: false,
		supportsTemperature: false,
		thinkingLevel: 'high',
	},

	// OpenAI models
	'gpt-5.6-sol': {
		name: 'gpt-5.6-sol',
		id: 'gpt-5.6-sol',
		provider: 'openai',
		supportsPrefill: false,
		supportsTemperature: false,
		reasoningEffort: 'medium',
	},

	'gpt-6.1-terra': {
		name: 'gpt-6.1-terra',
		id: 'gpt-6.1-terra',
		provider: 'openai',
		supportsPrefill: false,
		supportsTemperature: false,
		reasoningEffort: 'medium',
	},

	'gpt-5.6-terra': {
		name: 'gpt-5.6-terra',
		id: 'gpt-5.6-terra',
		provider: 'openai',
		supportsPrefill: false,
		supportsTemperature: false,
		reasoningEffort: 'medium',
	},

	'gpt-5.6-luna': {
		name: 'gpt-5.6-luna',
		id: 'gpt-5.6-luna',
		provider: 'openai',
		supportsPrefill: false,
		supportsTemperature: false,
		reasoningEffort: 'max',
	},
} as const

export const DEFAULT_MODEL_NAME: AgentModelName = 'gpt-6.1-terra-plan'

const PROVIDER_DEFAULT_ORDER: { provider: AgentModelProvider; model: AgentModelName }[] = [
	{ provider: 'mistral', model: 'deepseek-v4-1-flash' },
	{ provider: 'openai', model: 'gpt-6.1-terra' },
	{ provider: 'anthropic', model: 'claude-sonnet-5' },
	{ provider: 'google', model: 'gemini-3.8-flash' },
	{ provider: 'meta', model: 'muse-wonder-1.0' },
]

export function getDefaultModelForProviders(configured: ReadonlySet<AgentModelProvider>): AgentModelName {
	for (const entry of PROVIDER_DEFAULT_ORDER) {
		if (configured.has(entry.provider)) return entry.model
	}
	return DEFAULT_MODEL_NAME
}

/**
 * Check if a string is a valid AgentModelName.
 */
export function isValidModelName(value: string | undefined): value is AgentModelName {
	return !!value && value in AGENT_MODEL_DEFINITIONS
}

/**
 * Get the full information about a model from its name.
 * @param modelName - The name of the model.
 * @returns The full definition of the model.
 */
export function getAgentModelDefinition(modelName: AgentModelName): AgentModelDefinition {
	const definition = AGENT_MODEL_DEFINITIONS[modelName]
	if (!definition) {
		throw new Error(`Model ${modelName} not found`)
	}
	return definition
}

export function isModelAvailableForConfiguredProviders(
	modelName: AgentModelName,
	configuredProviders: readonly AgentModelProvider[]
): boolean {
	const provider = getAgentModelDefinition(modelName).provider
	if (provider === 'chatgpt') return true
	return configuredProviders.includes(provider)
}
