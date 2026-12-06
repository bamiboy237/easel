import {
	Box,
	getArrowBindings,
	getDisplayValues,
	intersectPolygonPolygon,
	RecordsDiff,
	renderHtmlFromRichTextForMeasurement,
	TextShapeUtil,
	TLArrowShape,
	TLRecord,
	TLShape,
	TLShapeId,
} from 'tldraw'
import { convertTldrawIdToSimpleId } from '../../../shared/format/convertTldrawShapeToFocusedShape'
import { AgentCanvasLint } from '../../../shared/types/AgentCanvasLint'
import { BaseAgentManager } from './BaseAgentManager'

import { checkGraph, GRAPH_TYPE, GraphShape } from '../../shapes/GraphShapeUtil'
import { SCENE_TYPE, SceneShape } from '../../shapes/SceneShapeUtil'
import { checkScene } from '../../shapes/scene/sceneModel'
import { findQuotedLiveValues, getLiveParameters, getShapeWords } from '../boardFacts'

/**
 * Generate a unique key for a lint based on its type and shape IDs.
 */
function getLintKey(lint: AgentCanvasLint): string {
	const sortedIds = [...lint.shapeIds].sort().join(',')
	// Each scene problem is surfaced once, keyed by its object and kind, so moving
	// a slider does not report the same problems again.
	const detail = lint.type === 'scene-problem' || lint.type === 'graph-problem' || lint.type === 'diagram-problem' ? `:${lint.problemKey ?? ''}` : ''
	return `${lint.type}:${sortedIds}${detail}`
}

/**
 * Tracks shapes created by the agent during a prompt chain and computes lints on them.
 * This is cleared when starting a new top-level prompt (not nested prompts).
 */
export class AgentLintManager extends BaseAgentManager {
	/**
	 * Set of shape IDs created during the current prompt chain.
	 * Persists across nested prompts but clears when a new top-level prompt starts.
	 */
	private createdShapeIds: Set<TLShapeId> = new Set()

	/**
	 * Set of lint keys that have already been surfaced to the agent.
	 * These won't be shown again in subsequent prompts.
	 */
	private surfacedLintKeys: Set<string> = new Set()
	/** Scenes the agent changed but did not make, checked for scene problems only. */
	private updatedSceneIds: Set<TLShapeId> = new Set()

	/**
	 * Reset the lint manager to its initial state.
	 */
	reset(): void {
		this.createdShapeIds.clear()
		this.updatedSceneIds.clear()
		this.surfacedLintKeys.clear()
	}

	/**
	 * Clear tracking of created shapes (called at start of new prompt chain).
	 * Also clears surfaced lints since we're starting fresh.
	 */
	clearCreatedShapes(): void {
		this.createdShapeIds.clear()
		this.updatedSceneIds.clear()
		this.surfacedLintKeys.clear()
	}

	/**
	 * Track shapes created from a diff.
	 * Should be called after each action is applied.
	 */
	trackShapesFromDiff(diff: RecordsDiff<TLRecord>): void {
		for (const [id, record] of Object.entries(diff.added)) {
			if (record.typeName === 'shape') {
				this.createdShapeIds.add(id as TLShapeId)
			}
		}

		// A scene the agent changed is checked as well as one it made, since an
		// update can break a scene that worked. It is kept apart from the shapes
		// the agent made, so ending the work never unlocks a scene the user locked.
		for (const [id, [, after]] of Object.entries(diff.updated)) {
			if (after.typeName === 'shape' && (after as TLShape).type === SCENE_TYPE) this.updatedSceneIds.add(id as TLShapeId)
		}

		// Track removed shapes and remove from created set
		for (const id of Object.keys(diff.removed)) {
			this.createdShapeIds.delete(id as TLShapeId)
		}
	}

	/**
	 * Get all shape IDs created during the current prompt chain.
	 */
	getCreatedShapeIds(): TLShapeId[] {
		return Array.from(this.createdShapeIds)
	}

	/**
	 * Get shapes created during the prompt chain that still exist.
	 */
	getCreatedShapes() {
		const { editor } = this.agent
		return this.getCreatedShapeIds()
			.map((id) => editor.getShape(id))
			.filter((shape) => shape !== undefined)
	}

	/**
	 * Shapes to check for lints: those the agent made in this prompt chain, and
	 * scenes it changed. Only the first are unlocked when the work ends.
	 */
	getShapesToLint() {
		const { editor } = this.agent
		const ids = new Set<TLShapeId>([...this.createdShapeIds, ...this.updatedSceneIds])
		return [...ids].map((id) => editor.getShape(id)).filter((shape) => shape !== undefined)
	}

	/**
	 * Unlock all shapes created during the current prompt chain.
	 * Called when the prompt completes to make shapes editable again.
	 */
	unlockCreatedShapes(): void {
		const { editor } = this.agent
		const createdShapes = this.getCreatedShapes()
		const lockedShapes = createdShapes.filter((shape) => shape.isLocked)
		if (lockedShapes.length === 0) return

		editor.run(
			() => {
				for (const shape of lockedShapes) {
					editor.updateShape({ id: shape.id, type: shape.type, isLocked: false })
				}
			},
			{ ignoreShapeLock: true, history: 'ignore' }
		)
	}

	/**
	 * Check if there are any unsurfaced lints for the given shapes.
	 */
	hasUnsurfacedLints(shapes: TLShape[]): boolean {
		return this.getUnsurfacedLintsForShapes(shapes).length > 0
	}

	/**
	 * Get unsurfaced lints for a specific set of shapes.
	 */
	getUnsurfacedLintsForShapes(shapes: TLShape[]): AgentCanvasLint[] {
		const lints = this.detectCanvasLints(shapes)
		return lints.filter((lint) => !this.surfacedLintKeys.has(getLintKey(lint)))
	}

	/**
	 * Mark the given lints as surfaced.
	 * Call this when scheduling a lint-fixing prompt.
	 */
	markLintsAsSurfaced(lints: AgentCanvasLint[]): void {
		for (const lint of lints) {
			this.surfacedLintKeys.add(getLintKey(lint))
		}
	}

	// ============================================================================
	// Lint Detection Functions
	// ============================================================================

	/**
	 * Detect all canvas lints on a set of shapes.
	 */
	detectCanvasLints(shapes: TLShape[]): AgentCanvasLint[] {
		const lints: AgentCanvasLint[] = []

		// Collect shapes for each lint type
		const growYShapes = this.getShapesWithGrowY(shapes)
		const overlappingTextGroups = this.getOverlappingTextGroups(shapes)
		const friendlessArrows = this.getFriendlessArrows(shapes)

		// Convert shapes to lints (converting shape IDs to strings)
		for (const shape of growYShapes) {
			lints.push({
				type: 'growY-on-shape',
				shapeIds: [convertTldrawIdToSimpleId(shape.id)],
			})
		}

		for (const group of overlappingTextGroups) {
			lints.push({
				type: 'overlapping-text',
				shapeIds: group.map((shape) => convertTldrawIdToSimpleId(shape.id)),
				texts: group.map((shape) => this.getTextSnippet(shape)),
			})
		}

		for (const arrow of friendlessArrows) {
			lints.push({
				type: 'friendless-arrow',
				shapeIds: [convertTldrawIdToSimpleId(arrow.id)],
			})
		}

		// A diagram's structure problems, recorded on its boxes when it was drawn: once per diagram.
		const diagramsSeen = new Set<string>()
		for (const shape of shapes) {
			const diagram = shape.meta.diagram
			const problems = shape.meta.diagramProblems
			if (typeof diagram !== 'string' || !Array.isArray(problems) || problems.length === 0 || diagramsSeen.has(diagram)) continue
			diagramsSeen.add(diagram)
			for (const text of problems) {
				lints.push({
					type: 'diagram-problem',
					shapeIds: [convertTldrawIdToSimpleId(shape.id)],
					texts: [`diagram "${diagram}": ${String(text)}`],
					problemKey: `${diagram}:${String(text).slice(0, 40)}`,
				})
			}
		}

		for (const shape of shapes) {
			if (shape.type !== GRAPH_TYPE) continue
			for (const problem of checkGraph((shape as GraphShape).props)) {
				lints.push({
					type: 'graph-problem',
					shapeIds: [convertTldrawIdToSimpleId(shape.id)],
					texts: [problem.text],
					problemKey: problem.key,
				})
			}
		}

		// Notes that quote a slider's current value go stale when the user drags it.
		const live = getLiveParameters(this.agent.editor)
		if (live.length > 0) {
			for (const shape of shapes) {
				if (!['text', 'note', 'geo', 'thread'].includes(shape.type)) continue
				for (const hit of findQuotedLiveValues(getShapeWords(this.agent.editor, shape), live)) {
					lints.push({
						type: 'live-value',
						shapeIds: [convertTldrawIdToSimpleId(shape.id)],
						texts: [`"${hit.phrase}" quotes the slider ${hit.parameter.shapeId}.${hit.parameter.name}`],
						problemKey: `${hit.parameter.shapeId}.${hit.parameter.name}:${hit.phrase}`,
					})
				}
			}
		}

		for (const shape of shapes) {
			if (shape.type !== SCENE_TYPE) continue
			const scene = shape as SceneShape
			const dropped = ((scene.meta.sceneDropped as string[] | undefined) ?? []).map((d) => ({
				key: `${d.split(':')[0]}:dropped`,
				text: `not drawn: ${d}`,
			}))
			// Computed numbers with nothing checking them: the agent adds a check for
			// the main fact the scene shows, so a wrong formula does not pass unseen.
			const objects = Object.values(scene.props.objects)
			const unchecked =
				objects.some((o) => o.type === 'readout') && !objects.some((o) => o.type === 'check')
					? [{ key: 'scene:no-checks', text: 'it shows computed numbers but has no check: add a check object for the main fact it shows, such as the formula behind its main readout' }]
					: []
			for (const problem of [...dropped, ...unchecked, ...checkScene(scene.props)]) {
				lints.push({
					type: 'scene-problem',
					shapeIds: [convertTldrawIdToSimpleId(shape.id)],
					texts: [problem.text],
					problemKey: problem.key,
				})
			}
		}

		return lints
	}

	/**
	 * Get shapes where text exceeds the shape bounds (growY > 0) and overlaps with geo shapes.
	 */
	private getShapesWithGrowY(shapes: TLShape[]): TLShape[] {
		const shapesWithGrowY = shapes.filter((shape) => {
			if ('growY' in shape.props) {
				return shape.props.growY > 5 // use 5 because 0 flags shapes that don't need to be changed
			}
			return false
		})

		// Get all geo shapes to check for overlaps
		const geoShapes = shapes.filter((shape) => shape.type === 'geo')

		// Only return shapes that overlap with another geo shape
		const result: TLShape[] = []
		for (const shape of shapesWithGrowY) {
			const overlapsWithGeo = geoShapes.some((geoShape) => geoShape.id !== shape.id && this.shapesOverlap(shape, geoShape))
			if (overlapsWithGeo) {
				result.push(shape)
			}
		}
		return result
	}

	/**
	 * Get groups of text shapes that collide. Each group has at least one of the given shapes,
	 * and may include older text on the page that the given shapes were drawn over.
	 */
	private getOverlappingTextGroups(shapes: TLShape[]): TLShape[][] {
		const { editor } = this.agent
		const groups: TLShape[][] = []
		const hasTextCache = new Map<TLShapeId, boolean>()
		const hasText = (shape: TLShape) => {
			const cached = hasTextCache.get(shape.id)
			if (cached !== undefined) return cached
			// Arrow labels and frame titles sit on their own shapes by design
			if (shape.type === 'arrow' || shape.type === 'frame') {
				hasTextCache.set(shape.id, false)
				return false
			}
			const text = editor.getShapeUtil(shape).getText(shape)
			const ok = text !== undefined && text.trim().length > 0
			hasTextCache.set(shape.id, ok)
			return ok
		}
		// Empty boxes count too: text that crosses a background box's edge is unreadable there
		const isCandidate = (shape: TLShape) => hasText(shape) || shape.type === 'geo'
		const checked = new Set(shapes.filter(isCandidate).map((shape) => shape.id))
		if (checked.size === 0) return groups
		const shapesWithText = editor.getCurrentPageShapes().filter(isCandidate)

		if (shapesWithText.length < 2) {
			return groups
		}

		// Precompute effective ink bounds once per candidate shape instead of per O(N^2) pair.
		const boundsCache = new Map<TLShapeId, Box | null>()
		const getCollisionBounds = (shape: TLShape): Box | null => {
			if (boundsCache.has(shape.id)) return boundsCache.get(shape.id)!
			const resolved = this.getTextInkBounds(shape) ?? editor.getShapePageBounds(shape) ?? null
			boundsCache.set(shape.id, resolved)
			return resolved
		}

		// Use union-find to group overlapping shapes
		const parent = new Map<TLShape, TLShape>()

		const find = (shape: TLShape): TLShape => {
			if (!parent.has(shape)) {
				parent.set(shape, shape)
			}
			const p = parent.get(shape)!
			if (p !== shape) {
				parent.set(shape, find(p))
			}
			return parent.get(shape)!
		}

		const union = (shapeA: TLShape, shapeB: TLShape) => {
			const rootA = find(shapeA)
			const rootB = find(shapeB)
			if (rootA !== rootB) {
				parent.set(rootB, rootA)
			}
		}

		// Check all pairs for overlaps using geometry-based detection
		for (let i = 0; i < shapesWithText.length; i++) {
			const shapeA = shapesWithText[i]
			for (let j = i + 1; j < shapesWithText.length; j++) {
				const shapeB = shapesWithText[j]
				if (!checked.has(shapeA.id) && !checked.has(shapeB.id)) continue
				if (!hasText(shapeA) && !hasText(shapeB)) continue
				if (this.textCollides(shapeA, shapeB, getCollisionBounds(shapeA), getCollisionBounds(shapeB))) {
					union(shapeA, shapeB)
				}
			}
		}

		// Group shapes by their root
		const rootGroups = new Map<TLShape, TLShape[]>()
		for (const shape of shapesWithText) {
			const root = find(shape)
			if (!rootGroups.has(root)) {
				rootGroups.set(root, [])
			}
			rootGroups.get(root)!.push(shape)
		}

		// Collect groups with 2+ shapes (overlapping)
		for (const [, group] of rootGroups) {
			if (group.length >= 2) {
				groups.push(group)
			}
		}

		return groups
	}

	/**
	 * Get arrows that are not connected to anything.
	 */
	private getFriendlessArrows(shapes: TLShape[]): TLArrowShape[] {
		const { editor } = this.agent
		const arrowShapes = shapes.filter((shape) => shape.type === 'arrow') as TLArrowShape[]

		const friendlessArrows = arrowShapes.filter((arrow) => {
			if (arrow.id.endsWith('-leader')) return false
			const bindings = getArrowBindings(editor, arrow)
			// An arrow is "friendless" if it has no start or end binding
			return !bindings.start || !bindings.end
		})

		return friendlessArrows
	}

	// ============================================================================
	// Helper Functions
	// ============================================================================

	/**
	 * Check if two text-bearing shapes collide. Text placed fully inside a box or note is a
	 * label, not a collision. A sliver of overlap from text padding is ignored.
	 */
	private textCollides(shapeA: TLShape, shapeB: TLShape, cachedBoundsA?: Box | null, cachedBoundsB?: Box | null): boolean {
		const { editor } = this.agent
		const boundsA = cachedBoundsA !== undefined ? cachedBoundsA : (this.getTextInkBounds(shapeA) ?? editor.getShapePageBounds(shapeA))
		const boundsB = cachedBoundsB !== undefined ? cachedBoundsB : (this.getTextInkBounds(shapeB) ?? editor.getShapePageBounds(shapeB))
		if (!boundsA || !boundsB || !Box.Collides(boundsA, boundsB)) return false

		const isContainer = (shape: TLShape) => shape.type === 'geo' || shape.type === 'note'
		const holds = (outer: Box, inner: Box) => outer.clone().expandBy(4).contains(inner)
		if (isContainer(shapeA) !== isContainer(shapeB)) {
			// Text inside a box is a label. A small box inside a text's area, such as a dot, is a mark.
			if (holds(boundsA, boundsB) || holds(boundsB, boundsA)) return false
		}

		const overlapW = Math.min(boundsA.maxX, boundsB.maxX) - Math.max(boundsA.minX, boundsB.minX)
		const overlapH = Math.min(boundsA.maxY, boundsB.maxY) - Math.max(boundsA.minY, boundsB.minY)
		if (overlapW < 6 || overlapH < 6) return false

		return this.shapesOverlap(shapeA, shapeB)
	}

	/**
	 * A fixed-width text shape's bounds span its whole width, even when its lines are shorter.
	 * Return the page area its widest rendered line actually covers, or null for other shapes.
	 */
	private getTextInkBounds(shape: TLShape): Box | null {
		const { editor } = this.agent
		if (!editor.isShapeOfType(shape, 'text') || shape.props.autoSize) return null
		const bounds = editor.getShapePageBounds(shape)
		if (!bounds) return null

		const util = editor.getShapeUtil(shape) as TextShapeUtil
		const dv = getDisplayValues(util, shape)
		const measured = editor.textMeasure.measureHtml(
			renderHtmlFromRichTextForMeasurement(editor, shape.props.richText),
			{
				fontFamily: dv.fontFamily,
				fontSize: dv.fontSize,
				fontWeight: dv.fontWeight,
				fontStyle: dv.fontStyle,
				lineHeight: dv.lineHeight,
				padding: '0px',
				maxWidth: Math.floor(shape.props.w),
			}
		)
		const inkWidth = Math.min(bounds.w, (measured.w + 1) * shape.props.scale)
		const slack = bounds.w - inkWidth
		const offset =
			shape.props.textAlign === 'middle' ? slack / 2 : shape.props.textAlign === 'end' ? slack : 0
		return new Box(bounds.x + offset, bounds.y, inkWidth, bounds.h)
	}

	private getTextSnippet(shape: TLShape): string {
		const text = this.agent.editor.getShapeUtil(shape).getText(shape) ?? ''
		const oneLine = text.replace(/\s+/g, ' ').trim()
		return oneLine.length > 40 ? `${oneLine.slice(0, 40)}...` : oneLine
	}

	/**
	 * Check if two shapes overlap using geometry-based detection.
	 */
	private shapesOverlap(shapeA: TLShape, shapeB: TLShape): boolean {
		const { editor } = this.agent

		// Quick bounds check first for early exit
		const boundsA = editor.getShapePageBounds(shapeA)
		const boundsB = editor.getShapePageBounds(shapeB)
		if (!boundsA || !boundsB || !Box.Collides(boundsA, boundsB)) {
			return false
		}

		// Get geometry and transform for shape A
		const geometryA = editor.getShapeGeometry(shapeA)
		const pageTransformA = editor.getShapePageTransform(shapeA)
		const verticesA = pageTransformA.applyToPoints(geometryA.vertices)

		// Get clip path if it exists
		const shapeUtilA = editor.getShapeUtil(shapeA.type)
		const clipPathA = shapeUtilA.getClipPath?.(shapeA)
		const polygonA = clipPathA
			? intersectPolygonPolygon(pageTransformA.applyToPoints(clipPathA), verticesA)
			: verticesA

		if (!polygonA || polygonA.length === 0) {
			return false
		}

		// Transform polygon A into shape B's local space
		const pageTransformB = editor.getShapePageTransform(shapeB)
		const polygonAInShapeBSpace = pageTransformB.clone().invert().applyToPoints(polygonA)

		// Check if shape B's geometry overlaps with the transformed polygon
		const geometryB = editor.getShapeGeometry(shapeB)
		return geometryB.overlapsPolygon(polygonAInShapeBSpace)
	}
}
