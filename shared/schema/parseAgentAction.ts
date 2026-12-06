import z from 'zod'
import { FocusedGeoShapeTypeSchema } from '../format/FocusedGeoShapeType'
import { AgentAction, getActionSchemaForMode } from '../types/AgentAction'

const GEO_SHAPE_TYPES = new Set<string>(FocusedGeoShapeTypeSchema.options)
const CREATABLE_SHAPE_TYPES = new Set<string>([...FocusedGeoShapeTypeSchema.options, 'line', 'text', 'arrow', 'note'])

function normalizeFocusedShape(raw: unknown): unknown {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw
	const shape: Record<string, unknown> = { ...(raw as Record<string, unknown>) }
	if (shape.note === undefined) shape.note = ''
	if (shape.color === undefined) shape.color = 'black'
	if (shape._type === 'text') {
		if (shape.anchor === undefined) shape.anchor = 'top-left'
		if (shape.maxWidth === undefined) shape.maxWidth = null
	} else if (typeof shape._type === 'string' && GEO_SHAPE_TYPES.has(shape._type)) {
		if (shape.fill === undefined) shape.fill = 'none'
	} else if (shape._type === 'arrow') {
		if (shape.fromId === undefined) shape.fromId = null
		if (shape.toId === undefined) shape.toId = null
	}
	return shape
}

export function parseAgentAction(value: unknown, mode: string): AgentAction {
	if (!value || typeof value !== 'object' || !('_type' in value) || typeof value._type !== 'string') {
		throw new Error('Agent instruction has no action type.')
	}
	let schema = getActionSchemaForMode(value._type, mode)
	if (!schema) throw new Error(`Unknown agent instruction: ${value._type}`)

	let obj: Record<string, unknown> = { ...(value as Record<string, unknown>) }

	if (obj._type === 'create' && obj.shape && typeof obj.shape === 'object' && !Array.isArray(obj.shape)) {
		const wrapped = obj.shape as Record<string, unknown>
		if (typeof wrapped._type === 'string' && !CREATABLE_SHAPE_TYPES.has(wrapped._type)) {
			const unwrappedSchema = getActionSchemaForMode(wrapped._type, mode)
			if (unwrappedSchema) {
				obj = { ...wrapped, intent: wrapped.intent ?? obj.intent }
				schema = unwrappedSchema
			}
		}
	}

	if (obj._type === 'think' && typeof obj.text !== 'string') {
		obj.text =
			typeof obj.thought === 'string'
				? obj.thought
				: typeof obj.intent === 'string'
					? obj.intent
					: typeof obj.content === 'string'
						? obj.content
						: ''
	}
	if (obj.intent === undefined && schema instanceof z.ZodObject && 'intent' in schema.shape) {
		obj.intent = ''
	}

	if (obj._type === 'graph' || obj._type === 'scene' || obj._type === 'widget') {
		if (obj.width === undefined && typeof obj.w === 'number') obj.width = obj.w
		if (obj.height === undefined && typeof obj.h === 'number') obj.height = obj.h
		delete obj.w
		delete obj.h
	}

	if (obj._type === 'graph') {
		if (obj.parameters === undefined) obj.parameters = []
		if (obj.width === undefined) obj.width = 520
		if (obj.height === undefined) obj.height = 340
		if (
			Array.isArray(obj.functions) &&
			obj.functions.some((f) => f && typeof f === 'object' && !Array.isArray(f) && typeof (f as { expression?: unknown }).expression === 'string')
		) {
			const normalizedFns: unknown[] = []
			const extractedLabels: string[] = []
			for (const item of obj.functions) {
				if (item && typeof item === 'object' && !Array.isArray(item) && typeof (item as { expression?: unknown }).expression === 'string') {
					const rec = item as { expression: string; label?: unknown }
					normalizedFns.push(rec.expression)
					extractedLabels.push(typeof rec.label === 'string' ? rec.label : '')
				} else {
					normalizedFns.push(item)
					extractedLabels.push('')
				}
			}
			obj.functions = normalizedFns
			if (obj.labels === undefined) obj.labels = extractedLabels
		}
		if (Array.isArray(obj.points)) {
			obj.points = obj.points.map((p) =>
				p && typeof p === 'object' && !Array.isArray(p) && (p as { label?: unknown }).label === undefined
					? { ...(p as Record<string, unknown>), label: '' }
					: p
			)
		}
	} else if (obj._type === 'diagram' && Array.isArray(obj.edges)) {
		obj.edges = obj.edges.map((e) =>
			e && typeof e === 'object' && !Array.isArray(e) && (e as { label?: unknown }).label === undefined
				? { ...(e as Record<string, unknown>), label: '' }
				: e
		)
	} else if (obj._type === 'equation' && obj.size === undefined) {
		obj.size = 24
	}

	if (obj._type === 'create' && obj.shape !== undefined) {
		obj.shape = normalizeFocusedShape(obj.shape)
	} else if (obj._type === 'update' && obj.update !== undefined) {
		obj.update = normalizeFocusedShape(obj.update)
	}

	const result = schema.safeParse(obj)
	if (!result.success) {
		const detail = result.error.issues
			.map((issue) => `${issue.path.join('.')}: ${issue.message}`)
			.join('; ')
		throw new Error(`Invalid ${obj._type} instruction. ${detail}`)
	}
	return result.data as AgentAction
}

