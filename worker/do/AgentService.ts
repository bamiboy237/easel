import { AnthropicProvider, AnthropicProviderOptions, createAnthropic } from '@ai-sdk/anthropic'
import {
	createGoogleGenerativeAI,
	GoogleGenerativeAIProvider,
	GoogleGenerativeAIProviderOptions,
} from '@ai-sdk/google'
import { createMistral, MistralProvider } from '@ai-sdk/mistral'
import { createOpenAI, OpenAIProvider, OpenAIResponsesProviderOptions } from '@ai-sdk/openai'
import { ImagePart, jsonSchema, LanguageModel, ModelMessage, Output, streamText, TextPart } from 'ai'
import {
	AgentModelDefinition,
	AgentModelName,
	AgentModelProvider,
	AnthropicEffort,
	GeminiThinkingLevel,
	getAgentModelDefinition,
	isValidModelName,
	OpenAIReasoningEffort,
} from '../../shared/models'
import { buildResponseSchema } from '../../shared/schema/buildResponseSchema'
import { DebugPart, ModelNamePart } from '../../shared/schema/PromptPartDefinitions'
import { AgentAction } from '../../shared/types/AgentAction'
import { AgentPrompt } from '../../shared/types/AgentPrompt'
import { Streaming } from '../../shared/types/Streaming'
import { Environment } from '../environment'
import {
	ANIMATION_CHOOSE_PROMPT,
	ANIMATION_REVIEW_PROMPT,
	ANIMATION_RULES,
	animationWriterPrompt,
} from '../prompt/animationPrompt'
import { buildMessages } from '../prompt/buildMessages'
import { buildLoadedToolsPrompt, buildSystemPrompt } from '../prompt/buildSystemPrompt'
import { getModelName } from '../prompt/getModelName'
import { WIDGET_SYSTEM_PROMPT } from '../prompt/widgetPrompt'
import { ActionStream } from './ActionStream'
import { withTransientRetry } from './retry'

/**
 * Output budget per response. Reasoning models spend part of it thinking, so a
 * small budget can end before the first action on a hard prompt.
 */
const MAX_OUTPUT_TOKENS = 16384

/** How hard a reasoning model reasons while writing a widget's code. */
const WIDGET_WRITER_EFFORT: OpenAIReasoningEffort = 'medium'

/** How hard a reasoning model reasons while writing, and while checking, an animation. */
const ANIMATION_WRITER_EFFORT: OpenAIReasoningEffort = 'medium'
const ANIMATION_REVIEW_EFFORT: OpenAIReasoningEffort = 'low'

const EFFORT_HEADER = 'x-easel-reasoning-effort'
const JSON_MODE_HEADER = 'x-easel-json-mode'

/** What the board sends to have a widget written. */
export interface WidgetRequest {
	modelName: string
	title: string
	brief: string
	width: number
	height: number
	params: { name: string; value: number; min: number; max: number; step: number }[]
	state: Record<string, unknown>
	/** What was wrong with the last attempt, for a retry. */
	problem?: string
}

/** What the board sends to have an animation written, or a render of it checked. */
export interface AnimationRequest {
	modelName: string
	title: string
	brief: string
	/** write: a new scene, or a rewrite after a failed render. review: check frames of a render of source. */
	mode?: 'write' | 'review'
	/** The scene so far: the one that failed, or the one whose frames are checked. */
	source?: string
	/** What was wrong with the last attempt, such as Manim's error, for a rewrite. */
	problem?: string
	/** Frames of a low-resolution render, as PNG data URLs, each with its time in seconds. */
	frames?: { image: string; time: number }[]
	/** What the automatic layout check found in the render. */
	layout?: string[]
	duration?: number
	/** A second version of the scene, written beside the first: the review picks the better one, then checks it. */
	alternative?: { source: string; frames: { image: string; time: number }[]; layout: string[]; duration?: number }
}

export function getConfiguredProviders(env: Environment): AgentModelProvider[] {
	const configured: AgentModelProvider[] = []
	if (env.MISTRAL_API_KEY) configured.push('mistral')
	if (env.OPENAI_API_KEY) configured.push('openai')
	if (env.ANTHROPIC_API_KEY) configured.push('anthropic')
	if (env.GEMINI_API_KEY || env.GOOGLE_API_KEY) configured.push('google')
	if (env.MODEL_API_KEY) configured.push('meta')
	return configured
}

export function getMissingApiKeyError(modelName: AgentModelName, env: Environment): string | null {
	const { provider } = getAgentModelDefinition(modelName)
	switch (provider) {
		case 'mistral':
			return env.MISTRAL_API_KEY ? null : 'MISTRAL_API_KEY is not configured in .dev.vars.'
		case 'openai':
			return env.OPENAI_API_KEY ? null : 'OPENAI_API_KEY is not configured in .dev.vars.'
		case 'anthropic':
			return env.ANTHROPIC_API_KEY ? null : 'ANTHROPIC_API_KEY is not configured in .dev.vars.'
		case 'google':
			return env.GEMINI_API_KEY || env.GOOGLE_API_KEY
				? null
				: 'GEMINI_API_KEY (or GOOGLE_API_KEY) is not configured in .dev.vars.'
		case 'meta':
			return env.MODEL_API_KEY ? null : 'MODEL_API_KEY is not configured in .dev.vars.'
		case 'chatgpt':
			return null
	}
}

function toMistralReasoningEffort(effort: string | null, modelId?: string): 'low' | 'medium' | 'high' | undefined {
	if (!effort || effort === 'none') return undefined
	if (effort === 'minimal' || effort === 'low') return 'low'
	if (effort === 'high' || effort === 'xhigh' || effort === 'max') return 'high'
	if (modelId && /^(?:deepseek|zai-glm|glm)/i.test(modelId)) return 'high'
	return 'medium'
}

function createMistralFetch(): typeof fetch {
	return async (input, init) => {
		const headers = new Headers(init?.headers)
		const rawEffort = headers.get(EFFORT_HEADER)
		const wantJson = headers.get(JSON_MODE_HEADER) === '1'
		headers.delete(EFFORT_HEADER)
		headers.delete(JSON_MODE_HEADER)

		let body = init?.body
		if (typeof body === 'string') {
			try {
				const parsed = JSON.parse(body) as Record<string, unknown>
				const modelId = typeof parsed.model === 'string' ? parsed.model : undefined
				const effort = toMistralReasoningEffort(rawEffort, modelId)
				if (effort) parsed.reasoning_effort = effort
				if (wantJson) parsed.response_format = { type: 'json_object' }
				if (parsed.stream === true && !parsed.stream_options) {
					parsed.stream_options = { include_usage: true }
				}
				body = JSON.stringify(parsed)
			} catch {
				// Forward untouched if not JSON.
			}
		}

		return fetch(input, { ...init, headers, body })
	}
}

export class AgentService {
	env: Environment
	openai: OpenAIProvider
	anthropic: AnthropicProvider
	google: GoogleGenerativeAIProvider
	mistral: MistralProvider
	meta: OpenAIProvider
	chatgpt: OpenAIProvider

	constructor(env: Environment) {
		this.env = env
		// The same base as the voice route, which in development goes through a local relay.
		this.openai = createOpenAI({
			apiKey: env.OPENAI_API_KEY,
			...(env.OPENAI_API_BASE_URL ? { baseURL: `${env.OPENAI_API_BASE_URL.replace(/\/$/, '')}/v1` } : {}),
		})
		this.anthropic = createAnthropic({ apiKey: env.ANTHROPIC_API_KEY })
		this.google = createGoogleGenerativeAI({ apiKey: env.GEMINI_API_KEY || env.GOOGLE_API_KEY })
		this.mistral = createMistral({
			apiKey: env.MISTRAL_API_KEY,
			...(env.MISTRAL_API_BASE_URL ? { baseURL: env.MISTRAL_API_BASE_URL.replace(/\/$/, '') } : {}),
			fetch: createMistralFetch(),
		})
		this.meta = createOpenAI({
			apiKey: env.MODEL_API_KEY,
			baseURL: env.MODEL_API_BASE_URL || 'https://api.meta.ai/v1',
		})
		// chatgpt/helper.ts holds the real token, so this key is never used.
		this.chatgpt = createOpenAI({ apiKey: 'unused', baseURL: 'http://127.0.0.1:8788/v1' })
	}

	getModel(modelName: AgentModelName): LanguageModel {
		const modelDefinition = getAgentModelDefinition(modelName)
		return this[modelDefinition.provider](modelDefinition.id)
	}

	/**
	 * Write a widget's HTML, CSS, and JavaScript from a brief, in one model call,
	 * streamed as it is written: the board shows the layout before the script.
	 */
	async *streamWidget(request: WidgetRequest, abortSignal?: AbortSignal): AsyncGenerator<string> {
		const modelName = isValidModelName(request.modelName) ? request.modelName : getModelName({} as AgentPrompt)
		const missingKey = getMissingApiKeyError(modelName, this.env)
		if (missingKey) throw new Error(missingKey)

		const model = this.getModel(modelName)
		const definition = getAgentModelDefinition(modelName)
		const params = request.params.length
			? request.params.map((p) => `${p.name} = ${p.value} (from ${p.min} to ${p.max}, step ${p.step})`).join('; ')
			: 'none'
		const userPrompt = [
			`Title: ${request.title}`,
			`Size: ${Math.round(request.width)} by ${Math.round(request.height)} pixels.`,
			`Parameters: ${params}.`,
			`State, with starting values: ${JSON.stringify(request.state)}.`,
			`Brief: ${request.brief}`,
			request.problem ? `Your last attempt had this problem, so fix it: ${request.problem}` : '',
		]
			.filter(Boolean)
			.join('\n')

		const systemInMessages = definition.provider === 'anthropic'
		const messages: ModelMessage[] = [
			...(systemInMessages
				? [
						{
							role: 'system' as const,
							content: WIDGET_SYSTEM_PROMPT,
							providerOptions: { anthropic: { cacheControl: { type: 'ephemeral' } } },
						},
					]
				: []),
			{ role: 'user', content: userPrompt },
		]

		const headers = getExtraHeaders(definition, WIDGET_WRITER_EFFORT)
		const started = Date.now()
		let rawUsage = { cached: 0, reasoning: 0 }

		yield* withTransientRetry(async function* (this: AgentService) {
			const result = streamText({
				model,
				...(systemInMessages ? { allowSystemInMessages: true } : { system: WIDGET_SYSTEM_PROMPT }),
				messages,
				maxOutputTokens: MAX_OUTPUT_TOKENS,
				abortSignal,
				headers,
				includeRawChunks: true,
				...(definition.supportsTemperature ? { temperature: 0 } : {}),
				providerOptions: getProviderOptions(definition, WIDGET_WRITER_EFFORT),
			})
			rawUsage = { cached: 0, reasoning: 0 }
			for await (const part of result.fullStream) {
				if (part.type === 'raw') {
					extractRawUsage(part.rawValue, rawUsage)
					const providerError = getProviderStreamError(part.rawValue)
					if (providerError) throw new Error(providerError)
				} else if (part.type === 'text-delta') {
					yield part.text
				} else if (part.type === 'error') {
					throw part.error ?? new Error('Widget generation stream failed.')
				} else if (part.type === 'abort') {
					throw new Error('Widget generation was canceled.')
				} else if (part.type === 'finish') {
					const u = part.totalUsage
					console.log(
						`[widget] model=${modelName} seconds=${Math.round((Date.now() - started) / 1000)} input=${u.inputTokens ?? 0} cached=${u.cachedInputTokens ?? rawUsage.cached} output=${u.outputTokens ?? 0} reasoning=${u.reasoningTokens ?? rawUsage.reasoning}`
					)
					if (part.finishReason === 'length') {
						throw new Error('Widget generation exceeded the output token limit.')
					}
				}
			}
		}.bind(this), abortSignal)
	}

	/**
	 * Write a Manim scene from a brief, or check frames of a render of one and
	 * fix it, in one model call, streamed as it is written.
	 */
	async *streamAnimation(request: AnimationRequest, abortSignal?: AbortSignal): AsyncGenerator<string> {
		const modelName = isValidModelName(request.modelName) ? request.modelName : getModelName({} as AgentPrompt)
		const missingKey = getMissingApiKeyError(modelName, this.env)
		if (missingKey) throw new Error(missingKey)

		const model = this.getModel(modelName)
		const definition = getAgentModelDefinition(modelName)
		const review = request.mode === 'review' && !!request.source
		const intro = [`Title: ${request.title}`, `Brief: ${request.brief}`]
		let content: Array<TextPart | ImagePart> = []
		const choose = review && !!request.alternative
		if (review) {
			const versions = [
				{ name: 'A', source: request.source!, frames: request.frames ?? [], layout: request.layout ?? [], duration: request.duration },
				...(request.alternative ? [{ name: 'B', ...request.alternative }] : []),
			]
			content = [{ type: 'text', text: intro.join('\n\n') }]
			for (const v of versions) {
				const frames = v.frames.slice(0, choose ? 5 : 6)
				content.push({
					type: 'text',
					text: [
						choose ? `Version ${v.name}:` : 'The scene you wrote:',
						`\`\`\`python\n${v.source}\n\`\`\``,
						`It runs ${v.duration ?? '?'} seconds. The frames below are at ${frames.map((f) => `${f.time.toFixed(1)} s`).join(', ')}; the last is the final picture.`,
						v.layout.length ? `The automatic layout check found:\n${v.layout.map((p) => `- ${p}`).join('\n')}` : 'The automatic layout check found nothing.',
					].join('\n\n'),
				})
				content.push(...frames.map((f) => ({ type: 'image' as const, image: f.image.replace(/^data:image\/\w+;base64,/, ''), mediaType: 'image/png' })))
			}
		} else {
			const lines = [...intro]
			if (request.source && request.problem) {
				lines.push(`Your last version:\n\`\`\`python\n${request.source}\n\`\`\``, `It failed with this error, so fix it and send the whole file again: ${request.problem}`)
			} else if (request.problem) {
				lines.push(`Your last attempt had this problem, so avoid it: ${request.problem}`)
			}
			content = [{ type: 'text', text: lines.join('\n\n') }]
		}

		const fullSystem = choose ? ANIMATION_CHOOSE_PROMPT : review ? ANIMATION_REVIEW_PROMPT : animationWriterPrompt(request.title ?? '', request.brief ?? '')
		const systemInMessages = definition.provider === 'anthropic'
		const systemSuffix = fullSystem.slice(ANIMATION_RULES.length).trimStart()
		const messages: ModelMessage[] = [
			...(systemInMessages
				? [
						{
							role: 'system' as const,
							content: ANIMATION_RULES,
							providerOptions: { anthropic: { cacheControl: { type: 'ephemeral' } } },
						},
						...(systemSuffix ? [{ role: 'system' as const, content: systemSuffix }] : []),
					]
				: []),
			{ role: 'user', content } as ModelMessage,
		]

		const effort = review ? ANIMATION_REVIEW_EFFORT : ANIMATION_WRITER_EFFORT
		const headers = getExtraHeaders(definition, effort)
		const started = Date.now()
		let rawUsage = { cached: 0, reasoning: 0 }

		yield* withTransientRetry(async function* (this: AgentService) {
			const result = streamText({
				model,
				...(systemInMessages ? { allowSystemInMessages: true } : { system: fullSystem }),
				messages,
				maxOutputTokens: MAX_OUTPUT_TOKENS,
				abortSignal,
				headers,
				includeRawChunks: true,
				...(definition.supportsTemperature ? { temperature: 0 } : {}),
				providerOptions: getProviderOptions(definition, effort),
			})
			rawUsage = { cached: 0, reasoning: 0 }
			for await (const part of result.fullStream) {
				if (part.type === 'raw') {
					extractRawUsage(part.rawValue, rawUsage)
					const providerError = getProviderStreamError(part.rawValue)
					if (providerError) throw new Error(providerError)
				} else if (part.type === 'text-delta') {
					yield part.text
				} else if (part.type === 'error') {
					throw part.error ?? new Error('Animation generation stream failed.')
				} else if (part.type === 'abort') {
					throw new Error('Animation generation was canceled.')
				} else if (part.type === 'finish') {
					const u = part.totalUsage
					console.log(
						`[animation] ${choose ? 'choose' : review ? 'review' : 'write'} model=${modelName} seconds=${Math.round((Date.now() - started) / 1000)} input=${u.inputTokens ?? 0} cached=${u.cachedInputTokens ?? rawUsage.cached} output=${u.outputTokens ?? 0} reasoning=${u.reasoningTokens ?? rawUsage.reasoning}`
					)
				}
			}
		}.bind(this), abortSignal)
	}

	async *stream(prompt: AgentPrompt, abortSignal?: AbortSignal): AsyncGenerator<Streaming<AgentAction>> {
		try {
			yield* withTransientRetry(() => this.streamActions(prompt, abortSignal), abortSignal)
		} catch (error: unknown) {
			console.error('Stream error:', error)
			throw error
		}
	}

	private async *streamActions(prompt: AgentPrompt, abortSignal?: AbortSignal): AsyncGenerator<Streaming<AgentAction>> {
		const modelName = getModelName(prompt)
		const missingKey = getMissingApiKeyError(modelName, this.env)
		if (missingKey) throw new Error(missingKey)

		const model = this.getModel(modelName)
		if (typeof model === 'string') {
			throw new Error('Model is a string, not a LanguageModel')
		}

		const { provider } = model
		const modelDefinition = getAgentModelDefinition(modelName)
		const usesNativeJsonSchema = ['meta', 'openai', 'chatgpt'].includes(modelDefinition.provider)
		const corePrompt = buildSystemPrompt(prompt)
		const loadedToolsPrompt = buildLoadedToolsPrompt(prompt)
		const systemPrompt = corePrompt + loadedToolsPrompt

		const systemInMessages = provider === 'anthropic.messages'
		const messages: ModelMessage[] = []
		if (systemInMessages) {
			for (const content of [corePrompt, loadedToolsPrompt].filter(Boolean)) {
				messages.push({
					role: 'system',
					content,
					providerOptions: {
						anthropic: { cacheControl: { type: 'ephemeral' } },
					},
				})
			}
		}

		const promptMessages = buildMessages(prompt, { cacheAnthropic: systemInMessages })
		messages.push(...promptMessages)

		const debugPart = prompt.debug as DebugPart | undefined
		if (debugPart) {
			if (debugPart.logSystemPrompt) {
				const promptWithoutSchema = buildSystemPrompt(prompt, { withSchema: false })
				console.log('[DEBUG] System Prompt (without schema):\n', promptWithoutSchema)
			}
			if (debugPart.logMessages) {
				console.log('[DEBUG] Messages:\n', JSON.stringify(promptMessages, null, 2))
			}
		}

		if (modelDefinition.supportsPrefill) {
			messages.push({
				role: 'assistant',
				content: '{"actions": [{"_type":',
			})
		}

		const requestedEffort = (prompt.modelName as ModelNamePart | undefined)?.reasoningEffort
		const resolvedEffort = resolveEffortLabel(modelDefinition, requestedEffort)
		const baseHeaders = getExtraHeaders(modelDefinition, requestedEffort)
		const headers =
			modelDefinition.provider === 'mistral'
				? { ...baseHeaders, [JSON_MODE_HEADER]: '1' }
				: baseHeaders
		const activeActions = prompt.mode.actionTypes.filter((type) => type !== 'unknown')

		const { fullStream } = streamText({
			model,
			...(systemInMessages ? { allowSystemInMessages: true } : { system: systemPrompt }),
			messages,
			maxOutputTokens: MAX_OUTPUT_TOKENS,
			abortSignal,
			headers,
			...(modelDefinition.supportsTemperature ? { temperature: 0 } : {}),
			providerOptions: getProviderOptions(modelDefinition, requestedEffort),
			includeRawChunks: true,
			experimental_output: usesNativeJsonSchema
				? Output.object({
						schema: jsonSchema<{ actions: AgentAction[] }>(
							buildResponseSchema(activeActions, prompt.mode.modeType, { stripDescriptions: true })
						),
					})
				: undefined,
		})

		const canForceResponseStart =
			(provider === 'anthropic.messages' || provider === 'google.generative-ai') &&
			modelDefinition.supportsPrefill
		const reader = new ActionStream(prompt.mode?.modeType ?? 'working')
		if (canForceResponseStart) {
			for (const action of reader.push('{"actions": [{"_type":')) yield action
		}

		const commentary = new Map<string, { text: string; startedAt: number }>()
		let finishReason = 'unknown'
		const lastProviderEvents: string[] = []
		const rawUsage = { cached: 0, reasoning: 0 }

		for await (const part of fullStream) {
			if (part.type === 'raw') {
				extractRawUsage(part.rawValue, rawUsage)
				lastProviderEvents.push(JSON.stringify(part.rawValue).slice(0, 300))
				if (lastProviderEvents.length > 3) lastProviderEvents.shift()
				const providerError = getProviderStreamError(part.rawValue)
				if (providerError) throw new Error(providerError)
			}
			switch (part.type) {
				case 'text-start':
					if (part.providerMetadata?.openai?.phase === 'commentary') {
						commentary.set(part.id, { text: '', startedAt: Date.now() })
					}
					break
				case 'text-delta':
					if (commentary.has(part.id)) {
						commentary.get(part.id)!.text += part.text
					} else {
						for (const action of reader.push(part.text)) yield action
					}
					break
				case 'text-end': {
					const progress = commentary.get(part.id)
					if (progress?.text && prompt.mode.actionTypes.includes('message')) {
						yield {
							_type: 'message',
							text: progress.text,
							complete: true,
							time: Date.now() - progress.startedAt,
						}
					}
					commentary.delete(part.id)
					break
				}
				case 'finish': {
					finishReason = part.finishReason
					const usage = part.totalUsage
					console.log(
						`[usage] model=${modelName} effort=${resolvedEffort} actions=${activeActions.length} groups=${prompt.mode.loadedToolGroups?.join('+') || 'none'} systemChars=${systemPrompt.length} loadedChars=${loadedToolsPrompt.length} input=${usage.inputTokens ?? '?'} cached=${usage.cachedInputTokens ?? rawUsage.cached} output=${usage.outputTokens ?? '?'} reasoning=${usage.reasoningTokens ?? rawUsage.reasoning}`
					)
					break
				}
				case 'error':
					throw (
						part.error ??
						new Error(
							`The model stream failed without a reason. Last provider events: ${lastProviderEvents.join(' | ') || 'none'}`
						)
					)
				case 'abort':
					throw new Error('Agent response was canceled.')
			}
		}

		if (finishReason !== 'stop') {
			console.error(`Agent response ended with "${finishReason}". Last provider events:`, lastProviderEvents)
		}
		reader.finish(finishReason)
	}
}

function extractRawUsage(rawValue: unknown, out: { cached: number; reasoning: number }) {
	if (!rawValue || typeof rawValue !== 'object') return
	const usage = (rawValue as { usage?: { prompt_tokens_details?: { cached_tokens?: unknown }; completion_tokens_details?: { reasoning_tokens?: unknown } } }).usage
	if (!usage) return
	if (typeof usage.prompt_tokens_details?.cached_tokens === 'number') {
		out.cached = usage.prompt_tokens_details.cached_tokens
	}
	if (typeof usage.completion_tokens_details?.reasoning_tokens === 'number') {
		out.reasoning = usage.completion_tokens_details.reasoning_tokens
	}
}

function getProviderStreamError(rawValue: unknown): string | null {
	if (!rawValue || typeof rawValue !== 'object') return null
	const event = rawValue as {
		type?: unknown
		message?: unknown
		error?: { message?: unknown }
		response?: { error?: { message?: unknown } }
	}
	if (event.type === 'error') {
		if (typeof event.error?.message === 'string') return event.error.message
		if (typeof event.message === 'string') return event.message
	}
	if (event.type === 'response.failed' && typeof event.response?.error?.message === 'string') {
		return event.response.error.message
	}
	return null
}

type StreamTextProviderOptions = NonNullable<Parameters<typeof streamText>[0]['providerOptions']>

function toGeminiThinkingLevel(effort: OpenAIReasoningEffort): GeminiThinkingLevel {
	if (effort === 'none' || effort === 'minimal' || effort === 'low') return 'low'
	if (effort === 'high' || effort === 'xhigh' || effort === 'max') return 'high'
	return 'medium'
}

function toAnthropicEffort(effort: OpenAIReasoningEffort): AnthropicEffort {
	if (effort === 'none' || effort === 'minimal' || effort === 'low') return 'low'
	if (effort === 'medium' || effort === 'high' || effort === 'xhigh' || effort === 'max') return effort
	return 'medium'
}

function resolveEffortLabel(definition: AgentModelDefinition, effort?: OpenAIReasoningEffort): string {
	switch (definition.provider) {
		case 'anthropic':
			if (definition.thinking !== 'adaptive') return 'disabled'
			return effort ? toAnthropicEffort(effort) : (definition.effort ?? 'default')
		case 'google':
			return effort ? toGeminiThinkingLevel(effort) : definition.thinkingLevel
		case 'meta':
			return '-'
		case 'mistral':
			return toMistralReasoningEffort(effort ?? definition.reasoningEffort, definition.id) ?? 'none'
		case 'openai':
		case 'chatgpt':
			return effort ?? definition.reasoningEffort
	}
}

function getExtraHeaders(
	definition: AgentModelDefinition,
	effort?: OpenAIReasoningEffort
): Record<string, string> | undefined {
	if (definition.provider !== 'mistral') return undefined
	const normalized = toMistralReasoningEffort(effort ?? definition.reasoningEffort, definition.id)
	return normalized ? { [EFFORT_HEADER]: normalized } : undefined
}

/**
 * Map a model definition's reasoning preferences to AI SDK provider options.
 */
function getProviderOptions(definition: AgentModelDefinition, effort?: OpenAIReasoningEffort): StreamTextProviderOptions {
	switch (definition.provider) {
		case 'anthropic':
			return {
				anthropic: {
					thinking: definition.thinking === 'adaptive' ? { type: 'adaptive' } : { type: 'disabled' },
					...(definition.thinking === 'adaptive'
						? { effort: effort ? toAnthropicEffort(effort) : definition.effort }
						: {}),
				} satisfies AnthropicProviderOptions,
			}
		case 'google':
			return {
				google: {
					thinkingConfig: {
						thinkingLevel: effort ? toGeminiThinkingLevel(effort) : definition.thinkingLevel,
					},
				} satisfies GoogleGenerativeAIProviderOptions,
			}
		case 'mistral':
			return {}
		case 'meta':
			return {}
		case 'openai':
		case 'chatgpt':
			return {
				openai: {
					reasoningEffort: effort ?? definition.reasoningEffort,
				} satisfies OpenAIResponsesProviderOptions,
			}
	}
}
