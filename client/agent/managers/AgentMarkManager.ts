import { atom, b64Vecs, Box, BoxModel, createShapeId, Editor, renderPlaintextFromRichText, TLRichText, TLShapeId, VecModel } from 'tldraw'
import { convertTldrawShapeToFocusedShape } from '../../../shared/format/convertTldrawShapeToFocusedShape'
import { getCameraFollow } from '../../voice/follow'
import { findClearSpaceBeside, findNoteSpot, getUsableViewBounds, overlapsShapes } from '../findClearSpace'
import { classifyStroke, findMarkTargets, MARK_INTENTS, MARK_LABELS, MarkKind } from '../marks'
import { VoiceListener } from '../voice'
import { ANNOTATION_BINDING, bindAnnotation, followDescendants } from '../../shapes/AnnotationBindingUtil'
import { getThreadOpenAt, getThreadOwnIds, markThreadFresh, measureThreadHeight, PIN_SIZE, THREAD_TYPE, THREAD_WIDTH, ThreadEntry, ThreadShape } from '../../shapes/ThreadShapeUtil'
import { getBoardSettings } from '../boardSettings'
import { isRestoringRecords } from '../restoring'
import { BaseAgentManager } from './BaseAgentManager'

/** The mark's stroke is drawn at this scale of the pen's smallest size. */
const MARK_SCALE = 0.7

/** How long the "Ask about this" chip stays after a pen circle. */
const CHIP_MS = 4000

/** What the board stores on a mark's stroke, so threads and bindings can find it later. */
export interface MarkMeta {
	id: string
	kind: MarkKind
	targetIds: TLShapeId[]
	question: string | null
	/** A pen circle the user drew and then asked about. It stays their drawing. */
	adopted?: boolean
}

/** A mark the user is composing: drawn, with an inferred target, not yet asked. */
export interface MarkDraft {
	id: string
	kind: MarkKind
	/** Page bounds of the stroke, or of the target for a tap. */
	bounds: BoxModel
	/** The stroke on the board, or null for a tap. */
	shapeId: TLShapeId | null
	targetIds: TLShapeId[]
	/** True when the stroke is the user's own pen drawing, which dropping the mark must keep. */
	adopted?: boolean
	/** Where the user dragged the question note, on the page. Its thread opens there. */
	noteAt?: VecModel
}

/** The mark the current request is about, sent to the model with a crop of its region. */
export interface ActiveMark extends MarkDraft {
	text: string
	/** The thread the answer goes in, and what was said in it before this question. */
	threadId: TLShapeId
	history: ThreadEntry[]
}

/**
 * Marks: the user circles, underlines, strikes through, scribbles on, or taps
 * something, and asks about it. The app infers the target and shows it; the
 * user can add or remove targets before asking. Every board change goes
 * through the command model as a user command.
 */
export class AgentMarkManager extends BaseAgentManager {
	private $draft = atom<MarkDraft | null>('mark draft', null)
	private $stroke = atom<VecModel[] | null>('mark stroke', null)
	private $active = atom<ActiveMark | null>('active mark', null)
	/** A mark asked about, waiting for its request to start. */
	private pending: ActiveMark | null = null
	/** A pen circle the user just drew, offered as a mark for a few seconds. */
	private $chip = atom<{ shapeId: TLShapeId; bounds: BoxModel } | null>('mark chip', null)
	private chipTimeout: ReturnType<typeof setTimeout> | null = null
	private reflowRaf: number | null = null
	/** Mark and speak: whether the app is listening for the question, and what it heard. */
	private listener: VoiceListener | null = null
	private $listening = atom<'off' | 'starting' | 'listening' | 'heard'>('mark listening', 'off')
	private $spoken = atom<string | null>('mark spoken', null)
	/** Set when the user asks while still speaking: the question goes once the last words arrive. */
	private askWhenHeard: string | null = null

	constructor(agent: ConstructorParameters<typeof BaseAgentManager>[0]) {
		super(agent)
		const { editor } = agent
		// The microphone and pending timers never outlive the app.
		this.disposables.add(() => {
			this.stopListening()
			if (this.chipTimeout) {
				clearTimeout(this.chipTimeout)
				this.chipTimeout = null
			}
			if (this.reflowRaf !== null) {
				cancelAnimationFrame(this.reflowRaf)
				this.reflowRaf = null
			}
		})
		// When a drag or resize ends, threads that followed onto other work move
		// clear. Only an actual move counts: the selection's bounds are noted at
		// pointer down and compared after the release settles.
		let pressed: { ids: TLShapeId[]; bounds: Box | undefined } | null = null
		const handleEvent = (info: { name: string }) => {
			if (info.name === 'pointer_down') {
				const ids = editor.getSelectedShapeIds()
				pressed = { ids: [...ids], bounds: editor.getSelectionPageBounds()?.clone() }
				return
			}
			if (info.name !== 'pointer_up' || !pressed) return
			const before = pressed
			pressed = null
			if (this.reflowRaf !== null) cancelAnimationFrame(this.reflowRaf)
			this.reflowRaf = requestAnimationFrame(() => {
				this.reflowRaf = null
				const ids = editor.getSelectedShapeIds()
				const after = editor.getSelectionPageBounds()
				if (ids.length === 0 || !after || (before.bounds && before.bounds.equals(after))) return
				this.reflowThreadsAfterMove(ids)
			})
		}
		editor.on('event', handleEvent)
		this.disposables.add(() => editor.off('event', handleEvent))
		// Annotations on shapes inside a moved frame or group follow too.
		this.disposables.add(
			editor.store.sideEffects.registerAfterChangeHandler('shape', (prev, next) => {
				if (prev.x === next.x && prev.y === next.y && prev.rotation === next.rotation) return
				if (editor.getSortedChildIdsForParent(next.id).length === 0) return
				followDescendants(editor, next.id)
			})
		)
		// A thread grows to hold its entries, each line on a rule. New words in a
		// folded thread, such as an answer, open it again.
		this.disposables.add(
			editor.store.sideEffects.registerBeforeChangeHandler('shape', (prev, next) => {
				if (isRestoringRecords() || next.type !== THREAD_TYPE) return next
				const thread = next as ThreadShape
				if ((prev as ThreadShape).props.entries === thread.props.entries) return next
				const h = measureThreadHeight(editor, thread.props.entries)
				if (!thread.props.folded) return { ...thread, props: { ...thread.props, h } }
				// The note opens where it would if the user clicked its pin, and settles in.
				markThreadFresh(thread.id)
				const spot = this.getNoteSpot(thread, h)
				const local = editor.getPointInParentSpace(thread.id, { x: spot.x, y: spot.y })
				return { ...thread, x: local.x, y: local.y, props: { ...thread.props, folded: false, w: THREAD_WIDTH, h } }
			})
		)
		// A pin stays on its mark's corner, even when a resize moves the corner
		// differently from the target's edge the thread follows.
		this.disposables.add(
			editor.store.sideEffects.registerAfterChangeHandler('shape', (prev, next) => {
				if (!next.meta.mark || (prev.x === next.x && prev.y === next.y && prev.props === next.props)) return
				for (const shape of editor.getCurrentPageShapes()) {
					if (shape.type !== THREAD_TYPE) continue
					const thread = shape as ThreadShape
					if (!thread.props.folded || thread.props.markShapeId !== next.id) continue
					const spot = this.getPinSpot(thread)
					const local = editor.getPointInParentSpace(thread.id, spot)
					if (Math.abs(local.x - thread.x) < 0.5 && Math.abs(local.y - thread.y) < 0.5) continue
					editor.updateShape<ThreadShape>({ id: thread.id, type: THREAD_TYPE, x: local.x, y: local.y })
				}
			})
		)
		// When the user finishes a pen circle around something, offer to ask about
		// it. The offer never asks by itself: only a tap on the chip does.
		this.disposables.add(
			editor.store.sideEffects.registerAfterChangeHandler('shape', (prev, next, source) => {
				if (source !== 'user' || next.type !== 'draw' || this.agent.getIsActingOnEditor()) return
				const wasComplete = (prev.props as { isComplete?: boolean }).isComplete
				const isComplete = (next.props as { isComplete?: boolean }).isComplete
				if (wasComplete || !isComplete || next.meta.mark) return
				const points = getDrawPagePoints(editor, next.id)
				if (points.length < 8 || classifyStroke(editor, points) !== 'circle') return
				if (findMarkTargets(editor, points, 'circle').filter((id) => id !== next.id).length === 0) return
				const bounds = editor.getShapePageBounds(next.id)
				if (bounds) this.offerChip(next.id, bounds.toJson())
			})
		)
	}

	/** The pen circle offered as a mark right now, if any. */
	getChip() {
		return this.$chip.get()
	}

	private offerChip(shapeId: TLShapeId, bounds: BoxModel) {
		this.$chip.set({ shapeId, bounds })
		if (this.chipTimeout) clearTimeout(this.chipTimeout)
		this.chipTimeout = setTimeout(() => this.dismissChip(), CHIP_MS)
	}

	dismissChip() {
		this.$chip.set(null)
		if (this.chipTimeout) clearTimeout(this.chipTimeout)
		this.chipTimeout = null
	}

	/** Tap on the chip: the pen circle becomes a mark and the question box opens. */
	acceptChip() {
		const chip = this.$chip.get()
		this.dismissChip()
		if (!chip) return
		this.adoptStroke(chip.shapeId)
		this.startListening()
		// The Mark tool lets the user click shapes to fix the target.
		this.agent.editor.setCurrentTool('mark')
	}

	/** Whether the app is listening for the question: starting, listening, heard speech, or off. */
	getListening() {
		return this.$listening.get()
	}

	/** The words heard so far for the open mark, or null. */
	getSpoken() {
		return this.$spoken.get()
	}

	/**
	 * Start listening as soon as a mark is made, so marking and speaking feel
	 * like one motion. Only marks start listening: ordinary drawing never does.
	 * If the microphone or the voice session is unavailable, the user types.
	 */
	startListening() {
		this.stopListening()
		const draft = this.$draft.get()
		if (!draft) return
		const { editor } = this.agent
		// Words on the marked shapes help the transcription spell them.
		const keywords = draft.targetIds
			.map((id) => editor.getShape(id))
			.map((shape) => (shape?.props as { richText?: TLRichText } | undefined)?.richText)
			.filter((richText): richText is TLRichText => !!richText)
			.map((richText) => renderPlaintextFromRichText(editor, richText).trim())
			.filter(Boolean)
		const listener = new VoiceListener({
			onText: (text) => {
				if (this.listener === listener) this.$spoken.set(text)
			},
			onSpeech: () => {
				if (this.listener === listener) this.$listening.set('heard')
			},
			onEnd: (text) => {
				if (this.listener !== listener) return
				this.listener = null
				this.$listening.set('off')
				if (text) this.$spoken.set(text)
				// The user asked while still speaking: ask now, with the final words.
				const typed = this.askWhenHeard
				if (typed !== null) {
					this.askWhenHeard = null
					this.ask(text ?? typed)
					return
				}
				// The user stopped talking: the question goes as heard, with no Enter.
				// Typing stops listening first, so a typed question still waits for Enter.
				if (text && this.$draft.get()) this.ask(text)
			},
		})
		this.listener = listener
		this.$spoken.set(null)
		this.$listening.set('starting')
		void listener.start(keywords).then((ok) => {
			if (ok && this.listener === listener && this.$listening.get() === 'starting') this.$listening.set('listening')
		})
	}

	/** Stop listening. Typing stops it and keeps the words heard so far. */
	stopListening() {
		this.askWhenHeard = null
		this.listener?.cancel()
		this.listener = null
		this.$listening.set('off')
	}

	reset(): void {
		this.$draft.set(null)
		this.$stroke.set(null)
		this.$active.set(null)
		this.pending = null
		this.dismissChip()
		this.stopListening()
	}

	getDraft(): MarkDraft | null {
		return this.$draft.get()
	}

	/** The stroke being drawn right now, in page points, for the live preview. */
	getStroke(): VecModel[] | null {
		return this.$stroke.get()
	}

	setStroke(points: VecModel[] | null) {
		this.$stroke.set(points)
	}

	/** The mark the current request asks about, if any. */
	getActive(): ActiveMark | null {
		return this.$active.get()
	}

	/**
	 * A user request takes the pending mark, or clears the last one. The agent's
	 * own follow-up passes keep the mark, so continuations still know what it is about.
	 */
	onRequestStart(source: string, agentMessages: string[]) {
		if (source === 'self') return
		// The mark belongs to the request that asked it. A different user request,
		// such as a chat message that replaced a queued mark question, drops it.
		const pending = this.pending
		this.$active.set(pending && agentMessages[0] === pending.text ? pending : null)
		this.pending = null
	}

	/** Finish a stroke: classify it, find its targets, keep it on the board, and open the composer. */
	finishStroke(points: VecModel[]) {
		const { editor } = this.agent
		this.$stroke.set(null)
		this.cancelDraft()
		const kind = classifyStroke(editor, points)
		const targetIds = findMarkTargets(editor, points, kind)
		const id = `mark-${Date.now().toString(36)}`

		let shapeId: TLShapeId | null = null
		let bounds: BoxModel = Box.FromPoints(points).toJson()
		if (kind === 'tap') {
			const target = targetIds[0] ? editor.getShapePageBounds(targetIds[0]) : null
			if (!target) return
			bounds = target.toJson()
		} else {
			shapeId = createShapeId(id)
			const origin = points[0]
			const meta: MarkMeta = { id, kind, targetIds, question: null }
			this.agent.commands.execute('user', 'mark', () => {
				editor.createShape({
					id: shapeId!,
					// A thin dashed red-pencil stroke: a teacher's circle, and clearly not part of the drawing.
					type: 'draw',
					x: origin.x,
					y: origin.y,
					props: {
						color: 'red',
						size: 's',
						dash: 'dashed',
						// Thinner than the pen's smallest size, to match the pencil preview.
						scale: MARK_SCALE,
						isComplete: true,
						segments: [
							{
								type: 'free',
								path: b64Vecs.encodePoints(
									points.map((p) => ({ x: p.x - origin.x, y: p.y - origin.y, z: 0.5 }))
								),
							},
						],
					},
					meta: { mark: meta as unknown as Record<string, never> },
				})
			})
		}
		this.$draft.set({ id, kind, bounds, shapeId, targetIds })
		this.startListening()
	}

	/**
	 * Turn a circle the user drew with the ordinary pen into a mark, after they
	 * tap its "Ask about this" chip. The drawing stays theirs; dropping the mark
	 * keeps it.
	 */
	adoptStroke(shapeId: TLShapeId) {
		const { editor } = this.agent
		const shape = editor.getShape(shapeId)
		const bounds = editor.getShapePageBounds(shapeId)
		if (!shape || !bounds) return
		this.cancelDraft()
		const points = getDrawPagePoints(editor, shapeId)
		const kind = classifyStroke(editor, points)
		const targetIds = findMarkTargets(editor, points, kind).filter((id) => id !== shapeId)
		this.$draft.set({ id: `mark-${Date.now().toString(36)}`, kind, bounds: bounds.toJson(), shapeId, targetIds, adopted: true })
	}

	/** The user dragged the question note: keep it there, and open the thread there. */
	moveDraftNote(at: VecModel) {
		const draft = this.$draft.get()
		if (!draft) return
		this.$draft.set({ ...draft, noteAt: { x: at.x, y: at.y } })
	}

	/** Add a shape to the draft's targets, or take it out. */
	toggleTarget(shapeId: TLShapeId) {
		const draft = this.$draft.get()
		if (!draft) return
		const shape = this.agent.editor.getShape(shapeId)
		if (!shape || shape.meta.mark || shape.id === draft.shapeId) return
		const targetIds = draft.targetIds.includes(shapeId)
			? draft.targetIds.filter((id) => id !== shapeId)
			: [...draft.targetIds, shapeId]
		this.$draft.set({ ...draft, targetIds })
	}

	/** Drop the draft and its stroke. */
	cancelDraft() {
		this.stopListening()
		this.$spoken.set(null)
		const draft = this.$draft.get()
		if (!draft) return
		this.$draft.set(null)
		const { editor } = this.agent
		if (draft.shapeId && !draft.adopted && editor.getShape(draft.shapeId)) {
			this.agent.commands.execute('user', 'mark-cancel', () => editor.deleteShapes([draft.shapeId!]))
		}
	}

	/** Ask about the draft. With no text, the kind of mark is the question. */
	ask(text: string) {
		// Still speaking: finish listening first, and ask once the last words arrive.
		if (this.listener && this.$listening.get() === 'heard') {
			this.askWhenHeard = text
			this.listener.finish()
			return
		}
		this.stopListening()
		this.$spoken.set(null)
		const draft = this.$draft.get()
		if (!draft) return
		const { editor } = this.agent
		// The thread shows the question in the user's words; the agent gets what the mark means.
		const question = text.trim() || MARK_LABELS[draft.kind]
		const intent = text.trim() || MARK_INTENTS[draft.kind]
		this.$draft.set(null)

		const targetIds = draft.targetIds.filter((id) => editor.getShape(id))
		if (draft.shapeId && editor.getShape(draft.shapeId)) {
			this.agent.commands.execute('user', 'mark-ask', () => {
				const shape = editor.getShape(draft.shapeId!)!
				const meta: MarkMeta = { id: draft.id, kind: draft.kind, targetIds, question, ...(draft.adopted ? { adopted: true } : {}) }
				editor.updateShape({ id: shape.id, type: shape.type, meta: { ...shape.meta, mark: meta as unknown as Record<string, never> } })
			})
		}

		// The answer lives in a thread beside the mark, where the question box was.
		const markBounds = Box.From(draft.bounds)
		const entries: ThreadEntry[] = [{ author: 'user', text: question }]
		const h = measureThreadHeight(editor, entries)
		// Right beside the mark, where the question was typed. Answers grow the note
		// downward, so leave room for two more lines; a longer answer moves the note
		// once, when it is finished, if it would cover something.
		const room = { w: THREAD_WIDTH, h: h + 2 * 24 }
		const spot =
			(draft.noteAt ? new Box(draft.noteAt.x, draft.noteAt.y, THREAD_WIDTH, h) : null) ??
			findNoteSpot(editor, markBounds, room) ??
			(() => {
				const beside = findClearSpaceBeside(editor, markBounds, room)
				return beside && editor.getViewportPageBounds().contains(beside) ? beside : null
			})() ??
			new Box(markBounds.maxX + 24, markBounds.y, THREAD_WIDTH, h)
		const threadId = createShapeId(`thread-${draft.id}`)
		markThreadFresh(threadId)
		this.agent.commands.execute('user', 'thread', () => {
			editor.createShape<ThreadShape>({
				id: threadId,
				type: THREAD_TYPE,
				x: spot.x,
				y: spot.y,
				props: {
					w: THREAD_WIDTH,
					h,
					kind: draft.kind,
					markShapeId: draft.shapeId ?? '',
					targetIds,
					entries,
					detached: false,
				},
			})
			// The mark and its thread follow the shapes they point at.
			bindAnnotation(editor, threadId, targetIds)
			if (draft.shapeId && editor.getBindingsFromShape(draft.shapeId, ANNOTATION_BINDING).length === 0) {
				bindAnnotation(editor, draft.shapeId, targetIds)
			}
		})
		// The answer is to what the user is looking at, so when its note landed out
		// of view, the camera glides to show the mark and the note together.
		const noteBox = editor.getShapePageBounds(threadId)
		if (noteBox) getCameraFollow(editor).revealWithAnchor(noteBox, markBounds, { justAsked: true })
		// The question is asked, so the mark is done: the next drag selects or
		// moves, as it would anywhere else, instead of making another mark.
		if (editor.getCurrentToolId() === 'mark') editor.setCurrentTool('select')
		this.send({ ...draft, targetIds, text: intent, threadId, history: [] }, question)
	}

	/** What a thread is about on the board: its mark, or its targets, or the thread itself. */
	private getThreadSubject(thread: ThreadShape): Box {
		const { editor } = this.agent
		const markId = thread.props.markShapeId as TLShapeId
		const targets = thread.props.targetIds
			.map((id) => editor.getShapePageBounds(id as TLShapeId))
			.filter((b): b is Box => !!b)
		return (
			(markId && editor.getShapePageBounds(markId)) ||
			(targets.length > 0 ? Box.Common(targets) : null) ||
			editor.getShapePageBounds(thread.id)!
		)
	}

	/** Move a thread so its top left is at a page point. */
	private placeThread(
		thread: ThreadShape,
		at: { x: number; y: number },
		props: Partial<ThreadShape['props']>,
		meta?: ThreadShape['meta']
	) {
		const { editor } = this.agent
		const local = editor.getPointInParentSpace(thread.id, at)
		editor.updateShape<ThreadShape>({ id: thread.id, type: THREAD_TYPE, x: local.x, y: local.y, props, ...(meta ? { meta } : {}) })
	}

	/**
	 * After the user drags or resizes shapes, an open thread that followed them
	 * onto other work moves to the nearest clear spot beside its mark, once.
	 */
	private reflowThreadsAfterMove(moved: TLShapeId[]) {
		const { editor } = this.agent
		const movedSet = new Set<string>(moved)
		for (const id of moved) editor.visitDescendants(id, (child) => void movedSet.add(child))
		const selected = new Set<string>(editor.getSelectedShapeIds())
		// A thread the agent is answering stays put until the answer is in, so
		// moving it now cannot make the answer stale.
		const answering = this.agent.requests.isGenerating() ? this.getActive()?.threadId : undefined
		const threads = editor.getCurrentPageShapes().filter((shape): shape is ThreadShape => {
			if (shape.type !== THREAD_TYPE) return false
			const thread = shape as ThreadShape
			if (thread.props.folded || selected.has(thread.id) || thread.id === answering) return false
			return [thread.props.markShapeId, ...thread.props.targetIds].some((id) => movedSet.has(id))
		})
		if (threads.length === 0) return
		this.agent.commands.execute('user', 'thread-reflow', () => {
			// One at a time, so each search sees the notes already moved and two
			// notes never land on the same spot.
			for (const thread of threads) {
				const note = editor.getShapePageBounds(thread.id)
				if (!note || !overlapsShapes(editor, note, getThreadOwnIds(editor, thread))) continue
				const spot = this.getNoteSpot(thread, thread.props.h)
				this.placeThread(thread, { x: spot.x, y: spot.y }, {})
			}
		})
	}

	/**
	 * Fold a thread to a small pin at the top right corner of its mark. Folding
	 * keeps whether it is resolved, unless resolving is what folds it.
	 */
	foldThread(threadId: TLShapeId, resolve = false) {
		const { editor } = this.agent
		const thread = editor.getShape<ThreadShape>(threadId)
		if (!thread || thread.type !== THREAD_TYPE) return
		const resolved = resolve || thread.props.resolved
		editor.markHistoryStoppingPoint('thread-fold')
		markThreadFresh(threadId)
		// Remember where the note sat beside its mark, so opening the pin puts it back.
		const subject = this.getThreadSubject(thread)
		const note = editor.getShapePageBounds(thread.id)
		const openAt = !thread.props.folded && note ? { dx: note.x - subject.x, dy: note.y - subject.y } : getThreadOpenAt(thread)
		this.agent.commands.execute('user', resolve ? 'thread-resolve' : 'thread-fold', () => {
			this.placeThread(
				thread,
				this.getPinSpot(thread),
				{ folded: true, resolved, w: PIN_SIZE, h: PIN_SIZE },
				{ ...thread.meta, ...(openAt ? { openAt: { ...openAt } } : {}) }
			)
			editor.selectNone()
		})
	}

	/** Where a folded thread's pin sits: centered on the top right corner of its mark. */
	private getPinSpot(thread: ThreadShape) {
		const subject = this.getThreadSubject(thread)
		return { x: subject.maxX - PIN_SIZE / 2, y: subject.y - PIN_SIZE / 2 }
	}

	/** Where an opening thread's note goes: the nearest clear spot beside its mark. */
	private getNoteSpot(thread: ThreadShape, h: number) {
		const { editor } = this.agent
		const subject = this.getThreadSubject(thread)
		const ignore = getThreadOwnIds(editor, thread)
		// Where the note sat before it was folded, if that place is still clear and in view.
		const openAt = getThreadOpenAt(thread)
		if (openAt) {
			const before = new Box(subject.x + openAt.dx, subject.y + openAt.dy, THREAD_WIDTH, h)
			if (!overlapsShapes(editor, before, ignore) && getUsableViewBounds(editor).contains(before)) return before
		}
		return (
			findNoteSpot(editor, subject, { w: THREAD_WIDTH, h }, ignore) ??
			new Box(subject.maxX + 24, subject.y, THREAD_WIDTH, h)
		)
	}

	/** Open a folded thread beside its mark again, at the nearest clear spot. */
	openThread(threadId: TLShapeId) {
		const { editor } = this.agent
		const thread = editor.getShape<ThreadShape>(threadId)
		if (!thread || thread.type !== THREAD_TYPE || !thread.props.folded) return
		const h = measureThreadHeight(editor, thread.props.entries)
		const spot = this.getNoteSpot(thread, h)
		editor.markHistoryStoppingPoint('thread-open')
		markThreadFresh(threadId)
		this.agent.commands.execute('user', 'thread-open', () => {
			this.placeThread(thread, { x: spot.x, y: spot.y }, { folded: false, w: THREAD_WIDTH, h })
			editor.select(thread.id)
		})
	}

	/**
	 * Resolve a thread. Depending on the board's setting, it folds to a pin with
	 * a check, or it goes away with its pencil mark. A pen circle the user drew
	 * and turned into a mark is their drawing, so it stays.
	 */
	resolveThread(threadId: TLShapeId) {
		const { editor } = this.agent
		const thread = editor.getShape<ThreadShape>(threadId)
		if (!thread || thread.type !== THREAD_TYPE) return
		if (getBoardSettings(editor).resolvedThreads === 'pin') {
			this.foldThread(threadId, true)
			return
		}
		const mark = editor.getShape(thread.props.markShapeId as TLShapeId)
		const markMeta = mark?.meta.mark as MarkMeta | undefined
		const ids = [thread.id, ...(mark && markMeta && !markMeta.adopted ? [mark.id] : [])]
		editor.markHistoryStoppingPoint('thread-remove')
		this.agent.commands.execute('user', 'thread-remove', () => editor.deleteShapes(ids))
	}

	/** A follow-up question typed in a thread: it joins the same thread and asks again. */
	followUp(threadId: TLShapeId, text: string) {
		const { editor } = this.agent
		const thread = editor.getShape<ThreadShape>(threadId)
		const question = text.trim()
		if (!thread || !question) return
		// While the agent is still answering in this thread, its preview would be
		// rolled back over the new question, so the follow-up waits.
		if (this.agent.requests.isGenerating() && this.getActive()?.threadId === threadId) return
		const history = thread.props.entries
		this.agent.commands.execute('user', 'thread-follow-up', () => {
			// A new question reopens a resolved thread.
			editor.updateShape<ThreadShape>({
				id: threadId,
				type: THREAD_TYPE,
				props: { entries: [...history, { author: 'user', text: question }], resolved: false },
			})
		})
		const targetIds = thread.props.targetIds.filter((id) => editor.getShape(id as TLShapeId)) as TLShapeId[]
		const markId = thread.props.markShapeId as TLShapeId
		const targetBounds = targetIds.map((id) => editor.getShapePageBounds(id)).filter((b): b is Box => !!b)
		const bounds =
			(markId && editor.getShapePageBounds(markId)) ||
			(targetBounds.length > 0 ? Box.Common(targetBounds) : null) ||
			editor.getShapePageBounds(threadId)!
		this.send(
			{ id: threadId, kind: thread.props.kind as MarkKind, bounds: bounds.toJson(), shapeId: markId || null, targetIds, text: question, threadId, history },
			question
		)
	}

	/**
	 * Ask the agent about a mark. The targets and the thread go with this request
	 * only, as user context, so the agent may change the targets if the question
	 * asks it to and may answer in the thread. Like the chat input, a new
	 * question interrupts any request still running.
	 */
	private send(mark: ActiveMark, shown: string) {
		const { editor } = this.agent
		const shapes = [...mark.targetIds, mark.threadId]
			.map((id) => editor.getShape(id))
			.filter((s) => !!s)
			.map((s) => convertTldrawShapeToFocusedShape(editor, s))
		this.pending = mark
		this.agent.interrupt({
			input: {
				agentMessages: [mark.text],
				userMessages: [shown],
				bounds: editor.getViewportPageBounds(),
				source: 'user',
				contextItems: shapes.length > 0 ? [{ type: 'shapes', shapes, source: 'user' }] : [],
			},
		})
	}
}

/** The page points of a draw shape's first stroke. */
export function getDrawPagePoints(editor: Editor, shapeId: TLShapeId): VecModel[] {
	const shape = editor.getShape(shapeId)
	if (!shape || shape.type !== 'draw') return []
	const transform = editor.getShapePageTransform(shapeId)
	const segments = (shape.props as { segments: { path: string; dim?: 2 | 3 }[] }).segments
	return segments.flatMap((segment) => b64Vecs.decodePoints(segment.path, segment.dim).map((p) => transform.applyToPoint(p)))
}
