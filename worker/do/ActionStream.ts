import { parseAgentAction } from '../../shared/schema/parseAgentAction'
import { AgentAction } from '../../shared/types/AgentAction'
import { Streaming } from '../../shared/types/Streaming'
import { closeAndParseJson } from './closeAndParseJson'

/** Minimum gap between incomplete preview emissions for the same streaming action. */
const PARTIAL_EMIT_INTERVAL_MS = 60

export class ActionStream {
	private buffer = ''
	private offset = 0
	private stack: string[] = []
	private inString = false
	private escaped = false
	private actionStart: number | null = null
	private actionStartedAt = 0
	private lastPartialEmitAt = 0
	private previousActionEnd = 0
	private completedActions = 0
	private foundActions = false
	private arrayClosed = false
	private rootClosed = false
	private leadingFenceSkipped = false

	constructor(private mode: string) {}

	*push(text: string): Generator<Streaming<AgentAction>> {
		this.buffer += text

		// Tolerate providers (Gemini/Claude) wrapping raw JSON in ```json fences.
		if (!this.leadingFenceSkipped && this.offset === 0) {
			const trimmed = this.buffer.trimStart()
			if (trimmed.startsWith('```')) {
				const nl = trimmed.indexOf('\n')
				if (nl === -1) return
				const leadWs = this.buffer.length - trimmed.length
				this.offset = leadWs + nl + 1
				this.leadingFenceSkipped = true
			} else if (trimmed.length >= 3 || (trimmed.length > 0 && trimmed[0] !== '`')) {
				this.leadingFenceSkipped = true
			} else {
				return
			}
		}

		for (; this.offset < this.buffer.length; this.offset++) {
			const char = this.buffer[this.offset]
			if (this.rootClosed) {
				if (/\s/.test(char) || char === '`') continue
				throw new Error('Unexpected content after the JSON response object.')
			}
			if (this.inString) {
				if (this.escaped) {
					this.escaped = false
				} else if (char === '\\') {
					this.escaped = true
				} else if (char === '"') {
					this.inString = false
				}
				continue
			}
			if (char === '"') {
				this.inString = true
				continue
			}
			if (char === '{' || char === '[') {
				if (char === '[' && this.stack.length === 1) {
					const header = this.buffer.slice(0, this.offset + 1).replace(/^\s*```(?:json)?\s*/i, '')
					if (!/^\s*\{\s*"actions"\s*:\s*\[$/.test(header)) {
						throw new Error('Expected an agent response containing an actions array.')
					}
					this.foundActions = true
					this.previousActionEnd = this.offset + 1
				} else if (char === '{' && this.foundActions && this.stack.length === 2) {
					const separator = this.buffer.slice(this.previousActionEnd, this.offset).trim()
					if (separator !== (this.completedActions === 0 ? '' : ',')) {
						throw new Error('Invalid separator between agent instructions.')
					}
					this.actionStart = this.offset
					this.actionStartedAt = Date.now()
					this.lastPartialEmitAt = 0
				}
				this.stack.push(char)
			} else if (char === '}' || char === ']') {
				const expected = char === '}' ? '{' : '['
				if (this.stack.pop() !== expected) {
					throw new Error('Invalid JSON in the agent response.')
				}
				if (this.actionStart !== null && this.stack.length === 2) {
					let rawAction: unknown
					try {
						rawAction = JSON.parse(this.buffer.slice(this.actionStart, this.offset + 1))
					} catch {
						throw new Error('Invalid JSON in an agent action.')
					}
					const action = parseAgentAction(rawAction, this.mode)
					this.actionStart = null
					this.previousActionEnd = this.offset + 1
					this.completedActions++
					yield { ...action, complete: true, time: Date.now() - this.actionStartedAt }
				} else if (char === ']' && this.stack.length === 1 && this.foundActions) {
					if (this.buffer.slice(this.previousActionEnd, this.offset).trim() !== '') {
						throw new Error('Agent instructions must be JSON objects.')
					}
					this.arrayClosed = true
					this.previousActionEnd = this.offset + 1
				} else if (char === '}' && this.stack.length === 0 && this.arrayClosed) {
					if (this.buffer.slice(this.previousActionEnd, this.offset).trim() !== '') {
						throw new Error('Expected an agent response containing only an actions array.')
					}
					this.rootClosed = true
				}
			}
		}

		if (this.actionStart !== null) {
			const now = Date.now()
			if (now - this.lastPartialEmitAt >= PARTIAL_EMIT_INTERVAL_MS) {
				const partial = closeAndParseJson(this.buffer.slice(this.actionStart))
				if (partial && typeof partial === 'object' && !Array.isArray(partial)) {
					this.lastPartialEmitAt = now
					yield { ...partial, complete: false, time: now - this.actionStartedAt }
				}
			}
		}
	}

	finish(reason: string) {
		if (reason !== 'stop') {
			throw new Error(`Agent response did not finish (${reason}). Completed instructions were kept.`)
		}
		if (!this.foundActions || !this.arrayClosed || !this.rootClosed || this.actionStart !== null || this.stack.length > 0) {
			throw new Error('Agent response was cut off or contained invalid JSON.')
		}
		if (this.completedActions === 0 && !/^\s*\{\s*"actions"\s*:\s*\[\s*\]\s*\}/.test(this.buffer.replace(/^\s*```(?:json)?\s*/i, ''))) {
			throw new Error('Expected an agent response containing an actions array.')
		}
	}
}
