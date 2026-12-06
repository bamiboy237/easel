import { IRequest } from 'itty-router'
import { isValidModelName } from '../../shared/models'
import { AgentPrompt } from '../../shared/types/AgentPrompt'
import { WIDGET_STREAM_ERROR } from '../../shared/widgetCode'
import { AgentService, getMissingApiKeyError, WidgetRequest } from '../do/AgentService'
import { Environment } from '../environment'
import { getModelName } from '../prompt/getModelName'

/**
 * Write a widget's code in the background, from the brief the agent gave.
 */
export async function writeWidget(request: IRequest, env: Environment) {
	let body: WidgetRequest
	try {
		body = (await request.json()) as WidgetRequest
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
				for await (const chunk of new AgentService(env).streamWidget(body, abort.signal)) {
					if (abort.signal.aborted) break
					controller.enqueue(encoder.encode(chunk))
				}
				if (!abort.signal.aborted) controller.close()
			} catch (error) {
				if (abort.signal.aborted) return
				console.error('Widget error:', error)
				try {
					const message = error instanceof Error ? error.message : String(error)
					controller.enqueue(encoder.encode(`${WIDGET_STREAM_ERROR}${message}`))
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
