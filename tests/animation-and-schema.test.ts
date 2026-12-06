import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import {
	applyAnimationEdits,
	parseAnimationChoice,
	parseAnimationReview,
	parseAnimationSource,
	partialAnimationSource,
} from '../shared/animationCode.ts'
import { BoardCommandSchema } from '../shared/schema/BoardCommand.ts'
import { closedWidgetBlocks, parseWidgetCode } from '../shared/widgetCode.ts'

const REPO_ROOT = resolve(import.meta.dirname, '..')
const RENDER_PY_DIR = join(REPO_ROOT, 'render', 'py')

test('animation code helpers extract sources, parse reviews, apply edits, and slice partials', () => {
	const fenced = 'Here is the scene:\n```python\nclass Orbit(Scene):\n    def construct(self):\n        self.wait(1)\n```\nDone.'
	const src = parseAnimationSource(fenced)
	assert.match(src, /class Orbit\(Scene\):/)
	assert.throws(() => parseAnimationSource('print("no scene")'), /no Manim scene class/)

	assert.deepEqual(parseAnimationReview('OK, looks clean.'), { ok: true })
	const fix = parseAnimationReview(
		'FIX:\n- Title overlaps axis\n<<<<<<< SEARCH\nself.wait(1)\n=======\nself.wait(2)\n>>>>>>> REPLACE'
	)
	assert.equal(fix.ok, false)
	if (!fix.ok) {
		assert.deepEqual(fix.problems, ['Title overlaps axis'])
		assert.equal(fix.edits.length, 1)
		const patched = applyAnimationEdits(src, fix.edits)
		assert.ok(patched && patched.includes('self.wait(2)'))
	}

	assert.equal(applyAnimationEdits('a\na\n', [{ search: 'a', replace: 'b' }]), null)
	assert.equal(applyAnimationEdits('hello   \nworld\n', [{ search: 'hello\nworld', replace: 'hi\nworld' }]), 'hi\nworld\n')

	const choice = parseAnimationChoice('B\nFIX:\n- Tight margin\n```python\nclass Alt(Scene):\n    pass\n```')
	assert.equal(choice.choice, 'B')
	assert.equal(choice.review.ok, false)

	const streaming = '```python\nclass S(Scene):\n    def construct(self):\n        a = Dot()\n        self.play(Create(a))\n        partial_unfinished('
	const partial = partialAnimationSource(streaming)
	assert.ok(partial && partial.includes('self.play(Create(a))') && !partial.includes('partial_unfinished('))
})

test('widget code helpers parse fenced blocks, JSON fallback, and streaming partial blocks', () => {
	const fenced = parseWidgetCode('```html\n<div>Hi</div>\n```\n```css\nbody{margin:0}\n```\n```js\nconsole.log(1)\n```')
	assert.deepEqual(fenced, { html: '<div>Hi</div>', css: 'body{margin:0}', js: 'console.log(1)' })

	const fromJson = parseWidgetCode('Here: {"html":"<p>x</p>","css":"","js":"let a = 1"}')
	assert.equal(fromJson.html, '<p>x</p>')
	assert.equal(fromJson.js, 'let a = 1')

	const partial = closedWidgetBlocks('```html\n<div>One</div>\n```\n```css\n.a{color:red}')
	assert.equal(partial.html, '<div>One</div>')
	assert.equal(partial.css, null)
	assert.equal(partial.htmlSoFar, '<div>One</div>\n')
})

test('BoardCommandSchema enforces status, rev, reason, and per-record invariants', () => {
	const id = '11111111-1111-4111-8111-111111111111'
	const shape = { id: 'shape:abc', typeName: 'shape' }

	assert.doesNotThrow(() =>
		BoardCommandSchema.parse({
			commandId: id,
			origin: 'agent',
			type: 'create',
			status: 'applied',
			rev: 3,
			payload: { added: { 'shape:abc': shape }, updated: {}, removed: {} },
			createdAt: 1000,
		})
	)

	assert.doesNotThrow(() =>
		BoardCommandSchema.parse({
			commandId: id,
			origin: 'agent',
			type: 'update',
			status: 'rejected',
			rev: null,
			reason: 'stale',
			staleRecordIds: ['shape:abc'],
			payload: { added: {}, updated: {}, removed: {} },
			createdAt: 1001,
		})
	)

	// Applied without rev, rejected without reason, and duplicate/mismatched IDs must fail
	assert.throws(() =>
		BoardCommandSchema.parse({
			commandId: id,
			origin: 'agent',
			type: 'create',
			status: 'applied',
			rev: null,
			payload: { added: {}, updated: {}, removed: {} },
			createdAt: 1002,
		})
	)
	assert.throws(() =>
		BoardCommandSchema.parse({
			commandId: id,
			origin: 'agent',
			type: 'delete',
			status: 'rejected',
			rev: null,
			payload: { added: {}, updated: {}, removed: {} },
			createdAt: 1003,
		})
	)
	assert.throws(() =>
		BoardCommandSchema.parse({
			commandId: id,
			origin: 'user',
			type: 'create',
			status: 'applied',
			rev: 1,
			payload: { added: { 'shape:abc': shape }, updated: {}, removed: { 'shape:abc': shape } },
			createdAt: 1004,
		})
	)
	assert.throws(() =>
		BoardCommandSchema.parse({
			commandId: id,
			origin: 'user',
			type: 'create',
			status: 'applied',
			rev: 1,
			payload: { added: { 'shape:abc': { id: 'shape:other', typeName: 'shape' } }, updated: {}, removed: {} },
			createdAt: 1005,
		})
	)
})

function runPythonCheckSource(source: string) {
	return spawnSync(
		'python3',
		[
			'-c',
			[
				'import sys',
				`sys.path.insert(0, ${JSON.stringify(RENDER_PY_DIR)})`,
				'import easel_run',
				`print(easel_run.check_source(${JSON.stringify(source)}))`,
			].join('\n'),
		],
		{ encoding: 'utf8' }
	)
}

test('Manim check_source accepts valid scenes and refuses unsafe imports, builtins, attributes, config writes, and missing Scene', () => {
	const valid = runPythonCheckSource(
		'from manim import *\nimport easel, math, numpy as np\nclass Demo(Scene):\n    def construct(self):\n        self.wait(1)\n'
	)
	assert.equal(valid.status, 0, valid.stderr)
	assert.match(valid.stdout, /\['Demo'\]/)

	const unsafeCases = [
		'import os\nclass Demo(Scene):\n    pass\n',
		'class Demo(Scene):\n    def construct(self):\n        open("/etc/passwd")\n',
		'class Demo(Scene):\n    def construct(self):\n        x = ().__class__.__subclasses__()\n',
		'import numpy as np\nclass Demo(Scene):\n    def construct(self):\n        np.load("x.npy")\n',
		'from manim import config\nconfig.pixel_width = 100\nclass Demo(Scene):\n    pass\n',
		'x = 1 + 2\n',
	]
	for (const bad of unsafeCases) {
		const res = runPythonCheckSource(bad)
		assert.equal(res.status, 3, `Expected refusal exit code 3 for: ${bad}`)
		assert.match(res.stdout, /EASEL \{"type": "refused"/)
	}
})

test('Manim install_guard sandboxes file reads/writes, network sockets, subprocesses, and temp executables, and easel.py cleans _os', () => {
	const dir = mkdtempSync(join(tmpdir(), 'easel-guard-test-'))
	const jobDir = join(dir, 'job')
	const cacheDir = join(dir, 'cache')
	const extBin = join(dir, 'extbin')
	const outsideFile = join(dir, 'outside.txt')
	const fakeFfmpeg = join(jobDir, 'ffmpeg')
	const extPdftex = join(extBin, 'pdftex')
	const extLatex = join(extBin, 'latex')
	const extBadSymlink = join(extBin, 'pdflatex')
	const jobLatexSymlink = join(jobDir, 'latex')

	spawnSync('mkdir', ['-p', jobDir, cacheDir, extBin])
	writeFileSync(fakeFfmpeg, '#!/bin/sh\necho fake\n')
	chmodSync(fakeFfmpeg, 0o755)
	writeFileSync(extPdftex, '#!/bin/sh\nexit 0\n')
	chmodSync(extPdftex, 0o755)
	symlinkSync(extPdftex, extLatex)
	symlinkSync('/bin/sh', extBadSymlink)
	symlinkSync(extPdftex, jobLatexSymlink)
	const dotDevVars = join(jobDir, '.dev.vars')
	writeFileSync(dotDevVars, 'MISTRAL_API_KEY=secret\n')

	const guardScript = `
import json, os, socket, subprocess, sys
sys.path.insert(0, ${JSON.stringify(RENDER_PY_DIR)})
import easel_run

job_dir = ${JSON.stringify(jobDir)}
cache_dir = ${JSON.stringify(cacheDir)}
repo_pkg = ${JSON.stringify(join(REPO_ROOT, 'package.json'))}
outside_file = ${JSON.stringify(outsideFile)}
fake_ffmpeg = ${JSON.stringify(fakeFfmpeg)}
ext_latex = ${JSON.stringify(extLatex)}
ext_bad_symlink = ${JSON.stringify(extBadSymlink)}
job_latex_symlink = ${JSON.stringify(jobLatexSymlink)}
dot_dev_vars = ${JSON.stringify(dotDevVars)}

easel_run.install_guard(job_dir, [cache_dir])

# Allowed write and read inside job_dir
ok_file = os.path.join(job_dir, 'ok.txt')
with open(ok_file, 'w') as f:
    f.write('hello')
with open(ok_file, 'r') as f:
    assert f.read() == 'hello'

# Trusted external TeX symlink (latex -> pdftex) is allowed
assert subprocess.Popen([ext_latex]).wait() == 0

results = {}
def expect_blocked(name, fn):
    try:
        fn()
        results[name] = 'ALLOWED'
    except PermissionError:
        results[name] = 'BLOCKED'

expect_blocked('read_dev_vars', lambda: open(dot_dev_vars, 'r'))
expect_blocked('read_etc_passwd', lambda: open('/etc/passwd', 'r'))
expect_blocked('read_repo_pkg', lambda: open(repo_pkg, 'r'))
expect_blocked('read_env_name', lambda: open(os.path.join(job_dir, '.env'), 'r'))
expect_blocked('write_outside', lambda: open(outside_file, 'w'))
expect_blocked('socket_connect', lambda: socket.socket().connect(('127.0.0.1', 80)))
expect_blocked('popen_sh', lambda: subprocess.Popen(['/bin/sh', '-c', 'echo hi']))
expect_blocked('popen_fake_ffmpeg', lambda: subprocess.Popen([fake_ffmpeg]))
expect_blocked('popen_job_latex_symlink', lambda: subprocess.Popen([job_latex_symlink]))
expect_blocked('popen_pdflatex_to_sh', lambda: subprocess.Popen([ext_bad_symlink]))

print(json.dumps(results))
`
	try {
		const res = spawnSync('python3', ['-c', guardScript], { encoding: 'utf8' })
		assert.equal(res.status, 0, res.stderr || res.stdout)
		const parsed = JSON.parse(res.stdout.trim()) as Record<string, string>
		for (const [k, v] of Object.entries(parsed)) {
			assert.equal(v, 'BLOCKED', `Expected ${k} to be BLOCKED by install_guard`)
		}
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}

	const easelPy = readFileSync(join(RENDER_PY_DIR, 'easel.py'), 'utf8')
	const serifIdx = easelPy.indexOf('SERIF')
	const delIdx = easelPy.indexOf('del _os')
	assert.ok(serifIdx >= 0 && delIdx > serifIdx, 'easel.py must remove _os right after resolving SERIF')
})
