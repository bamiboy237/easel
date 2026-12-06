import { IRequest } from 'itty-router'
import { ANIMATION_STREAM_ERROR } from '../../shared/animationCode'
import { isValidModelName } from '../../shared/models'
import { AgentPrompt } from '../../shared/types/AgentPrompt'
import { AgentService, AnimationRequest, getMissingApiKeyError } from '../do/AgentService'
import { Environment } from '../environment'
import { getModelName } from '../prompt/getModelName'

/**
 * Write a Manim animation from the brief the agent gave, or check frames of a
 * render of it and fix it.
 */
export async function writeAnimation(request: IRequest, env: Environment) {
	let body: AnimationRequest
	try {
		body = (await request.json()) as AnimationRequest
	} catch {
		return new Response('The request was not JSON.', { status: 400 })
	}

	const modelName = isValidModelName(body.modelName) ? body.modelName : getModelName({} as AgentPrompt)
	const missingKey = getMissingApiKeyError(modelName, env)
	if (missingKey) return new Response(missingKey, { status: 503 })

	const abort = new AbortController()
	const onRequestAbort = () => abort.abort('Client disconnected')
	request.signal?.addEventListener('abort', onRequestAbort, { once: true })

	const encoder = new TextEncoder()
	const stream = new ReadableStream<Uint8Array>({
		async start(controller) {
			try {
				for await (const chunk of new AgentService(env).streamAnimation(body, abort.signal)) {
					if (abort.signal.aborted) break
					controller.enqueue(encoder.encode(chunk))
				}
				if (!abort.signal.aborted) controller.close()
			} catch (error) {
				if (abort.signal.aborted) return
				console.error('Animation error:', error)
				try {
					const message = error instanceof Error ? error.message : String(error)
					controller.enqueue(encoder.encode(`${ANIMATION_STREAM_ERROR}${message}`))
					controller.close()
				} catch {
					// Ignore closed stream errors.
				}
			} finally {
				request.signal?.removeEventListener('abort', onRequestAbort)
			}
		},
		cancel(reason) {
			abort.abort(reason ?? 'Stream cancelled')
		},
	})
	return new Response(stream, { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-cache' } })
}
