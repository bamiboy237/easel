import assert from 'node:assert/strict'
import test, { after, before } from 'node:test'
import { parse } from 'acorn'
import {
	buildWidgetDocument,
	guardLoops,
	sanitizeWidgetCss,
	sanitizeWidgetHtml,
} from '../client/shapes/widget/sandbox.ts'

interface MiniAttr {
	name: string
	value: string
}

class MiniElement {
	tagName: string
	attributes: MiniAttr[]
	children: Array<MiniElement | string> = []
	parent: MiniElement | null = null
	content?: MiniElement

	constructor(tag: string, attrs: MiniAttr[] = []) {
		this.tagName = tag.toUpperCase()
		this.attributes = attrs
		if (this.tagName === 'TEMPLATE') {
			this.content = new MiniElement('#fragment')
		}
	}

	removeAttribute(name: string) {
		this.attributes = this.attributes.filter((a) => a.name !== name)
	}

	remove() {
		if (!this.parent) return
		this.parent.children = this.parent.children.filter((c) => c !== this)
		this.parent = null
	}

	querySelectorAll(selector: string): MiniElement[] {
		const wantAll = selector.trim() === '*'
		const wantTags = wantAll ? null : new Set(selector.split(',').map((s) => s.trim().toUpperCase()))
		const matches: MiniElement[] = []
		const walk = (node: MiniElement) => {
			for (const child of node.children) {
				if (typeof child === 'string') continue
				if (wantAll || wantTags!.has(child.tagName)) matches.push(child)
				walk(child)
			}
		}
		walk(this)
		return matches
	}

	get innerHTML(): string {
		return this.children
			.map((child) => {
				if (typeof child === 'string') return child
				const tag = child.tagName.toLowerCase()
				const attrStr = child.attributes.map((a) => ` ${a.name}="${a.value}"`).join('')
				if (tag === 'img' || tag === 'br' || tag === 'hr' || tag === 'input') {
					return `<${tag}${attrStr}>`
				}
				const inner = child.content ? child.content.innerHTML : child.innerHTML
				return `<${tag}${attrStr}>${inner}</${tag}>`
			})
			.join('')
	}
}

function parseMiniHtml(markup: string): MiniElement {
	const root = new MiniElement('#root')
	const bodyMatch = /<body>([\s\S]*)<\/body>/i.exec(markup)
	const src = bodyMatch ? bodyMatch[1] : markup
	const voidTags = new Set(['IMG', 'BR', 'HR', 'INPUT', 'META', 'LINK', 'BASE'])
	const stack: MiniElement[] = [root]

	const tagRe = /<\/?([a-zA-Z0-9-]+)([^>]*)>/g
	let last = 0
	for (let m = tagRe.exec(src); m; m = tagRe.exec(src)) {
		if (m.index > last) {
			stack[stack.length - 1].children.push(src.slice(last, m.index))
		}
		last = m.index + m[0].length
		const full = m[0]
		const tag = m[1].toUpperCase()
		if (full.startsWith('</')) {
			for (let i = stack.length - 1; i > 0; i--) {
				if (stack[i].tagName === tag || (stack[i].tagName === '#fragment' && stack[i - 1]?.tagName === 'TEMPLATE')) {
					const cut = stack[i].tagName === '#fragment' ? i - 1 : i
					stack.length = cut
					break
				}
			}
			continue
		}
		const attrs: MiniAttr[] = []
		const attrRe = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g
		for (let am = attrRe.exec(m[2]); am; am = attrRe.exec(m[2])) {
			attrs.push({ name: am[1], value: am[2] ?? am[3] ?? am[4] ?? '' })
		}
		const el = new MiniElement(tag, attrs)
		const current = stack[stack.length - 1]
		el.parent = current
		current.children.push(el)
		if (!voidTags.has(tag) && !full.endsWith('/>')) {
			stack.push(el.content ?? el)
		}
	}
	if (last < src.length) {
		stack[stack.length - 1].children.push(src.slice(last))
	}
	return root
}

const originalDomParser = globalThis.DOMParser

before(() => {
	;(globalThis as { DOMParser: unknown }).DOMParser = class {
		parseFromString(html: string) {
			return { body: parseMiniHtml(html) }
		}
	}
})

after(() => {
	;(globalThis as { DOMParser: unknown }).DOMParser = originalDomParser
})

test('guardLoops instruments loops and functions, preserves valid parsing, rejects unsafe syntax, and caches results', () => {
	const sample = `
function step(n) {
  for (let i = 0; i < n; i++) x += i;
  while (n > 0) { n--; }
  do { n++; } while (false);
  const blockFn = () => { return 1; };
  const exprFn = (v) => v + 1;
  return blockFn() + exprFn(n);
}
`
	const guarded = guardLoops(sample)
	assert.ok('code' in guarded)
	assert.doesNotThrow(() => parse(`(() => {\n'use strict';\n${guarded.code}\n})()`, { ecmaVersion: 'latest', sourceType: 'script' }))
	const count = guarded.code.match(/__easelLoopGuard\(\)/g)?.length ?? 0
	assert.ok(count >= 6, `Expected loop and function guards inserted, got ${count}`)
	assert.match(guarded.code, /__easelLoopGuard\(\),v \+ 1/)

	// Cached identity on repeat call
	assert.equal(guardLoops(sample), guarded)

	// Rejects with statements, reserved globals, top-level return, and syntax errors
	const withErr = guardLoops('with ({ a: 1 }) { console.log(a); }')
	assert.ok('error' in withErr && /with/.test(withErr.error))

	const reservedErr = guardLoops('const __easelSecret = 1;')
	assert.ok('error' in reservedErr && /__easel/.test(reservedErr.error))

	const topReturnErr = guardLoops('return 42;')
	assert.ok('error' in topReturnErr)

	const syntaxErr = guardLoops('function broken( {')
	assert.ok('error' in syntaxErr)
})

test('sanitizeWidgetCss and sanitizeWidgetHtml block imports, scripts, frames, handlers, and external links', () => {
	const css = sanitizeWidgetCss('@import url("https://evil.com/a.css"); @im@importport "b.css"; p::after { content: "</style><script>"; }')
	assert.equal(/@import/i.test(css), false)
	assert.equal(css.includes('<'), false)
	assert.ok(css.includes('\\3c '))

	const clean = sanitizeWidgetHtml(
		'<div onclick="alert(1)"><script>evil()</script><iframe src="https://evil.com"></iframe>' +
			'<a href="javascript:alert(1)" target="_blank">bad</a>' +
			'<a href="https://example.com">ext</a>' +
			'<a href="#section1">ok</a>' +
			'<img src="data:image/png;base64,AAAA" onload="hack()">' +
			'<img src="data:image/svg+xml,<svg></svg>">' +
			'<img src="blob:local-id">' +
			'<template><script>inside()</script><a href="https://bad.test">x</a><img src="blob:ok"></template>' +
			'</div>'
	)
	assert.equal(clean.includes('<script'), false)
	assert.equal(clean.includes('<iframe'), false)
	assert.equal(clean.includes('onclick'), false)
	assert.equal(clean.includes('onload'), false)
	assert.equal(clean.includes('javascript:'), false)
	assert.equal(clean.includes('https://example.com'), false)
	assert.equal(clean.includes('target='), false)
	assert.equal(clean.includes('image/svg+xml'), false)
	assert.equal(clean.includes('https://bad.test'), false)
	assert.ok(clean.includes('href="#section1"'))
	assert.ok(clean.includes('data:image/png;base64,AAAA'))
	assert.ok(clean.includes('blob:local-id'))
	assert.ok(clean.includes('blob:ok'))
})

test('buildWidgetDocument enforces preview CSP vs full nonce isolation, safe escaping, holdClocks, and smoke wiring', () => {
	const source = { html: '<div id="out"></div>', css: '.a{color:red}', js: 'const msg = "</script><!--test-->";' }
	const values = { params: { k: 1 }, state: { label: 'line1\u2028line2\u2029' } }

	const preview = buildWidgetDocument(source, values, { preview: true })
	assert.ok('doc' in preview)
	assert.ok(preview.doc.includes("script-src 'none'"))
	assert.equal(/<script\b/i.test(preview.doc), false)

	const first = buildWidgetDocument(source, values, { holdClocks: true, smoke: true })
	const second = buildWidgetDocument(source, values)
	assert.ok('doc' in first && 'doc' in second)

	const nonce1 = /script-src 'nonce-([0-9a-f]{32})'/.exec(first.doc)?.[1]
	const nonce2 = /script-src 'nonce-([0-9a-f]{32})'/.exec(second.doc)?.[1]
	assert.ok(nonce1 && nonce2 && nonce1 !== nonce2)

	assert.ok(first.doc.includes("document.currentScript.removeAttribute('nonce')"))
	assert.ok(first.doc.includes("'use strict';"))
	assert.ok(first.doc.includes('\\x3c/script'))
	assert.ok(first.doc.includes('\\x3c!--'))
	assert.equal(first.doc.includes('\u2028') || first.doc.includes('\u2029'), false)
	assert.ok(first.doc.includes('\\u2028') && first.doc.includes('\\u2029'))
	assert.ok(first.doc.includes('const HOLD = true'))
	assert.ok(first.doc.includes('const SMOKE = true'))
	assert.ok(second.doc.includes('const HOLD = false'))
	assert.ok(second.doc.includes('const SMOKE = false'))
})
