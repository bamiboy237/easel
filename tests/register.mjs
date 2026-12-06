import { existsSync, readFileSync, statSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { dirname, extname, resolve as resolvePath } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { transformSync } from 'esbuild'

const EXTENSIONS = ['.ts', '.tsx', '.js', '.mjs', '/index.ts', '/index.tsx', '/index.js', '/index.mjs']
const ASSET_EXTS = new Set(['.css', '.svg', '.png', '.jpg', '.jpeg', '.woff', '.woff2', '.ttf'])

function resolveFileCandidate(basePath) {
	if (existsSync(basePath) && statSync(basePath).isFile()) return basePath
	for (const ext of EXTENSIONS) {
		const candidate = basePath + ext
		if (existsSync(candidate) && statSync(candidate).isFile()) return candidate
	}
	return null
}

registerHooks({
	resolve(specifier, context, nextResolve) {
		const qIdx = specifier.indexOf('?')
		const cleanSpec = qIdx >= 0 ? specifier.slice(0, qIdx) : specifier
		const query = qIdx >= 0 ? specifier.slice(qIdx) : ''

		if (query === '?raw' || query === '?inline') {
			if (cleanSpec.startsWith('.') || cleanSpec.startsWith('/')) {
				const base = context.parentURL ? dirname(fileURLToPath(context.parentURL)) : process.cwd()
				const abs = resolvePath(base, cleanSpec)
				const resolved = resolveFileCandidate(abs) ?? abs
				return { shortCircuit: true, url: pathToFileURL(resolved).href + query }
			}
			const res = nextResolve(cleanSpec, context)
			return { ...res, url: res.url + query }
		}

		if (cleanSpec.startsWith('./') || cleanSpec.startsWith('../') || cleanSpec.startsWith('/')) {
			const base = context.parentURL ? dirname(fileURLToPath(context.parentURL)) : process.cwd()
			const abs = resolvePath(base, cleanSpec)
			const found = resolveFileCandidate(abs)
			if (found) {
				return { shortCircuit: true, url: pathToFileURL(found).href + query }
			}
		}

		return nextResolve(specifier, context)
	},

	load(url, context, nextLoad) {
		const qIdx = url.indexOf('?')
		const cleanUrl = qIdx >= 0 ? url.slice(0, qIdx) : url
		const query = qIdx >= 0 ? url.slice(qIdx) : ''

		if (query === '?raw') {
			const filePath = fileURLToPath(cleanUrl)
			const content = readFileSync(filePath, 'utf8')
			return { format: 'module', shortCircuit: true, source: `export default ${JSON.stringify(content)};\n` }
		}
		if (query === '?inline') {
			const ext = extname(cleanUrl).toLowerCase()
			if (ext === '.woff2') {
				return { format: 'module', shortCircuit: true, source: `export default "data:font/woff2;base64,";\n` }
			}
			const filePath = fileURLToPath(cleanUrl)
			const buf = readFileSync(filePath)
			return {
				format: 'module',
				shortCircuit: true,
				source: `export default ${JSON.stringify('data:application/octet-stream;base64,' + buf.toString('base64'))};\n`,
			}
		}

		if (cleanUrl.startsWith('file://')) {
			const ext = extname(cleanUrl).toLowerCase()
			if (ext === '.ts' || ext === '.tsx') {
				const filePath = fileURLToPath(cleanUrl)
				const source = readFileSync(filePath, 'utf8')
				const result = transformSync(source, {
					loader: ext === '.tsx' ? 'tsx' : 'ts',
					format: 'esm',
					target: 'node22',
					sourcemap: 'inline',
					sourcefile: filePath,
				})
				return { format: 'module', shortCircuit: true, source: result.code }
			}
			if (ASSET_EXTS.has(ext)) {
				return { format: 'module', shortCircuit: true, source: `export default "";\n` }
			}
		}

		return nextLoad(url, context)
	},
})
