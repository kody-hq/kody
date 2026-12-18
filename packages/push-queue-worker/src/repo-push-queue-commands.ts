/**
 * Parse receive-pack command pkt-lines and build / read report-status for the
 * push queue's landed-ref cache. Kept small and dependency-free so the DO can
 * reject already-stale pushes without an Artifacts round trip.
 */

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder()

/** SHA-1 (40) or SHA-256 (64) hex object ids, including the all-zero delete/create oid. */
const oidPattern = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i

export type ReceivePackCommand = {
	oldOid: string
	newOid: string
	ref: string
}

export type ParsedReceivePackCommands = {
	commands: Array<ReceivePackCommand>
	/** True when the first command advertised side-band or side-band-64k. */
	sideband: boolean
	/** True when the first command advertised report-status. */
	reportStatus: boolean
}

/**
 * How far into a pack we read looking for the command flush. Command sections
 * are tiny; anything past this is treated as unparseable and falls through.
 */
export const receivePackCommandPrefixLimitBytes = 64 * 1024

function isZeroOid(oid: string) {
	return /^0+$/i.test(oid)
}

export function encodeGitPktLineBytes(
	payload: string | Uint8Array,
): Uint8Array {
	const body =
		typeof payload === 'string' ? textEncoder.encode(payload) : payload
	const length = body.byteLength + 4
	if (length > 0xffff) {
		throw new Error(`Git pkt-line payload too large (${length} bytes).`)
	}
	const header = textEncoder.encode(length.toString(16).padStart(4, '0'))
	const packet = new Uint8Array(header.byteLength + body.byteLength)
	packet.set(header)
	packet.set(body, header.byteLength)
	return packet
}

export function encodeGitFlushPktBytes(): Uint8Array {
	return textEncoder.encode('0000')
}

function encodeSidebandPkt(band: number, payload: Uint8Array): Uint8Array {
	const framed = new Uint8Array(1 + payload.byteLength)
	framed[0] = band
	framed.set(payload, 1)
	return encodeGitPktLineBytes(framed)
}

function parseHexLength(bytes: Uint8Array, offset: number) {
	let value = 0
	for (let i = 0; i < 4; i += 1) {
		const code = bytes[offset + i]!
		const digit =
			code >= 0x30 && code <= 0x39
				? code - 0x30
				: code >= 0x61 && code <= 0x66
					? code - 0x57
					: code >= 0x41 && code <= 0x46
						? code - 0x37
						: -1
		if (digit < 0) return null
		value = value * 16 + digit
	}
	return value
}

function concatBytes(parts: Array<Uint8Array>) {
	const total = parts.reduce((sum, part) => sum + part.byteLength, 0)
	const merged = new Uint8Array(total)
	let offset = 0
	for (const part of parts) {
		merged.set(part, offset)
		offset += part.byteLength
	}
	return merged
}

/**
 * Parse `old-oid SP new-oid SP ref` command lines from the head of a
 * receive-pack request body (before the pack stream). Returns null when the
 * framing is incomplete or invalid so callers fall through to a normal send.
 */
export function parseReceivePackCommands(
	body: Uint8Array,
): ParsedReceivePackCommands | null {
	const commands: Array<ReceivePackCommand> = []
	let sideband = false
	let reportStatus = false
	let offset = 0
	let sawFlush = false
	while (offset + 4 <= body.byteLength) {
		const length = parseHexLength(body, offset)
		if (length === null) return null
		if (length === 0) {
			sawFlush = true
			offset += 4
			break
		}
		if (length < 4) return null
		if (offset + length > body.byteLength) return null
		let text = textDecoder.decode(body.subarray(offset + 4, offset + length))
		offset += length
		const nul = text.indexOf('\0')
		if (nul !== -1) {
			const caps = text
				.slice(nul + 1)
				.replace(/\n$/, '')
				.toLowerCase()
				.split(/\s+/)
			sideband = caps.some(
				(cap) => cap === 'side-band' || cap === 'side-band-64k',
			)
			reportStatus = caps.some(
				(cap) => cap === 'report-status' || cap === 'report-status-v2',
			)
			text = text.slice(0, nul)
		}
		text = text.replace(/\n$/, '')
		const parts = text.split(' ')
		if (parts.length < 3) return null
		const oldOid = parts[0]!
		const newOid = parts[1]!
		const ref = parts.slice(2).join(' ')
		if (!oidPattern.test(oldOid) || !oidPattern.test(newOid) || !ref) {
			return null
		}
		commands.push({
			oldOid: oldOid.toLowerCase(),
			newOid: newOid.toLowerCase(),
			ref,
		})
	}
	if (!sawFlush || commands.length === 0) return null
	return { commands, sideband, reportStatus }
}

/**
 * Per-ref tip this queue last landed, plus the single previous tip that
 * command overwrote. Known-stale means old-oid === previous (the hot path for
 * N agents racing one ref). Older or unknown old-oids fall through so a
 * force-push rewind to a historical oid cannot wedge the cache.
 */
export type LandedRefState = {
	tip: string
	/** Immediate predecessor tip overwritten by the last successful land. */
	previous: string | null
}

/**
 * True when every command's old-oid is the tip this queue just moved past.
 * Cache misses and unknown old-oids (outside writers / rewinds) are not stale.
 * `previous === tip` (no-op land) must not count as stale or later pushes from
 * that tip would wedge until the Durable Object resets.
 */
export function allReceivePackCommandsKnownStale(
	commands: ReadonlyArray<ReceivePackCommand>,
	landedRefs: ReadonlyMap<string, LandedRefState>,
) {
	if (commands.length === 0) return false
	return commands.every((command) => {
		const state = landedRefs.get(command.ref)
		if (!state || state.previous === null) return false
		return command.oldOid === state.previous && command.oldOid !== state.tip
	})
}

/** Build a report-status body that rejects every command with `fetch first`. */
export function buildStaleFetchFirstReportStatus(
	commands: ReadonlyArray<ReceivePackCommand>,
	options: { sideband: boolean } = { sideband: false },
): Uint8Array {
	const statusParts: Array<Uint8Array> = [encodeGitPktLineBytes('unpack ok\n')]
	for (const command of commands) {
		statusParts.push(encodeGitPktLineBytes(`ng ${command.ref} fetch first\n`))
	}
	statusParts.push(encodeGitFlushPktBytes())
	const status = concatBytes(statusParts)
	if (!options.sideband) return status
	// side-band-64k: keep well under 65520 payload bytes per packet.
	const maxPayload = 65515
	const packets: Array<Uint8Array> = []
	for (let offset = 0; offset < status.byteLength; offset += maxPayload) {
		packets.push(
			encodeSidebandPkt(1, status.subarray(offset, offset + maxPayload)),
		)
	}
	packets.push(encodeGitFlushPktBytes())
	return concatBytes(packets)
}

/**
 * Collect refs that report-status marked `ok` or `ng`. Understands plain and
 * sideband-wrapped (band 1) result bodies. Progress (band 2) is skipped;
 * fatals (band 3) end the scan. Callers that only need `ok` use
 * {@link collectReportStatusOkRefs}.
 */
function collectReportStatusRefOutcomes(body: Uint8Array): {
	ok: Set<string>
	ng: Set<string>
} {
	const ok = new Set<string>()
	const ng = new Set<string>()
	let unpacked = false
	const complete = scanReportStatusPackets(body, (line) => {
		if (line.trimEnd() === 'unpack ok') unpacked = true
		const trimmed = line.replace(/\n$/, '')
		if (trimmed.startsWith('ok ')) {
			const ref = trimmed.slice(3)
			if (ref) ok.add(ref)
			return
		}
		if (trimmed.startsWith('ng ')) {
			const rest = trimmed.slice(3)
			const space = rest.indexOf(' ')
			const ref = space === -1 ? rest : rest.slice(0, space)
			if (ref) ng.add(ref)
		}
	})
	if (!complete || !unpacked) ok.clear()
	for (const ref of ng) ok.delete(ref)
	return { ok, ng }
}

/** Refs that report-status marked `ok`. `ng` stays internal to landed-ref cache updates. */
export function collectReportStatusOkRefs(body: Uint8Array): Set<string> {
	return collectReportStatusRefOutcomes(body).ok
}

// Sideband packet boundaries need not coincide with the inner pkt-lines.
// Only accept a complete, flushed report and at most one sideband layer.
function scanReportStatusPackets(
	body: Uint8Array,
	onLine: (line: string) => void,
	allowSideband = true,
): boolean {
	let offset = 0
	let plain = false
	const nested: Array<Uint8Array> = []
	while (offset + 4 <= body.byteLength) {
		const length = parseHexLength(body, offset)
		if (length === 0) {
			if (offset + 4 !== body.byteLength) return false
			return (
				nested.length === 0 ||
				scanReportStatusPackets(concatBytes(nested), onLine, false)
			)
		}
		if (length === null || length <= 4 || offset + length > body.byteLength)
			return false
		const payload = body.subarray(offset + 4, offset + length)
		offset += length
		const band = payload[0]
		if (band === 3) return false
		if (band === 1 || band === 2) {
			if (!allowSideband || plain) return false
			if (band === 1) nested.push(payload.subarray(1))
		} else {
			if (nested.length > 0) return false
			plain = true
			onLine(textDecoder.decode(payload))
		}
	}
	return false
}

/**
 * Apply report-status onto the landed-ref cache: `ok` advances tip and records
 * the command's old-oid as `previous` (so sibling racers on that tip reject
 * locally); `ng` clears the entry so an outside move cannot wedge later
 * fetch-based pushes.
 */
export function applyReportStatusToLandedRefs(
	landedRefs: Map<string, LandedRefState>,
	commands: ReadonlyArray<ReceivePackCommand>,
	reportStatusBody: Uint8Array,
) {
	const { ok: okRefs, ng: ngRefs } =
		collectReportStatusRefOutcomes(reportStatusBody)
	for (const ref of ngRefs) {
		landedRefs.delete(ref)
	}
	if (okRefs.size === 0) return
	for (const command of commands) {
		if (!okRefs.has(command.ref)) continue
		if (isZeroOid(command.newOid)) {
			landedRefs.delete(command.ref)
			continue
		}
		const prior = landedRefs.get(command.ref)
		const previous =
			isZeroOid(command.oldOid) || command.oldOid === command.newOid
				? (prior?.previous ?? null)
				: command.oldOid
		landedRefs.set(command.ref, {
			tip: command.newOid,
			previous:
				previous !== null && previous !== command.newOid ? previous : null,
		})
	}
}
