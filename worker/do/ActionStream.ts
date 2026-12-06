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
	private skippedActions = 0
	private lastActionError: Error | null = null
	private foundActions = false
	private bareAction = false
	private rootStart = 0
	private rootStartedAt = 0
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
				if (char === '{' && this.stack.length === 0) {
					this.rootStart = this.offset
					this.rootStartedAt = Date.now()
				} else if (char === '[' && this.stack.length === 1) {
					const header = this.buffer.slice(0, this.offset + 1).replace(/^\s*```(?:json)?\s*/i, '')
					if (/^\s*\{\s*"actions"\s*:\s*\[$/.test(header)) {
						this.foundActions = true
						this.previousActionEnd = this.offset + 1
					} else if (this.bareAction || /^\s*\{[\s\S]*"_type"\s*:\s*"/.test(header)) {
						this.bareAction = true
					} else {
						throw new Error('Expected an agent response containing an actions array.')
					}
				} else if (char === '{' && this.foundActions && this.stack.length === 2) {
					const separator = this.buffer.slice(this.previousActionEnd, this.offset).trim()
					const seenActions = this.completedActions + this.skippedActions
					if (separator !== (seenActions === 0 ? '' : ',')) {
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
					let action: AgentAction
					try {
						action = parseAgentAction(rawAction, this.mode)
					} catch (error) {
						const err = error instanceof Error ? error : new Error(String(error))
						this.skippedActions++
						this.lastActionError = err
						console.warn(
							'[ActionStream] skipped invalid action:',
							err.message,
							JSON.stringify(rawAction).slice(0, 240)
						)
						this.actionStart = null
						this.previousActionEnd = this.offset + 1
						continue
					}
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
				} else if (char === '}' && this.stack.length === 0 && !this.foundActions) {
					let raw: unknown
					try {
						raw = JSON.parse(this.buffer.slice(this.rootStart, this.offset + 1))
					} catch {
						throw new Error('Invalid JSON in the agent response.')
					}
					if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
						if (typeof (raw as { _type?: unknown })._type === 'string') {
							this.bareAction = true
							this.rootClosed = true
							let action: AgentAction
							try {
								action = parseAgentAction(raw, this.mode)
							} catch (error) {
								const err = error instanceof Error ? error : new Error(String(error))
								this.skippedActions++
								this.lastActionError = err
								console.warn(
									'[ActionStream] skipped invalid action:',
									err.message,
									JSON.stringify(raw).slice(0, 240)
								)
								continue
							}
							this.completedActions++
							yield { ...action, complete: true, time: Date.now() - this.rootStartedAt }
						} else if (Object.keys(raw).length === 0) {
							this.rootClosed = true
						} else {
							throw new Error('Expected an agent response containing an actions array.')
						}
					}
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
		if (!this.foundActions && !this.bareAction && this.rootClosed && this.stack.length === 0) {
			return
		}
		if (!this.foundActions && this.stack.length === 0 && /^\s*\{\s*\}\s*$/.test(this.buffer)) {
			return
		}
		if (this.bareAction && this.rootClosed && this.stack.length === 0) {
			if (this.completedActions === 0 && this.skippedActions > 0) {
				throw this.lastActionError ?? new Error('All agent instructions were invalid.')
			}
			return
		}
		if (!this.foundActions || !this.arrayClosed || !this.rootClosed || this.actionStart !== null || this.stack.length > 0) {
			console.error('[ActionStream.finish] incomplete/invalid envelope:', {
				foundActions: this.foundActions,
				arrayClosed: this.arrayClosed,
				rootClosed: this.rootClosed,
				actionStart: this.actionStart,
				stackLen: this.stack.length,
				len: this.buffer.length,
				head: this.buffer.slice(0, 300),
				tail: this.buffer.slice(-200),
			})
			throw new Error('Agent response was cut off or contained invalid JSON.')
		}
		if (this.completedActions === 0 && this.skippedActions > 0) {
			throw this.lastActionError ?? new Error('All agent instructions were invalid.')
		}
		if (this.completedActions === 0 && !/^\s*\{\s*"actions"\s*:\s*\[\s*\]\s*\}/.test(this.buffer.replace(/^\s*```(?:json)?\s*/i, ''))) {
			throw new Error('Expected an agent response containing an actions array.')
		}
	}
}
