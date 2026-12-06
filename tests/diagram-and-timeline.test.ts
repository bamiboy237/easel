import assert from 'node:assert/strict'
import test from 'node:test'
import { diagramProblems } from '../client/shapes/diagram/checks.ts'
import { layoutFlow, layoutMap, LayoutNode, treeOf } from '../client/shapes/diagram/layout.ts'
import { groupInks, isDatedChain, splitEvents } from '../client/shapes/diagram/timeline.ts'

test('layoutFlow and layoutMap handle empty, single, disconnected, and cyclic graphs with finite outputs', () => {
	assert.deepEqual(layoutFlow([], []), [])
	assert.deepEqual(layoutMap([], []), [])

	const single: LayoutNode[] = [{ id: 'a', w: 120, h: 60, x: 50, y: 50 }]
	assert.deepEqual(layoutFlow(single, []), [])
	assert.equal(single[0].x, 0)
	assert.equal(single[0].y, 0)

	const disconnected: LayoutNode[] = [
		{ id: 'a', w: 100, h: 50, x: 0, y: 0 },
		{ id: 'b', w: 100, h: 50, x: 0, y: 0 },
		{ id: 'c', w: 100, h: 50, x: 0, y: 0 },
	]
	const edges = [{ from: 'a', to: 'b', labelW: 40, labelH: 18, label: 'next' }]
	const flowBends = layoutFlow(disconnected, edges)
	assert.equal(flowBends.length, 1)
	assert.ok(Number.isFinite(flowBends[0]))
	for (const n of disconnected) assert.ok(Number.isFinite(n.x) && Number.isFinite(n.y))

	const cyclic: LayoutNode[] = [
		{ id: 'a', w: 110, h: 50, x: 0, y: 0 },
		{ id: 'b', w: 110, h: 50, x: 0, y: 0 },
		{ id: 'c', w: 110, h: 50, x: 0, y: 0 },
	]
	const cycleEdges = [
		{ from: 'a', to: 'b', labelW: 30, labelH: 16 },
		{ from: 'b', to: 'c', labelW: 30, labelH: 16 },
		{ from: 'c', to: 'a', labelW: 30, labelH: 16 },
	]
	const mapBends = layoutMap(cyclic, cycleEdges)
	assert.equal(mapBends.length, 3)
	for (const b of mapBends) assert.ok(Number.isFinite(b))
	for (const n of cyclic) assert.ok(Number.isFinite(n.x) && Number.isFinite(n.y))
})

test('treeOf identifies rooted trees and rejects disconnected graphs and cycles', () => {
	const tree = treeOf(
		['root', 'c1', 'c2', 'g1'],
		[
			{ from: 'root', to: 'c1' },
			{ from: 'root', to: 'c2' },
			{ from: 'c1', to: 'g1' },
		]
	)
	assert.ok(tree !== null)
	assert.equal(tree.root, 'root')
	assert.equal(tree.depth.get('g1'), 2)

	// Disconnected pair of components with 4 nodes and 3 edges cannot form a single tree
	assert.equal(
		treeOf(
			['a', 'b', 'c', 'd'],
			[
				{ from: 'a', to: 'b' },
				{ from: 'b', to: 'a' },
				{ from: 'c', to: 'd' },
			]
		),
		null
	)

	// Converging multi-root directed tree (leaves point into root)
	assert.equal(
		treeOf(
			['root', 'c1', 'c2', 'c3'],
			[
				{ from: 'c1', to: 'root' },
				{ from: 'c2', to: 'root' },
				{ from: 'c3', to: 'root' },
			]
		),
		null
	)
})

test('diagramProblems flags dead ends off cycles in map layout and allows external inputs', () => {
	const nodes = [
		{ id: 'sun', label: 'Sunlight' },
		{ id: 'a', label: 'Evaporation' },
		{ id: 'b', label: 'Clouds' },
		{ id: 'c', label: 'Oceans' },
		{ id: 'dead', label: 'Groundwater' },
	]
	const edges = [
		{ from: 'sun', to: 'a' },
		{ from: 'a', to: 'b' },
		{ from: 'b', to: 'c' },
		{ from: 'c', to: 'a' },
		{ from: 'b', to: 'dead' },
	]
	const problems = diagramProblems('map', nodes, edges)
	assert.equal(problems.length, 1)
	assert.match(problems[0], /Groundwater/)
	assert.deepEqual(diagramProblems('flow', nodes, edges), [])
})

test('timeline parsing detects BCE/range/US dates, assigns group inks, sorts chronologically, and rejects numbered lists', () => {
	const inks = groupInks(['U.S.', 'USSR'])
	assert.equal(inks.get('U.S.'), 'blue')
	assert.equal(inks.get('USSR'), 'red')
	assert.equal(groupInks(['U.S.S.R.', 'Other'], ['green', 'blue']).get('U.S.S.R.'), 'green')

	assert.equal(
		isDatedChain(
			['12000 BCE: Holocene begins', '44 BCE: Ides of March', '1939-45: World War II', 'Dec 1944-Jan 1945: Battle'],
			[
				{ from: '1', to: '2', label: '' },
				{ from: '2', to: '3', label: '' },
				{ from: '3', to: '4', label: '' },
			],
			['1', '2', '3', '4']
		),
		true
	)

	assert.equal(
		isDatedChain(
			['1: Intro', '2: Setup', '3: Demo', '4: Close'],
			[
				{ from: '1', to: '2', label: '' },
				{ from: '2', to: '3', label: '' },
				{ from: '3', to: '4', label: '' },
			],
			['1', '2', '3', '4']
		),
		false
	)

	const sorted = splitEvents([
		{ id: 'e3', label: '1939-45: War years' },
		{ id: 'e1', label: '12000 BCE: Early settlements' },
		{ id: 'e2', label: '44 BCE: Roman Republic crisis' },
		{ id: 'e4', label: 'Jul 4, 1776: Declaration' },
	])
	assert.deepEqual(
		sorted.map((e) => e.id),
		['e1', 'e2', 'e4', 'e3']
	)
})
