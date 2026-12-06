import assert from 'node:assert/strict'
import test from 'node:test'
import type { Editor } from 'tldraw'
import { getAiCursor } from '../client/agent/aiCursor.ts'
import { AgentModelNameManager } from '../client/agent/managers/AgentModelNameManager.ts'
import { shouldPreserveAddedBinding } from '../client/agent/managers/BoardCommandManager.ts'
import type { TldrawAgent } from '../client/agent/TldrawAgent.ts'
import { AgentHelpers } from '../client/AgentHelpers.ts'
import { ChatHistoryPartUtil } from '../client/parts/ChatHistoryPartUtil.ts'
import { ContextItemsPartUtil } from '../client/parts/ContextItemsPartUtil.ts'
import { RealtimeTransport, TransportHandlers } from '../client/voice/transport.ts'
import { VoiceManager } from '../client/voice/VoiceManager.ts'
import { typesetText } from '../shared/format/typesetText.ts'
import {
	DEFAULT_MODEL_NAME,
	getAgentModelDefinition,
	getDefaultModelForProviders,
	isModelAvailableForConfiguredProviders,
	isValidModelName,
} from '../shared/models.ts'
import { buildResponseSchema, stripSchemaAnnotations } from '../shared/schema/buildResponseSchema.ts'
import { parseAgentAction } from '../shared/schema/parseAgentAction.ts'
import type { AgentRequest } from '../shared/types/AgentRequest.ts'
import type { ChatHistoryItem } from '../shared/types/ChatHistoryItem.ts'
import type { ContextItem } from '../shared/types/ContextItem.ts'
import type { SimpleShapeId } from '../shared/types/ids-schema.ts'
import { getConfiguredProviders, getMissingApiKeyError } from '../worker/do/AgentService.ts'
import type { Environment } from '../worker/environment.ts'

test('models registry and provider defaults prefer Mistral DeepSeek V4.1 Flash and handle fallbacks', () => {
	assert.equal(getDefaultModelForProviders(new Set(['mistral', 'openai', 'anthropic'])), 'deepseek-v4-1-flash')
	assert.equal(getDefaultModelForProviders(new Set(['openai'])), 'gpt-6.1-terra')
	assert.equal(getDefaultModelForProviders(new Set(['anthropic'])), 'claude-sonnet-5')
	assert.equal(getDefaultModelForProviders(new Set(['google'])), 'gemini-3.8-flash')
	assert.equal(getDefaultModelForProviders(new Set(['meta'])), 'muse-wonder-1.0')
	assert.equal(getDefaultModelForProviders(new Set()), DEFAULT_MODEL_NAME)

	assert.equal(isValidModelName('deepseek-v4-1-flash'), true)
	assert.equal(isValidModelName('mistral-large-4'), true)
	assert.equal(isValidModelName('zai-glm-5-4'), true)
	assert.equal(isValidModelName('nonexistent-model'), false)
	assert.equal(getAgentModelDefinition('deepseek-v4-1-flash').provider, 'mistral')
})

test('AgentService provider detection and missing API key checks report configured providers accurately', () => {
	const emptyEnv = {} as Environment
	assert.deepEqual(getConfiguredProviders(emptyEnv), [])
	assert.match(getMissingApiKeyError('deepseek-v4-1-flash', emptyEnv)!, /MISTRAL_API_KEY/)
	assert.match(getMissingApiKeyError('gpt-6.1-terra', emptyEnv)!, /OPENAI_API_KEY/)
	assert.match(getMissingApiKeyError('claude-sonnet-5', emptyEnv)!, /ANTHROPIC_API_KEY/)
	assert.match(getMissingApiKeyError('gemini-3.8-flash', emptyEnv)!, /GEMINI_API_KEY/)
	assert.match(getMissingApiKeyError('muse-wonder-1.0', emptyEnv)!, /MODEL_API_KEY/)
	assert.equal(getMissingApiKeyError('gpt-6.1-sol', emptyEnv), null)

	const mistralEnv = { MISTRAL_API_KEY: 'test-key' } as Environment
	assert.deepEqual(getConfiguredProviders(mistralEnv), ['mistral'])
	assert.equal(getMissingApiKeyError('deepseek-v4-1-flash', mistralEnv), null)
	assert.equal(getMissingApiKeyError('mistral-large-4', mistralEnv), null)
	assert.equal(getMissingApiKeyError('zai-glm-5-4', mistralEnv), null)
})

test('typesetText normalizes math subscripts cleanly while leaving snake_case identifiers intact', () => {
	assert.equal(typesetText('v_0 + a_1 t'), 'v₀ + a₁ t')
	assert.equal(typesetText('F_{net} = m a'), 'Fnet = m a')
	assert.equal(typesetText('Fₙₑₜ = m a'), 'Fnet = m a')
	assert.equal(typesetText('x₀ + v₁'), 'x₀ + v₁')
	assert.equal(typesetText('file_name and user_id'), 'file_name and user_id')
})

test('parseAgentAction validates schema-compliant actions and rejects invalid payloads', () => {
	const msg = parseAgentAction({ _type: 'message', text: 'Working through step 1.' }, 'working')
	assert.equal(msg._type, 'message')
	assert.equal((msg as { text: string }).text, 'Working through step 1.')

	const thinkAlias = parseAgentAction({ _type: 'think', thought: 'planning layout' }, 'working')
	assert.equal(thinkAlias._type, 'think')
	assert.equal((thinkAlias as { text: string }).text, 'planning layout')

	const thinkEmpty = parseAgentAction({ _type: 'think' }, 'working')
	assert.equal(thinkEmpty._type, 'think')
	assert.equal((thinkEmpty as { text: string }).text, '')

	const textCreate = parseAgentAction(
		{ _type: 'create', shape: { _type: 'text', shapeId: 't1', text: 'Title', x: 10, y: 20 } },
		'working'
	)
	assert.equal(textCreate._type, 'create')
	assert.equal((textCreate as { intent: string }).intent, '')
	assert.equal((textCreate as { shape: { color: string; anchor: string; note: string; maxWidth: null } }).shape.color, 'black')
	assert.equal((textCreate as { shape: { anchor: string } }).shape.anchor, 'top-left')
	assert.equal((textCreate as { shape: { maxWidth: null } }).shape.maxWidth, null)

	const boxUpdate = parseAgentAction(
		{ _type: 'update', update: { _type: 'rectangle', shapeId: 'b1', x: 0, y: 0, w: 100, h: 60 } },
		'working'
	)
	assert.equal((boxUpdate as { update: { fill: string; color: string; note: string } }).update.fill, 'none')
	assert.equal((boxUpdate as { update: { color: string } }).update.color, 'black')

	const wrappedGraph = parseAgentAction(
		{
			_type: 'create',
			intent: 'plot oscillation',
			shape: {
				_type: 'graph',
				shapeId: 'g1',
				x: 0,
				y: 0,
				w: 560,
				h: 360,
				functions: [{ expression: 'exp(-zeta*wn*t)*cos(wn*t)', label: 'displacement' }],
				xMin: 0,
				xMax: 10,
				yMin: -1,
				yMax: 1,
				points: [{ x: 0, y: 1 }],
			},
		},
		'working'
	)
	assert.equal(wrappedGraph._type, 'graph')
	const g = wrappedGraph as {
		intent: string
		width: number
		height: number
		functions: string[]
		labels?: string[]
		parameters: unknown[]
		points?: { label: string }[]
	}
	assert.equal(g.intent, 'plot oscillation')
	assert.equal(g.width, 560)
	assert.equal(g.height, 360)
	assert.deepEqual(g.functions, ['exp(-zeta*wn*t)*cos(wn*t)'])
	assert.deepEqual(g.labels, ['displacement'])
	assert.deepEqual(g.parameters, [])
	assert.equal(g.points?.[0].label, '')

	const diagramDefaultEdge = parseAgentAction(
		{
			_type: 'diagram',
			diagramId: 'd1',
			x: 0,
			y: 0,
			layout: 'flow',
			nodes: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }],
			edges: [{ from: 'a', to: 'b' }],
		},
		'working'
	)
	assert.equal((diagramDefaultEdge as { edges: { label: string }[] }).edges[0].label, '')

	const eqDefaultSize = parseAgentAction(
		{ _type: 'equation', shapeId: 'e1', latex: 'F = ma', x: 10, y: 20 },
		'working'
	)
	assert.equal((eqDefaultSize as { size: number }).size, 24)

	assert.throws(() => parseAgentAction({}, 'working'), /no action type/)
	assert.throws(() => parseAgentAction({ _type: 'made_up_action' }, 'working'), /Unknown agent instruction/)
	assert.throws(() => parseAgentAction({ _type: 'message', text: 123 }, 'working'), /Invalid message instruction/)
	assert.throws(
		() => parseAgentAction({ _type: 'update', update: { _type: 'rectangle', shapeId: 'b1', x: 'bad', y: 0, w: 100, h: 60 } }, 'working'),
		/Invalid update instruction/
	)
})

test('shouldPreserveAddedBinding removes bindings between pre-existing shapes unless a kept added endpoint relies on it', () => {
	assert.equal(
		shouldPreserveAddedBinding({
			fromId: 'shape:existing-arrow',
			toId: 'shape:existing-box',
			fromExists: true,
			toExists: true,
			deletingIds: new Set(),
			keptAddedShapeIds: new Set(),
		}),
		false
	)

	assert.equal(
		shouldPreserveAddedBinding({
			fromId: 'shape:new-arrow',
			toId: 'shape:existing-box',
			fromExists: true,
			toExists: true,
			deletingIds: new Set(),
			keptAddedShapeIds: new Set(['shape:new-arrow']),
		}),
		true
	)

	assert.equal(
		shouldPreserveAddedBinding({
			fromId: 'shape:new-arrow',
			toId: 'shape:deleted-box',
			fromExists: true,
			toExists: true,
			deletingIds: new Set(['shape:deleted-box']),
			keptAddedShapeIds: new Set(['shape:new-arrow']),
		}),
		false
	)

	assert.equal(
		shouldPreserveAddedBinding({
			fromId: 'shape:new-arrow',
			toId: 'shape:missing-box',
			fromExists: true,
			toExists: false,
			deletingIds: new Set(),
			keptAddedShapeIds: new Set(['shape:new-arrow']),
		}),
		false
	)
})

test('AgentModelNameManager preserves persisted ChatGPT selections while falling back unconfigured API-key models', () => {
	assert.equal(isModelAvailableForConfiguredProviders('gpt-6.1-sol', ['mistral']), true)
	assert.equal(isModelAvailableForConfiguredProviders('gpt-6.1-terra-plan', ['mistral']), true)
	assert.equal(isModelAvailableForConfiguredProviders('claude-opus-5', ['mistral']), false)
	assert.equal(isModelAvailableForConfiguredProviders('deepseek-v4-1-flash', ['mistral']), true)

	const stubAgent = {} as TldrawAgent

	// Fresh default adopts server default
	const fresh = new AgentModelNameManager(stubAgent)
	fresh.applyServerConfig({ configuredProviders: ['mistral'], defaultModel: 'deepseek-v4-1-flash' })
	assert.equal(fresh.getModelName(), 'deepseek-v4-1-flash')

	// Persisted API-key model for unconfigured provider falls back to server default
	const unconfiguredPersisted = new AgentModelNameManager(stubAgent)
	unconfiguredPersisted.setModelName('claude-opus-5', 'persisted')
	unconfiguredPersisted.applyServerConfig({ configuredProviders: ['mistral'], defaultModel: 'deepseek-v4-1-flash' })
	assert.equal(unconfiguredPersisted.getModelName(), 'deepseek-v4-1-flash')

	// Persisted ChatGPT plan selections are preserved even when API keys are configured
	for (const planModel of ['gpt-6.1-sol', 'gpt-6.1-terra-plan'] as const) {
		const chatgptPersisted = new AgentModelNameManager(stubAgent)
		chatgptPersisted.setModelName(planModel, 'persisted')
		chatgptPersisted.applyServerConfig({ configuredProviders: ['mistral'], defaultModel: 'deepseek-v4-1-flash' })
		assert.equal(chatgptPersisted.getModelName(), planModel)
	}

	// Explicit user choices are preserved regardless of configuredProviders
	const explicitUser = new AgentModelNameManager(stubAgent)
	explicitUser.setModelName('claude-opus-5', 'user')
	explicitUser.applyServerConfig({ configuredProviders: ['mistral'], defaultModel: 'deepseek-v4-1-flash' })
	assert.equal(explicitUser.getModelName(), 'claude-opus-5')
})

test('stripSchemaAnnotations and buildResponseSchema preserve property names while stripping schema prose', () => {
	const synthetic = {
		type: 'object',
		title: 'Root title',
		description: 'Root prose',
		_systemPromptCategory: 'layout',
		properties: {
			title: { type: 'string', description: 'Drop this prose', _systemPromptCategory: 'x' },
			description: { type: 'string', title: 'Drop this title prose' },
		},
		required: ['title', 'description'],
		default: { title: 'Default value', description: 'Default prose' },
	}
	const stripped = stripSchemaAnnotations(synthetic, true) as {
		title?: unknown
		description?: unknown
		_systemPromptCategory?: unknown
		properties: Record<string, Record<string, unknown>>
		required: string[]
		default: Record<string, string>
	}
	assert.equal('title' in stripped, false)
	assert.equal('description' in stripped, false)
	assert.equal('_systemPromptCategory' in stripped, false)
	assert.deepEqual(Object.keys(stripped.properties), ['title', 'description'])
	assert.equal('description' in stripped.properties.title, false)
	assert.equal('_systemPromptCategory' in stripped.properties.title, false)
	assert.equal('title' in stripped.properties.description, false)
	assert.deepEqual(stripped.required, ['title', 'description'])
	assert.deepEqual(stripped.default, { title: 'Default value', description: 'Default prose' })

	const types = ['map', 'scene', 'widget', 'render_animation', 'graph', 'diagram', 'create', 'update', 'message'] as const
	const withProse = buildResponseSchema([...types], 'working', { stripDescriptions: false })
	const noProse = buildResponseSchema([...types], 'working', { stripDescriptions: true })
	assert.ok(JSON.stringify(noProse).length < JSON.stringify(withProse).length)

	const defs = (noProse.$defs ?? {}) as Record<string, unknown>
	const resolveNode = (n: unknown): unknown => {
		if (n && typeof n === 'object' && '$ref' in n && typeof (n as { $ref: unknown }).$ref === 'string') {
			const ref = (n as { $ref: string }).$ref
			if (ref.startsWith('#/$defs/')) return defs[ref.slice('#/$defs/'.length)]
		}
		return n
	}

	const schemaNodes: Record<string, unknown>[] = []
	const mapKeys = new Set(['properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas'])
	const literalKeys = new Set(['const', 'default', 'enum', 'examples', 'required', 'dependentRequired'])
	const visit = (node: unknown) => {
		if (Array.isArray(node)) {
			for (const item of node) visit(item)
			return
		}
		if (!node || typeof node !== 'object') return
		const obj = node as Record<string, unknown>
		schemaNodes.push(obj)
		if (Array.isArray(obj.required) && obj.properties && typeof obj.properties === 'object') {
			const props = obj.properties as Record<string, unknown>
			for (const reqKey of obj.required) {
				assert.ok(typeof reqKey === 'string' && reqKey in props, `Missing required property "${String(reqKey)}"`)
			}
		}
		assert.equal('_systemPromptCategory' in obj, false)
		assert.equal('title' in obj, false)
		assert.equal('description' in obj, false)
		for (const [k, v] of Object.entries(obj)) {
			if (literalKeys.has(k)) continue
			if (mapKeys.has(k) && v && typeof v === 'object' && !Array.isArray(v)) {
				for (const child of Object.values(v)) visit(child)
			} else {
				visit(v)
			}
		}
	}
	visit(noProse)
	assert.ok(schemaNodes.length > 0)

	const actionSchema = (noProse.properties as Record<string, { items: { anyOf?: unknown[]; oneOf?: unknown[] } }>).actions.items
	const variants = (actionSchema.anyOf ?? actionSchema.oneOf ?? []).map(resolveNode) as Record<string, any>[]
	const findVariant = (typeName: string) =>
		variants.find((v) => (resolveNode(v?.properties?._type) as Record<string, any>)?.const === typeName)

	const mapVariant = findVariant('map')
	assert.ok(mapVariant, 'expected map action schema variant')
	const framesProp = resolveNode(mapVariant.properties.frames) as Record<string, any>
	const frameItems = resolveNode(framesProp.items) as Record<string, any>
	assert.ok('title' in frameItems.properties, 'map frame should keep title property')
	assert.ok('description' in frameItems.properties, 'map frame should keep description property')

	for (const actionWithTitle of ['scene', 'widget', 'render_animation'] as const) {
		const variant = findVariant(actionWithTitle)
		assert.ok(variant, `expected ${actionWithTitle} action schema variant`)
		assert.ok('title' in variant.properties, `${actionWithTitle} should keep title property`)
	}
})

test('ChatHistoryPartUtil transforms historical context items into origin-relative model coordinates without mutating chat history', async () => {
	const originalContextItems: ContextItem[] = [
		{
			type: 'shape',
			source: 'user',
			shape: {
				_type: 'rectangle',
				color: 'black',
				fill: 'solid',
				note: 'box',
				shapeId: 'geo1' as SimpleShapeId,
				x: 510.4,
				y: -240.6,
				w: 120.4,
				h: 80.6,
			},
		},
		{
			type: 'shapes',
			source: 'agent',
			shapes: [
				{
					_type: 'arrow',
					color: 'blue',
					fromId: null,
					toId: null,
					note: 'link',
					shapeId: 'arr1' as SimpleShapeId,
					x1: 600.2,
					y1: -200.7,
					x2: 700.8,
					y2: -100.3,
				},
				{
					_type: 'text',
					anchor: 'top-left',
					color: 'black',
					maxWidth: null,
					note: 'label',
					shapeId: 'txt1' as SimpleShapeId,
					text: 'Node',
					x: 525.7,
					y: -225.2,
				},
			],
		},
		{
			type: 'area',
			source: 'user',
			bounds: { x: 505.4, y: -245.6, w: 200.4, h: 150.7 },
		},
		{
			type: 'point',
			source: 'user',
			point: { x: 549.6, y: -150.4 },
		},
	]

	const history: ChatHistoryItem[] = [
		{
			type: 'prompt',
			promptSource: 'user',
			agentFacingMessage: 'Refine this region',
			userFacingMessage: 'UI-only message',
			contextItems: structuredClone(originalContextItems),
			selectedShapes: [
				{
					_type: 'note',
					color: 'yellow',
					note: 'ui-selection',
					shapeId: 'note1' as SimpleShapeId,
					x: 500,
					y: -250,
				},
			],
		},
		{
			type: 'action',
			action: {
				_type: 'message',
				text: 'Working on it.',
				complete: true,
				time: 0,
			},
			diff: {
				added: { dummy: {} as never },
				updated: {},
				removed: {},
			},
			acceptance: 'accepted',
		},
		{
			type: 'continuation',
			data: [],
		},
	]

	const fakeAgent = {
		editor: {} as Editor,
		chatOrigin: { getOrigin: () => ({ x: 500, y: -250 }) },
		chat: { getHistory: () => history },
	} as unknown as TldrawAgent

	const request: AgentRequest = {
		agentMessages: ['Follow up'],
		userMessages: ['Follow up'],
		bounds: { x: 500, y: -250, w: 400, h: 300 },
		data: [],
		source: 'user',
		contextItems: structuredClone(originalContextItems),
	}

	const historyPart = await new ChatHistoryPartUtil(fakeAgent).getPart(request, new AgentHelpers(fakeAgent))
	const contextPart = new ContextItemsPartUtil(fakeAgent).getPart(
		{ ...request, contextItems: structuredClone(originalContextItems) },
		new AgentHelpers(fakeAgent)
	)

	assert.equal(historyPart.type, 'chatHistory')
	// Empty continuation is dropped; prompt + action remain.
	assert.equal(historyPart.history.length, 2)
	const promptPart = historyPart.history[0]
	assert.equal(promptPart.type, 'prompt')
	if (promptPart.type !== 'prompt') throw new Error('Expected prompt history item')

	assert.equal(promptPart.userFacingMessage, null)
	assert.deepEqual(promptPart.selectedShapes, [])
	assert.deepEqual(promptPart.contextItems, contextPart.items)
	assert.deepEqual(promptPart.contextItems[0], {
		type: 'shape',
		source: 'user',
		shape: {
			_type: 'rectangle',
			color: 'black',
			fill: 'solid',
			note: 'box',
			shapeId: 'geo1',
			x: 10,
			y: 9,
			w: 120,
			h: 81,
		},
	})
	assert.deepEqual(promptPart.contextItems[2], {
		type: 'area',
		source: 'user',
		bounds: { x: 5, y: 4, w: 200, h: 151 },
	})
	assert.deepEqual(promptPart.contextItems[3], {
		type: 'point',
		source: 'user',
		point: { x: 50, y: 100 },
	})

	const actionPart = historyPart.history[1]
	assert.equal(actionPart.type, 'action')
	if (actionPart.type !== 'action') throw new Error('Expected action history item')
	assert.deepEqual(actionPart.diff, { added: {}, updated: {}, removed: {} })

	// Original chat history stays untouched in page coordinates for UI tags.
	assert.equal(history[0].type, 'prompt')
	if (history[0].type !== 'prompt') throw new Error('Expected prompt item')
	assert.deepEqual(history[0].contextItems, originalContextItems)
})

test('VoiceManager.start exposes microphone errors instead of turning into off when failed transport close fires onClose', async () => {
	const originalFetch = globalThis.fetch
	globalThis.fetch = (async () =>
		new Response(JSON.stringify({ key: 'test-ephemeral-key' }), {
			status: 200,
			headers: { 'Content-Type': 'application/json' },
		})) as typeof fetch

	const makeMockTransport = (
		kind: 'webrtc' | 'websocket',
		handlers: TransportHandlers,
		connectImpl: () => Promise<void>
	) => {
		let closed = false
		const state = { closeCount: 0 }
		const transport: RealtimeTransport = {
			kind,
			connect: connectImpl,
			send() {},
			setMicOpen() {},
			stopPlayback: () => ({ itemId: null, playedMs: 0 }),
			discardResponse() {},
			itemStartedAt: () => null,
			isPlaying: () => false,
			close() {
				if (closed) return
				closed = true
				state.closeCount++
				handlers.onClose()
			},
		}
		return { transport, state }
	}

	const editorsToClean: Editor[] = []
	try {
		// Sub-case A: NotAllowedError synchronously triggers onClose during cleanup
		{
			const editor = { on() {}, off() {} } as unknown as Editor
			editorsToClean.push(editor)
			let attempts = 0
			let closeState = { closeCount: 0 }
			const voice = new VoiceManager({ editor } as unknown as TldrawAgent, {
				createTransport: (kind, handlers) => {
					attempts++
					const mock = makeMockTransport(kind, handlers, async () => {
						throw new DOMException('Permission denied', 'NotAllowedError')
					})
					closeState = mock.state
					return mock.transport
				},
			})

			try {
				await voice.start('push')
				assert.equal(attempts, 1)
				assert.equal(closeState.closeCount, 1)
				assert.equal(voice.isOn(), false)
				assert.equal(voice.$status.get(), 'error')
				assert.equal(voice.$error.get(), 'Microphone blocked')
			} finally {
				voice.dispose()
			}
		}

		// Sub-case B: NotFoundError exposes 'No microphone found'
		{
			const editor = { on() {}, off() {} } as unknown as Editor
			editorsToClean.push(editor)
			let attempts = 0
			let closeState = { closeCount: 0 }
			const voice = new VoiceManager({ editor } as unknown as TldrawAgent, {
				createTransport: (kind, handlers) => {
					attempts++
					const mock = makeMockTransport(kind, handlers, async () => {
						throw new DOMException('No audio input device', 'NotFoundError')
					})
					closeState = mock.state
					return mock.transport
				},
			})

			try {
				await voice.start('handsfree')
				assert.equal(attempts, 1)
				assert.equal(closeState.closeCount, 1)
				assert.equal(voice.isOn(), false)
				assert.equal(voice.$status.get(), 'error')
				assert.equal(voice.$error.get(), 'No microphone found')
			} finally {
				voice.dispose()
			}
		}

		// Sub-case C: Explicit user stop() mid-connect still resolves to 'off' with null error
		{
			const editor = { on() {}, off() {} } as unknown as Editor
			editorsToClean.push(editor)
			let rejectConnect!: (error: unknown) => void
			let signalEntered!: () => void
			const enteredConnect = new Promise<void>((resolve) => {
				signalEntered = resolve
			})
			let closeState = { closeCount: 0 }
			const voice = new VoiceManager({ editor } as unknown as TldrawAgent, {
				createTransport: (kind, handlers) => {
					const mock = makeMockTransport(
						kind,
						handlers,
						() =>
							new Promise<void>((_resolve, reject) => {
								rejectConnect = reject
								signalEntered()
							})
					)
					closeState = mock.state
					return mock.transport
				},
			})

			try {
				const startPromise = voice.start('push')
				await enteredConnect
				voice.stop()
				assert.equal(closeState.closeCount, 1)
				rejectConnect(new DOMException('Permission denied', 'NotAllowedError'))
				await startPromise
				assert.equal(voice.isOn(), false)
				assert.equal(voice.$status.get(), 'off')
				assert.equal(voice.$error.get(), null)
			} finally {
				voice.dispose()
			}
		}
	} finally {
		for (const editor of editorsToClean) {
			getAiCursor(editor).hideAfter(0)
		}
		await new Promise((resolve) => setTimeout(resolve, 10))
		globalThis.fetch = originalFetch
	}
})


