/**
 * Read-only view of one server's Agents SDK OAuth rows
 * (`/<clientName>/<serverId>/`) that does not pay for sign-in attempts.
 *
 * The SDK keeps a few lasting rows per OAuth client (`<clientId>/token`,
 * `<clientId>/client_info/`, `oauth_discovery`) and one row per sign-in
 * attempt (`state/<nonce>`, `<clientId>/code_verifier/<nonce>`,
 * `<clientId>/code_verifier_challenge/<challenge>`). An attempt that never
 * comes back leaves its rows behind, so a full prefix list grows without
 * bound. The hub only ever wants the lasting rows.
 *
 * That layout is not a public contract, so it is used to save reads and for
 * nothing else: a row that is read is left out only when both its key and its
 * value are an attempt as the SDK writes one, and anything else read is
 * returned. A page that ends on such a row jumps the rest of its attempt range
 * without reading it. `hub-oauth-storage-layout.workers.test.ts` runs the real
 * SDK through a sign-in and fails when it touches a key this file does not name.
 */

/** Rows per page. A server has a handful of lasting rows. */
const pageSize = 16

type ListStorage = Pick<DurableObjectStorage, 'list'>

export type McpOAuthStorageKeyKind =
	| 'discovery'
	| 'token'
	| 'client-info'
	| 'legacy-code-verifier'
	| 'attempt'
	| 'unknown'

const attemptKeyPattern =
	/^(state\/|.+\/code_verifier\/|.+\/code_verifier_challenge\/)[^/]+$/

/**
 * Range prefix (relative to the server prefix) of the attempt a key names, or
 * null. The last segment must be a single name, as nonces and challenges are.
 */
function attemptRangeOfKey(rest: string) {
	return attemptKeyPattern.exec(rest)?.[1] ?? null
}

/** What the SDK stores under a key, by name alone. */
export function classifyMcpOAuthStorageKey(
	serverPrefix: string,
	key: string,
): McpOAuthStorageKeyKind {
	if (!key.startsWith(serverPrefix)) return 'unknown'
	const rest = key.slice(serverPrefix.length)
	if (rest === 'oauth_discovery') return 'discovery'
	if (attemptRangeOfKey(rest)) return 'attempt'
	if (rest.endsWith('/token') && rest.length > '/token'.length) return 'token'
	if (rest.endsWith('/client_info/') && rest.length > '/client_info/'.length) {
		return 'client-info'
	}
	if (
		rest.endsWith('/code_verifier') &&
		rest.length > '/code_verifier'.length
	) {
		return 'legacy-code-verifier'
	}
	return 'unknown'
}

/** `{ nonce, serverId, createdAt }` or `{ verifier, createdAt }`. */
function isAttemptValue(value: unknown) {
	if (!value || typeof value !== 'object') return false
	const row = value as Record<string, unknown>
	return (
		typeof row['createdAt'] === 'number' &&
		(typeof row['nonce'] === 'string' || typeof row['verifier'] === 'string')
	)
}

/**
 * A client id whose own rows would sit inside an attempt range, for example
 * `state` (its token is `state/token`). Such a client gets a full list.
 */
export function mcpOAuthClientIdOverlapsAttemptRanges(clientId: string) {
	return (
		clientId === 'state' ||
		clientId.startsWith('state/') ||
		/\/code_verifier(_challenge)?(\/|$)/.test(clientId)
	)
}

/** First key after every key that starts with a `/`-terminated prefix. */
function afterSlashPrefix(prefix: string) {
	// '0' is the character after '/'.
	return `${prefix.slice(0, -1)}0`
}

/**
 * Every row of one server except sign-in attempts, in key order. Costs one
 * page per attempt range however many attempts it holds.
 *
 * `activeClientIds` are the client ids the caller is working for. If one of
 * them overlaps an attempt range the whole prefix is listed instead.
 */
export async function listMcpOAuthServerRowsWithoutAttempts(
	storage: ListStorage,
	serverPrefix: string,
	activeClientIds: ReadonlyArray<string | null | undefined> = [],
): Promise<Map<string, unknown>> {
	if (
		activeClientIds.some(
			(clientId) => clientId && mcpOAuthClientIdOverlapsAttemptRanges(clientId),
		)
	) {
		return storage.list({ prefix: serverPrefix })
	}
	const rows = new Map<string, unknown>()
	const end = afterSlashPrefix(serverPrefix)
	let from: { start: string } | { startAfter: string } = { start: serverPrefix }
	while (true) {
		const page: Map<string, unknown> = await storage.list({
			...from,
			end,
			limit: pageSize,
		})
		let lastKey: string | null = null
		let lastAttemptRange: string | null = null
		for (const [key, value] of page) {
			lastKey = key
			const range = attemptRangeOfKey(key.slice(serverPrefix.length))
			lastAttemptRange = range && isAttemptValue(value) ? range : null
			if (!lastAttemptRange) rows.set(key, value)
		}
		if (lastKey === null || page.size < pageSize) return rows
		// Only a page that ends on a recognized attempt jumps its range.
		from = lastAttemptRange
			? { start: afterSlashPrefix(serverPrefix + lastAttemptRange) }
			: { startAfter: lastKey }
	}
}
