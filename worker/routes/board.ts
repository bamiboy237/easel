import { IRequest } from 'itty-router'
import { Environment } from '../environment'

const board = (env: Environment) => env.BOARD_DURABLE_OBJECT.get(env.BOARD_DURABLE_OBJECT.idFromName('local'))

function parseBoardId(request: IRequest): string | null {
	const id = request.params.boardId
	return typeof id === 'string' && /^[\w-]{1,64}$/.test(id) ? id : null
}

function badBoardId() {
	return new Response('Invalid board ID.', { status: 400 })
}

async function readJsonBody(request: IRequest): Promise<{ ok: true; data: unknown } | { ok: false }> {
	try {
		return { ok: true, data: await request.json() }
	} catch {
		return { ok: false }
	}
}

function isValidStoredCommand(item: unknown): boolean {
	if (!item || typeof item !== 'object') return false
	const cmd = item as Record<string, unknown>
	return (
		typeof cmd.commandId === 'string' &&
		cmd.commandId.length > 0 &&
		typeof cmd.origin === 'string' &&
		typeof cmd.type === 'string' &&
		typeof cmd.status === 'string' &&
		typeof cmd.createdAt === 'number' &&
		'payload' in cmd
	)
}

export async function loadBoard(request: IRequest, env: Environment) {
	const id = parseBoardId(request)
	if (!id) return badBoardId()
	return Response.json(await board(env).load(id))
}

export async function appendCommands(request: IRequest, env: Environment) {
	const id = parseBoardId(request)
	if (!id) return badBoardId()
	const parsed = await readJsonBody(request)
	if (!parsed.ok) return new Response('Invalid JSON body.', { status: 400 })
	const commands = (parsed.data as { commands?: unknown } | null)?.commands
	if (!Array.isArray(commands) || !commands.every(isValidStoredCommand)) {
		return new Response('Expected valid commands array.', { status: 400 })
	}
	return Response.json({ added: await board(env).appendCommands(id, commands as any[]) })
}

export async function saveSnapshot(request: IRequest, env: Environment) {
	const id = parseBoardId(request)
	if (!id) return badBoardId()
	const parsed = await readJsonBody(request)
	if (!parsed.ok) return new Response('Invalid JSON body.', { status: 400 })
	const { rev, document } = (parsed.data ?? {}) as { rev?: unknown; document?: unknown }
	if (typeof rev !== 'number' || !Number.isInteger(rev) || rev < 0 || !document || typeof document !== 'object') {
		return new Response('Expected rev and document.', { status: 400 })
	}
	await board(env).saveSnapshot(id, rev, document)
	return Response.json({ saved: true })
}

export async function appendTranscript(request: IRequest, env: Environment) {
	const id = parseBoardId(request)
	if (!id) return badBoardId()
	const parsed = await readJsonBody(request)
	if (!parsed.ok) return new Response('Invalid JSON body.', { status: 400 })
	const { speaker, text, ts } = (parsed.data ?? {}) as { speaker?: unknown; text?: unknown; ts?: unknown }
	if ((speaker !== 'user' && speaker !== 'ai') || typeof text !== 'string' || !text.trim() || !Number.isInteger(ts)) {
		return new Response('Expected speaker, text, and ts.', { status: 400 })
	}
	await board(env).appendTranscript(id, speaker, text.slice(0, 4000), ts as number)
	return Response.json({ saved: true })
}

export async function loadTranscripts(request: IRequest, env: Environment) {
	const id = parseBoardId(request)
	if (!id) return badBoardId()
	return Response.json({ transcripts: await board(env).transcripts(id) })
}
