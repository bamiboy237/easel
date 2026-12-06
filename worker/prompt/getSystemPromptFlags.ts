import { getActionMeta } from '../../shared/types/AgentAction'
import type { AgentAction } from '../../shared/types/AgentAction'
import type { PromptPart } from '../../shared/types/PromptPart'
import type { SystemPromptCategory } from '../../shared/types/SystemPromptCategory'

export function getSystemPromptFlags(actions: AgentAction['_type'][], parts: PromptPart['type'][]) {
	return {
		hasMessage: actions.includes('message'),
		hasThink: actions.includes('think'),
		hasReview: actions.includes('review'),
		hasSetMyView: actions.includes('setMyView'),
		hasTodoList: actions.includes('update-todo-list') && parts.includes('todoList'),
		hasCreate: actions.includes('create'),
		hasUpdate: actions.includes('update'),
		hasMove: actions.includes('move'),
		hasScreenshotPart: parts.includes('screenshot'),
		hasUserViewportBoundsPart: parts.includes('userViewportBounds'),
		hasAgentViewportBoundsPart: parts.includes('agentViewportBounds'),
		hasBlurryShapesPart: parts.includes('blurryShapes'),
		hasPeripheralShapesPart: parts.includes('peripheralShapes'),
		hasSelectedShapesPart: parts.includes('selectedShapes'),
		hasChatHistoryPart: parts.includes('chatHistory'),
		canEdit: actions.some(isEditAction),
	}
}

export type SystemPromptFlags = ReturnType<typeof getSystemPromptFlags>

function isEditAction(type: AgentAction['_type']): boolean {
	return isActionCategory(type, 'edit')
}

function isActionCategory(type: AgentAction['_type'], category: SystemPromptCategory): boolean {
	const meta = getActionMeta(type)
	if (!meta) return false
	if (!meta._systemPromptCategory) return false
	return meta._systemPromptCategory === category
}
