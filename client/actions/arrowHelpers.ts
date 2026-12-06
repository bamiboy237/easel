import { Editor, TLBindingCreate, TLBindingId, TLShapeId } from 'tldraw'
import { FocusedArrowShape } from '../../shared/format/FocusedShape'
import { AgentHelpers } from '../AgentHelpers'

export function sanitizeArrowShapeFields(
	shape: Partial<FocusedArrowShape>,
	helpers: AgentHelpers
): void {
	if (shape.fromId) {
		shape.fromId = helpers.ensureShapeIdExists(shape.fromId)
	}
	if (shape.toId) {
		shape.toId = helpers.ensureShapeIdExists(shape.toId)
	}
	if ('x1' in shape) {
		shape.x1 = helpers.ensureValueIsNumber(shape.x1) ?? 0
	}
	if ('y1' in shape) {
		shape.y1 = helpers.ensureValueIsNumber(shape.y1) ?? 0
	}
	if ('x2' in shape) {
		shape.x2 = helpers.ensureValueIsNumber(shape.x2) ?? 0
	}
	if ('y2' in shape) {
		shape.y2 = helpers.ensureValueIsNumber(shape.y2) ?? 0
	}
	if ('bend' in shape) {
		shape.bend = helpers.ensureValueIsNumber(shape.bend) ?? 0
	}
}

export function syncArrowBindings(
	editor: Editor,
	shapeId: TLShapeId,
	bindings: TLBindingCreate[] | undefined,
	{ replaceExisting = false }: { replaceExisting?: boolean } = {}
): void {
	if (replaceExisting) {
		const existingBindings = editor.getBindingsFromShape(shapeId, 'arrow')
		for (const binding of existingBindings) {
			editor.deleteBinding(binding.id as TLBindingId)
		}
	}
	if (!bindings?.length) return
	for (const binding of bindings) {
		editor.createBinding({
			type: binding.type,
			fromId: binding.fromId,
			toId: binding.toId,
			props: binding.props,
			meta: binding.meta,
		} as Parameters<typeof editor.createBinding>[0])
	}
}
