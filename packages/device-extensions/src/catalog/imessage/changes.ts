import type { DeviceExtensionHost } from '../../contract.ts'
import { fingerprint, integer, native, object, text } from './core.ts'

type Reference = { chatId: number; messageId: number; createdAt: string }
type Batch = {
	started: number
	source: string
	through: number
	entries: Array<Reference>
	hasMore: boolean
}
type ChangesPage = {
	entries: Array<Reference>
	nextCursor: string
	hasMore: boolean
	dispatched: number
}

function parseCursor(value: unknown) {
	const parts = /^v1:(\d{13}):(\d{1,16}):([a-f0-9]{64})$/.exec(
		text(value, 'cursor', 110),
	)
	if (!parts || !Number.isSafeInteger(Number(parts[2])))
		throw new Error('Invalid changes cursor.')
	return {
		started: Number(parts[1]),
		since: Number(parts[2]),
		checksum: parts[3],
	}
}

export async function changes(
	host: DeviceExtensionHost,
	input: unknown,
): Promise<ChangesPage> {
	const p = object(input, ['cursor', 'limit', 'emit'])
	const at = p.cursor === undefined ? null : parseCursor(p.cursor)
	if (p.emit !== undefined && typeof p.emit !== 'boolean')
		throw new Error('emit must be a boolean.')
	if (p.emit)
		throw new Error(
			'The extension does not publish package events. Use changes with a saved cursor.',
		)
	const batch = await native<Batch>(host, {
		action: 'changes',
		limit: integer(p.limit, 'limit', 20, 50),
		...(at ? { started: at.started, since: at.since } : {}),
	})
	const checksum = (id: number) =>
		fingerprint([host.contextId, batch.source, batch.started, id])
	if (at && at.checksum !== (await checksum(at.since))) {
		throw new Error(
			'This cursor does not match the Messages library. Start a new cursor on the intended Mac.',
		)
	}
	const entries = batch.entries.map(({ chatId, messageId, createdAt }) => ({
		chatId,
		messageId,
		createdAt,
	}))
	const nextCursor = [
		'v1',
		batch.started,
		batch.through,
		await checksum(batch.through),
	].join(':')
	return { entries, nextCursor, hasMore: batch.hasMore, dispatched: 0 }
}
