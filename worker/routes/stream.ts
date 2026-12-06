import { IRequest } from 'itty-router'
import { AgentPrompt } from '../../shared/types/AgentPrompt'
import { AgentService, getMissingApiKeyError } from '../do/AgentService'
import { Environment } from '../environment'
import { getModelName } from '../prompt/getModelName'

export async function stream(request: IRequest, env: Environment) {
	let prompt: AgentPrompt
	try {
		prompt = (await request.json()) as AgentPrompt
	} catch {
		return new Response('The request was not JSON.', { status: 400 })
	}

	const modelName = getModelName(prompt)
	const missingKey = getMissingApiKeyError(modelName, env)
	if (missingKey) return new Response(missingKey, { status: 503 })

	const abort = new AbortController()
	const onRequestAbort = () => abort.abort('Client disconnected')
	request.signal?.addEventListener('abort', onRequestAbort, { once: true })

	const encoder = new TextEncoder()
	const service = new AgentService(env)

	const body = new ReadableStream<Uint8Array>({
		async start(controller) {
			try {
				for await (const change of service.stream(prompt, abort.signal)) {
					if (abort.signal.aborted) break
					controller.enqueue(encoder.encode(`data: ${JSON.stringify(change)}\n\n`))
				}
				if (!abort.signal.aborted) controller.close()
			} catch (error: unknown) {
				if (abort.signal.aborted) return
				const message = error instanceof Error ? error.message : String(error)
				try {
					controller.enqueue(encoder.encode(`data: ${JSON.stringify({ error: message })}\n\n`))
					controller.close()
				} catch {
					// Stream was already closed or cancelled.
				}
			} finally {
				request.signal?.removeEventListener('abort', onRequestAbort)
			}
		},
		cancel(reason) {
			abort.abort(reason ?? 'Stream cancelled')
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
