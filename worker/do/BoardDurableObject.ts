import { DurableObject } from 'cloudflare:workers'
import { Environment } from '../environment'

/** A recorded board command, as the client's command log stores it. */
interface StoredCommand {
	commandId: string
	origin: string
	type: string
	status: string
	rev: number | null
	baseRev?: number
	payload: unknown
	createdAt: number
	[key: string]: unknown
}

const MIN_RETAINED_COMMANDS = 1000
const MAX_RETAINED_TRANSCRIPTS = 500

function safeJsonParse<T>(raw: string, label: string): { ok: true; value: T } | { ok: false } {
	try {
		return { ok: true, value: JSON.parse(raw) as T }
	} catch (error) {
		console.warn(`Skipped corrupt ${label} JSON in BoardDurableObject:`, error)
		return { ok: false }
	}
}

/**
 * The board store: local SQLite storage in a Durable Object, scoped by `board_id`.
 * Commands are appended in order, and a full tldraw snapshot is saved periodically.
 */
export class BoardDurableObject extends DurableObject<Environment> {
	private sql: SqlStorage

	constructor(ctx: DurableObjectState, env: Environment) {
		super(ctx, env)
		this.sql = ctx.storage.sql
		this.sql.exec(`
			CREATE TABLE IF NOT EXISTS commands (
				command_id TEXT PRIMARY KEY,
				board_id TEXT NOT NULL,
				seq INTEGER NOT NULL,
				origin TEXT NOT NULL,
				type TEXT NOT NULL,
				status TEXT NOT NULL,
				rev INTEGER,
				base_rev INTEGER,
				payload TEXT NOT NULL,
				details TEXT NOT NULL,
				created_at INTEGER NOT NULL
			);
			CREATE INDEX IF NOT EXISTS commands_by_board ON commands (board_id, seq);
			CREATE INDEX IF NOT EXISTS commands_by_board_id ON commands (board_id, command_id);
			CREATE TABLE IF NOT EXISTS snapshots (
				board_id TEXT NOT NULL,
				rev INTEGER NOT NULL,
				tldraw_snapshot TEXT NOT NULL,
				saved_at INTEGER NOT NULL,
				PRIMARY KEY (board_id, rev)
			);
			CREATE TABLE IF NOT EXISTS transcripts (
				board_id TEXT NOT NULL,
				speaker TEXT NOT NULL,
				text TEXT NOT NULL,
				ts INTEGER NOT NULL
			);
			CREATE INDEX IF NOT EXISTS transcripts_by_board ON transcripts (board_id, ts);
		`)
	}

	/** Append commands in log order inside one transaction. Duplicate command IDs are skipped. */
	appendCommands(boardId: string, commands: StoredCommand[]): number {
		if (commands.length === 0) return 0
		return this.ctx.storage.transactionSync(() => {
			let seq = (this.sql.exec('SELECT MAX(seq) AS seq FROM commands WHERE board_id = ?', boardId).one().seq as number | null) ?? 0
			let added = 0
			for (const command of commands) {
				const { commandId, origin, type, status, rev, baseRev, payload, createdAt, ...details } = command
				const exists =
					this.sql.exec('SELECT 1 FROM commands WHERE board_id = ? AND command_id = ?', boardId, commandId).toArray().length > 0
				if (exists) continue
				seq++
				const inserted = this.sql.exec(
					`INSERT OR IGNORE INTO commands (command_id, board_id, seq, origin, type, status, rev, base_rev, payload, details, created_at)
					 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
					commandId,
					boardId,
					seq,
					origin,
					type,
					status,
					rev,
					baseRev ?? null,
					JSON.stringify(payload),
					JSON.stringify(details),
					createdAt
				)
				if (inserted.rowsWritten > 0) added++
			}
			return added
		})
	}

	/** Save a full snapshot taken at board revision `rev`. Keeps the latest few and prunes old log history. */
	saveSnapshot(boardId: string, rev: number, snapshot: unknown) {
		this.ctx.storage.transactionSync(() => {
			this.sql.exec(
				'INSERT OR REPLACE INTO snapshots (board_id, rev, tldraw_snapshot, saved_at) VALUES (?, ?, ?, ?)',
				boardId,
				rev,
				JSON.stringify(snapshot),
				Date.now()
			)
			this.sql.exec(
				`DELETE FROM snapshots WHERE board_id = ? AND rev NOT IN
				 (SELECT rev FROM snapshots WHERE board_id = ? ORDER BY rev DESC LIMIT 3)`,
				boardId,
				boardId
			)
			const oldestRetained = this.sql
				.exec('SELECT MIN(rev) AS minRev FROM snapshots WHERE board_id = ?', boardId)
				.one().minRev as number | null
			if (oldestRetained !== null) {
				const keepThreshold = this.sql
					.exec(
						'SELECT seq FROM commands WHERE board_id = ? ORDER BY seq DESC LIMIT 1 OFFSET ?',
						boardId,
						MIN_RETAINED_COMMANDS - 1
					)
					.toArray()[0]?.seq as number | undefined
				if (keepThreshold !== undefined) {
					this.sql.exec(
						'DELETE FROM commands WHERE board_id = ? AND seq < ? AND (rev IS NULL OR rev < ?)',
						boardId,
						keepThreshold,
						oldestRetained
					)
				}
			}
		})
	}

	/** Store one line of a voice exchange with the board, capping history to the latest 500 entries. */
	appendTranscript(boardId: string, speaker: string, text: string, ts: number) {
		this.ctx.storage.transactionSync(() => {
			this.sql.exec('INSERT INTO transcripts (board_id, speaker, text, ts) VALUES (?, ?, ?, ?)', boardId, speaker, text, ts)
			this.sql.exec(
				`DELETE FROM transcripts WHERE board_id = ? AND rowid NOT IN
				 (SELECT rowid FROM transcripts WHERE board_id = ? ORDER BY ts DESC, rowid DESC LIMIT ?)`,
				boardId,
				boardId,
				MAX_RETAINED_TRANSCRIPTS
			)
		})
	}

	/** The voice exchanges stored with a board, oldest first. */
	transcripts(boardId: string) {
		return this.sql
			.exec('SELECT speaker, text, ts FROM transcripts WHERE board_id = ? ORDER BY ts, rowid', boardId)
			.toArray()
			.map((row) => ({ speaker: row.speaker as string, text: row.text as string, ts: row.ts as number }))
	}

	/** The latest valid snapshot and the retained command log in order. */
	load(boardId: string) {
		const snapshotRows = this.sql
			.exec('SELECT rev, tldraw_snapshot, saved_at FROM snapshots WHERE board_id = ? ORDER BY rev DESC LIMIT 3', boardId)
			.toArray()
		let snapshot: { rev: number; savedAt: number; document: unknown } | null = null
		for (const row of snapshotRows) {
			const parsed = safeJsonParse<unknown>(row.tldraw_snapshot as string, 'snapshot')
			if (parsed.ok) {
				snapshot = {
					rev: row.rev as number,
					savedAt: row.saved_at as number,
					document: parsed.value,
				}
				break
			}
		}

		const commands: StoredCommand[] = []
		for (const row of this.sql.exec('SELECT * FROM commands WHERE board_id = ? ORDER BY seq', boardId).toArray()) {
			const details = safeJsonParse<Record<string, unknown>>(row.details as string, 'command details')
			const payload = safeJsonParse<unknown>(row.payload as string, 'command payload')
			if (!details.ok || !payload.ok) continue
			commands.push({
				...details.value,
				commandId: row.command_id as string,
				origin: row.origin as string,
				type: row.type as string,
				status: row.status as string,
				rev: row.rev as number | null,
				...(row.base_rev === null ? {} : { baseRev: row.base_rev as number }),
				payload: payload.value,
				createdAt: row.created_at as number,
			})
		}
		return { snapshot, commands }
	}
}
