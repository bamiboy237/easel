import z from 'zod'
import { AgentAction, getActionSchemaForMode } from '../types/AgentAction'

const INTERNAL_META_KEYS = new Set<string>(['_systemPromptCategory'])
const DESCRIPTION_KEYS = new Set<string>(['_systemPromptCategory', 'title', 'description'])

function stripKeys(obj: unknown, excluded: ReadonlySet<string>): unknown {
	if (Array.isArray(obj)) {
		return obj.map((item) => stripKeys(item, excluded))
	}
	if (obj && typeof obj === 'object') {
		const out: Record<string, unknown> = {}
		for (const [key, value] of Object.entries(obj)) {
			if (excluded.has(key)) continue
			out[key] = stripKeys(value, excluded)
		}
		return out
	}
	return obj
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
	const built = stripKeys(raw, stripDescriptions ? DESCRIPTION_KEYS : INTERNAL_META_KEYS) as Record<
		string,
		unknown
	>
	schemaCache.set(cacheKey, built)
	return built
}
