import {
	chmodSync,
	closeSync,
	existsSync,
	mkdirSync,
	openSync,
	readFileSync,
	renameSync,
	statSync,
	unlinkSync,
	writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'
import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { defaultApiUrl, defaultMcpUrl, isPairedApiUrl } from './defaults.js'
import {
	KeychainTimeoutError,
	createKeyringEntry,
	keychainTimeoutMs,
} from './keyring-entry.js'

export { secretServiceKeyringOptions } from './keyring-entry.js'

/**
 * Per-org OAuth credentials used by login / MCP / local-execute Bearer.
 * `org` is the bound organization slug (ADR 0064). Legacy single-org payloads
 * may omit it until silent migration discovers the slug via metaGetCurrentUser.
 * Remove when: the CLI drops support for pre-ADR 0064 credential stores in a major release.
 */
export type StoredCredentials = {
	version: 1
	mcpUrl: string
	/** Organization slug this grant is bound to. */
	org?: string
	resource: string
	authorizationServerUrl: string
	clientId: string
	clientSecret?: string
	accessToken: string
	refreshToken?: string
	tokenType: string
	expiresAt?: number
	scope?: string
	/** API origin a saved `kody_at_…` was minted for (`auth bootstrap --api-url`). */
	apiUrl?: string
	/** Token org binding (`user` covers any org the user belongs to via `?org=`). */
	orgBinding?: 'org' | 'user'
	/** Saved by `kody auth oidc`: how to exchange again when the token expires. */
	oidc?: StoredOidcExchange
}

/** A CI OIDC exchange the CLI can repeat instead of using a refresh token. */
export type StoredOidcExchange = {
	profile: string
	apiUrl: string
	/** `github-actions` re-requests a GitHub ID token; `manual` cannot. */
	source: 'github-actions' | 'manual'
}

/** On-disk / keychain envelope for one or more org logins (keyed per API host). */
export type MultiOrgCredentialStore = {
	version: 2
	mcpUrl: string
	/**
	 * Normalized API origin this store belongs to.
	 * Permanent: older single-host files omit apiUrl and are treated as production.
	 */
	apiUrl?: string
	/**
	 * Active org slug; null while a legacy v1 session awaits slug discovery.
	 * Remove when: the CLI drops support for pre-ADR 0064 credential stores in a major release.
	 */
	activeOrg: string | null
	/** Org slug → credentials (without version/mcpUrl envelope fields). */
	orgs: Record<string, OrgCredentialRecord>
	/**
	 * Legacy single-org tokens waiting for an org slug. At most one. Cleared
	 * once metaGetCurrentUser (or login --org) promotes them into `orgs`.
	 * Remove when: the CLI drops support for pre-ADR 0064 credential stores in a major release.
	 */
	pending?: OrgCredentialRecord
}

type OrgCredentialRecord = {
	org?: string
	resource: string
	authorizationServerUrl: string
	clientId: string
	clientSecret?: string
	accessToken: string
	refreshToken?: string
	tokenType: string
	expiresAt?: number
	scope?: string
	apiUrl?: string
	orgBinding?: 'org' | 'user'
	oidc?: StoredOidcExchange
}

export const legacyCredentialAccount = 'legacy'

type AccountIdentity = { id: string; username?: string }
type AccountEntry = {
	identity?: AccountIdentity
	store: MultiOrgCredentialStore
}
type AccountStore = {
	version: 3
	activeAccount: string
	accounts: Record<string, AccountEntry>
}

const accountSelection = new AsyncLocalStorage<string>()
const credentialAccounts = new WeakMap<StoredCredentials, string>()

export function withOwningCredentialAccount<T>(
	credentials: StoredCredentials,
	work: () => T,
): T {
	const account = credentialAccounts.get(credentials)
	return account === undefined ? work() : withCredentialAccount(account, work)
}

export function withCredentialAccount<T>(account: string, work: () => T): T {
	return accountSelection.run(account, work)
}

export function hasCredentialAccountSelection() {
	return accountSelection.getStore() !== undefined
}

export type SecretBackend = {
	kind: 'keyring' | 'file'
	path?: string
	get(): string | null
	set(value: string): void
	delete(): boolean
}

export type StoreResolution = {
	createKeyring?: (mcpUrl: string) => SecretBackend
	fileStorePath?: (mcpUrl: string) => string
}

const defaultApiOrigin = new URL(defaultApiUrl).origin
const defaultMcpOrigin = new URL(defaultMcpUrl).origin

function normalizeApiOrigin(apiUrl: string): string {
	return new URL(apiUrl).origin
}

/**
 * Storage target URL for a `(mcpUrl, apiUrl)` pair.
 *
 * Credentials and `activeOrg` are isolated per API host:
 * - Production API (`https://api.kody.codes`) stays at the production slot
 *   (`credentials-kody.codes.json` / `cli:https://kody.codes`) so existing
 *   files migrate in place and older CLI versions keep working safely.
 * - Any non-production API host (PR preview, staging, local dev) gets its own
 *   slot keyed by API origin (`credentials-<api-host>.json` / `cli:<api-origin>`),
 *   so preview bootstrap never reads, overwrites, or switches production state.
 * - When `apiUrl` is omitted, falls back to `mcpUrl`.
 * Permanent: production keeps `credentials-kody.codes.json` for older CLI compatibility.
 */
function credentialStoreTarget(
	mcpUrl: string = defaultMcpUrl,
	apiUrl?: string,
): string {
	if (!apiUrl) return mcpUrl
	const apiOrigin = normalizeApiOrigin(apiUrl)
	if (apiOrigin === defaultApiOrigin) {
		return defaultMcpUrl
	}
	return apiOrigin
}

/**
 * Fallback for non-production paired hosts written by an older CLI under
 * `credentials-<preview-mcp>.json`. Never falls back to production for a
 * non-production API host.
 * Remove when: the CLI drops support for pre-host-keyed preview credential files in a major release.
 */
function legacyPairedMcpTarget(mcpUrl: string, apiUrl?: string): string | null {
	if (!apiUrl) return null
	const target = credentialStoreTarget(mcpUrl, apiUrl)
	let mcpOrigin: string
	let targetOrigin: string
	try {
		mcpOrigin = new URL(mcpUrl).origin
		targetOrigin = new URL(target).origin
	} catch {
		return null
	}
	if (mcpOrigin === defaultMcpOrigin) return null
	if (mcpOrigin === targetOrigin) return null
	return isPairedApiUrl(apiUrl, mcpUrl) ? mcpUrl : null
}

export function accountForMcpUrl(mcpUrl: string, apiUrl?: string): string {
	const target = credentialStoreTarget(mcpUrl, apiUrl)
	return `cli:${new URL(target).origin}`
}

export function fileStorePath(
	mcpUrl: string,
	home: string = homedir(),
	apiUrl?: string,
): string {
	const target = credentialStoreTarget(mcpUrl, apiUrl)
	const origin = new URL(target).host.replace(/[^a-zA-Z0-9.-]/g, '_')
	return join(cliConfigDir(home), `credentials-${origin}.json`)
}

/** The CLI's per-user config directory (credentials, execution-context policy). */
export function cliConfigDir(home: string = homedir()): string {
	return process.platform === 'win32'
		? join(process.env.APPDATA || join(home, 'AppData', 'Roaming'), 'kody')
		: process.platform === 'darwin'
			? join(home, 'Library', 'Application Support', 'kody')
			: join(process.env.XDG_CONFIG_HOME || join(home, '.config'), 'kody')
}

export function createFileBackend(path: string): SecretBackend {
	return {
		kind: 'file',
		path,
		get() {
			try {
				return readFileSync(path, 'utf8')
			} catch {
				return null
			}
		},
		set(value: string) {
			mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
			// Readers in other processes see the old file or the new one, never a partial write.
			const temp = join(dirname(path), `.kody-${randomUUID()}.tmp`)
			try {
				writeFileSync(temp, value, { mode: 0o600 })
				try {
					chmodSync(temp, 0o600)
				} catch {
					// Windows cannot apply POSIX modes.
				}
				renameSync(temp, path)
			} catch (error) {
				try {
					unlinkSync(temp)
				} catch {
					// already renamed or never created
				}
				throw error
			}
		},
		delete() {
			try {
				unlinkSync(path)
				return true
			} catch {
				return false
			}
		},
	}
}

export function createKeyringBackend(mcpUrl: string): SecretBackend {
	const entry = createKeyringEntry(accountForMcpUrl(mcpUrl))
	return {
		kind: 'keyring',
		get() {
			try {
				return entry.getPassword()
			} catch (error) {
				if (error instanceof KeychainTimeoutError) throw error
				return null
			}
		},
		set(value: string) {
			entry.setPassword(value)
		},
		delete() {
			try {
				return entry.deleteCredential()
			} catch {
				return false
			}
		},
	}
}

function fileBackendFor(
	mcpUrl: string,
	resolution?: StoreResolution,
): SecretBackend {
	const path = resolution?.fileStorePath?.(mcpUrl) ?? fileStorePath(mcpUrl)
	return createFileBackend(path)
}

/**
 * `KODY_CLI_CREDENTIAL_STORE=file` skips the OS keyring. The keyring is per
 * OS user, not per HOME/APPDATA, so CLI tests set this to keep saved
 * credentials inside their temp config dir.
 */
export function fileCredentialStoreForced(
	env: NodeJS.ProcessEnv = process.env,
): boolean {
	return env.KODY_CLI_CREDENTIAL_STORE?.trim().toLowerCase() === 'file'
}

export function resolveBackend(
	mcpUrl: string,
	preferred?: SecretBackend,
	resolution?: StoreResolution,
): SecretBackend {
	if (preferred) return preferred
	if (!resolution?.createKeyring && fileCredentialStoreForced()) {
		return fileBackendFor(mcpUrl, resolution)
	}
	try {
		return (resolution?.createKeyring ?? createKeyringBackend)(mcpUrl)
	} catch {
		return fileBackendFor(mcpUrl, resolution)
	}
}

const heldStoreLocks = new Map<string, number>()
// A holder may sit in a Keychain approval dialog for keychainTimeoutMs().
const storeLockWaitMs = () => keychainTimeoutMs() + 30_000
// Only a lock with no pid (holder died between create and write) ages out.
const storeLockNoPidStaleMs = 10_000

function sleepSync(ms: number) {
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/** Lock file guarding one storage target; null for injected in-memory backends. */
function storeLockPath(
	target: string,
	backend: SecretBackend | undefined,
	resolution: StoreResolution | undefined,
): string | null {
	if (backend) return backend.path ? `${backend.path}.lock` : null
	return `${fileBackendFor(target, resolution).path}.lock`
}

/**
 * Serialize read-modify-write of one storage target across processes (and
 * reentrant within this one) so concurrent `kody` runs cannot drop each
 * other's logins.
 */
function withStoreLock<T>(lockPath: string | null, work: () => T): T {
	if (!lockPath) return work()
	const depth = heldStoreLocks.get(lockPath) ?? 0
	if (depth === 0) acquireStoreLock(lockPath)
	heldStoreLocks.set(lockPath, depth + 1)
	try {
		return work()
	} finally {
		if (depth === 0) {
			heldStoreLocks.delete(lockPath)
			try {
				unlinkSync(lockPath)
			} catch {
				// a stale-lock sweep in another process already removed it
			}
		} else heldStoreLocks.set(lockPath, depth)
	}
}

function acquireStoreLock(lockPath: string) {
	mkdirSync(dirname(lockPath), { recursive: true, mode: 0o700 })
	const deadline = Date.now() + storeLockWaitMs()
	let deniedWithoutLockSince: number | undefined
	for (;;) {
		try {
			createStoreLockFile(lockPath, String(process.pid))
			return
		} catch (error) {
			if (!storeLockContended(error)) throw error
			// A Windows permission error with no lock file is a real permission problem.
			if (
				(error as NodeJS.ErrnoException).code !== 'EEXIST' &&
				!existsSync(lockPath)
			) {
				deniedWithoutLockSince ??= Date.now()
				if (Date.now() - deniedWithoutLockSince > 2_000) throw error
			} else deniedWithoutLockSince = undefined
		}
		try {
			if (reclaimAbandonedStoreLock(lockPath)) continue
		} catch {
			// the lock vanished or is unreadable; retry after the wait below
		}
		if (Date.now() > deadline) {
			throw new Error(
				`Another kody process is still updating stored logins (${lockPath}). Retry, or delete that file if no kody process is running.`,
			)
		}
		sleepSync(10 + Math.floor(Math.random() * 20))
	}
}

/** Windows reports a lock file mid-release as EPERM/EBUSY/EACCES instead of EEXIST. */
function storeLockContended(error: unknown): boolean {
	const code = (error as NodeJS.ErrnoException).code
	if (code === 'EEXIST') return true
	return (
		process.platform === 'win32' &&
		(code === 'EPERM' || code === 'EBUSY' || code === 'EACCES')
	)
}

/** Exclusive create; a lock whose content could not be written is removed again. */
function createStoreLockFile(path: string, content: string) {
	const fd = openSync(path, 'wx', 0o600)
	try {
		writeFileSync(fd, content)
	} catch (error) {
		closeSync(fd)
		try {
			unlinkSync(path)
		} catch {
			// already gone
		}
		throw error
	}
	closeSync(fd)
}

/**
 * Remove an abandoned lock. The check and unlink run under a short-lived
 * `.reap` lock, so a contender that saw the same dead holder cannot unlink
 * the lock a faster contender created in the meantime.
 */
function reclaimAbandonedStoreLock(lockPath: string): boolean {
	const reaper = `${lockPath}.reap`
	try {
		createStoreLockFile(reaper, String(process.pid))
	} catch (error) {
		if (!storeLockContended(error)) throw error
		if (Date.now() - statSync(reaper).mtimeMs > storeLockNoPidStaleMs)
			unlinkSync(reaper)
		return false
	}
	try {
		if (!storeLockAbandoned(lockPath)) return false
		unlinkSync(lockPath)
		return true
	} finally {
		try {
			unlinkSync(reaper)
		} catch {
			// already gone
		}
	}
}

/** The recorded holder has exited (a live or unknown holder keeps the lock). */
function storeLockAbandoned(lockPath: string): boolean {
	const raw = readFileSync(lockPath, 'utf8')
	const pid = Number(raw)
	if (!raw || !Number.isInteger(pid) || pid <= 0)
		return Date.now() - statSync(lockPath).mtimeMs > storeLockNoPidStaleMs
	try {
		process.kill(pid, 0)
		return false
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === 'ESRCH'
	}
}

/**
 * The raw value ordinary resolution (`loadAccountStoreForTarget`) reads for a
 * target: a parseable keyring value wins, else the file fallback.
 */
function resolvedStoreValue(
	store: SecretBackend,
	file: SecretBackend,
	mcpUrl: string,
	apiUrl: string | undefined,
): string | null {
	return readableStoreValue(store, mcpUrl, apiUrl) ?? file.get()
}

/** A keyring value ordinary resolution would use (present and parseable). */
function readableStoreValue(
	store: SecretBackend,
	mcpUrl: string,
	apiUrl: string | undefined,
): string | null {
	try {
		const raw = store.get()
		if (raw && readAccountStore({ ...store, get: () => raw }, mcpUrl, apiUrl))
			return raw
	} catch (error) {
		// An unanswered Keychain is not proof the login is gone.
		if (error instanceof KeychainTimeoutError) throw error
		// unparseable keyring values fall through to the file, as loads do
	}
	return null
}

/**
 * Persist the whole account store for one target (`null` removes it). When the
 * keyring rejects the write or delete, the file fallback takes the value and
 * this only reports success once ordinary resolution returns it; a keyring
 * that stays readable with other data is an unresolved conflict and throws.
 */
function commitAccountStore(input: {
	target: string
	store: SecretBackend
	backend: SecretBackend | undefined
	resolution: StoreResolution | undefined
	next: AccountStore | null
	mcpUrl: string
	apiUrl?: string
	operation: 'save' | 'logout'
}): SecretBackend {
	const { store, next } = input
	const value = next ? serializeAccountStore(next) : null
	const canFallBack = store.kind === 'keyring' && !input.backend
	const conflict = () =>
		new Error(
			input.operation === 'logout'
				? 'Could not remove the stored login from the OS keyring. Unlock the keyring and retry kody logout.'
				: 'Could not update the stored login in the OS keyring, and it still holds an older login that kody would use. Unlock the keyring and retry.',
		)
	const fileNotRemoved = (file: SecretBackend) =>
		new Error(
			`Could not remove the stored login from ${file.path ?? 'the credential file'}. Check its permissions and retry kody logout.`,
		)
	if (value === null) {
		try {
			store.delete()
		} catch {
			// verified below
		}
		const fileRemains = (file: SecretBackend) =>
			file.path ? existsSync(file.path) : file.get() !== null
		if (store.kind !== 'keyring') {
			if (fileRemains(store)) throw fileNotRemoved(store)
			return store
		}
		// Keep the fallback file until the keyring login is really gone.
		if (readableStoreValue(store, input.mcpUrl, input.apiUrl) !== null)
			throw conflict()
		if (canFallBack) {
			const file = fileBackendFor(input.target, input.resolution)
			file.delete()
			if (fileRemains(file)) throw fileNotRemoved(file)
		}
		return store
	}
	try {
		store.set(value)
		return store
	} catch (error) {
		if (!canFallBack) throw error
	}
	const file = fileBackendFor(input.target, input.resolution)
	file.set(value)
	try {
		store.delete()
	} catch {
		// verified below
	}
	if (resolvedStoreValue(store, file, input.mcpUrl, input.apiUrl) !== value)
		throw conflict()
	return file
}

function withDerivedIssuer(parsed: StoredCredentials): StoredCredentials {
	// Pre-SEP-2352 / partial payloads may omit authorizationServerUrl. Derive
	// the issuer stamp from the MCP origin so reload does not warn, and the
	// next successful save/refresh persists the real AS issuer.
	if (
		typeof parsed.authorizationServerUrl === 'string' &&
		parsed.authorizationServerUrl.trim()
	) {
		return parsed
	}
	if (typeof parsed.mcpUrl !== 'string' || !parsed.mcpUrl) {
		throw new Error('Stored Kody credentials are invalid. Run `kody login`.')
	}
	return {
		...parsed,
		authorizationServerUrl: new URL(parsed.mcpUrl).origin,
	}
}

function recordToCredentials(
	mcpUrl: string,
	record: OrgCredentialRecord,
	org?: string,
	storeApiUrl?: string,
): StoredCredentials {
	const slug = org ?? record.org
	const apiUrl = record.apiUrl ?? storeApiUrl
	return withDerivedIssuer({
		version: 1,
		mcpUrl,
		...(slug ? { org: slug } : {}),
		resource: record.resource,
		authorizationServerUrl: record.authorizationServerUrl,
		clientId: record.clientId,
		...(record.clientSecret !== undefined
			? { clientSecret: record.clientSecret }
			: {}),
		accessToken: record.accessToken,
		...(record.refreshToken !== undefined
			? { refreshToken: record.refreshToken }
			: {}),
		tokenType: record.tokenType,
		...(record.expiresAt !== undefined ? { expiresAt: record.expiresAt } : {}),
		...(record.scope !== undefined ? { scope: record.scope } : {}),
		...(apiUrl !== undefined ? { apiUrl } : {}),
		...(record.orgBinding !== undefined
			? { orgBinding: record.orgBinding }
			: {}),
		...(record.oidc !== undefined ? { oidc: record.oidc } : {}),
	})
}

function credentialsToRecord(
	credentials: StoredCredentials,
): OrgCredentialRecord {
	return {
		...(credentials.org ? { org: credentials.org } : {}),
		resource: credentials.resource,
		authorizationServerUrl: credentials.authorizationServerUrl,
		clientId: credentials.clientId,
		...(credentials.clientSecret !== undefined
			? { clientSecret: credentials.clientSecret }
			: {}),
		accessToken: credentials.accessToken,
		...(credentials.refreshToken !== undefined
			? { refreshToken: credentials.refreshToken }
			: {}),
		tokenType: credentials.tokenType,
		...(credentials.expiresAt !== undefined
			? { expiresAt: credentials.expiresAt }
			: {}),
		...(credentials.scope !== undefined ? { scope: credentials.scope } : {}),
		...(credentials.apiUrl !== undefined ? { apiUrl: credentials.apiUrl } : {}),
		...(credentials.orgBinding !== undefined
			? { orgBinding: credentials.orgBinding }
			: {}),
		...(credentials.oidc !== undefined ? { oidc: credentials.oidc } : {}),
	}
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function parseOrgRecord(value: unknown): OrgCredentialRecord | null {
	if (!isRecord(value)) return null
	if (typeof value.accessToken !== 'string' || !value.accessToken) return null
	if (typeof value.clientId !== 'string' || !value.clientId) return null
	if (typeof value.resource !== 'string' || !value.resource) return null
	if (typeof value.tokenType !== 'string' || !value.tokenType) return null
	const authorizationServerUrl =
		typeof value.authorizationServerUrl === 'string'
			? value.authorizationServerUrl
			: ''
	return {
		...(typeof value.org === 'string' && value.org.trim()
			? { org: value.org.trim().toLowerCase() }
			: {}),
		resource: value.resource,
		authorizationServerUrl,
		clientId: value.clientId,
		...(typeof value.clientSecret === 'string'
			? { clientSecret: value.clientSecret }
			: {}),
		accessToken: value.accessToken,
		...(typeof value.refreshToken === 'string'
			? { refreshToken: value.refreshToken }
			: {}),
		tokenType: value.tokenType,
		...(typeof value.expiresAt === 'number'
			? { expiresAt: value.expiresAt }
			: {}),
		...(typeof value.scope === 'string' ? { scope: value.scope } : {}),
		...(typeof value.apiUrl === 'string' && value.apiUrl.trim()
			? { apiUrl: normalizeApiOrigin(value.apiUrl) }
			: {}),
		...(value.orgBinding === 'user' || value.orgBinding === 'org'
			? { orgBinding: value.orgBinding }
			: {}),
		...(parseOidcExchange(value.oidc)
			? { oidc: parseOidcExchange(value.oidc)! }
			: {}),
	}
}

function parseOidcExchange(value: unknown): StoredOidcExchange | null {
	if (!isRecord(value)) return null
	if (typeof value.profile !== 'string' || !value.profile) return null
	if (typeof value.apiUrl !== 'string' || !value.apiUrl) return null
	if (value.source !== 'github-actions' && value.source !== 'manual')
		return null
	return { profile: value.profile, apiUrl: value.apiUrl, source: value.source }
}

/** Parse v1 single-org or v2 multi-org JSON from the credential backend. */
export function parseCredentialStore(
	raw: string,
	fallbackMcpUrl: string = defaultMcpUrl,
	fallbackApiUrl?: string,
): MultiOrgCredentialStore {
	const parsed: unknown = JSON.parse(raw)
	if (!isRecord(parsed) || typeof parsed.version !== 'number') {
		throw new Error('Stored Kody credentials are invalid. Run `kody login`.')
	}
	if (parsed.version === 2) {
		const mcpUrl =
			typeof parsed.mcpUrl === 'string' && parsed.mcpUrl
				? parsed.mcpUrl
				: fallbackMcpUrl
		const apiUrl =
			typeof parsed.apiUrl === 'string' && parsed.apiUrl.trim()
				? normalizeApiOrigin(parsed.apiUrl)
				: fallbackApiUrl
					? normalizeApiOrigin(fallbackApiUrl)
					: undefined
		const orgs: Record<string, OrgCredentialRecord> = Object.create(null)
		if (isRecord(parsed.orgs)) {
			for (const [key, value] of Object.entries(parsed.orgs)) {
				const record = parseOrgRecord(value)
				if (!record) {
					throw new Error(
						'Stored Kody credentials are invalid. Run `kody login`.',
					)
				}
				const slug = (record.org ?? key).trim().toLowerCase()
				if (!slug) {
					throw new Error(
						'Stored Kody credentials are invalid. Run `kody login`.',
					)
				}
				orgs[slug] = { ...record, org: slug }
			}
		}
		const pending =
			parsed.pending !== undefined ? parseOrgRecord(parsed.pending) : undefined
		if (parsed.pending !== undefined && !pending) {
			throw new Error('Stored Kody credentials are invalid. Run `kody login`.')
		}
		const activeOrgRaw =
			typeof parsed.activeOrg === 'string'
				? parsed.activeOrg.trim().toLowerCase()
				: null
		const activeOrg =
			activeOrgRaw && orgs[activeOrgRaw]
				? activeOrgRaw
				: (Object.keys(orgs).sort((a, b) => a.localeCompare(b))[0] ?? null)
		return {
			version: 2,
			mcpUrl,
			...(apiUrl ? { apiUrl } : {}),
			activeOrg,
			orgs,
			...(pending ? { pending } : {}),
		}
	}
	if (parsed.version === 1) {
		const credentials = parseCredentials(JSON.stringify(parsed))
		const migrated = migrateV1ToMultiOrg(credentials)
		if (fallbackApiUrl && !migrated.apiUrl) {
			return { ...migrated, apiUrl: normalizeApiOrigin(fallbackApiUrl) }
		}
		return migrated
	}
	throw new Error('Stored Kody credentials are invalid. Run `kody login`.')
}

/**
 * Silent offline migration: wrap a v1 single-org payload as a multi-org store.
 * When `org` is already known, it becomes the active org; otherwise tokens sit
 * in `pending` until metaGetCurrentUser (or login) supplies the slug.
 */
export function migrateV1ToMultiOrg(
	credentials: StoredCredentials,
): MultiOrgCredentialStore {
	const record = credentialsToRecord(withDerivedIssuer(credentials))
	const apiUrl = credentials.apiUrl
		? normalizeApiOrigin(credentials.apiUrl)
		: undefined
	const slug =
		typeof credentials.org === 'string' && credentials.org.trim()
			? credentials.org.trim().toLowerCase()
			: null
	if (slug) {
		return {
			version: 2,
			mcpUrl: credentials.mcpUrl,
			...(apiUrl ? { apiUrl } : {}),
			activeOrg: slug,
			orgs: { [slug]: { ...record, org: slug } },
		}
	}
	return {
		version: 2,
		mcpUrl: credentials.mcpUrl,
		...(apiUrl ? { apiUrl } : {}),
		activeOrg: null,
		orgs: {},
		pending: record,
	}
}

/** @deprecated Prefer parseCredentialStore; kept for tests and callers that expect v1. */
export function parseCredentials(raw: string): StoredCredentials {
	const parsed = JSON.parse(raw) as StoredCredentials
	if (parsed.version !== 1 || !parsed.accessToken || !parsed.clientId) {
		throw new Error('Stored Kody credentials are invalid. Run `kody login`.')
	}
	const withOrg =
		typeof parsed.org === 'string' && parsed.org.trim()
			? { ...parsed, org: parsed.org.trim().toLowerCase() }
			: parsed
	return withDerivedIssuer(withOrg)
}

function readAccountStore(
	store: SecretBackend,
	mcpUrl: string,
	apiUrl?: string,
): AccountStore | null {
	const raw = store.get()
	if (!raw) return null
	const parsed: unknown = JSON.parse(raw)
	if (!isRecord(parsed) || parsed.version !== 3) {
		const entry =
			isRecord(parsed) && parsed.version === 2 ? parsed.account : undefined
		const key =
			isRecord(entry) && typeof entry.key === 'string'
				? entry.key
				: legacyCredentialAccount
		const identity = isRecord(entry)
			? parseAccountIdentity(entry.identity)
			: undefined
		return {
			version: 3,
			activeAccount: key,
			accounts: {
				[key]: {
					...(identity ? { identity } : {}),
					store: parseCredentialStore(raw, mcpUrl, apiUrl),
				},
			},
		}
	}
	if (typeof parsed.activeAccount !== 'string' || !isRecord(parsed.accounts)) {
		throw new Error('Stored Kody accounts are invalid. Run `kody login`.')
	}
	const accounts: AccountStore['accounts'] = Object.create(null)
	for (const [key, value] of Object.entries(parsed.accounts)) {
		if (!isRecord(value) || !isRecord(value.store)) {
			throw new Error('Stored Kody accounts are invalid. Run `kody login`.')
		}
		const identity = parseAccountIdentity(value.identity)
		accounts[key] = {
			...(identity ? { identity } : {}),
			store: parseCredentialStore(JSON.stringify(value.store), mcpUrl, apiUrl),
		}
	}
	return { version: 3, activeAccount: parsed.activeAccount, accounts }
}

function parseAccountIdentity(value: unknown): AccountIdentity | undefined {
	return isRecord(value) && typeof value.id === 'string'
		? {
				id: value.id,
				...(typeof value.username === 'string'
					? { username: value.username }
					: {}),
			}
		: undefined
}

function serializeAccountStore(snapshot: AccountStore): string {
	const entries = Object.entries(snapshot.accounts)
	if (entries.length === 1) {
		const [key, { store, identity }] = entries[0]!
		return JSON.stringify(
			key === legacyCredentialAccount && !identity
				? store
				: { ...store, account: { key, identity } },
		)
	}
	return JSON.stringify(snapshot)
}

function selectedAccount(snapshot: AccountStore | null) {
	return (
		accountSelection.getStore() ??
		snapshot?.activeAccount ??
		legacyCredentialAccount
	)
}

function readStore(store: SecretBackend, mcpUrl: string, apiUrl?: string) {
	const snapshot = readAccountStore(store, mcpUrl, apiUrl)
	return snapshot?.accounts[selectedAccount(snapshot)]?.store ?? null
}

function mergeAccountStore(
	existing: AccountStore | null,
	snapshot: MultiOrgCredentialStore,
	options?: {
		identity?: AccountIdentity
		legacyIdentity?: AccountIdentity
		activateAccount?: boolean
	},
): AccountStore {
	const account = selectedAccount(existing)
	const previousIdentity = existing?.accounts[account]?.identity
	const identity =
		options?.identity && previousIdentity?.id === options.identity.id
			? {
					...previousIdentity,
					...options.identity,
					username: options.identity.username ?? previousIdentity.username,
				}
			: (options?.identity ?? previousIdentity)
	const accounts = {
		...existing?.accounts,
		[account]: { store: snapshot, ...(identity ? { identity } : {}) },
	}
	const legacy = accounts[legacyCredentialAccount]
	if (legacy && !legacy.identity && options?.legacyIdentity)
		accounts[legacyCredentialAccount] = {
			...legacy,
			identity: options.legacyIdentity,
		}
	const activeAccount = options?.activateAccount
		? account
		: (existing?.activeAccount ?? account)
	return { version: 3, activeAccount, accounts }
}

function emptyStore(mcpUrl: string, apiUrl?: string): MultiOrgCredentialStore {
	return {
		version: 2,
		mcpUrl,
		...(apiUrl ? { apiUrl: normalizeApiOrigin(apiUrl) } : {}),
		activeOrg: null,
		orgs: {},
	}
}

function loadAccountStoreForTarget(
	target: string,
	mcpUrl: string,
	apiUrl: string | undefined,
	backend?: SecretBackend,
	resolution?: StoreResolution,
): AccountStore | null {
	const store = resolveBackend(target, backend, resolution)
	try {
		const loaded = readAccountStore(store, mcpUrl, apiUrl)
		if (loaded) return loaded
	} catch (error) {
		if (!(store.kind === 'keyring' && !backend)) throw error
	}
	if (store.kind === 'keyring' && !backend) {
		return readAccountStore(fileBackendFor(target, resolution), mcpUrl, apiUrl)
	}
	return null
}

function loadAccountStore(
	mcpUrl: string = defaultMcpUrl,
	backend?: SecretBackend,
	resolution?: StoreResolution,
	options?: { apiUrl?: string },
): AccountStore | null {
	const target = credentialStoreTarget(mcpUrl, options?.apiUrl)
	const loaded = loadAccountStoreForTarget(
		target,
		mcpUrl,
		options?.apiUrl,
		backend,
		resolution,
	)
	if (loaded) return loaded
	if (!backend) {
		const legacy = legacyPairedMcpTarget(mcpUrl, options?.apiUrl)
		if (legacy) {
			return loadAccountStoreForTarget(
				legacy,
				mcpUrl,
				options?.apiUrl,
				undefined,
				resolution,
			)
		}
	}
	return null
}

export function loadCredentialStore(
	mcpUrl: string = defaultMcpUrl,
	backend?: SecretBackend,
	resolution?: StoreResolution,
	options?: { apiUrl?: string },
): MultiOrgCredentialStore | null {
	const loaded = loadAccountStore(mcpUrl, backend, resolution, options)
	return loaded?.accounts[selectedAccount(loaded)]?.store ?? null
}

export type ListedAccount = {
	key: string
	username?: string
	active: boolean
}

export function listStoredAccounts(
	mcpUrl: string,
	backend?: SecretBackend,
	resolution?: StoreResolution,
	options?: { apiUrl?: string },
): Array<ListedAccount> {
	const loaded = loadAccountStore(mcpUrl, backend, resolution, options)
	if (!loaded) return []
	return Object.entries(loaded.accounts).map(([key, { identity }]) => ({
		key,
		...(identity?.username ? { username: identity.username } : {}),
		active: key === loaded.activeAccount,
	}))
}

export function credentialAccountForPerson(
	mcpUrl: string,
	apiUrl: string,
	personId: string,
) {
	const snapshot = loadAccountStore(mcpUrl, undefined, undefined, { apiUrl })
	return Object.entries(snapshot?.accounts ?? {}).find(
		([, row]) => row.identity?.id === personId,
	)?.[0]
}

export function credentialAccountKey(
	mcpUrl: string,
	apiUrl: string,
	selector?: string,
) {
	if (selector === undefined && accountSelection.getStore())
		return accountSelection.getStore()!
	const rows = listStoredAccounts(mcpUrl, undefined, undefined, { apiUrl })
	if (selector === undefined)
		return rows.find((row) => row.active)?.key ?? legacyCredentialAccount
	const value = selector.replace(/^@/, '').toLowerCase()
	const match =
		rows.find((row) => row.key === value) ??
		rows.find((row) => row.username?.toLowerCase() === value)
	if (!match)
		throw new Error('No saved login for that account. Run `kody account list`.')
	return match.key
}

export function setActiveCredentialAccount(
	mcpUrl: string,
	apiUrl: string,
	key: string,
	resolution?: StoreResolution,
) {
	const target = credentialStoreTarget(mcpUrl, apiUrl)
	withStoreLock(storeLockPath(target, undefined, resolution), () => {
		const snapshot = loadAccountStore(mcpUrl, undefined, resolution, {
			apiUrl,
		})
		if (!snapshot || !Object.hasOwn(snapshot.accounts, key))
			throw new Error(
				'No saved login for that account. Run `kody account list`.',
			)
		commitAccountStore({
			target,
			store: resolveBackend(target, undefined, resolution),
			backend: undefined,
			resolution,
			next: { ...snapshot, activeAccount: key },
			mcpUrl,
			apiUrl,
			operation: 'save',
		})
	})
}

function saveCredentialStore(
	snapshot: MultiOrgCredentialStore,
	backend?: SecretBackend,
	resolution?: StoreResolution,
	apiUrl?: string,
	accountOptions?: {
		identity?: AccountIdentity
		legacyIdentity?: AccountIdentity
		activateAccount?: boolean
	},
): { backend: SecretBackend } {
	const target = credentialStoreTarget(
		snapshot.mcpUrl,
		apiUrl ?? snapshot.apiUrl,
	)
	return withStoreLock(storeLockPath(target, backend, resolution), () => {
		const existing = loadAccountStore(snapshot.mcpUrl, backend, resolution, {
			apiUrl,
		})
		return {
			backend: commitAccountStore({
				target,
				store: resolveBackend(target, backend, resolution),
				backend,
				resolution,
				next: mergeAccountStore(existing, snapshot, accountOptions),
				mcpUrl: snapshot.mcpUrl,
				apiUrl: apiUrl ?? snapshot.apiUrl,
				operation: 'save',
			}),
		}
	})
}

/**
 * Resolve one org's credentials. Precedence for which org: explicit `org`
 * option, else the store's active org, else the sole pending legacy session.
 * Remove when: the CLI drops support for pre-ADR 0064 credential stores in a major release.
 */
export function loadCredentials(
	mcpUrl: string = defaultMcpUrl,
	backend?: SecretBackend,
	resolution?: StoreResolution,
	options?: { org?: string; allowUserOwnedFallback?: boolean; apiUrl?: string },
): StoredCredentials | null {
	const accounts = loadAccountStore(
		mcpUrl,
		backend,
		resolution,
		options?.apiUrl ? { apiUrl: options.apiUrl } : undefined,
	)
	const account = selectedAccount(accounts)
	const snapshot = accounts?.accounts[account]?.store
	if (!snapshot) return null
	const own = (credentials: StoredCredentials | null) => {
		if (credentials) credentialAccounts.set(credentials, account)
		return credentials
	}
	const direct = pickCredentialsFromStore(snapshot, options?.org)
	if (direct || !options?.org || !options?.allowUserOwnedFallback) {
		return own(direct)
	}
	const fallback = pickCredentialsFromStore(snapshot)
	if (
		fallback &&
		fallback.orgBinding === 'user' &&
		fallback.accessToken.startsWith('kody_at_')
	) {
		return own(fallback)
	}
	return null
}

/**
 * Legacy pending session only (not the active named org).
 * Remove when: the CLI drops support for pre-ADR 0064 credential stores in a major release.
 */
export function loadPendingCredentials(
	mcpUrl: string = defaultMcpUrl,
	backend?: SecretBackend,
	resolution?: StoreResolution,
	options?: { apiUrl?: string },
): StoredCredentials | null {
	const accounts = loadAccountStore(mcpUrl, backend, resolution, options)
	const account = selectedAccount(accounts)
	const snapshot = accounts?.accounts[account]?.store
	if (!snapshot?.pending) return null
	const credentials = recordToCredentials(
		snapshot.mcpUrl,
		snapshot.pending,
		undefined,
		snapshot.apiUrl,
	)
	credentialAccounts.set(credentials, account)
	return credentials
}

function pickCredentialsFromStore(
	snapshot: MultiOrgCredentialStore,
	org?: string,
): StoredCredentials | null {
	const requested = org?.trim().toLowerCase()
	if (requested) {
		const record = snapshot.orgs[requested]
		if (record) {
			return recordToCredentials(
				snapshot.mcpUrl,
				record,
				requested,
				snapshot.apiUrl,
			)
		}
		// Pending-only legacy store: keep commands working when discovery has
		// not named the session yet, but do NOT attach the requested slug —
		// that would let a refresh persist an unverified org name.
		// Remove when: the CLI drops support for pre-ADR 0064 credential stores in a major release.
		if (snapshot.pending && Object.keys(snapshot.orgs).length === 0) {
			return recordToCredentials(
				snapshot.mcpUrl,
				snapshot.pending,
				undefined,
				snapshot.apiUrl,
			)
		}
		return null
	}
	if (snapshot.activeOrg && snapshot.orgs[snapshot.activeOrg]) {
		return recordToCredentials(
			snapshot.mcpUrl,
			snapshot.orgs[snapshot.activeOrg],
			snapshot.activeOrg,
			snapshot.apiUrl,
		)
	}
	if (snapshot.pending) {
		return recordToCredentials(
			snapshot.mcpUrl,
			snapshot.pending,
			undefined,
			snapshot.apiUrl,
		)
	}
	const only = Object.keys(snapshot.orgs)
	if (only.length === 1) {
		const slug = only[0]!
		return recordToCredentials(
			snapshot.mcpUrl,
			snapshot.orgs[slug]!,
			slug,
			snapshot.apiUrl,
		)
	}
	return null
}

/**
 * Upsert one org's credentials. Replaces that org's prior tokens when the slug
 * already exists; leaves other orgs untouched.
 *
 * `activate` (default true) makes the saved org active — used by `kody login`.
 * Pass `activate: false` for token refresh so a one-shot `--org` / `KODY_ORG`
 * refresh does not steal the active org from `kody org use`.
 */
export function saveCredentials(
	credentials: StoredCredentials,
	backend?: SecretBackend,
	resolution?: StoreResolution,
	options?: Parameters<typeof saveCredentialsLocked>[3],
): { backend: SecretBackend } {
	const target = credentialStoreTarget(
		credentials.mcpUrl,
		options?.apiUrl ?? credentials.apiUrl,
	)
	return withStoreLock(storeLockPath(target, backend, resolution), () =>
		saveCredentialsLocked(credentials, backend, resolution, options),
	)
}

function saveCredentialsLocked(
	credentials: StoredCredentials,
	backend?: SecretBackend,
	resolution?: StoreResolution,
	options?: {
		activate?: boolean
		apiUrl?: string
		identity?: AccountIdentity
		legacyIdentity?: AccountIdentity
		activateAccount?: boolean
	},
): { backend: SecretBackend } {
	const mcpUrl = credentials.mcpUrl
	const apiUrl = options?.apiUrl ?? credentials.apiUrl
	const normalizedApiUrl = apiUrl ? normalizeApiOrigin(apiUrl) : undefined
	const existing =
		loadCredentialStore(
			mcpUrl,
			backend,
			resolution,
			normalizedApiUrl ? { apiUrl: normalizedApiUrl } : undefined,
		) ?? emptyStore(mcpUrl, normalizedApiUrl)
	const slug =
		typeof credentials.org === 'string' && credentials.org.trim()
			? credentials.org.trim().toLowerCase()
			: null
	const record = credentialsToRecord({
		...credentials,
		...(slug ? { org: slug } : {}),
		...(normalizedApiUrl ? { apiUrl: normalizedApiUrl } : {}),
		authorizationServerUrl:
			withDerivedIssuer(credentials).authorizationServerUrl,
	})
	const activate = options?.activate !== false

	let next: MultiOrgCredentialStore
	if (slug) {
		const currentActive =
			typeof existing.activeOrg === 'string' &&
			existing.activeOrg.length > 0 &&
			existing.orgs[existing.activeOrg]
				? existing.activeOrg
				: null
		next = {
			version: 2,
			mcpUrl,
			...(normalizedApiUrl
				? { apiUrl: normalizedApiUrl }
				: existing.apiUrl
					? { apiUrl: existing.apiUrl }
					: {}),
			activeOrg: activate || !currentActive ? slug : currentActive,
			orgs: {
				...existing.orgs,
				[slug]: { ...record, org: slug },
			},
			// Keep an unresolved legacy session unless this save is promoting it
			// (pending tokens matched / were the only login being named).
			// Remove when: the CLI drops support for pre-ADR 0064 credential stores in a major release.
			...(existing.pending &&
			existing.pending.accessToken !== record.accessToken
				? { pending: existing.pending }
				: {}),
		}
	} else {
		next = {
			version: 2,
			mcpUrl,
			...(normalizedApiUrl
				? { apiUrl: normalizedApiUrl }
				: existing.apiUrl
					? { apiUrl: existing.apiUrl }
					: {}),
			activeOrg: existing.activeOrg,
			orgs: existing.orgs,
			pending: record,
		}
	}
	return saveCredentialStore(
		next,
		backend,
		resolution,
		normalizedApiUrl,
		options,
	)
}

export function saveInteractiveLogin(
	credentials: StoredCredentials,
	input: {
		apiUrl: string
		identity?: AccountIdentity
		legacyIdentity?: AccountIdentity
		requireNewAccount?: boolean
		validateDestination?: (store: MultiOrgCredentialStore | undefined) => void
		backend?: SecretBackend
		resolution?: StoreResolution
	},
) {
	const { apiUrl, backend, resolution } = input
	const target = credentialStoreTarget(credentials.mcpUrl, apiUrl)
	return withStoreLock(storeLockPath(target, backend, resolution), () =>
		saveInteractiveLoginLocked(credentials, input),
	)
}

function saveInteractiveLoginLocked(
	credentials: StoredCredentials,
	input: Parameters<typeof saveInteractiveLogin>[1],
) {
	const { apiUrl, identity, legacyIdentity, backend, resolution } = input
	const existing = loadAccountStore(credentials.mcpUrl, backend, resolution, {
		apiUrl,
	})
	const selected = accountSelection.getStore()
	const known =
		identity &&
		Object.entries(existing?.accounts ?? {}).find(
			([, row]) => row.identity?.id === identity.id,
		)?.[0]
	const legacy = existing?.accounts[legacyCredentialAccount]
	const legacyId = legacy?.identity?.id ?? legacyIdentity?.id
	const account =
		known ??
		(identity
			? legacyId === identity.id
				? legacyCredentialAccount
				: identity.id
			: legacyCredentialAccount)
	if (selected && selected !== account)
		throw new Error('This login belongs to a different account.')
	if (
		input.requireNewAccount &&
		(!identity || known || legacyId === identity.id)
	)
		throw new Error('Choose a different account in the browser to add it.')
	if (
		!identity &&
		existing &&
		(existing.activeAccount !== legacyCredentialAccount || legacy?.identity)
	)
		throw new Error(
			'Could not identify the account for this login. Please try again.',
		)
	input.validateDestination?.(existing?.accounts[account]?.store)
	return withCredentialAccount(account, () =>
		saveCredentials(credentials, backend, resolution, {
			apiUrl,
			identity,
			legacyIdentity,
			activateAccount: selected === undefined,
		}),
	)
}

/**
 * Promote pending legacy tokens into `orgs[slug]`.
 * Never overwrites an existing named login (a fresh `kody login` wins), and
 * never steals `activeOrg` away from an already-active named org.
 * Remove when: the CLI drops support for pre-ADR 0064 credential stores in a major release.
 */
export function promotePendingOrg(
	mcpUrl: string,
	org: string,
	backend?: SecretBackend,
	resolution?: StoreResolution,
	options?: { apiUrl?: string },
): MultiOrgCredentialStore | null {
	const target = credentialStoreTarget(mcpUrl, options?.apiUrl)
	return withStoreLock(storeLockPath(target, backend, resolution), () => {
		const snapshot = loadCredentialStore(mcpUrl, backend, resolution, options)
		if (!snapshot?.pending) return snapshot
		const slug = org.trim().toLowerCase()
		if (!slug) {
			throw new Error(
				'Organization slug is required to finish credential migration.',
			)
		}
		const existingNamed = snapshot.orgs[slug]
		const orgs = existingNamed
			? snapshot.orgs
			: {
					...snapshot.orgs,
					[slug]: { ...snapshot.pending, org: slug },
				}
		const activeIsNamed =
			typeof snapshot.activeOrg === 'string' &&
			snapshot.activeOrg.length > 0 &&
			snapshot.orgs[snapshot.activeOrg] != null
		const next: MultiOrgCredentialStore = {
			version: 2,
			mcpUrl: snapshot.mcpUrl,
			...(snapshot.apiUrl ? { apiUrl: snapshot.apiUrl } : {}),
			activeOrg: activeIsNamed ? snapshot.activeOrg : slug,
			orgs,
		}
		saveCredentialStore(next, backend, resolution, options?.apiUrl)
		return next
	})
}

export function setActiveOrg(
	mcpUrl: string,
	org: string,
	backend?: SecretBackend,
	resolution?: StoreResolution,
	options?: { apiUrl?: string },
): MultiOrgCredentialStore {
	const target = credentialStoreTarget(mcpUrl, options?.apiUrl)
	return withStoreLock(storeLockPath(target, backend, resolution), () => {
		const snapshot = loadCredentialStore(mcpUrl, backend, resolution, options)
		if (!snapshot) {
			throw new Error('Not logged in. Run `kody login`.')
		}
		const slug = org.trim().toLowerCase()
		if (!snapshot.orgs[slug]) {
			const known = listOrgSlugs(snapshot)
			throw new Error(
				known.length > 0
					? `No login stored for org "${slug}". Logged-in orgs: ${known.join(', ')}. Run \`kody login --org ${slug}\`.`
					: `No login stored for org "${slug}". Run \`kody login --org ${slug}\`.`,
			)
		}
		const next: MultiOrgCredentialStore = {
			...snapshot,
			activeOrg: slug,
		}
		saveCredentialStore(next, backend, resolution, options?.apiUrl)
		return next
	})
}

function listOrgSlugs(snapshot: MultiOrgCredentialStore): Array<string> {
	return Object.keys(snapshot.orgs).sort((a, b) => a.localeCompare(b))
}

export type ListedOrg = {
	slug: string
	active: boolean
	/**
	 * True when this row is the unresolved legacy session (no slug yet).
	 * Remove when: the CLI drops support for pre-ADR 0064 credential stores in a major release.
	 */
	pending?: boolean
}

/** Local-only listing for help / `org list` (no network). */
export function listStoredOrgs(
	mcpUrl: string = defaultMcpUrl,
	backend?: SecretBackend,
	resolution?: StoreResolution,
	options?: { apiUrl?: string },
): Array<ListedOrg> {
	const snapshot = loadCredentialStore(mcpUrl, backend, resolution, options)
	if (!snapshot) return []
	const rows: Array<ListedOrg> = listOrgSlugs(snapshot).map((slug) => ({
		slug,
		active: snapshot.activeOrg === slug,
	}))
	if (snapshot.pending && rows.length === 0) {
		rows.push({ slug: '(pending)', active: true, pending: true })
	}
	return rows
}

function deleteCredentialsForTarget(
	target: string,
	mcpUrl: string,
	backend: SecretBackend | undefined,
	resolution: StoreResolution | undefined,
	options?: { org?: string; apiUrl?: string },
): { deleted: boolean; backend: SecretBackend; remaining: number } {
	return withStoreLock(storeLockPath(target, backend, resolution), () =>
		deleteCredentialsForTargetLocked(
			target,
			mcpUrl,
			backend,
			resolution,
			options,
		),
	)
}

function deleteCredentialsForTargetLocked(
	target: string,
	mcpUrl: string,
	backend: SecretBackend | undefined,
	resolution: StoreResolution | undefined,
	options?: { org?: string; apiUrl?: string },
): { deleted: boolean; backend: SecretBackend; remaining: number } {
	const store = resolveBackend(target, backend, resolution)
	const snapshot = (() => {
		try {
			return readStore(store, mcpUrl, options?.apiUrl)
		} catch {
			return null
		}
	})()

	if (!options?.org) {
		// Plain logout: remove the active org only (or pending / entire store
		// when that is all that remains). Documented in help.
		if (!snapshot) {
			if (store.kind === 'keyring' && !backend) {
				const file = fileBackendFor(target, resolution)
				const fileSnap = readStore(file, mcpUrl, options?.apiUrl)
				if (!fileSnap) return { deleted: false, backend: store, remaining: 0 }
				return deleteCredentialsForTarget(
					target,
					mcpUrl,
					file,
					resolution,
					options,
				)
			}
			return { deleted: false, backend: store, remaining: 0 }
		}
		const targetOrg =
			snapshot.activeOrg ??
			(snapshot.pending ? null : (listOrgSlugs(snapshot)[0] ?? null))
		if (targetOrg) {
			return deleteOrgFromStore(
				target,
				snapshot,
				targetOrg,
				store,
				backend,
				resolution,
			)
		}
		if (snapshot.pending) {
			const next: MultiOrgCredentialStore = {
				version: 2,
				mcpUrl: snapshot.mcpUrl,
				...(snapshot.apiUrl ? { apiUrl: snapshot.apiUrl } : {}),
				activeOrg: snapshot.activeOrg,
				orgs: snapshot.orgs,
			}
			if (Object.keys(next.orgs).length === 0) {
				return wipeStore(target, store, backend, resolution)
			}
			const landed = commitAccountStore({
				target,
				store,
				backend,
				resolution,
				next: mergeAccountStore(
					readAccountStore(store, next.mcpUrl, next.apiUrl),
					next,
				),
				mcpUrl: next.mcpUrl,
				apiUrl: next.apiUrl,
				operation: 'logout',
			})
			return {
				deleted: true,
				backend: landed,
				remaining: Object.keys(next.orgs).length,
			}
		}
		return wipeStore(target, store, backend, resolution)
	}

	const slug = options.org.trim().toLowerCase()
	if (!snapshot) {
		if (store.kind === 'keyring' && !backend) {
			const file = fileBackendFor(target, resolution)
			const fileSnap = readStore(file, mcpUrl, options?.apiUrl)
			if (!fileSnap) return { deleted: false, backend: store, remaining: 0 }
			return deleteCredentialsForTarget(
				target,
				mcpUrl,
				file,
				resolution,
				options,
			)
		}
		return { deleted: false, backend: store, remaining: 0 }
	}
	return deleteOrgFromStore(target, snapshot, slug, store, backend, resolution)
}

export function deleteCredentials(
	mcpUrl: string = defaultMcpUrl,
	backend?: SecretBackend,
	resolution?: StoreResolution,
	options?: { org?: string; apiUrl?: string },
): { deleted: boolean; backend: SecretBackend; remaining: number } {
	const target = credentialStoreTarget(mcpUrl, options?.apiUrl)
	// Hold the target lock through the paired-MCP-slot delete so a concurrent
	// `org use` cannot copy that login into the target in between.
	return withStoreLock(storeLockPath(target, backend, resolution), () => {
		const result = deleteCredentialsForTarget(
			target,
			mcpUrl,
			backend,
			resolution,
			options,
		)
		if (result.deleted || backend) return result
		const legacy = legacyPairedMcpTarget(mcpUrl, options?.apiUrl)
		if (!legacy) return result
		return deleteCredentialsForTarget(
			legacy,
			mcpUrl,
			undefined,
			resolution,
			options,
		)
	})
}

function deleteOrgFromStore(
	target: string,
	snapshot: MultiOrgCredentialStore,
	slug: string,
	store: SecretBackend,
	backend: SecretBackend | undefined,
	resolution: StoreResolution | undefined,
): { deleted: boolean; backend: SecretBackend; remaining: number } {
	if (!snapshot.orgs[slug]) {
		return {
			deleted: false,
			backend: store,
			remaining: Object.keys(snapshot.orgs).length + (snapshot.pending ? 1 : 0),
		}
	}
	const { [slug]: _removed, ...rest } = snapshot.orgs
	const remainingSlugs = Object.keys(rest)
	if (remainingSlugs.length === 0 && !snapshot.pending) {
		return wipeStore(target, store, backend, resolution)
	}
	const nextActive =
		snapshot.activeOrg === slug
			? (remainingSlugs.sort((a, b) => a.localeCompare(b))[0] ?? null)
			: snapshot.activeOrg
	const next: MultiOrgCredentialStore = {
		version: 2,
		mcpUrl: snapshot.mcpUrl,
		...(snapshot.apiUrl ? { apiUrl: snapshot.apiUrl } : {}),
		activeOrg: nextActive,
		orgs: rest,
		...(snapshot.pending ? { pending: snapshot.pending } : {}),
	}
	const landed = commitAccountStore({
		target,
		store,
		backend,
		resolution,
		next: mergeAccountStore(
			readAccountStore(store, snapshot.mcpUrl, snapshot.apiUrl),
			next,
		),
		mcpUrl: snapshot.mcpUrl,
		apiUrl: snapshot.apiUrl,
		operation: 'logout',
	})
	return { deleted: true, backend: landed, remaining: remainingSlugs.length }
}

function wipeStore(
	target: string,
	store: SecretBackend,
	backend: SecretBackend | undefined,
	resolution: StoreResolution | undefined,
): { deleted: boolean; backend: SecretBackend; remaining: number } {
	const snapshot = readAccountStore(store, target)
	const commit = (next: AccountStore | null) =>
		commitAccountStore({
			target,
			store,
			backend,
			resolution,
			next,
			mcpUrl: target,
			operation: 'logout',
		})
	if (snapshot && Object.keys(snapshot.accounts).length > 1) {
		const key = selectedAccount(snapshot)
		const { [key]: removed, ...accounts } = snapshot.accounts
		if (!removed) return { deleted: false, backend: store, remaining: 0 }
		const landed = commit({
			...snapshot,
			accounts,
			activeAccount:
				snapshot.activeAccount === key
					? Object.keys(accounts)[0]!
					: snapshot.activeAccount,
		})
		return { deleted: true, backend: landed, remaining: 0 }
	}
	const file =
		store.kind === 'keyring' && !backend
			? fileBackendFor(target, resolution)
			: null
	const deleted = snapshot !== null || (file?.get() ?? null) !== null
	commit(null)
	return { deleted, backend: store, remaining: 0 }
}
