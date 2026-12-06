import { structuredClone } from 'tldraw'
import { ChatHistoryPart } from '../../shared/schema/PromptPartDefinitions'
import { AgentRequest } from '../../shared/types/AgentRequest'
import { ChatHistoryItem } from '../../shared/types/ChatHistoryItem'
import { AgentHelpers } from '../AgentHelpers'
import { PromptPartUtil, registerPromptPartUtil } from './PromptPartUtil'

export const ChatHistoryPartUtil = registerPromptPartUtil(
	class ChatHistoryPartUtil extends PromptPartUtil<ChatHistoryPart> {
		static override type = 'chatHistory' as const

		override async getPart(_request: AgentRequest, helpers: AgentHelpers) {
			// Strip UI-only fields (diff, selectedShapes, command/revert metadata, userFacingMessage)
			// and transform historical context items into the conversation's fixed origin-relative
			// model coordinate space so camera pans do not shift values or invalidate the KV cache prefix.
			const history: ChatHistoryItem[] = []
			for (const item of this.agent.chat.getHistory()) {
				switch (item.type) {
					case 'prompt':
						history.push({
							type: 'prompt',
							promptSource: item.promptSource,
							agentFacingMessage: item.agentFacingMessage,
							userFacingMessage: null,
							contextItems: structuredClone(item.contextItems).map((contextItem) => {
								const offsetContextItem = helpers.applyOffsetToContextItem(contextItem)
								return helpers.roundContextItem(offsetContextItem)
							}),
							selectedShapes: [],
						})
						break
					case 'action':
						history.push({
							type: 'action',
							action: structuredClone(item.action),
							diff: { added: {}, updated: {}, removed: {} },
							acceptance: item.acceptance,
						})
						break
					case 'continuation':
						if (item.data.length > 0) history.push(structuredClone(item))
						break
				}
			}

			return {
				type: 'chatHistory' as const,
				history,
			}
		}
	}
)
