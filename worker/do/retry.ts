/** Retry delays (ms) before giving up on transient model overload/network errors. */
const RETRY_DELAYS_MS = [1500, 4000, 9000]

function extractStatusCode(error: unknown): number | null {
	if (!error || typeof error !== 'object') return null
	const obj = error as Record<string, unknown>
	if (typeof obj.statusCode === 'number') return obj.statusCode
	if (typeof obj.status === 'number') return obj.status
	if (obj.cause) return extractStatusCode(obj.cause)
	return null
}

function extractRetryAfterMs(error: unknown): number | null {
	if (!error || typeof error !== 'object') return null
	const headers = (error as { responseHeaders?: Record<string, string>; headers?: Record<string, string> })
		.responseHeaders ?? (error as { headers?: Record<string, string> }).headers
	const raw = headers?.['retry-after'] ?? headers?.['Retry-After']
	if (!raw) return null
	const secs = Number(raw)
	if (Number.isFinite(secs) && secs > 0) return Math.min(secs * 1000, 20_000)
	const dateMs = Date.parse(raw)
	if (Number.isFinite(dateMs)) {
		const delta = dateMs - Date.now()
		if (delta > 0) return Math.min(delta, 20_000)
	}
	return null
}

export function isTransientModelError(error: unknown): boolean {
	if (error instanceof Error && error.name === 'AbortError') return false
	const status = extractStatusCode(error)
	if (status !== null) {
		return status === 408 || status === 429 || status === 502 || status === 503 || status === 504 || status === 529
	}
	const message = error instanceof Error ? `${error.name} ${error.message}` : String(error)
	return /\b(429|502|503|504|529)\b|overloaded|rate.?limit|temporarily unavailable|ECONNRESET|ETIMEDOUT|fetch failed/i.test(
		message
	)
}

export function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
	if (signal?.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'))
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => {
			signal?.removeEventListener('abort', onAbort)
			resolve()
		}, ms)
		const onAbort = () => {
			clearTimeout(timer)
			reject(new DOMException('Aborted', 'AbortError'))
		}
		signal?.addEventListener('abort', onAbort, { once: true })
	})
}

export async function* withTransientRetry<T>(
	attemptFn: () => AsyncIterable<T>,
	signal?: AbortSignal
): AsyncGenerator<T> {
	for (let attempt = 0; ; attempt++) {
		let emitted = false
		try {
			for await (const item of attemptFn()) {
				emitted = true
				yield item
			}
			return
		} catch (error) {
			if (emitted || signal?.aborted || attempt >= RETRY_DELAYS_MS.length || !isTransientModelError(error)) {
				throw error
			}
			const base = extractRetryAfterMs(error) ?? RETRY_DELAYS_MS[attempt]
			const jitter = Math.round(base * (0.85 + Math.random() * 0.3))
			console.warn(
				`[retry] transient model error on attempt ${attempt + 1}; retrying in ${jitter}ms:`,
				error instanceof Error ? error.message : String(error)
			)
			await sleepWithAbort(jitter, signal)
		}
	}
}
