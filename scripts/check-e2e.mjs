#!/usr/bin/env node
/**
 * Live end-to-end verification of Easel in a real browser against a running dev server.
 *
 * Usage:
 *   npm run check:e2e -- http://127.0.0.1:5173
 *   PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/usr/bin/google-chrome E2E_SCREENSHOT_DIR=/tmp/e2e npm run check:e2e -- http://127.0.0.1:5173
 */
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

const require = createRequire(import.meta.url)

function loadPlaywright() {
	try {
		return require('playwright')
	} catch {
		const root = execSync('npm root -g').toString().trim()
		return require(path.join(root, 'playwright'))
	}
}

const baseUrl = (process.argv[2] || process.env.EASEL_URL || 'http://127.0.0.1:5173').replace(/\/$/, '')
const screenshotDir = process.env.E2E_SCREENSHOT_DIR || path.join(process.cwd(), '.e2e-screenshots')
fs.mkdirSync(screenshotDir, { recursive: true })

const results = []
function record(ok, name, detail = '') {
	results.push({ status: ok ? 'PASS' : 'FAIL', name, detail })
	console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`)
	return ok
}

async function waitForBoardReady(page) {
	await page.waitForFunction(() => Boolean(window.editor && window.agentApp), null, { timeout: 30000 })
	await page.waitForFunction(
		() => window.agentApp?.agents?.getAgents?.().length > 0,
		null,
		{ timeout: 15000 }
	)
}

async function waitForGenerationComplete(page) {
	await page.waitForFunction(
		() => {
			const agent = window.agentApp?.agents?.getAgents?.()[0]
			if (!agent) return false
			if (agent.requests?.isGenerating?.()) return false
			const frames = agent.editor?.getCurrentPageShapes?.().filter((s) => s.type === 'frame') ?? []
			for (const f of frames) {
				const status = agent.frames?.getPartStatus?.(f)
				if (status === 'filling' || status === 'queued') return false
			}
			return true
		},
		null,
		{ timeout: 240000 }
	)
}

async function submitPrompt(page, promptText) {
	const ball = page.locator('.chat-ball')
	if (await ball.isVisible().catch(() => false)) {
		await ball.click()
		await page.waitForTimeout(150)
	}

	const input = page.locator('textarea[name="input"]')
	await input.waitFor({ state: 'visible', timeout: 10000 })
	const prevHistoryLen = await page.evaluate(
		() => window.agentApp.agents.getAgents()[0].chat.getHistory().length
	)

	await input.fill(promptText)
	const submit = page.locator('.chat-input-submit')
	await submit.click()

	// Wait until history grows or generation begins
	await page.waitForFunction(
		(prev) => {
			const agent = window.agentApp?.agents?.getAgents?.()[0]
			if (!agent) return false
			return agent.requests.isGenerating() || agent.chat.getHistory().length > prev
		},
		prevHistoryLen,
		{ timeout: 20000 }
	)

	await waitForGenerationComplete(page)

	// Handle an open clarifying question once if the model chose to ask before drawing
	const choiceBtn = page.locator('.agent-ask-choices button:not([disabled])').first()
	if (await choiceBtn.isVisible().catch(() => false)) {
		const choiceText = (await choiceBtn.innerText()).trim()
		console.log(`  [info] Answering clarifying question with choice: ${choiceText}`)
		await choiceBtn.click()
		await page.waitForTimeout(300)
		await waitForGenerationComplete(page)
	}

	await page.waitForTimeout(600)

	const outcome = await page.evaluate(() => window.agentApp.agents.getAgents()[0].getOutcome())
	if (outcome?.status === 'failed') {
		throw new Error(`Agent failed: ${outcome.message}`)
	}
	return outcome
}

async function fitAndScreenshot(page, filename) {
	for (const selector of ['.chat-icon-button[title="Close"]', '.chat-icon-button[title="Close the conversation"]']) {
		const btn = page.locator(selector).first()
		if (await btn.isVisible().catch(() => false)) {
			await btn.click()
			await page.waitForTimeout(150)
		}
	}
	await page.evaluate(() => {
		const b = window.editor.getCurrentPageBounds()
		if (b) {
			window.editor.zoomToBounds(
				{ x: b.x - 40, y: b.y - 40, w: b.w + 80, h: b.h + Math.max(140, b.h * 0.16) },
				{ inset: 64, animation: { duration: 0 } }
			)
		} else {
			window.editor.zoomToFit({ animation: { duration: 0 } })
		}
	})
	await page.waitForTimeout(500)
	const outPath = path.join(screenshotDir, filename)
	await page.screenshot({ path: outPath })
	return outPath
}

async function main() {
	const { chromium } = loadPlaywright()
	const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
	const browser = await chromium.launch(executablePath ? { executablePath } : undefined)
	const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })

	const pageErrors = []
	const consoleErrors = []
	page.on('pageerror', (e) => pageErrors.push(e.message))
	page.on('console', (msg) => {
		if (msg.type() === 'error') consoleErrors.push(msg.text())
	})

	const runId = Date.now()

	try {
		// 1. Default model detection & interactive physics + math board
		await page.goto(`${baseUrl}/?board=e2e-physics-${runId}`, { waitUntil: 'load' })
		await waitForBoardReady(page)

		await page.waitForFunction(
			() => {
				const sel = document.querySelector('.chat-model-select select')
				return sel && sel.value === 'deepseek-v4-1-flash'
			},
			null,
			{ timeout: 10000 }
		).catch(() => {})

		const defaultModel = await page.evaluate(
			() => document.querySelector('.chat-model-select select')?.value ?? null
		)
		record(defaultModel === 'deepseek-v4-1-flash', 'Default model auto-selected from /config', String(defaultModel))

		await submitPrompt(
			page,
			'Explain damped harmonic oscillation with an interactive graph and equation showing how damping ratio zeta changes the response'
		)

		const physicsShapes = await page.evaluate(() =>
			window.editor.getCurrentPageShapes().map((s) => ({ id: s.id, type: s.type }))
		)
		const physicsTypes = [...new Set(physicsShapes.map((s) => s.type))]
		record(
			physicsShapes.length >= 2,
			'Test 1 (Physics) generated shapes on canvas',
			`${physicsShapes.length} shapes: ${physicsTypes.join(', ')}`
		)

		// Verify plotted graph curve and live slider update (falling back cleanly if model chose a scene)
		let curvesBefore = null
		const hasGraph = physicsTypes.includes('graph')
		if (hasGraph) {
			const graphCurveStats = await page.locator('.graph-container .graph-plot').evaluateAll((plots) =>
				plots.map((plot) => {
					const paths = Array.from(plot.querySelectorAll('svg path'))
						.map((p) => p.getAttribute('d') || '')
						.filter((d) => d.startsWith('M') && d.length > 20)
					const err = plot.querySelector('.graph-error')?.textContent?.trim() || ''
					return { count: paths.length, paths, err }
				})
			)
			const allPlotted = graphCurveStats.length > 0 && graphCurveStats.every((g) => g.count > 0)
			const errNote = graphCurveStats.map((g) => g.err).filter(Boolean).join('; ')
			record(
				allPlotted,
				'Test 1 (Graph) plotted non-empty SVG curve',
				`${graphCurveStats.map((g) => g.count).join(',')} curves${errNote ? ` (errors: ${errNote})` : ''}`
			)
			curvesBefore = graphCurveStats.flatMap((g) => g.paths)
		}

		// Exercise live slider if rendered
		const sliderCount = await page.locator('.paper-range').count()
		if (sliderCount > 0) {
			const firstSlider = page.locator('.paper-range').first()
			const { before, min, max } = await firstSlider.evaluate((el) => ({
				before: el.value,
				min: el.min,
				max: el.max,
			}))
			await firstSlider.focus()
			const key = Number(before) >= Number(max || 1) ? 'ArrowLeft' : 'ArrowRight'
			await page.keyboard.press(key)
			await page.keyboard.press(key)
			await page.keyboard.press(key)
			await page.waitForTimeout(250)
			const after = await firstSlider.evaluate((el) => el.value)
			record(after !== before, 'Test 1 parameter slider updates live value', `${before} -> ${after} (range ${min}..${max})`)

			if (hasGraph && curvesBefore && curvesBefore.length > 0) {
				const curvesAfter = await page
					.locator('.graph-container .graph-plot svg path')
					.evaluateAll((els) =>
						els.map((e) => e.getAttribute('d') || '').filter((d) => d.startsWith('M') && d.length > 20)
					)
				const changedCount = curvesBefore.filter((d, i) => d !== curvesAfter[i]).length
				const anyUpdated =
					curvesAfter.length > 0 && (changedCount > 0 || curvesAfter.length !== curvesBefore.length)
				record(
					anyUpdated,
					'Test 1 slider dynamically updates plotted curve',
					curvesAfter.length > 0 ? `${changedCount}/${curvesAfter.length} curves updated` : 'missing path'
				)
			}
		} else {
			record(false, 'Test 1 rendered interactive .paper-range slider', `shape types: ${physicsTypes.join(', ')}`)
		}

		const shot1 = await fitAndScreenshot(page, 'e2e_physics.png')
		console.log(`  [screenshot] ${shot1}`)

		// 2. Follow-up refinement (prefix cache + non-overlapping comparison diagram + Undo/Restore)
		const beforeFollowupCount = physicsShapes.length
		await submitPrompt(
			page,
			'Add a concise comparison diagram below showing underdamped, critically damped, and overdamped regimes'
		)

		const afterFollowupShapes = await page.evaluate(() =>
			window.editor.getCurrentPageShapes().map((s) => ({ id: s.id, type: s.type }))
		)
		const afterFollowupCount = afterFollowupShapes.length
		record(
			afterFollowupCount > beforeFollowupCount,
			'Test 2 (Follow-up) added comparison diagram',
			`${beforeFollowupCount} -> ${afterFollowupCount} shapes`
		)

		const shot2 = await fitAndScreenshot(page, 'e2e_followup.png')
		console.log(`  [screenshot] ${shot2}`)

		// Open expanded chat panel to verify Undo and Restore
		const ball2 = page.locator('.chat-ball')
		if (await ball2.isVisible().catch(() => false)) {
			await ball2.click()
			await page.waitForTimeout(150)
		}
		const expandBtn = page.locator('.chat-answer-more, .chat-quiet-open').first()
		if (await expandBtn.isVisible().catch(() => false)) {
			await expandBtn.click()
			await page.locator('.chat-panel:not(.chat-panel--floating)').waitFor({ state: 'visible', timeout: 5000 })
			await page.waitForTimeout(260)
		}

		const lastSection = page.locator('.chat-history-section').last()
		const initialUndoTotal = await lastSection.locator('.chat-history-change-acceptance button', { hasText: 'Undo' }).count()
		if (initialUndoTotal > 0) {
			const undoTrace = [afterFollowupCount]
			for (let step = 0; step < 10; step++) {
				const undoBtn = lastSection.locator('.chat-history-change-acceptance button', { hasText: 'Undo' })
				if ((await undoBtn.count()) === 0) break
				await undoBtn.last().click()
				await page.waitForTimeout(300)
				undoTrace.push(await page.evaluate(() => window.editor.getCurrentPageShapeIds().size))
			}
			const countAfterUndo = undoTrace.at(-1)
			const undoOk = countAfterUndo === beforeFollowupCount
			if (!undoOk) {
				const cmdSummary = await page.evaluate(() =>
					window.agentApp.agents
						.getAgents()[0]
						.commands.getHistory()
						.map((c) => ({
							type: c.type,
							origin: c.origin,
							status: c.status,
							rev: c.rev,
							passId: c.passId?.slice(0, 8),
							added: Object.keys(c.payload.added).length,
							updated: Object.keys(c.payload.updated).length,
							removed: Object.keys(c.payload.removed).length,
						}))
				)
				console.log('  [debug undo command history]', JSON.stringify(cmdSummary))
			}
			record(
				undoOk,
				'Test 2 Undo reverts follow-up passes while keeping first pass',
				`${afterFollowupCount} -> ${countAfterUndo} shapes (expected ${beforeFollowupCount}; trace: ${undoTrace.join(' -> ')})`
			)

			const restoreTrace = [countAfterUndo]
			for (let step = 0; step < 10; step++) {
				const restoreBtn = lastSection.locator('.chat-history-change-acceptance button', { hasText: 'Restore' })
				if ((await restoreBtn.count()) === 0) break
				await restoreBtn.first().click()
				await page.waitForTimeout(300)
				restoreTrace.push(await page.evaluate(() => window.editor.getCurrentPageShapeIds().size))
			}
			const countAfterRestore = restoreTrace.at(-1)
			record(
				countAfterRestore === afterFollowupCount,
				'Test 2 Restore brings follow-up passes back',
				`${countAfterUndo} -> ${countAfterRestore} shapes (expected ${afterFollowupCount}; trace: ${restoreTrace.join(' -> ')})`
			)
		} else {
			record(false, 'Test 2 Undo button visible in chat history', 'no Undo button found in last section')
		}

		// 3. General-purpose architecture pipeline diagram on a fresh board
		await page.goto(`${baseUrl}/?board=e2e-arch-${runId}`, { waitUntil: 'load' })
		await waitForBoardReady(page)

		await submitPrompt(
			page,
			'Create a clean system architecture diagram of an event-driven order processing pipeline with idempotency keys and dead-letter queue retry handling'
		)

		const archShapes = await page.evaluate(() =>
			window.editor.getCurrentPageShapes().map((s) => ({ id: s.id, type: s.type }))
		)
		const archTypes = [...new Set(archShapes.map((s) => s.type))]
		record(
			archShapes.length >= 4,
			'Test 3 (Architecture) generated system diagram',
			`${archShapes.length} shapes: ${archTypes.join(', ')}`
		)

		const shot3 = await fitAndScreenshot(page, 'e2e_architecture.png')
		console.log(`  [screenshot] ${shot3}`)

		record(pageErrors.length === 0, 'Zero uncaught page errors during E2E flow', pageErrors.slice(0, 3).join('; '))
		if (consoleErrors.length > 0) {
			console.log(`  [console.error count=${consoleErrors.length}] ${consoleErrors.slice(0, 3).join(' | ')}`)
		}
	} catch (err) {
		record(false, 'E2E run completed without fatal error', String(err?.stack || err))
	} finally {
		await browser.close()
	}

	const passed = results.filter((r) => r.status === 'PASS').length
	const failed = results.filter((r) => r.status === 'FAIL').length
	console.log(`\n${passed} passed, ${failed} failed.`)
	process.exit(failed ? 1 : 0)
}

main()
