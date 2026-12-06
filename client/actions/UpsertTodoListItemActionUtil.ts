import { UpsertPersonalTodoItemAction } from '../../shared/schema/AgentActionSchemas'
import { Streaming } from '../../shared/types/Streaming'
import { AgentActionUtil, registerActionUtil } from './AgentActionUtil'

export const UpsertTodoListItemActionUtil = registerActionUtil(
	class UpsertTodoListItemActionUtil extends AgentActionUtil<UpsertPersonalTodoItemAction> {
		static override type = 'update-todo-list' as const

		override getInfo() {
			// Don't show todo actions in the chat history because we show them in the dedicated todo list UI
			return null
		}

		override applyAction(action: Streaming<UpsertPersonalTodoItemAction>) {
			if (!action.complete) return

			const { id, text, status } = action

			const index = this.agent.todos.getTodos().findIndex((item) => item.id === id)
			if (index === -1) {
				if (!text?.trim()) {
					this.agent.schedule({
						agentMessages: ['You must provide non-empty text when creating a new todo item.'],
						source: 'self',
					})
					return
				}
				this.agent.todos.push(id, text, status)
			} else {
				this.agent.todos.update({ id, status, text })
			}
		}
	}
)
