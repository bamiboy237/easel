export const KNOWN_API_KEY_VARS = [
	'MISTRAL_API_KEY',
	'OPENAI_API_KEY',
	'ANTHROPIC_API_KEY',
	'GEMINI_API_KEY',
	'GOOGLE_API_KEY',
	'MODEL_API_KEY',
]

export function parseCliArgs(argv) {
	const out = {
		command: 'dev',
		port: 5173,
		renderPort: 8790,
		host: '127.0.0.1',
		open: true,
		render: true,
		chatgpt: null,
		setup: true,
	}

	const positional = []
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i]
		if (arg === '-h' || arg === '--help') {
			out.command = 'help'
			return out
		}
		if (arg === '-v' || arg === '--version') {
			out.command = 'version'
			return out
		}
		if (arg === '--port' || arg.startsWith('--port=')) {
			const val = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : argv[++i]
			const port = Number(val)
			if (!Number.isInteger(port) || port < 1 || port > 65535) {
				throw new Error(`Invalid --port value: ${val ?? '(missing)'}`)
			}
			out.port = port
			continue
		}
		if (arg === '--render-port' || arg.startsWith('--render-port=')) {
			const val = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : argv[++i]
			const port = Number(val)
			if (!Number.isInteger(port) || port < 1 || port > 65535) {
				throw new Error(`Invalid --render-port value: ${val ?? '(missing)'}`)
			}
			out.renderPort = port
			continue
		}
		if (arg === '--host' || arg.startsWith('--host=')) {
			const val = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : argv[++i]
			if (!val) throw new Error('Missing --host value')
			out.host = val
			continue
		}
		if (arg === '--open') {
			out.open = true
			continue
		}
		if (arg === '--no-open') {
			out.open = false
			continue
		}
		if (arg === '--no-render') {
			out.render = false
			continue
		}
		if (arg === '--chatgpt') {
			out.chatgpt = true
			continue
		}
		if (arg === '--no-chatgpt') {
			out.chatgpt = false
			continue
		}
		if (arg === '--no-setup') {
			out.setup = false
			continue
		}
		if (arg.startsWith('-')) {
			throw new Error(`Unknown option: ${arg}`)
		}
		positional.push(arg)
	}

	if (positional.length > 0) {
		const cmd = positional[0]
		if (!['dev', 'setup', 'doctor', 'help', 'version'].includes(cmd)) {
			throw new Error(`Unknown command: ${cmd}`)
		}
		out.command = cmd
	}

	return out
}

export function parseDevVars(content) {
	const vars = {}
	for (const line of String(content || '').split(/\r?\n/)) {
		const trimmed = line.trim()
		if (!trimmed || trimmed.startsWith('#')) continue
		const eq = trimmed.indexOf('=')
		if (eq <= 0) continue
		const key = trimmed.slice(0, eq).trim()
		let val = trimmed.slice(eq + 1).trim()
		if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
			val = val.slice(1, -1)
		}
		if (key) vars[key] = val
	}
	return vars
}

export function mergeEnvIntoDevVars(existingContent, env) {
	const existing = parseDevVars(existingContent)
	const additions = []
	for (const key of KNOWN_API_KEY_VARS) {
		const envVal = typeof env[key] === 'string' ? env[key].trim() : ''
		if (!existing[key] && envVal) {
			existing[key] = envVal
			additions.push(`${key}=${envVal}`)
		}
	}
	if (additions.length === 0) {
		return { vars: existing, content: existingContent, changed: false }
	}
	const base = existingContent ? existingContent.replace(/\s*$/, '\n') : ''
	return {
		vars: existing,
		content: `${base}${additions.join('\n')}\n`,
		changed: true,
	}
}

export function detectProvidersFromVars(vars) {
	const providers = []
	if (vars.MISTRAL_API_KEY) providers.push('mistral')
	if (vars.OPENAI_API_KEY) providers.push('openai')
	if (vars.ANTHROPIC_API_KEY) providers.push('anthropic')
	if (vars.GEMINI_API_KEY || vars.GOOGLE_API_KEY) providers.push('google')
	if (vars.MODEL_API_KEY) providers.push('meta')
	return providers
}

export function resolveDefaultModel(providers) {
	const set = providers instanceof Set ? providers : new Set(providers)
	if (set.has('mistral')) return 'deepseek-v4-1-flash'
	if (set.has('openai')) return 'gpt-6.1-terra'
	if (set.has('anthropic')) return 'claude-sonnet-5'
	if (set.has('google')) return 'gemini-3.8-flash'
	if (set.has('meta')) return 'muse-wonder-1.0'
	return 'deepseek-v4-1-flash'
}
