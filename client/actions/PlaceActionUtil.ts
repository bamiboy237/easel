import { TLShapeId } from 'tldraw'
import { PlaceAction } from '../../shared/schema/AgentActionSchemas'
import { Streaming } from '../../shared/types/Streaming'
import { AgentHelpers } from '../AgentHelpers'
import { AgentActionUtil, registerActionUtil } from './AgentActionUtil'

export const PlaceActionUtil = registerActionUtil(
	class PlaceActionUtil extends AgentActionUtil<PlaceAction> {
		static override type = 'place' as const

		override getInfo(action: Streaming<PlaceAction>) {
			return {
				icon: 'target' as const,
				description: action.intent ?? '',
			}
		}

		override sanitizeAction(action: Streaming<PlaceAction>, helpers: AgentHelpers) {
			if (!action.complete) return action

			const shapeId = helpers.ensureShapeIdExists(action.shapeId)
			if (!shapeId) return null
			action.shapeId = shapeId

			const referenceShapeId = helpers.ensureShapeIdExists(action.referenceShapeId)
			if (!referenceShapeId) return null
			action.referenceShapeId = referenceShapeId

			return action
		}

		override applyAction(action: Streaming<PlaceAction>) {
			if (!action.complete) return
			const { editor } = this

			const { side, sideOffset = 0, align, alignOffset = 0 } = action
			const referenceShapeId = `shape:${action.referenceShapeId}` as TLShapeId
			const shapeId = `shape:${action.shapeId}` as TLShapeId

			const shape = editor.getShape(shapeId)
			const referenceShape = editor.getShape(referenceShapeId)
			if (!shape || !referenceShape) return

			const bbA = editor.getShapePageBounds(shape)
			const bbR = editor.getShapePageBounds(referenceShape)
			if (!bbA || !bbR) return

			let targetX = bbA.minX
			let targetY = bbA.minY

			if (side === 'top' || side === 'bottom') {
				targetY = side === 'top' ? bbR.minY - bbA.height - sideOffset : bbR.maxY + sideOffset
				if (align === 'start') targetX = bbR.minX + alignOffset
				else if (align === 'center') targetX = bbR.midX - bbA.width / 2 + alignOffset
				else if (align === 'end') targetX = bbR.maxX - bbA.width - alignOffset
			} else if (side === 'left' || side === 'right') {
				targetX = side === 'left' ? bbR.minX - bbA.width - sideOffset : bbR.maxX + sideOffset
				if (align === 'start') targetY = bbR.minY + alignOffset
				else if (align === 'center') targetY = bbR.midY - bbA.height / 2 + alignOffset
				else if (align === 'end') targetY = bbR.maxY - bbA.height - alignOffset
			}

			const beforeLocal = editor.getPointInParentSpace(shapeId, { x: bbA.minX, y: bbA.minY })
			const afterLocal = editor.getPointInParentSpace(shapeId, { x: targetX, y: targetY })
			editor.updateShape({
				id: shapeId,
				type: shape.type,
				x: shape.x + (afterLocal.x - beforeLocal.x),
				y: shape.y + (afterLocal.y - beforeLocal.y),
			})
		}
	}
)
