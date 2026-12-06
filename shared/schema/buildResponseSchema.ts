import z from 'zod'
import { AgentAction, getActionSchemaForMode } from '../types/AgentAction'

const INTERNAL_META_KEYS = new Set<string>(['_systemPromptCategory'])
const DESCRIPTION_KEYS = new Set<string>(['_systemPromptCategory', 'title', 'description'])
const SCHEMA_MAP_KEYS = new Set<string>(['properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas'])
const LITERAL_KEYS = new Set<string>(['const', 'default', 'enum', 'examples', 'required', 'dependentRequired'])

function stripSchemaNode(node: unknown, excluded: ReadonlySet<string>): unknown {
	if (Array.isArray(node)) {
		return node.map((item) => stripSchemaNode(item, excluded))
	}
	if (!node || typeof node !== 'object') {
		return node
	}
	const out: Record<string, unknown> = {}
	for (const [key, value] of Object.entries(node)) {
		if (excluded.has(key)) continue
		if (LITERAL_KEYS.has(key)) {
			out[key] = value
		} else if (SCHEMA_MAP_KEYS.has(key) && value && typeof value === 'object' && !Array.isArray(value)) {
			const mapOut: Record<string, unknown> = {}
			for (const [entryKey, entrySchema] of Object.entries(value)) {
				mapOut[entryKey] = stripSchemaNode(entrySchema, excluded)
			}
			out[key] = mapOut
		} else {
			out[key] = stripSchemaNode(value, excluded)
		}
	}
	return out
}

export function stripSchemaAnnotations(
	schema: Record<string, unknown>,
	stripDescriptions: boolean
): Record<string, unknown> {
	return stripSchemaNode(schema, stripDescriptions ? DESCRIPTION_KEYS : INTERNAL_META_KEYS) as Record<
		string,
		unknown
	>
}

const schemaCache = new Map<string, Record<string, unknown>>()

export interface BuildResponseSchemaOptions {
	/**
	 * Omit human-readable `title`/`description` prose from the JSON schema, e.g.
	 * when the same prose already lives in the cached system prompt. Cuts
	 * ~14k schema tokens on providers with native `json_schema` output.
	 */
	stripDescriptions?: boolean
}

export function buildResponseSchema(
	actionTypes: AgentAction['_type'][],
	mode: string,
	opts: BuildResponseSchemaOptions = {}
): Record<string, unknown> {
	const stripDescriptions = !!opts.stripDescriptions
	const filteredTypes = actionTypes.filter((type) => type !== 'unknown')
	const cacheKey = `${mode}|${stripDescriptions ? '1' : '0'}|${filteredTypes.join(',')}`
	const cached = schemaCache.get(cacheKey)
	if (cached) return cached

	const actionSchemas = filteredTypes
		.map((type) => getActionSchemaForMode(type, mode))
		.filter((schema) => schema !== undefined)

	if (actionSchemas.length === 0) {
		throw new Error('No action schemas found for the provided action types')
	}

	const actionSchema = z.union(actionSchemas)
	const schema = z.object({
		actions: z.array(actionSchema),
	})

	const raw = z.toJSONSchema(schema, { reused: 'ref' })
	const built = stripSchemaAnnotations(raw as Record<string, unknown>, stripDescriptions)
	schemaCache.set(cacheKey, built)
	return built
}
