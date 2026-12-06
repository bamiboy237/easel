import { DurableObject } from 'cloudflare:workers'
import { AutoRouter, error } from 'itty-router'
import { AgentPrompt } from '../../shared/types/AgentPrompt'
import { Environment } from '../environment'
import { AgentService } from './AgentService'

export class AgentDurableObject extends DurableObject<Environment> {
	service: AgentService

	constructor(ctx: DurableObjectState, env: Environment) {
		super(ctx, env)
		this.service = new AgentService(this.env)
	}

	private readonly router = AutoRouter({
		catch: (e) => {
			console.error(e)
			return error(e)
		},
	}).post('/stream', (request) => this.stream(request))

	override fetch(request: Request): Response | Promise<Response> {
		return this.router.fetch(request)
	}

	private async stream(request: Request): Promise<Response> {
		const encoder = new TextEncoder()
		const abort = new AbortController()
		request.signal?.addEventListener('abort', () => abort.abort('Disconnected'), { once: true })

		const prompt = (await request.json()) as AgentPrompt
		const body = new ReadableStream<Uint8Array>({
			start: async (controller) => {
				try {
					for await (const change of this.service.stream(prompt, abort.signal)) {
						if (abort.signal.aborted) break
						controller.enqueue(encoder.encode(`data: ${JSON.stringify(change)}\n\n`))
					}
					if (!abort.signal.aborted) controller.close()
				} catch (err: unknown) {
					if (abort.signal.aborted) return
					const message = err instanceof Error ? err.message : String(err)
					try {
						controller.enqueue(encoder.encode(`data: ${JSON.stringify({ error: message })}\n\n`))
						controller.close()
					} catch {
						// Ignore closed stream errors.
					}
				}
			},
			cancel(reason) {
				abort.abort(reason ?? 'Cancelled')
			},
		})

		return new Response(body, {
			headers: {
				'Content-Type': 'text/event-stream',
				'Cache-Control': 'no-cache, no-transform',
				Connection: 'keep-alive',
				'X-Accel-Buffering': 'no',
			},
		})
	}
}
