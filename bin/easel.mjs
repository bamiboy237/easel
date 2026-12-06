#!/usr/bin/env node

import { execFile, spawn } from 'node:child_process'
import { chmodSync, existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline/promises'
import { fileURLToPath } from 'node:url'
import {
	KNOWN_API_KEY_VARS,
	detectProvidersFromVars,
	mergeEnvIntoDevVars,
	parseCliArgs,
	parseDevVars,
	resolveDefaultModel,
} from './easel-lib.mjs'

const REAL_SCRIPT = realpathSync(fileURLToPath(import.meta.url))
const ROOT_DIR = path.resolve(path.dirname(REAL_SCRIPT), '..')
const DEV_VARS_PATH = path.join(ROOT_DIR, '.dev.vars')
const CHATGPT_CREDS_PATH = path.join(os.homedir(), '.config', 'easel', 'chatgpt-credentials.json')

const PROVIDER_SETUP_CHOICES = [
	{ label: 'Mistral (DeepSeek V4.1 / Mistral Large 4 via MISTRAL_API_KEY)', envVar: 'MISTRAL_API_KEY' },
	{ label: 'OpenAI (GPT-6.1 via OPENAI_API_KEY)', envVar: 'OPENAI_API_KEY' },
	{ label: 'Anthropic (Claude Sonnet 5 via ANTHROPIC_API_KEY)', envVar: 'ANTHROPIC_API_KEY' },
	{ label: 'Google (Gemini 3.8 via GEMINI_API_KEY)', envVar: 'GEMINI_API_KEY' },
	{ label: 'Meta / OpenRouter (Muse via MODEL_API_KEY)', envVar: 'MODEL_API_KEY' },
]

function readVersion() {
	try {
		const pkg = JSON.parse(readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'))
		return pkg.version || '0.0.0'
	} catch {
		return '0.0.0'
	}
}

function printHelp() {
	process.stdout.write(`easel v${readVersion()} - visual AI whiteboard

Usage:
  easel [command] [options]

Commands:
  dev        Sync keys, start render server and Vite app (default)
  setup      Configure API keys in .dev.vars interactively
  doctor     Verify Node.js, dependencies, providers, and Manim
  help       Show this help text
  version    Print Easel version

Options:
  --port <n>         App dev server port (default: 5173)
  --render-port <n>  Manim render server port (default: 8790)
  --host <addr>      App bind address (default: 127.0.0.1)
  --open             Open browser once ready (default when GUI display exists)
  --no-open          Do not open a browser window
  --no-render        Skip starting the local Manim render server
  --chatgpt          Also start the ChatGPT OAuth helper on port 8788
  --no-chatgpt       Do not start the ChatGPT OAuth helper
  --no-setup         Skip interactive setup prompts and env-to-.dev.vars sync
  -h, --help         Show this help text
  -v, --version      Print Easel version
`)
}

function loadMergedVars({ persistSync }) {
	const existing = existsSync(DEV_VARS_PATH) ? readFileSync(DEV_VARS_PATH, 'utf8') : ''
	const merged = mergeEnvIntoDevVars(existing, process.env)
	if (persistSync && merged.changed) {
		writeFileSync(DEV_VARS_PATH, merged.content, { encoding: 'utf8', mode: 0o600 })
		chmodSync(DEV_VARS_PATH, 0o600)
	}
	return merged
}

function upsertDevVar(key, value) {
	const existing = existsSync(DEV_VARS_PATH) ? readFileSync(DEV_VARS_PATH, 'utf8') : ''
	const lines = existing ? existing.split(/\r?\n/) : []
	let replaced = false
	const nextLines = lines
		.map((line) => {
			const trimmed = line.trim()
			if (trimmed && !trimmed.startsWith('#')) {
				const eq = trimmed.indexOf('=')
				if (eq > 0 && trimmed.slice(0, eq).trim() === key) {
					replaced = true
					return `${key}=${value}`
				}
			}
			return line
		})
		.filter((line, idx, arr) => !(idx === arr.length - 1 && line === ''))
	if (!replaced) {
		nextLines.push(`${key}=${value}`)
	}
	writeFileSync(DEV_VARS_PATH, `${nextLines.join('\n')}\n`, { encoding: 'utf8', mode: 0o600 })
	chmodSync(DEV_VARS_PATH, 0o600)
}

function checkCmdVersion(cmd, args) {
	return new Promise((resolve) => {
		execFile(cmd, args, { cwd: ROOT_DIR, timeout: 4000 }, (err, stdout, stderr) => {
			if (err) {
				resolve({ ok: false, output: (stderr || stdout || err.message || '').trim() })
				return
			}
			const text = `${stdout || ''}\n${stderr || ''}`.trim().split(/\r?\n/)[0] || ''
			resolve({ ok: true, output: text })
		})
	})
}

async function runSetup() {
	const { vars } = loadMergedVars({ persistSync: true })
	const configured = detectProvidersFromVars(vars)
	process.stdout.write(`easel setup (${ROOT_DIR})\n`)
	if (configured.length > 0) {
		const presentKeys = KNOWN_API_KEY_VARS.filter((k) => Boolean(vars[k]))
		process.stdout.write(`Configured keys: ${presentKeys.join(', ')}\n`)
	}

	if (!process.stdin.isTTY || !process.stdout.isTTY) {
		process.stdout.write('Non-interactive terminal detected; synced environment variables into .dev.vars.\n')
		return 0
	}

	const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
	try {
		process.stdout.write('\nSelect a provider to configure (or press Enter to keep current config):\n')
		PROVIDER_SETUP_CHOICES.forEach((choice, i) => {
			const mark = vars[choice.envVar] ? ' [configured]' : ''
			process.stdout.write(`  ${i + 1}. ${choice.label}${mark}\n`)
		})
		const answer = (await rl.question('Provider [1-5, Enter to skip]: ')).trim()
		if (!answer) {
			return 0
		}
		const index = Number(answer) - 1
		if (!Number.isInteger(index) || index < 0 || index >= PROVIDER_SETUP_CHOICES.length) {
			process.stderr.write(`Invalid selection: ${answer}\n`)
			return 1
		}
		const selected = PROVIDER_SETUP_CHOICES[index]
		const keyVal = (await rl.question(`Enter ${selected.envVar}: `)).trim()
		if (!keyVal) {
			process.stdout.write('No key entered; keeping existing .dev.vars unchanged.\n')
			return 0
		}
		upsertDevVar(selected.envVar, keyVal)
		process.stdout.write(`Saved ${selected.envVar} to .dev.vars (mode 0600).\n`)
		return 0
	} finally {
		rl.close()
	}
}

async function runDoctor() {
	const lines = []
	let hasFatal = false

	const nodeMajor = Number(process.versions.node.split('.')[0])
	if (nodeMajor >= 22) {
		lines.push(`[ok]   node ${process.versions.node} (>= 22 required)`)
	} else {
		lines.push(`[fail] node ${process.versions.node} (< 22)`)
		hasFatal = true
	}

	const npmCheck = await checkCmdVersion('npm', ['--version'])
	lines.push(npmCheck.ok ? `[ok]   npm ${npmCheck.output}` : `[fail] npm missing (${npmCheck.output})`)
	if (!npmCheck.ok) hasFatal = true

	const viteBin = path.join(ROOT_DIR, 'node_modules', 'vite', 'bin', 'vite.js')
	if (existsSync(viteBin)) {
		lines.push('[ok]   dependencies installed (vite ready)')
	} else {
		lines.push('[fail] node_modules missing -- run npm install or ./scripts/install.sh')
		hasFatal = true
	}

	const rawVars = existsSync(DEV_VARS_PATH) ? parseDevVars(readFileSync(DEV_VARS_PATH, 'utf8')) : {}
	const effectiveVars = { ...rawVars }
	for (const key of KNOWN_API_KEY_VARS) {
		if (!effectiveVars[key] && typeof process.env[key] === 'string' && process.env[key].trim()) {
			effectiveVars[key] = process.env[key].trim()
		}
	}
	const providers = detectProvidersFromVars(effectiveVars)
	const activeKeys = KNOWN_API_KEY_VARS.filter((k) => Boolean(effectiveVars[k]))
	const hasChatgptCreds = existsSync(CHATGPT_CREDS_PATH)

	if (activeKeys.length > 0) {
		lines.push(`[ok]   providers: ${providers.join(', ')} (keys: ${activeKeys.join(', ')})`)
		lines.push(`[ok]   default model: ${resolveDefaultModel(providers)}`)
	} else if (hasChatgptCreds) {
		lines.push('[ok]   provider: chatgpt OAuth credentials found')
	} else {
		lines.push('[warn] no API key found in .dev.vars or env -- run "easel setup"')
	}

	const pyCheck = await checkCmdVersion('python3', ['--version'])
	if (pyCheck.ok) {
		const manimCheck = await checkCmdVersion('python3', ['-m', 'manim', '--version'])
		if (manimCheck.ok) {
			lines.push(`[ok]   ${pyCheck.output} / ${manimCheck.output}`)
		} else {
			lines.push(`[warn] ${pyCheck.output} present, python manim module unavailable (animations optional)`)
		}
	} else {
		lines.push('[warn] python3 not found (Manim animations disabled)')
	}

	const easelOnPath = await checkCmdVersion('which', ['easel'])
	lines.push(easelOnPath.ok ? `[ok]   easel CLI linked at ${easelOnPath.output}` : '[info] run ./scripts/install.sh to link global easel command')

	process.stdout.write(`easel doctor (${ROOT_DIR})\n${lines.join('\n')}\n`)
	return hasFatal ? 1 : 0
}

function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms))
}

async function waitForHttp(url, timeoutMs, getAbortReason) {
	const deadline = Date.now() + timeoutMs
	let lastError = null
	while (Date.now() < deadline) {
		const abortReason = getAbortReason?.()
		if (abortReason) {
			throw new Error(abortReason)
		}
		try {
			const res = await fetch(url, { signal: AbortSignal.timeout(1200) })
			if (res.status < 500) {
				return res
			}
			lastError = new Error(`HTTP ${res.status} from ${url}`)
		} catch (err) {
			lastError = err
		}
		await sleep(150)
	}
	throw new Error(`Timed out waiting for ${url}: ${lastError instanceof Error ? lastError.message : String(lastError)}`)
}

function spawnService(label, command, args, env, { pipeWithPrefix = true } = {}) {
	const child = spawn(command, args, {
		cwd: ROOT_DIR,
		env,
		detached: process.platform !== 'win32',
		stdio: ['ignore', 'pipe', 'pipe'],
	})
	const state = {
		label,
		child,
		exited: false,
		exitCode: null,
		exitSignal: null,
		recentStderr: [],
	}

	const forward = (stream, dest, capture) => {
		let buf = ''
		stream.setEncoding('utf8')
		stream.on('data', (chunk) => {
			buf += chunk
			const parts = buf.split(/\r?\n/)
			buf = parts.pop() ?? ''
			for (const line of parts) {
				if (capture && line.trim()) {
					state.recentStderr.push(line)
					if (state.recentStderr.length > 20) state.recentStderr.shift()
				}
				if (pipeWithPrefix) {
					dest.write(`[${label}] ${line}\n`)
				} else {
					dest.write(`${line}\n`)
				}
			}
		})
		stream.on('end', () => {
			if (buf.trim()) {
				if (capture) {
					state.recentStderr.push(buf)
					if (state.recentStderr.length > 20) state.recentStderr.shift()
				}
				if (pipeWithPrefix) {
					dest.write(`[${label}] ${buf}\n`)
				} else {
					dest.write(`${buf}\n`)
				}
			}
		})
	}

	if (child.stdout) forward(child.stdout, process.stdout, false)
	if (child.stderr) forward(child.stderr, process.stderr, true)

	child.on('exit', (code, signal) => {
		state.exited = true
		state.exitCode = code
		state.exitSignal = signal
	})

	return state
}

function signalProcessTree(child, signal) {
	if (!child || !child.pid) return
	if (process.platform !== 'win32') {
		try {
			process.kill(-child.pid, signal)
			return
		} catch {
			// Fall back to direct child kill when process group is already gone.
		}
	}
	try {
		child.kill(signal)
	} catch {
		// Ignore already-exited process.
	}
}

async function stopAllServices(services) {
	const active = services.filter((s) => !s.exited)
	if (active.length === 0) return

	for (const s of active) {
		signalProcessTree(s.child, 'SIGTERM')
	}

	const deadline = Date.now() + 2000
	while (Date.now() < deadline && services.some((s) => !s.exited)) {
		await sleep(50)
	}

	for (const s of services) {
		if (!s.exited) {
			signalProcessTree(s.child, 'SIGKILL')
		}
	}
}

function maybeOpenBrowser(url) {
	if (process.env.CI) return
	if (process.platform === 'linux') {
		if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) return
		const opener = spawn('xdg-open', [url], { detached: true, stdio: 'ignore' })
		opener.unref()
	} else if (process.platform === 'darwin') {
		const opener = spawn('open', [url], { detached: true, stdio: 'ignore' })
		opener.unref()
	} else if (process.platform === 'win32') {
		const opener = spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' })
		opener.unref()
	}
}

async function runDev(opts) {
	const viteBin = path.join(ROOT_DIR, 'node_modules', 'vite', 'bin', 'vite.js')
	if (!existsSync(viteBin)) {
		process.stderr.write(`Dependencies are missing in ${ROOT_DIR}. Run ./scripts/install.sh first.\n`)
		return 1
	}

	let { vars } = loadMergedVars({ persistSync: opts.setup })
	let providers = detectProvidersFromVars(vars)
	const hasChatgptCreds = existsSync(CHATGPT_CREDS_PATH)

	if (providers.length === 0 && !hasChatgptCreds && opts.setup && process.stdin.isTTY && process.stdout.isTTY) {
		const setupCode = await runSetup()
		if (setupCode !== 0) return setupCode
		vars = loadMergedVars({ persistSync: true }).vars
		providers = detectProvidersFromVars(vars)
	}

	const childEnv = {
		...process.env,
		...vars,
		EASEL_RENDER_PORT: String(opts.renderPort),
	}

	const services = []
	let shuttingDown = false
	let exitResolve = null
	const donePromise = new Promise((resolve) => {
		exitResolve = resolve
	})

	const shutdown = async (code = 0) => {
		if (shuttingDown) return
		shuttingDown = true
		await stopAllServices(services)
		exitResolve(code)
	}

	const onSignal = () => {
		void shutdown(0)
	}
	process.on('SIGINT', onSignal)
	process.on('SIGTERM', onSignal)
	process.on('SIGHUP', onSignal)

	try {
		if (opts.render) {
			const renderSvc = spawnService('render', process.execPath, ['render/server.ts'], childEnv)
			services.push(renderSvc)
			await waitForHttp(`http://127.0.0.1:${opts.renderPort}/health`, 15000, () => {
				if (renderSvc.exited) {
					const detail = renderSvc.recentStderr.slice(-3).join(' | ')
					return `render server exited (${renderSvc.exitCode ?? renderSvc.exitSignal})${detail ? `: ${detail}` : ''}`
				}
				return null
			})
		}

		const shouldStartChatgpt = opts.chatgpt === true || (opts.chatgpt === null && hasChatgptCreds)
		let chatgptStarted = false
		if (shouldStartChatgpt) {
			if (!hasChatgptCreds) {
				process.stderr.write(`[chatgpt] credentials not found at ${CHATGPT_CREDS_PATH}; skipping\n`)
			} else {
				const chatgptSvc = spawnService('chatgpt', process.execPath, ['chatgpt/helper.ts'], childEnv)
				services.push(chatgptSvc)
				try {
					await waitForHttp('http://127.0.0.1:8788/', 8000, () => {
						if (chatgptSvc.exited) {
							return `chatgpt helper exited (${chatgptSvc.exitCode ?? chatgptSvc.exitSignal})`
						}
						return null
					})
					chatgptStarted = true
				} catch (err) {
					if (opts.chatgpt === true) throw err
					process.stderr.write(`[chatgpt] warning: ${err instanceof Error ? err.message : String(err)}\n`)
				}
			}
		}

		const viteSvc = spawnService(
			'app',
			process.execPath,
			[viteBin, '--host', opts.host, '--port', String(opts.port), '--strictPort'],
			childEnv,
			{ pipeWithPrefix: false },
		)
		services.push(viteSvc)
		viteSvc.child.on('exit', (code) => {
			if (!shuttingDown) {
				process.stderr.write(`App server exited unexpectedly (${code ?? 'signal'}).\n`)
				void shutdown(typeof code === 'number' && code !== 0 ? code : 1)
			}
		})

		const probeHost = opts.host === '0.0.0.0' || opts.host === '::' ? '127.0.0.1' : opts.host
		const appUrl = `http://${probeHost}:${opts.port}`
		await waitForHttp(appUrl, 30000, () => {
			if (viteSvc.exited) {
				const detail = viteSvc.recentStderr.slice(-3).join(' | ')
				return `vite exited (${viteSvc.exitCode ?? viteSvc.exitSignal})${detail ? `: ${detail}` : ''}`
			}
			return null
		})

		const presentKeys = KNOWN_API_KEY_VARS.filter((k) => Boolean(vars[k]))
		const modelSummary =
			providers.length > 0
				? `${resolveDefaultModel(providers)} (${presentKeys.join(', ')})`
				: chatgptStarted
					? 'gpt-5.4 (chatgpt)'
					: 'unconfigured (run "easel setup")'
		const renderSummary = opts.render ? `http://127.0.0.1:${opts.renderPort}` : 'disabled (--no-render)'
		const chatgptSummary = chatgptStarted ? 'http://127.0.0.1:8788' : 'off'

		process.stdout.write(
			`\neasel v${readVersion()} ready\n` +
				`  app      ${appUrl}\n` +
				`  render   ${renderSummary}\n` +
				`  chatgpt  ${chatgptSummary}\n` +
				`  model    ${modelSummary}\n\n`,
		)

		if (opts.open) {
			maybeOpenBrowser(appUrl)
		}

		return await donePromise
	} catch (err) {
		process.stderr.write(`easel failed to start: ${err instanceof Error ? err.message : String(err)}\n`)
		await stopAllServices(services)
		return 1
	} finally {
		process.removeListener('SIGINT', onSignal)
		process.removeListener('SIGTERM', onSignal)
		process.removeListener('SIGHUP', onSignal)
	}
}

async function main() {
	let opts
	try {
		opts = parseCliArgs(process.argv.slice(2))
	} catch (err) {
		process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n\n`)
		printHelp()
		process.exit(2)
	}

	if (opts.command === 'version') {
		process.stdout.write(`${readVersion()}\n`)
		return
	}
	if (opts.command === 'help') {
		printHelp()
		return
	}
	if (opts.command === 'setup') {
		process.exitCode = await runSetup()
		return
	}
	if (opts.command === 'doctor') {
		process.exitCode = await runDoctor()
		return
	}
	process.exitCode = await runDev(opts)
}

void main()
