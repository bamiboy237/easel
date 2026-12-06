import { fileURLToPath } from 'url'
import { cloudflare } from '@cloudflare/vite-plugin'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { zodLocalePlugin } from './scripts/vite-zod-locale-plugin.js'

// https://vitejs.dev/config/
export default defineConfig(() => {
	return {
		server: {
			// The local render service (render/server.ts), reached through the page's own origin.
			proxy: { '/render': `http://127.0.0.1:${process.env.EASEL_RENDER_PORT || 8790}` },
		},
		environments: {
			client: {
				build: {
					rolldownOptions: {
						output: {
							codeSplitting: {
								groups: [
									{ name: 'react', test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/, priority: 30 },
									{ name: 'tldraw', test: /node_modules[\\/](@tldraw|tldraw)[\\/]/, priority: 25 },
									{ name: 'katex', test: /node_modules[\\/]katex[\\/]/, priority: 20 },
									{ name: 'mafs', test: /node_modules[\\/]mafs[\\/]/, priority: 20 },
									{
										name: 'diagram',
										test: /node_modules[\\/](@dagrejs[\\/]dagre|dagre|graphlib|d3-force|d3-quadtree|d3-dispatch|d3-timer)[\\/]/,
										priority: 20,
									},
								],
							},
						},
					},
				},
			},
		},
		plugins: [
			zodLocalePlugin(fileURLToPath(new URL('./scripts/zod-locales-shim.js', import.meta.url))),
			cloudflare(),
			react(),
		],
	}
})
