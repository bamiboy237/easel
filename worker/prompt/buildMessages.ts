import { ModelMessage, UserContent } from 'ai'
import { AgentMessage, AgentMessageContent } from '../../shared/types/AgentMessage'
import { AgentPrompt } from '../../shared/types/AgentPrompt'
import { getPromptPartDefinition, PromptPart } from '../../shared/types/PromptPart'

export function buildMessages(
	prompt: AgentPrompt,
	opts: { cacheAnthropic?: boolean } = {}
): ModelMessage[] {
	const historyMessages: AgentMessage[] = []
	const contextMessages: AgentMessage[] = []

	for (const part of Object.values(prompt)) {
		const messages = buildMessagesFromPart(part)
		if (part.type === 'chatHistory') {
			historyMessages.push(...messages)
		} else {
			contextMessages.push(...messages)
		}
	}

	contextMessages.sort((a, b) => a.priority - b.priority)

	const coalescedHistory = coalesceMessages(historyMessages)
	const coalescedContext = coalesceMessages(contextMessages)

	const modelHistory = toModelMessages(coalescedHistory)
	if (opts.cacheAnthropic && modelHistory.length > 0) {
		const last = modelHistory[modelHistory.length - 1]
		modelHistory[modelHistory.length - 1] = {
			...last,
			providerOptions: {
				anthropic: { cacheControl: { type: 'ephemeral' } },
			},
		} as ModelMessage
	}

	return [...modelHistory, ...toModelMessages(coalescedContext)]
}

/**
 * Coalesce consecutive same-role text-only messages while keeping each message
 * boundary stable for prefix KV caching.
 */
function coalesceMessages(messages: AgentMessage[]): AgentMessage[] {
	const out: AgentMessage[] = []
	for (const msg of messages) {
		const prev = out[out.length - 1]
		if (
			prev &&
			prev.role === msg.role &&
			prev.content.every((c) => c.type === 'text') &&
			msg.content.every((c) => c.type === 'text')
		) {
			const prevText = prev.content.map((c) => c.text ?? '').join('\n')
			const nextText = msg.content.map((c) => c.text ?? '').join('\n')
			prev.content = [{ type: 'text', text: prevText && nextText ? `${prevText}\n${nextText}` : prevText || nextText }]
			continue
		}
		out.push({ ...msg, content: [...msg.content] })
	}
	return out
}

function buildMessagesFromPart(part: PromptPart): AgentMessage[] {
	const definition = getPromptPartDefinition(part.type)
	if (definition.buildMessages) {
		return definition.buildMessages(part)
	}
	return defaultBuildMessagesFromPart(part)
}

function defaultBuildMessagesFromPart(part: PromptPart): AgentMessage[] {
	const definition = getPromptPartDefinition(part.type)
	const content = definition.buildContent ? definition.buildContent(part) : []
	if (!content || content.length === 0) return []

	const messageContent: AgentMessageContent[] = []
	for (const item of content) {
		if (typeof item === 'string' && item.startsWith('data:image/')) {
			messageContent.push({ type: 'image', image: item })
		} else {
			messageContent.push({ type: 'text', text: item })
		}
	}

	const priority = definition.priority ?? 0
	return [{ role: 'user', content: messageContent, priority }]
}

function toModelMessages(agentMessages: AgentMessage[]): ModelMessage[] {
	return agentMessages.map((tlMessage) => {
		const content: UserContent = []
		for (const contentItem of tlMessage.content) {
			if (contentItem.type === 'image') {
				content.push({ type: 'image', image: contentItem.image! })
			} else {
				content.push({ type: 'text', text: contentItem.text! })
			}
		}
		return { role: tlMessage.role, content } as ModelMessage
	})
}
