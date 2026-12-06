import assert from 'node:assert/strict'
import test from 'node:test'
import { compileExpression, expressionNames, normalizeGraphFunctionExpression } from '../client/shapes/math/expression.ts'
import { sampleStroke, Vec } from '../client/shapes/scene/labels.ts'
import { stateAt, SteppedSystem } from '../client/shapes/scene/stepped.ts'

test('compileExpression and expressionNames evaluate arithmetic, logic, NaN truthiness, and reject invalid input', () => {
	assert.equal(compileExpression('2^3 + -1')({}), 7)
	assert.equal(compileExpression('a(x + 1)')({ a: 3, x: 4 }), 15)
	assert.equal(compileExpression('clamp(x, 0, 10)')({ x: 15 }), 10)
	assert.ok(Math.abs(compileExpression('sin(deg(30))')({}) - 0.5) < 1e-12)
	assert.equal(compileExpression('min(4, 2, 9) + max(1, 5)')({}), 7)

	// NaN must behave as falsy across if, and, or, not
	assert.equal(compileExpression('if(0/0, 10, 20)')({}), 20)
	assert.equal(compileExpression('not(0/0)')({}), 1)
	assert.equal(compileExpression('(0/0) and 1')({}), 0)
	assert.equal(compileExpression('(0/0) or 1')({}), 1)
	assert.equal(compileExpression('1 / 0')({}), Infinity)

	assert.deepEqual(expressionNames('sin(pi * t) + a * cos(w * t + phi)').sort(), ['a', 'phi', 't', 'w'])
	assert.ok(Number.isNaN(compileExpression('toString')({})))

	assert.throws(() => compileExpression('sin(1'))
	assert.throws(() => compileExpression('2 +'))
	assert.throws(() => compileExpression(''))
})

test('stateAt integrates ODEs accurately, scrubs deterministically, and respects rising-edge and stop events', () => {
	const oscillator: SteppedSystem = {
		variables: [
			{ name: 'x', init: '1', rate: 'v' },
			{ name: 'v', init: '0', rate: '-x' },
		],
		events: [],
		withLets: (scope) => scope,
	}
	const key = {}
	const tTarget = 1.5
	const forward = stateAt(oscillator, {}, tTarget, key)
	assert.equal(forward.stoppedAt, null)
	assert.ok(Math.abs(forward.state.x - Math.cos(tTarget)) < 1e-5)
	assert.ok(Math.abs(forward.state.v + Math.sin(tTarget)) < 1e-5)

	// Scrubbing forward then back to earlier t must produce bit-identical state
	stateAt(oscillator, {}, 4.0, key)
	const scrubbed = stateAt(oscillator, {}, tTarget, key)
	assert.equal(scrubbed.state.x, forward.state.x)
	assert.equal(scrubbed.state.v, forward.state.v)

	// Rising edge event + NaN event ignored + stop event halts integration
	let triggerCount = 0
	const baseSystem: SteppedSystem = {
		variables: [{ name: 'h', init: '1', rate: '-1' }],
		events: [
			{ id: 'nan_evt', when: '0/0', set: { h: '999' }, stop: true },
			{
				id: 'hit',
				when: 'h <= 0',
				set: { h: '0' },
				stop: true,
			},
		],
		withLets: (scope) => {
			if (scope.h === 0) triggerCount++
			return scope
		},
	}
	const stopKey = {}
	const stopped = stateAt(baseSystem, {}, 2.5, stopKey)
	assert.ok(stopped.stoppedAt !== null)
	assert.ok(Math.abs(stopped.stoppedAt - 1) < 0.01)
	assert.equal(stopped.state.h, 0)
	assert.ok(triggerCount >= 1)
})

test('sampleStroke adaptively downsamples dense polylines and ignores non-finite points', () => {
	const dense: Vec[] = Array.from({ length: 2000 }, (_, i) => [i, Math.sin(i * 0.01)])
	const sampled = sampleStroke(dense, 0.01, 6)
	assert.ok(sampled.length > 0)
	assert.ok(sampled.length <= 400)
	for (const [x, y] of sampled) {
		assert.ok(Number.isFinite(x) && Number.isFinite(y))
	}

	const withGaps: Vec[] = [
		[0, 0],
		[10, 0],
		[NaN, 5],
		[Infinity, 0],
		[20, 0],
		[30, 0],
	]
	const clean = sampleStroke(withGaps, 0.1, 6)
	assert.ok(clean.length >= 2)
	for (const [x, y] of clean) {
		assert.ok(Number.isFinite(x) && Number.isFinite(y))
	}
})

test('normalizeGraphFunctionExpression normalizes LHS, Unicode math, and independent variables cleanly', () => {
	assert.equal(
		normalizeGraphFunctionExpression('x(t) = exp(−ζ·ω*t)·cos(ω*sqrt(1 - ζ²)*t)', ['zeta', 'omega']),
		'exp(-zeta*omega*x)*cos(omega*sqrt(1 - zeta^2)*x)'
	)
	assert.equal(
		normalizeGraphFunctionExpression('y = 2t + 1', [], 't (s)'),
		'2x + 1'
	)
	assert.equal(
		normalizeGraphFunctionExpression('tan(t) + 1e-3', [], 't (s)'),
		'tan(x) + 1e-3'
	)
	assert.equal(
		normalizeGraphFunctionExpression('x == 1', []),
		'x == 1'
	)
	assert.equal(
		normalizeGraphFunctionExpression('exp(-z*x)', ['a']),
		'exp(-z*x)'
	)
})

