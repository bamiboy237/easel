import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
	KNOWN_API_KEY_VARS,
	detectProvidersFromVars,
	mergeEnvIntoDevVars,
	parseCliArgs,
	parseDevVars,
	resolveDefaultModel,
} from '../bin/easel-lib.mjs'

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CLI_PATH = path.join(ROOT_DIR, 'bin', 'easel.mjs')

test('parseCliArgs handles defaults, commands, and flags', () => {
	assert.deepEqual(parseCliArgs([]), {
		command: 'dev',
		port: 5173,
		renderPort: 8790,
		host: '127.0.0.1',
		open: true,
		render: true,
		chatgpt: null,
		setup: true,
	})

	assert.equal(parseCliArgs(['--help']).command, 'help')
	assert.equal(parseCliArgs(['-h']).command, 'help')
	assert.equal(parseCliArgs(['--version']).command, 'version')
	assert.equal(parseCliArgs(['-v']).command, 'version')
	assert.equal(parseCliArgs(['setup']).command, 'setup')
	assert.equal(parseCliArgs(['doctor']).command, 'doctor')

	const custom = parseCliArgs([
		'dev',
		'--port',
		'4173',
		'--render-port=9090',
		'--host',
		'0.0.0.0',
		'--no-open',
		'--no-render',
		'--chatgpt',
		'--no-setup',
	])
	assert.deepEqual(custom, {
		command: 'dev',
		port: 4173,
		renderPort: 9090,
		host: '0.0.0.0',
		open: false,
		render: false,
		chatgpt: true,
		setup: false,
	})

	assert.throws(() => parseCliArgs(['--port', '70000']), /Invalid --port/)
	assert.throws(() => parseCliArgs(['--render-port', '0']), /Invalid --render-port/)
	assert.throws(() => parseCliArgs(['--unknown']), /Unknown option/)
	assert.throws(() => parseCliArgs(['bogus']), /Unknown command/)
})

test('parseDevVars strips comments, whitespace, and matching quotes', () => {
	const parsed = parseDevVars(`
# comment line
MISTRAL_API_KEY="secret-mistral"
OPENAI_API_KEY='secret-openai'
ANTHROPIC_API_KEY = plain-value

EMPTY_VALUE=
`)
	assert.deepEqual(parsed, {
		MISTRAL_API_KEY: 'secret-mistral',
		OPENAI_API_KEY: 'secret-openai',
		ANTHROPIC_API_KEY: 'plain-value',
		EMPTY_VALUE: '',
	})
})

test('mergeEnvIntoDevVars adds missing known keys without overwriting existing ones', () => {
	const existing = 'MISTRAL_API_KEY=existing-key\nCUSTOM_VAR=1\n'
	const same = mergeEnvIntoDevVars(existing, {
		MISTRAL_API_KEY: 'new-env-key',
		UNRELATED_ENV: 'ignored',
	})
	assert.equal(same.changed, false)
	assert.equal(same.vars.MISTRAL_API_KEY, 'existing-key')

	const added = mergeEnvIntoDevVars(existing, {
		MISTRAL_API_KEY: 'new-env-key',
		OPENAI_API_KEY: 'sk-openai-123',
		UNRELATED_ENV: 'ignored',
	})
	assert.equal(added.changed, true)
	assert.equal(added.vars.MISTRAL_API_KEY, 'existing-key')
	assert.equal(added.vars.OPENAI_API_KEY, 'sk-openai-123')
	assert.match(added.content, /OPENAI_API_KEY=sk-openai-123/)
	assert.ok(!added.content.includes('UNRELATED_ENV'))
	assert.ok(KNOWN_API_KEY_VARS.includes('MISTRAL_API_KEY'))
})

test('detectProvidersFromVars and resolveDefaultModel follow priority rules', () => {
	assert.deepEqual(detectProvidersFromVars({ GOOGLE_API_KEY: 'gk' }), ['google'])
	assert.deepEqual(detectProvidersFromVars({ MISTRAL_API_KEY: 'mk', OPENAI_API_KEY: 'ok' }), [
		'mistral',
		'openai',
	])

	assert.equal(resolveDefaultModel(['mistral', 'openai']), 'deepseek-v4-1-flash')
	assert.equal(resolveDefaultModel(['openai']), 'gpt-6.1-terra')
	assert.equal(resolveDefaultModel(['anthropic']), 'claude-sonnet-5')
	assert.equal(resolveDefaultModel(['google']), 'gemini-3.8-flash')
	assert.equal(resolveDefaultModel(['meta']), 'muse-wonder-1.0')
	assert.equal(resolveDefaultModel([]), 'deepseek-v4-1-flash')
})

test('easel CLI handles --version, --help, and doctor', () => {
	const versionOut = execFileSync(process.execPath, [CLI_PATH, '--version'], {
		cwd: ROOT_DIR,
		encoding: 'utf8',
	}).trim()
	assert.match(versionOut, /^\d+\.\d+\.\d+$/)

	const helpOut = execFileSync(process.execPath, [CLI_PATH, '--help'], {
		cwd: ROOT_DIR,
		encoding: 'utf8',
	})
	assert.match(helpOut, /Usage:/)
	assert.match(helpOut, /--render-port/)
	assert.match(helpOut, /doctor/)

	const doctorOut = execFileSync(process.execPath, [CLI_PATH, 'doctor'], {
		cwd: ROOT_DIR,
		encoding: 'utf8',
	})
	assert.match(doctorOut, /easel doctor/)
	assert.match(doctorOut, /node /)
	assert.match(doctorOut, /dependencies installed/)
})
