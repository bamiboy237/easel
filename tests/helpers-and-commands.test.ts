import assert from 'node:assert/strict'
import test from 'node:test'
import { typesetText } from '../shared/format/typesetText.ts'
import {
	DEFAULT_MODEL_NAME,
	getAgentModelDefinition,
	getDefaultModelForProviders,
	isValidModelName,
} from '../shared/models.ts'
import { parseAgentAction } from '../shared/schema/parseAgentAction.ts'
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

	assert.throws(() => parseAgentAction({}, 'working'), /no action type/)
	assert.throws(() => parseAgentAction({ _type: 'made_up_action' }, 'working'), /Unknown agent instruction/)
	assert.throws(() => parseAgentAction({ _type: 'message', text: 123 }, 'working'), /Invalid message instruction/)
})
