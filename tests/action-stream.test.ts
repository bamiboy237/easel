import assert from 'node:assert/strict'
import test from 'node:test'
import { ActionStream } from '../worker/do/ActionStream.ts'
import { closeAndParseJson } from '../worker/do/closeAndParseJson.ts'
import { isTransientModelError, withTransientRetry } from '../worker/do/retry.ts'

test('closeAndParseJson recovers partial strings, escapes, containers, and trailing tokens', () => {
	assert.deepEqual(closeAndParseJson('{"a":"hello'), { a: 'hello' })
	assert.deepEqual(closeAndParseJson('{"a":"hi\\'), { a: 'hi' })
	assert.deepEqual(closeAndParseJson('{"a":"hi\\u12'), { a: 'hi' })
	assert.deepEqual(closeAndParseJson('{"a":1,"b":2,'), { a: 1, b: 2 })
	assert.deepEqual(closeAndParseJson('{"a":'), { a: null })
	assert.deepEqual(closeAndParseJson('{"a":1,"danglingKey"'), { a: 1 })
	assert.deepEqual(closeAndParseJson('{"ok":tru'), { ok: null })
	assert.deepEqual(closeAndParseJson('{"ok":fals'), { ok: null })
	assert.deepEqual(closeAndParseJson('{"ok":nul'), { ok: null })
	assert.deepEqual(closeAndParseJson('{"n":-12.'), { n: null })
	assert.deepEqual(closeAndParseJson('{"n":1e+'), { n: null })
	assert.deepEqual(closeAndParseJson('[1, 2, tru'), [1, 2])
	assert.deepEqual(closeAndParseJson('{"items":[{"x":1'), { items: [{ x: 1 }] })
})

test('ActionStream parses multi-action streams across arbitrary chunks and markdown fences', () => {
	const payload =
		'```json\n' +
		JSON.stringify({
			actions: [
				{ _type: 'message', text: 'First step {with braces}' },
				{ _type: 'ask', question: 'Which layout?', choices: ['Flow', 'Map'] },
			],
		}) +
		'\n```\n'

	const stream = new ActionStream('working')
	const emitted = []
	for (const ch of payload) {
		for (const action of stream.push(ch)) {
			emitted.push(action)
		}
	}

	const completed = emitted.filter((a) => a.complete)
	assert.equal(completed.length, 2)
	assert.deepEqual(
		completed.map((a) => a._type),
		['message', 'ask']
	)
	assert.equal((completed[0] as { text: string }).text, 'First step {with braces}')
	assert.deepEqual((completed[1] as { choices: string[] }).choices, ['Flow', 'Map'])
})

test('ActionStream emits throttled partial preview actions before closing brace', async () => {
	const stream = new ActionStream('working')
	const partials = []
	partials.push(...stream.push('{"actions":[{"_type":"message","text":"hel'))
	await new Promise((r) => setTimeout(r, 70))
	partials.push(...stream.push('lo world'))
	partials.push(...stream.push('"}]}'))

	assert.ok(partials.some((a) => !a.complete && a._type === 'message'))
	const done = partials.filter((a) => a.complete)
	assert.equal(done.length, 1)
	assert.equal((done[0] as { text: string }).text, 'hello world')
})

test('ActionStream rejects malformed envelopes, separators, brackets, and trailing garbage', () => {
	assert.throws(() => [...new ActionStream('working').push('{"other":[]}')], /actions array/)
	assert.throws(
		() => [...new ActionStream('working').push('{"actions":[{"_type":"message","text":"a"} {"_type":"message","text":"b"}]}')],
		/separator/
	)
	assert.throws(() => [...new ActionStream('working').push('{"actions":[}')], /Invalid JSON/)
	assert.throws(() => [...new ActionStream('working').push('{"actions":[]} trailing')], /Unexpected content/)
})

test('isTransientModelError and withTransientRetry classify errors, retry before yield, and honor AbortSignal', async () => {
	for (const status of [408, 429, 502, 503, 504, 529]) {
		assert.equal(isTransientModelError({ statusCode: status }), true)
	}
	for (const msg of ['ECONNRESET', 'ETIMEDOUT', 'rate limit exceeded', 'upstream overloaded', 'fetch failed']) {
		assert.equal(isTransientModelError(new Error(msg)), true)
	}
	assert.equal(isTransientModelError(new DOMException('Aborted', 'AbortError')), false)
	for (const status of [400, 401, 403, 404]) {
		assert.equal(isTransientModelError({ statusCode: status }), false)
	}

	let calls = 0
	const recovered: string[] = []
	for await (const chunk of withTransientRetry(async function* () {
		calls++
		if (calls < 3) {
			throw Object.assign(new Error('rate limit'), {
				statusCode: 429,
				headers: { 'retry-after': '0.01' },
			})
		}
		yield 'ok'
	})) {
		recovered.push(chunk)
	}
	assert.equal(calls, 3)
	assert.deepEqual(recovered, ['ok'])

	let partialCalls = 0
	await assert.rejects(async () => {
		for await (const _ of withTransientRetry(async function* () {
			partialCalls++
			yield 'first'
			throw Object.assign(new Error('503'), { statusCode: 503, headers: { 'retry-after': '0.01' } })
		})) {
			// consume
		}
	})
	assert.equal(partialCalls, 1)

	const ac = new AbortController()
	setTimeout(() => ac.abort(), 15)
	await assert.rejects(
		async () => {
			for await (const _ of withTransientRetry(async function* () {
				throw Object.assign(new Error('503'), { statusCode: 503, headers: { 'retry-after': '10' } })
			}, ac.signal)) {
				// consume
			}
		},
		(err: Error) => err.name === 'AbortError'
	)
})

test('ActionStream skips isolated invalid actions while preserving comma rules and fails when zero survive', () => {
	const mixed = new ActionStream('working')
	const payload = JSON.stringify({
		actions: [
			{ _type: 'message', text: 123 },
			{},
			{ _type: 'message', text: 'recovered' },
		],
	})
	const emitted = [...mixed.push(payload)]
	assert.doesNotThrow(() => mixed.finish('stop'))
	const completed = emitted.filter((a) => a.complete)
	assert.equal(completed.length, 1)
	assert.equal((completed[0] as { text: string }).text, 'recovered')

	assert.throws(
		() => [...new ActionStream('working').push('{"actions":[{"_type":"message","text":123} {"_type":"message","text":"recovered"}]}')],
		/separator/
	)

	const allInvalid = new ActionStream('working')
	const yielded = [...allInvalid.push('{"actions":[{"_type":"message","text":123}]}')]
	assert.equal(yielded.length, 0)
	assert.throws(() => allInvalid.finish('stop'))
})

test('ActionStream accepts bare single-action JSON objects and rejects non-action objects', () => {
	const bareSimple = new ActionStream('working')
	const simpleOut = [
		...bareSimple.push('{"_type":"setMyView","intent":"zoom","x":0,"y":0,"w":800,"h":600}'),
	]
	assert.doesNotThrow(() => bareSimple.finish('stop'))
	assert.equal(simpleOut.length, 1)
	assert.equal(simpleOut[0]._type, 'setMyView')

	const bareWithArrays = new ActionStream('working')
	const arrayOut = [
		...bareWithArrays.push('```json\n{"_type":"ask","question":"Layout?","choices":["Flow","Map"]}\n```'),
	]
	assert.doesNotThrow(() => bareWithArrays.finish('stop'))
	assert.equal(arrayOut.length, 1)
	assert.equal(arrayOut[0]._type, 'ask')

	const bareInvalid = new ActionStream('working')
	const invalidOut = [...bareInvalid.push('{"_type":"message","text":123}')]
	assert.equal(invalidOut.length, 0)
	assert.throws(() => bareInvalid.finish('stop'), /Invalid message instruction/)

	assert.throws(() => [...new ActionStream('working').push('{"other":[]}')], /actions array/)
	assert.throws(() => [...new ActionStream('working').push('{"other":1}')], /actions array/)
})


