import {
	annotateExecuteFailure,
	withIncidentNote,
} from '@kody-internal/shared/active-incidents.ts'
import { parseArgs } from 'node:util'
import { statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import {
	cliBootstrapMintCall,
	expectedPairedApiOrigin,
	isScopedApiToken,
} from './api-token.js'
import { deleteStoredApiToken, loadStoredApiToken } from './api-token-store.js'
import {
	describeCliCredential,
	noteActiveLoginCredential,
	resetActiveCliCredential,
	resolveCliCredential,
} from './cli-credential.js'
import {
	authBootstrap,
	authBootstrapWithScopes,
	bootstrapMintLifetimeFields,
	cliCredentialBootstrapOperationId,
	parseCliLifetimeSecondsFlag,
	parseCliScopesFlag,
	resolveCliTokenLifetime,
	type ResolvedCliTokenLifetime,
} from './auth-bootstrap.js'
import {
	parseCredentialFlags,
	type CredentialCallMapInput,
} from './credential-call-map.js'
import { defaultApiUrl, defaultMcpUrl } from './defaults.js'
import { chatFlagOptions } from './chat-options.js'
import { buildCommandHelp } from './command-help.js'
import { buildUsage } from './help.js'
import { isRemoteDaemonCommand } from './execution-context/daemon-remote.js'
import { orgSlugFromFlag, resolveOrgSlug } from './org-resolve.js'
import { refreshGitCredentialHelperPinIfNeeded } from './setup-git.js'
import {
	credentialAccountForPerson,
	credentialAccountKey,
	deleteCredentials,
	hasCredentialAccountSelection,
	legacyCredentialAccount,
	listStoredAccounts,
	listStoredOrgs,
	loadCredentialStore,
	loadCredentials,
	setActiveCredentialAccount,
	withCredentialAccount,
	withOwningCredentialAccount,
} from './store.js'
import { formatToolResult, type ToolCallResult } from './tool-result.js'
import {
	publishCliExitCode,
	publishDeduplicationMessage,
	publishRefusalMessage,
} from './publish-exit.js'
import { resolveLocalExecuteBearer } from './local-execute-auth.js'
import { withLocalRanOn } from './local-ran-on.js'
import { assertNoUnknownCliOptions } from './unknown-cli-option.js'
import {
	isPublishedPackageInvokeSpecifier,
	resolveExecuteInvokeCode,
} from './invoke-passthrough.js'
import {
	appCheckNodeEngine,
	assertNodeEngine,
	localExecuteNodeEngine,
} from './node-engine.js'
import { configureDefaultAutoSelectFamilyAttemptTimeout } from './network-error.js'
import {
	isPackageCollaboratorAction,
	packageCollaboratorUsage,
	parsePackageCollaboratorCommand,
	runPackageCollaboratorPlan,
} from './package-collaborators.js'
import {
	isPackageMergeRequestAction,
	packageMergeRequestUsage,
	parsePackageMergeRequestCommand,
	runPackageMergeRequestPlan,
} from './package-merge-requests.js'
import {
	detectHeadlessLoginReason,
	formatDeviceLoginNotice,
	formatDeviceLoginSuggestion,
	formatLoginSuccess,
	formatLoginUrlNotice,
	loginBrowserOpenFailedNotice,
} from './login-notice.js'
import { readPackageVersion } from './package-info.js'
import { cliApiHeaders } from './client-telemetry.js'
import { rateLimitOf, type RateLimit } from './rate-limit.js'
import { paramsReadStdin, readParamsFlags, readStdin } from './params-input.js'
import { redactError } from './redact.js'

export {
	readApiToken,
	requireApiToken as resolveApiToken,
	resolveScopedApiToken,
} from './api-token.js'
export { publishCliExitCode, publishRefusalMessage } from './publish-exit.js'
export { resolveLocalExecuteBearer } from './local-execute-auth.js'
export { requestDesktopGrant } from './desktop-auth.js'
export {
	authBootstrap,
	authBootstrapWithScopes,
	bootstrapRedeemRequestBody,
	cliTokenLifetimeAliases,
	cliTokenLifetimeMissingError,
	cliTokenLifetimePolicy,
	parseCliLifetimeSecondsFlag,
	parseCliScopesFlag,
	redeemBootstrapCode,
	resolveCliTokenLifetime,
} from './auth-bootstrap.js'

export type CommandName =
	| 'login'
	| 'logout'
	| 'org'
	| 'account'
	| 'status'
	| 'auth'
	| 'git-credential'
	| 'whoami'
	| 'search'
	| 'api'
	| 'package'
	| 'execute'
	| 'dev'
	| 'preview'
	| 'app'
	| 'chat'
	| 'billing'
	| 'install'
	| 'skill'
	| 'help'
	| 'version'
	| 'context'
	| 'chain'
	| 'daemon'
	| 'connect'
	| 'update'
	| 'secret'
	| 'run'

const orgScopedCommands = new Set<CommandName>([
	'context',
	'connect',
	'chain',
	'login',
	'account',
	'logout',
	'whoami',
	'search',
	'api',
	'package',
	'execute',
	'dev',
	'preview',
	'app',
	'chat',
	'billing',
	'auth',
	'secret',
	'run',
])

/**
 * Whether resolving this command's org may read the stored active org.
 * Local `daemon status` (desktop polls this) and other keychain-free commands
 * must not open the login keychain just to discover activeOrg — `--org` /
 * `KODY_ORG` still apply via {@link resolveOrgSlug}, and authenticated
 * subcommands open credentials when they call `token()` / whoami.
 * Remote daemon control still needs activeOrg for person-owned tokens.
 */
function commandUsesStoredActiveOrg(input: {
	command: CommandName
	positionals: Array<string>
	remote?: boolean
	context?: string
	apiUrl: string
}): boolean {
	const { command } = input
	switch (command) {
		case 'version':
		case 'help':
		case 'status':
		case 'org':
		case 'account':
		case 'login':
		case 'logout':
		case 'update':
		case 'install':
		case 'skill':
		case 'git-credential':
			return false
		case 'daemon':
			return isRemoteDaemonCommand({
				sub: input.positionals[0],
				apiUrl: input.apiUrl,
				...(input.context ? { context: input.context } : {}),
				...(input.remote ? { remote: true } : {}),
			})
		case 'context':
		case 'connect':
		case 'chain':
		case 'whoami':
		case 'search':
		case 'api':
		case 'package':
		case 'execute':
		case 'dev':
		case 'preview':
		case 'app':
		case 'chat':
		case 'billing':
		case 'auth':
		case 'secret':
		case 'run':
			return true
		default: {
			const exhaustive: never = command
			throw new Error(`Unhandled CLI command: ${String(exhaustive)}`)
		}
	}
}

/** Where one CLI invocation talks to: resolved once and shared by every command. */
export type CliDestination = { mcpUrl: string; apiUrl: string }

export function resolveCliDestination(
	values: { 'mcp-url'?: unknown; 'api-url'?: unknown },
	env: NodeJS.ProcessEnv = process.env,
): CliDestination {
	const mcpUrl =
		(typeof values['mcp-url'] === 'string' && values['mcp-url']) ||
		env.KODY_MCP_URL ||
		defaultMcpUrl
	const apiUrl = apiUrlFrom(
		{
			apiUrl:
				typeof values['api-url'] === 'string' ? values['api-url'] : undefined,
		},
		env,
		mcpUrl,
	)
	return { mcpUrl, apiUrl }
}

/**
 * `--api-url`, then `KODY_API_URL`, then the Open API host paired with
 * `mcpUrl` when given (a PR preview's `-api` host), then production.
 */
export function apiUrlFrom(
	values: { apiUrl?: string },
	env: NodeJS.ProcessEnv = process.env,
	mcpUrl?: string,
): string {
	if (values.apiUrl || env.KODY_API_URL) {
		return (values.apiUrl || env.KODY_API_URL) as string
	}
	const paired = mcpUrl ? expectedPairedApiOrigin(mcpUrl) : null
	return paired?.startsWith('https://') ? paired : defaultApiUrl
}

const cliFlagOptions = {
	account: { type: 'string' },
	desktop: { type: 'boolean' },
	help: { type: 'boolean', short: 'h' },
	version: { type: 'boolean', short: 'v' },
	json: { type: 'boolean' },
	'mcp-url': { type: 'string' },
	entity: { type: 'string' },
	domain: { type: 'string' },
	limit: { type: 'string' },
	code: { type: 'string' },
	file: { type: 'string' },
	invoke: { type: 'string' },
	params: { type: 'string' },
	'params-file': { type: 'string' },
	build: { type: 'string' },
	'conversation-id': { type: 'string' },
	'allow-private-network': { type: 'boolean' },
	credential: { type: 'string', multiple: true },
	token: { type: 'string' },
	'api-url': { type: 'string' },
	profile: { type: 'string' },
	'token-env': { type: 'string' },
	'token-file': { type: 'string' },
	audience: { type: 'string' },
	lifetime: { type: 'string' },
	'idle-ttl-seconds': { type: 'string' },
	'max-lifetime-seconds': { type: 'string' },
	scopes: { type: 'string' },
	project: { type: 'boolean' },
	'no-browser': { type: 'boolean' },
	device: { type: 'boolean' },
	org: { type: 'string' },
	name: { type: 'string' },
	context: { type: 'string' },
	mode: { type: 'string' },
	'max-concurrent': { type: 'string' },
	env: { type: 'string', multiple: true },
	install: { type: 'boolean' },
	'no-install': { type: 'boolean' },
	'key-storage': { type: 'string' },
	lines: { type: 'string' },
	'max-age': { type: 'string' },
	follow: { type: 'boolean', short: 'f' },
	unregister: { type: 'boolean' },
	'no-unregister': { type: 'boolean' },
	reason: { type: 'string' },
	'cancel-runs': { type: 'boolean' },
	remote: { type: 'boolean' },
	fallback: { type: 'string' },
	requires: { type: 'string' },
	chain: { type: 'string' },
	target: { type: 'string' },
	'reset-storage': { type: 'boolean' },
	'dry-run': { type: 'boolean' },
	'no-wait': { type: 'boolean' },
	offline: { type: 'boolean' },
	debug: { type: 'boolean' },
	passthrough: { type: 'string' },
	port: { type: 'string' },
	host: { type: 'string' },
	'expose-prod': { type: 'boolean' },
	'app-base-path': { type: 'string' },
	'no-live-reload': { type: 'boolean' },
	'run-jobs': { type: 'boolean' },
	'simulate-latency': { type: 'boolean' },
	'latency-ms': { type: 'string' },
	cold: { type: 'boolean' },
	clock: { type: 'string' },
	'cpu-limit-ms': { type: 'string' },
	'ready-file': { type: 'string' },
	out: { type: 'string' },
	'no-attach': { type: 'boolean' },
	method: { type: 'string' },
	header: { type: 'string', multiple: true },
	synthetic: { type: 'boolean' },
	redirect: { type: 'string' },
	interval: { type: 'string' },
	'promo-code': { type: 'string' },
	body: { type: 'string' },
	clients: { type: 'string' },
	yes: { type: 'boolean', short: 'y' },
	team: { type: 'string' },
	user: { type: 'string' },
	preset: { type: 'string' },
	branch: { type: 'string' },
	title: { type: 'string' },
	description: { type: 'string' },
	grant: { type: 'string' },
	'allow-changes-despite-unmappable-credentials': { type: 'boolean' },
	'disallow-changes-despite-unmappable-credentials': { type: 'boolean' },
	secret: { type: 'string', multiple: true },
	format: { type: 'string' },
	reveal: { type: 'boolean' },
} as const

const cliFlagNames = Object.keys(cliFlagOptions)
const cliWithChatOptions = { ...cliFlagOptions, ...chatFlagOptions }

function parseKnown(args: Array<string>) {
	const { tokens, values, positionals } = parseArgs({
		args,
		allowPositionals: true,
		strict: false,
		tokens: true,
		options: cliWithChatOptions,
	})
	assertNoUnknownCliOptions(
		tokens,
		positionals[0] === 'chat' ? Object.keys(cliWithChatOptions) : cliFlagNames,
	)
	return { values, positionals }
}

export function resolveCommand(argv: Array<string>): {
	command: CommandName
	positionals: Array<string>
	values: ReturnType<typeof parseKnown>['values']
} {
	const { positionals, values } = parseKnown(argv)
	if (values.help && positionals.length === 0) {
		return { command: 'help', positionals, values }
	}
	if (values.version && positionals.length === 0) {
		return { command: 'version', positionals, values }
	}
	const raw = positionals[0]
	if (!raw) return { command: 'help', positionals, values }
	switch (raw) {
		case 'login':
		case 'logout':
		case 'org':
		case 'account':
		case 'status':
		case 'auth':
		case 'git-credential':
		case 'whoami':
		case 'search':
		case 'api':
		case 'package':
		case 'execute':
		case 'dev':
		case 'preview':
		case 'app':
		case 'chat':
		case 'billing':
		case 'install':
		case 'skill':
		case 'help':
		case 'version':
		case 'context':
		case 'chain':
		case 'daemon':
		case 'connect':
		case 'update':
		case 'secret':
		case 'run':
			return { command: raw, positionals: positionals.slice(1), values }
		default:
			// Never embed full usage here: git credential helpers treat any
			// unexpected stdout as protocol data, and older CLIs that dumped
			// help on unknown commands broke `git push`. Keep the hint short;
			// `runCli` always writes errors to stderr only.
			throw new Error(
				`Unknown command "${raw}". Run \`kody --help\` for usage.`,
			)
	}
}

function writeStdout(text: string) {
	process.stdout.write(text)
}

export async function runCli(
	argv: Array<string> = process.argv.slice(2),
	io: {
		stdin?: NodeJS.ReadableStream
		stdout?: (text: string) => void
		stderr?: (text: string) => void
		/** Whether stdout is an interactive terminal (tests override it). */
		isTTY?: boolean
	} = {},
): Promise<number> {
	configureDefaultAutoSelectFamilyAttemptTimeout()
	const write = io.stdout ?? writeStdout
	const writeErr = io.stderr ?? ((text: string) => process.stderr.write(text))
	// Best-effort: upgrade stale git helper pins (major-only / ephemeral /
	// outdated exact) before most commands. Must not write to stdout — git
	// reads the helper protocol from stdout only.
	// Skip under node:test so unit tests never rewrite the developer's
	// global git config; skip git-credential (helper must stay fast / offline
	// while the stored token is valid); skip version/help (no git touch).
	const head = argv[0]
	const underNodeTest =
		process.env.NODE_TEST === '1' || process.env.NODE_TEST === 'true'
	const skipHelperRefresh =
		underNodeTest ||
		process.env.KODY_SKIP_GIT_HELPER_REFRESH === '1' ||
		head === 'git-credential' ||
		head === 'version' ||
		head === '--version' ||
		head === '-v' ||
		head === 'help' ||
		head === '--help' ||
		head === '-h' ||
		head === undefined
	if (!skipHelperRefresh) {
		try {
			refreshGitCredentialHelperPinIfNeeded({
				mcpUrl: process.env.KODY_MCP_URL || undefined,
				apiUrl: process.env.KODY_API_URL || undefined,
			})
		} catch (error) {
			const reason = error instanceof Error ? error.message : String(error)
			process.stderr.write(
				`kody: could not update the git credential helper pin (${reason}). Run \`kody auth setup-git\` to retry, or set KODY_SKIP_GIT_HELPER_REFRESH=1 to skip this check.\n`,
			)
		}
	}
	const skipSkillRefresh =
		underNodeTest ||
		process.env.KODY_SKIP_SKILL_REFRESH === '1' ||
		head === 'git-credential' ||
		head === 'skill' ||
		head === 'version' ||
		head === '--version' ||
		head === '-v' ||
		head === 'help' ||
		head === '--help' ||
		head === '-h' ||
		head === undefined
	if (!skipSkillRefresh) {
		void import('./skill.js')
			.then(({ scheduleDetachedSkillRefresh }) => {
				scheduleDetachedSkillRefresh({
					origin: process.env.KODY_MCP_URL
						? new URL(process.env.KODY_MCP_URL).origin
						: undefined,
				})
			})
			.catch(() => {
				// Ignore schedule failures; the user's command still runs.
			})
	}
	const jsonFlag = argvIncludesJsonFlag(argv)
	resetActiveCliCredential()
	try {
		const parsed = resolveCommand(argv)
		const destination = resolveCliDestination(parsed.values)
		if (
			parsed.values.help &&
			(parsed.command !== 'help' || argv[0] === 'help')
		) {
			const helpPath =
				parsed.command === 'help'
					? parsed.positionals.length > 0
						? parsed.positionals
						: ['help']
					: [parsed.command, ...parsed.positionals]
			write(buildCommandHelp(helpPath) ?? buildUsage(destination))
			return 0
		}
		if (typeof parsed.values.account === 'string') {
			if (parsed.values.token || parsed.command === 'account') {
				throw new Error(
					'Use `--account` to select a saved login without `--token`.',
				)
			}
			const key = credentialAccountKey(
				destination.mcpUrl,
				destination.apiUrl,
				parsed.values.account,
			)
			return await withCredentialAccount(key, () =>
				dispatch(parsed, destination, write, writeErr, io.isTTY, io.stdin),
			)
		}
		if (parsed.values.account !== undefined)
			throw new Error('Expected an account selector after `--account`.')
		return await dispatch(
			parsed,
			destination,
			write,
			writeErr,
			io.isTTY,
			io.stdin,
		)
	} catch (error) {
		const redacted = redactError(error)
		if (jsonFlag) {
			// One compact JSON line so `kody dev --json` NDJSON consumers stay
			// line-oriented when a startup failure hits this catch.
			write(`${JSON.stringify(formatCliErrorJson(redacted))}\n`)
		}
		writeErr(`${redacted.message}\n`)
		return 1
	}
}

/** Peek `--json` without requiring a successful `resolveCommand` parse. */
export function argvIncludesJsonFlag(argv: Array<string>): boolean {
	return argv.includes('--json')
}

type CliErrorJson = RateLimit & {
	error: true
	message: string
	status?: number
	code?: string
	sent?: false | 'unknown'
	runId?: string
	idempotencyKey?: string
}

/**
 * Structured `--json` error body. Additive `sent` when a network hop failed
 * before an HTTP response (`false` = connect phase; `"unknown"` otherwise),
 * and `runId` / `idempotencyKey` only when the API error body includes them.
 */
export function formatCliErrorJson(error: Error): CliErrorJson {
	const body: CliErrorJson = {
		error: true,
		message: error.message,
	}
	const record = error as Error & {
		sent?: unknown
		status?: unknown
		code?: unknown
		runId?: unknown
		idempotencyKey?: unknown
	}
	if (record.sent === false || record.sent === 'unknown') {
		body.sent = record.sent
	}
	if (typeof record.status === 'number') {
		body.status = record.status
	}
	if (typeof record.code === 'string') {
		body.code = record.code
	}
	if (typeof record.runId === 'string') body.runId = record.runId
	if (typeof record.idempotencyKey === 'string') {
		body.idempotencyKey = record.idempotencyKey
	}
	return { ...body, ...rateLimitOf(error) }
}

async function dispatch(
	parsed: ReturnType<typeof resolveCommand>,
	destination: CliDestination,
	write: (text: string) => void,
	writeErr: (text: string) => void,
	stdoutIsTTY?: boolean,
	stdin?: NodeJS.ReadableStream,
): Promise<number> {
	const { mcpUrl } = destination
	const json = parsed.values.json === true
	if (parsed.values['allow-private-network'] === true) {
		const executeAllowsPrivateNetwork =
			parsed.command === 'execute' && !requestsRemoteExecute(parsed.values)
		if (parsed.command !== 'dev' && !executeAllowsPrivateNetwork) {
			throw new Error(
				'--allow-private-network can only be used with local execute or kody dev.',
			)
		}
	}
	if (
		parsed.values['reset-storage'] === true &&
		parsed.command !== 'dev' &&
		parsed.command !== 'execute' &&
		parsed.command !== 'search' &&
		parsed.command !== 'preview'
	) {
		throw new Error(
			'`--reset-storage` is only used on preview update or with --target mock on execute, search, or dev.',
		)
	}
	if (
		parsed.values.offline === true &&
		(parsed.command !== 'dev' || parsed.positionals[0] !== 'check')
	) {
		throw new Error(
			'`--offline` is only used with `kody dev check` (skips the server publish checks).',
		)
	}
	if (
		parsed.values.debug === true &&
		(parsed.command !== 'dev' || parsed.positionals[0] !== 'check')
	) {
		throw new Error(
			'`--debug` is only used with `kody dev check` (prints the HTTP status, server error code and request id of the publish checks call).',
		)
	}
	if (
		parsed.values['dry-run'] === true &&
		!(parsed.command === 'package' && parsed.positionals[0] === 'publish') &&
		parsed.command !== 'dev' &&
		parsed.command !== 'preview'
	) {
		throw new Error(
			'`--dry-run` is only used with dev or preview dispatch (shows the plan without invoking).',
		)
	}
	if (parsed.values.desktop && parsed.command !== 'login')
		throw new Error('`--desktop` is only used with `kody login`.')
	if (
		parsed.values['no-wait'] === true &&
		parsed.command !== 'preview' &&
		(parsed.command !== 'dev' || parsed.positionals[0] !== 'job')
	) {
		throw new Error(
			'`--no-wait` is only used with `kody dev job` or preview dispatch.',
		)
	}
	if (
		typeof parsed.values.passthrough === 'string' &&
		parsed.command !== 'dev' &&
		parsed.command !== 'execute'
	) {
		throw new Error(
			'`--passthrough` is only used with `execute --target mock` or `kody dev` when `.kody/mocks.ts` is active.',
		)
	}
	const orgFlag =
		typeof parsed.values.org === 'string' ? parsed.values.org : undefined
	if (orgFlag !== undefined && !orgScopedCommands.has(parsed.command)) {
		throw new Error(
			`\`--org\` is not used with \`kody ${parsed.command}\`. Use it with login, logout, whoami, search, api, package, execute, dev, preview, app, chat, billing, auth, secret, or run.`,
		)
	}
	// Version checks must work without opening the user's keychain.
	if (parsed.command === 'version') {
		write(`${readPackageVersion()}\n`)
		return 0
	}
	// Login/logout honor `--org` only — not KODY_ORG (that env is for one-shot
	// org-scoped commands and must not bind browser login or change logout).
	const orgFlagOnly =
		orgFlag !== undefined ? orgSlugFromFlag(orgFlag) : undefined
	// Prefer --org / KODY_ORG without touching the keychain. Only open the
	// credential store for activeOrg when a command actually uses that org.
	const orgFromFlagOrEnv = resolveOrgSlug({ flag: orgFlag })
	const earlyApiUrl = destination.apiUrl
	if (parsed.command === 'account' && parsed.positionals[0] !== 'add') {
		const [action, selector, ...rest] = parsed.positionals
		if (action === 'list' && selector === undefined) {
			const accounts = listStoredAccounts(mcpUrl, undefined, undefined, {
				apiUrl: earlyApiUrl,
			})
			write(
				json
					? `${JSON.stringify(accounts)}\n`
					: accounts.length
						? `${accounts.map(({ key, username, active }) => `${active ? '* ' : '  '}${username ?? key}`).join('\n')}\n`
						: 'No saved accounts. Run `kody login`.\n',
			)
			return 0
		}
		if (action === 'use' && selector && rest.length === 0) {
			const key = credentialAccountKey(mcpUrl, earlyApiUrl, selector)
			setActiveCredentialAccount(mcpUrl, earlyApiUrl, key)
			write('Switched active Kody account.\n')
			return 0
		}
		throw new Error('Usage: kody account list | use <account> | add')
	}
	const org =
		orgFromFlagOrEnv ??
		(commandUsesStoredActiveOrg({
			command: parsed.command,
			positionals: parsed.positionals,
			apiUrl: earlyApiUrl,
			...(parsed.values.remote === true ? { remote: true } : {}),
			...(typeof parsed.values.context === 'string'
				? { context: parsed.values.context }
				: {}),
		})
			? resolveOrgSlug({
					activeOrg: loadCredentialStore(mcpUrl, undefined, undefined, {
						apiUrl: earlyApiUrl,
					})?.activeOrg,
				})
			: undefined)

	switch (parsed.command) {
		case 'help':
			write(
				(parsed.positionals.length > 0
					? buildCommandHelp(parsed.positionals)
					: null) ?? buildUsage({ mcpUrl, apiUrl: earlyApiUrl }),
			)
			return 0
		case 'context':
		case 'chain':
		case 'daemon':
		case 'connect':
		case 'update': {
			// Same paired apiUrl used for remote/local classification above
			// (preview --mcp-url without --api-url must not diverge).
			const apiUrl = earlyApiUrl
			const { runExecutionContextCommand } =
				await import('./execution-context/commands.js')
			return await runExecutionContextCommand({
				command: parsed.command,
				positionals: parsed.positionals,
				values: {
					...(typeof parsed.values.name === 'string'
						? { name: parsed.values.name }
						: {}),
					...(typeof parsed.values.context === 'string'
						? { context: parsed.values.context }
						: {}),
					...(typeof parsed.values.mode === 'string'
						? { mode: parsed.values.mode }
						: {}),
					...(parsed.values['max-concurrent'] !== undefined
						? { maxConcurrent: String(parsed.values['max-concurrent']) }
						: {}),
					...(Array.isArray(parsed.values.env)
						? { env: parsed.values.env.map(String) }
						: {}),
					...(parsed.values.yes === true ? { yes: true } : {}),
					...(parsed.values['no-install'] === true
						? { install: false }
						: parsed.values.install === true
							? { install: true }
							: {}),
					...(typeof parsed.values['key-storage'] === 'string'
						? { keyStorage: parsed.values['key-storage'] }
						: {}),
					...(typeof parsed.values.lines === 'string'
						? { lines: parsed.values.lines }
						: {}),
					...(typeof parsed.values['max-age'] === 'string'
						? { maxAge: parsed.values['max-age'] }
						: {}),
					...(parsed.values.follow === true ? { follow: true } : {}),
					...(typeof parsed.values.reason === 'string'
						? { reason: parsed.values.reason }
						: {}),
					...(parsed.values['cancel-runs'] === true
						? { cancelRuns: true }
						: {}),
					...(parsed.values.remote === true ? { remote: true } : {}),
					...(typeof parsed.values.file === 'string'
						? { file: parsed.values.file }
						: {}),
					...(parsed.values['no-unregister'] === true
						? { unregister: false }
						: parsed.values.unregister === true
							? { unregister: true }
							: {}),
					json,
				},
				apiUrl,
				...(org ? { org } : {}),
				registrationToken: async () => {
					const target = { apiUrl, mcpUrl, ...(org ? { org } : {}) }
					const tokenValues = tokenFlagValues(parsed.values)
					const credential = resolveCliCredential({ ...target, tokenValues })
					if (credential?.token) return { token: credential.token }
					const account = () => credentialAccountKey(mcpUrl, apiUrl)
					const credentialAccount = credential?.login
						? withOwningCredentialAccount(credential.login, account)
						: account()
					const token = await withCredentialAccount(credentialAccount, () =>
						accessTokenForOpenApi({ ...target, tokenValues: {} }),
					)
					return { token, credentialAccount }
				},
				runnerLoginToken: async (context, readOperator) => {
					const target = {
						apiUrl,
						mcpUrl,
						...(context.orgSlug ? { org: context.orgSlug } : {}),
					}
					if (context.credentialAccount)
						return runnerLoginToken({
							...target,
							account: context.credentialAccount,
						})
					if (tokenFlagValues(parsed.values).token?.trim()) return undefined
					const operator = await readOperator()
					if (!operator) return undefined
					const account = credentialAccountForPerson(mcpUrl, apiUrl, operator)
					if (account) return runnerLoginToken({ ...target, account })
					if (
						listStoredAccounts(mcpUrl, undefined, undefined, target).some(
							(row) => row.key === legacyCredentialAccount,
						)
					) {
						try {
							return await verifiedLegacyRunnerLogin(target, operator)
						} catch {
							return undefined
						}
					}
				},
				token: () =>
					accessTokenForOpenApi({
						tokenValues: tokenFlagValues(parsed.values),
						apiUrl,
						mcpUrl,
						...(org ? { org } : {}),
					}),
				clientVersion: readPackageVersion(),
				write,
			})
		}
		case 'account':
		case 'login': {
			const { login, loginWithDevice } = await import('./auth.js')
			const addAccount = parsed.command === 'account'
			if (
				addAccount &&
				(parsed.positionals.length !== 1 ||
					parsed.values.device ||
					parsed.values.desktop)
			) {
				throw new Error('Usage: kody account add [--org <slug>] [--no-browser]')
			}
			if (
				parsed.values.desktop &&
				(parsed.values['no-browser'] || parsed.values.device)
			)
				throw new Error(
					'`--desktop` cannot be combined with `--no-browser` or `--device`.',
				)
			const openBrowser = parsed.values['no-browser'] !== true
			const lifetimeOption =
				typeof parsed.values.lifetime === 'string'
					? {
							lifetime:
								parsed.values.lifetime === 'short'
									? ('short' as const)
									: ('long' as const),
						}
					: {}
			const loginApiUrl = destination.apiUrl
			if (parsed.values.device === true) {
				const result = await loginWithDevice({
					mcpUrl,
					apiUrl: loginApiUrl,
					...lifetimeOption,
					...(orgFlagOnly ? { org: orgFlagOnly } : {}),
					onDeviceCode: (prompt) => write(formatDeviceLoginNotice(prompt)),
				})
				write(formatLoginSuccess(result))
				write(supersedeStoredApiTokenAfterLogin(loginApiUrl))
				return 0
			}
			const headlessReason = openBrowser ? detectHeadlessLoginReason() : null
			if (headlessReason) write(formatDeviceLoginSuggestion(headlessReason))
			const result = await login({
				mcpUrl,
				apiUrl: loginApiUrl,
				...lifetimeOption,
				...(orgFlagOnly ? { org: orgFlagOnly } : {}),
				openBrowser,
				addAccount,
				...(parsed.values.desktop
					? {
							openUrlFn: (url: string) =>
								import('./desktop-auth.js').then(({ openDesktopApproval }) =>
									openDesktopApproval(url),
								),
						}
					: {}),
				onAuthorizationUrl: (url) => {
					write(formatLoginUrlNotice({ url, openBrowser }))
				},
				onBrowserOpenResult: ({ opened }) => {
					if (!opened) write(loginBrowserOpenFailedNotice)
				},
			})
			write(formatLoginSuccess(result))
			write(supersedeStoredApiTokenAfterLogin(loginApiUrl))
			return 0
		}
		case 'logout': {
			const apiUrl = destination.apiUrl
			const oauth = deleteCredentials(mcpUrl, undefined, undefined, {
				...(orgFlagOnly ? { org: orgFlagOnly } : {}),
				apiUrl,
			})
			// Clear the bootstrap/API token only when removing the last org login
			// or when not targeting a specific remaining multi-org set.
			const clearApiToken =
				!hasCredentialAccountSelection() &&
				(!orgFlagOnly || oauth.remaining === 0)
			const apiToken = clearApiToken
				? deleteStoredApiToken(apiUrl)
				: { deleted: false }
			// Cached package graphs came from this login; drop them with it.
			;(
				await import('./execution-context/package-graph-cache.js')
			).clearPackageGraphCache()
			if (!oauth.deleted && !apiToken.deleted) {
				write(
					orgFlagOnly
						? `No stored login for org "${orgFlagOnly}".\n`
						: 'No stored credentials.\n',
				)
				return 0
			}
			const parts: Array<string> = []
			if (oauth.deleted) {
				parts.push(
					orgFlagOnly
						? `Logged out of org ${orgFlagOnly}.`
						: 'Logged out of the active org (kody login).',
				)
			}
			if (apiToken.deleted) parts.push('Cleared stored bootstrap/API token.')
			write(`${parts.join(' ')}\n`)
			return 0
		}
		case 'org': {
			const {
				chooseOrgInteractively,
				formatOrgListHuman,
				formatOrgListJson,
				useOrg,
			} = await import('./org.js')
			const { listStoredOrgs } = await import('./store.js')
			const apiUrl = earlyApiUrl
			const action = parsed.positionals[0]
			if (action === 'list') {
				const orgs = listStoredOrgs(mcpUrl, undefined, undefined, { apiUrl })
				write(json ? formatOrgListJson(orgs) : formatOrgListHuman(orgs))
				return orgs.length === 0 ? 1 : 0
			}
			if (action === 'use') {
				const slugArg = parsed.positionals[1]
				if (slugArg) {
					const next = useOrg(slugArg, mcpUrl, undefined, undefined, {
						apiUrl,
					})
					write(`Active org is now ${next.activeOrg}.\n`)
					return 0
				}
				const orgs = listStoredOrgs(mcpUrl, undefined, undefined, { apiUrl })
				const chosen = await chooseOrgInteractively({ orgs })
				const next = useOrg(chosen, mcpUrl, undefined, undefined, { apiUrl })
				write(`Active org is now ${next.activeOrg}.\n`)
				return 0
			}
			throw new Error(
				'Usage: kody org list [--json] [--api-url <url>] | kody org use [<slug>] [--api-url <url>]',
			)
		}
		case 'status': {
			const apiUrl = destination.apiUrl
			// Resolve first: adopting an old-slot token changes what the lines below
			// show, and they must match what every command will send.
			const inUse = resolveCliCredential({ mcpUrl, apiUrl })
			// Status always reports the active (or pending) login for this API host, not KODY_ORG.
			const credentials = loadCredentials(mcpUrl, undefined, undefined, {
				apiUrl,
			})
			const orgs = listStoredOrgs(mcpUrl, undefined, undefined, { apiUrl })
			const storedApi = loadStoredApiToken(apiUrl)
			if (!credentials && orgs.length === 0 && !storedApi) {
				write('Not logged in.\n')
				return 1
			}
			const lines: Array<string> = []
			if (credentials || orgs.length > 0) {
				const { isAccessTokenExpired } = await import('./auth.js')
				const expired = credentials ? isAccessTokenExpired(credentials) : false
				const expires = credentials?.expiresAt
					? `${new Date(credentials.expiresAt).toISOString()}${expired ? (credentials.refreshToken ? ' (expired; refreshes on next use)' : ' (expired; no refresh token, run `kody login` if `kody whoami` fails)') : ''}`
					: 'unknown'
				lines.push(
					`mcp: ${credentials?.mcpUrl ?? mcpUrl}`,
					`logged in: yes`,
					`active org: ${credentials?.org ?? orgs.find((row) => row.active)?.slug ?? '(pending)'}`,
					`orgs: ${orgs.map((row) => (row.active ? `${row.slug}*` : row.slug)).join(', ') || '(pending)'}`,
					`access token expires: ${expires}`,
					`refresh token: ${credentials?.refreshToken ? 'yes' : 'no'}`,
					`scope: ${credentials?.scope ?? 'unknown'}`,
				)
			} else {
				lines.push(`mcp: ${mcpUrl}`, `logged in: no`)
			}
			if (storedApi) {
				const scopes = storedApi.scopes?.join(', ') || '(unknown)'
				lines.push(
					`api: ${storedApi.apiUrl}`,
					`stored API token: yes (${storedApi.tokenId})`,
					`API token scopes: ${scopes}`,
					`API token expires: ${storedApi.expiresAt ?? 'unknown'} (saved at mint; idle tokens slide on use, \`kody whoami\` shows the live deadline)`,
					`API token via: ${storedApi.createdVia ?? 'unknown'}`,
				)
			} else {
				lines.push(`api: ${apiUrl}`, `stored API token: no`)
			}
			if (inUse) {
				lines.push(
					`credential in use (every command): ${describeCliCredential(inUse)}`,
				)
			}
			lines.push('')
			write(lines.join('\n'))
			return 0
		}
		case 'auth': {
			const action = parsed.positionals[0]
			if (action === 'setup-git') {
				return runAuthSetupGit({
					values: parsed.values,
					mcpUrl,
					apiUrl: destination.apiUrl,
					write,
					...(org ? { org } : {}),
				})
			}
			if (action === 'oidc') {
				return runAuthOidc({
					values: parsed.values,
					mcpUrl,
					apiUrl: destination.apiUrl,
					write,
					...(org ? { org } : {}),
				})
			}
			if (action === 'remove-git') {
				return runAuthRemoveGit({
					values: parsed.values,
					mcpUrl,
					apiUrl: destination.apiUrl,
					write,
				})
			}
			if (action !== 'bootstrap') {
				throw new Error(
					'Usage: kody auth bootstrap (…) | kody auth oidc --org <slug> --profile <name> […] | kody auth setup-git […] | kody auth remove-git [--api-url <url>] [--mcp-url <url>]',
				)
			}
			const code =
				typeof parsed.values.code === 'string' ? parsed.values.code.trim() : ''
			const scopes = parseCliScopesFlag(
				typeof parsed.values.scopes === 'string'
					? parsed.values.scopes
					: undefined,
			)
			if (!code && !scopes) {
				throw new Error(
					'Provide --code <kody_bc_…> from cliCredentialBootstrap (MCP api tool), or --scopes <list> to mint one with the current kody login session or API token.',
				)
			}
			const lifetimeGiven =
				typeof parsed.values.lifetime === 'string' ||
				typeof parsed.values['idle-ttl-seconds'] === 'string' ||
				typeof parsed.values['max-lifetime-seconds'] === 'string'
			const lifetime = resolveCliTokenLifetime({
				lifetime:
					typeof parsed.values.lifetime === 'string'
						? parsed.values.lifetime
						: lifetimeGiven
							? undefined
							: 'long',
				idleTtlSeconds: parseCliLifetimeSecondsFlag(
					typeof parsed.values['idle-ttl-seconds'] === 'string'
						? parsed.values['idle-ttl-seconds']
						: undefined,
					'--idle-ttl-seconds',
				),
				maxLifetimeSeconds: parseCliLifetimeSecondsFlag(
					typeof parsed.values['max-lifetime-seconds'] === 'string'
						? parsed.values['max-lifetime-seconds']
						: undefined,
					'--max-lifetime-seconds',
				),
			})
			const apiUrl = destination.apiUrl
			if (code && scopes) {
				throw new Error(
					`--scopes cannot change a bootstrap code: its scopes are fixed when it is minted. From Kody MCP, call \`${cliBootstrapMintCall(scopes, bootstrapMintLifetimeFields(lifetime))}\` and redeem the new code, or drop --code to mint with the current kody login session or API token.`,
				)
			}
			const result = scopes
				? await authBootstrapWithScopes({
						scopes,
						lifetime,
						apiUrl,
						mcpUrl,
						mint: bootstrapMinter({
							scopes,
							lifetime,
							mcpUrl,
							apiUrl,
							tokenValues: tokenFlagValues(parsed.values),
							...(org ? { org } : {}),
						}),
						...(org ? { org } : {}),
					})
				: await authBootstrap({
						code,
						apiUrl,
						mcpUrl,
						...(!lifetimeGiven
							? {}
							: lifetime.kind === 'alias'
								? { lifetime: lifetime.lifetime }
								: {
										idleTtlSeconds: lifetime.idleTtlSeconds,
										maxLifetimeSeconds: lifetime.maxLifetimeSeconds,
									}),
					})
			const storedScopes = result.stored.scopes?.join(', ') || '(none)'
			write(
				[
					`Saved as the CLI credential for ${result.stored.apiUrl} (isolated per API host). Every command targeting this API, including git, uses it.`,
					`api: ${result.stored.apiUrl}`,
					`token id: ${result.stored.tokenId}`,
					`scopes: ${storedScopes}`,
					`expires: ${result.stored.expiresAt ?? 'unknown'}`,
					result.backendKind === 'file' && result.backendPath
						? `OS keychain was unavailable; token saved at ${result.backendPath} (mode 0600).`
						: 'Token stored in the OS keychain.',
					'',
				].join('\n'),
			)
			return 0
		}
		case 'git-credential': {
			const {
				handleGitCredential,
				parseGitCredentialAction,
				parseGitCredentialInput,
				readGitCredentialStdin,
			} = await import('./git-credential.js')
			const action = parseGitCredentialAction(parsed.positionals)
			const raw = await readGitCredentialStdin(stdin ?? process.stdin)
			const output = await handleGitCredential({
				action,
				request: parseGitCredentialInput(raw),
				apiUrl: destination.apiUrl,
				mcpUrl,
			})
			if (output) write(output)
			return 0
		}
		case 'whoami': {
			const { resolveTarget } = await import('./target.js')
			const target = resolveTarget({
				command: 'whoami',
				flag:
					typeof parsed.values.target === 'string'
						? parsed.values.target
						: undefined,
			})
			const tokenValues = tokenFlagValues(parsed.values)
			let apiUrl = destination.apiUrl
			if (target === 'mock') {
				const { ensureMockTarget } = await import('./mock/mock-server.js')
				const mock = await ensureMockTarget({
					resetStorage: parsed.values['reset-storage'] === true,
					onStatus: (message) => writeErr(`${message}\n`),
					...(org ? { orgSlug: org } : {}),
				})
				try {
					const me = await fetch(
						`${mock.apiUrl}/v1/me${org ? `?org=${encodeURIComponent(org)}` : ''}`,
						{
							headers: {
								authorization: `Bearer ${mock.token}`,
								...cliApiHeaders(),
							},
							redirect: 'error',
						},
					)
					const body = (await me.json()) as Record<string, unknown>
					if (json) {
						write(`${JSON.stringify({ target: 'mock', ...body }, null, 2)}\n`)
					} else {
						const userId =
							typeof body.user_id === 'string' ? body.user_id : 'user_mock'
						const username =
							typeof body.username === 'string' ? body.username : 'mock-user'
						const orgBody =
							body.org && typeof body.org === 'object'
								? (body.org as { slug?: string })
								: {}
						write(
							[
								`target: mock`,
								`api: ${mock.apiUrl}`,
								`user: ${username} (${userId})`,
								`org: ${orgBody.slug ?? org ?? 'mock-org'}`,
								'',
							].join('\n'),
						)
					}
					return me.ok ? 0 : 1
				} finally {
					if (mock.started) await mock.server.close()
				}
			}
			const { runWhoami } = await import('./whoami.js')
			return await runWhoami({
				tokenValues,
				mcpUrl,
				apiUrl,
				json,
				write,
				...(org ? { org } : {}),
			})
		}
		case 'search': {
			const { resolveTarget } = await import('./target.js')
			const target = resolveTarget({
				command: 'search',
				flag:
					typeof parsed.values.target === 'string'
						? parsed.values.target
						: undefined,
			})
			const query = parsed.positionals.join(' ').trim()
			const tokenValues = tokenFlagValues(parsed.values)
			let apiUrl = destination.apiUrl
			let closeMock: (() => Promise<void>) | undefined
			try {
				if (target === 'mock') {
					const { ensureMockTarget } = await import('./mock/mock-server.js')
					const mock = await ensureMockTarget({
						resetStorage: parsed.values['reset-storage'] === true,
						onStatus: (message) => writeErr(`${message}\n`),
					})
					apiUrl = mock.apiUrl
					closeMock = mock.started ? () => mock.server.close() : undefined
					const { searchWithApiToken } = await import('./open-api-client.js')
					const result = await searchWithApiToken({
						token: mock.token,
						apiUrl,
						query: query || undefined,
						entity:
							typeof parsed.values.entity === 'string'
								? parsed.values.entity
								: undefined,
						domain:
							typeof parsed.values.domain === 'string'
								? parsed.values.domain
								: undefined,
						limit:
							typeof parsed.values.limit === 'string'
								? Number(parsed.values.limit)
								: undefined,
					})
					write(formatToolResult(result, json))
					return result.isError ? 1 : 0
				}
				const searchCredential = resolveCliCredential({
					tokenValues,
					mcpUrl,
					apiUrl,
					purpose: 'session',
					...(org ? { org } : {}),
				})
				if (searchCredential?.token) {
					const { searchWithApiToken } = await import('./open-api-client.js')
					const result = await searchWithApiToken({
						token: searchCredential.token,
						apiUrl,
						...(org ? { org } : {}),
						query: query || undefined,
						entity:
							typeof parsed.values.entity === 'string'
								? parsed.values.entity
								: undefined,
						domain:
							typeof parsed.values.domain === 'string'
								? parsed.values.domain
								: undefined,
						limit:
							typeof parsed.values.limit === 'string'
								? Number(parsed.values.limit)
								: undefined,
					})
					write(formatToolResult(result, json))
					return result.isError ? 1 : 0
				}
				const { ensureOpenApiCredentials } = await import('./auth.js')
				const credentials = await ensureOpenApiCredentials({
					mcpUrl,
					org,
					apiUrl,
				})
				noteActiveLoginCredential({ login: credentials, purpose: 'session' })
				const { searchWithApiToken } = await import('./open-api-client.js')
				const result = await searchWithApiToken({
					token: credentials.accessToken,
					apiUrl,
					...(org ? { org } : {}),
					query: query || undefined,
					entity:
						typeof parsed.values.entity === 'string'
							? parsed.values.entity
							: undefined,
					domain:
						typeof parsed.values.domain === 'string'
							? parsed.values.domain
							: undefined,
					limit:
						typeof parsed.values.limit === 'string'
							? Number(parsed.values.limit)
							: undefined,
				})
				write(formatToolResult(result, json))
				return result.isError ? 1 : 0
			} finally {
				await closeMock?.()
			}
		}
		case 'execute': {
			const { resolveTarget } = await import('./target.js')
			const target = resolveTarget({
				command: 'execute',
				flag:
					typeof parsed.values.target === 'string'
						? parsed.values.target
						: undefined,
			})
			const local = !requestsRemoteExecute(parsed.values)
			if (target === 'mock' && !local) {
				throw new Error(
					'The mock target only supports local execute. Omit --remote, --context, --chain, --fallback, and --requires.',
				)
			}
			const executeRouting = local
				? undefined
				: (await import('./remote-execute.js')).executeRoutingFromFlags(
						parsed.values,
					)
			const invoke =
				typeof parsed.values.invoke === 'string'
					? parsed.values.invoke
					: undefined
			const hasCodeFlag = typeof parsed.values.code === 'string'
			const hasFileFlag = typeof parsed.values.file === 'string'
			const positionalModule = parsed.positionals.join('\n').trim()
			const tokenValues = tokenFlagValues(parsed.values)
			const localPackageInvoke =
				local && invoke !== undefined
					? await tryResolveLocalPackageInvoke(invoke)
					: null
			/**
			 * Published-package invoke (`kody:@scope/pkg/export`) minted as the
			 * same thin passthrough `--code` would use, so local runs do not need
			 * an import wrapper.
			 */
			let publishedInvokeCode: string | undefined
			if (local && invoke !== undefined && !localPackageInvoke) {
				try {
					publishedInvokeCode = resolveExecuteInvokeCode(invoke)
				} catch {
					throw new Error(
						`--invoke ${JSON.stringify(invoke)} is neither a local package export nor a published package specifier. ` +
							`From a package directory, pass an export key from package.json#exports (e.g. \`--invoke ./greet\`). ` +
							`To call a published export locally, use \`--invoke kody:@scope/pkg/export\` (or \`@scope/pkg#export\`) without a \`--code "import …"\` wrapper. ` +
							`Or pass --code / --file / a module string.`,
					)
				}
			}
			if (
				executeSourcesConflict({
					invoke,
					hasCodeFlag,
					hasFileFlag,
					positionalModule,
				})
			) {
				throw new Error(
					'--invoke cannot be combined with --code, --file, or a module string.',
				)
			}
			if (local) {
				assertNodeEngine(
					localExecuteNodeEngine,
					undefined,
					target !== 'mock' ? { alternative: remoteExecuteHint } : {},
				)
			}
			const positionalFile =
				!hasCodeFlag && !hasFileFlag && invoke === undefined
					? positionalModuleFile(positionalModule)
					: undefined
			const fileArg = hasFileFlag
				? (parsed.values.file as string)
				: positionalFile
			if (
				!hasCodeFlag &&
				invoke === undefined &&
				fileArg === '-' &&
				paramsReadStdin(parsed.values)
			) {
				throw new Error(
					'stdin carries one input per run: pipe the module with --file - and pass params with --params <json> or --params-file <path>, or pipe the params and pass the module with --file <path>.',
				)
			}
			// `--code` wins over `--file`. Only attribute the path when the file is the source.
			const modulePath =
				localPackageInvoke?.modulePath ??
				(!hasCodeFlag && fileArg !== undefined && fileArg !== '-'
					? fileArg
					: undefined)
			const code =
				publishedInvokeCode !== undefined
					? publishedInvokeCode
					: invoke !== undefined && !localPackageInvoke
						? undefined
						: hasCodeFlag
							? parsed.values.code
							: modulePath !== undefined && !localPackageInvoke
								? await readFile(modulePath, 'utf8')
								: localPackageInvoke
									? await readFile(localPackageInvoke.modulePath, 'utf8')
									: fileArg === '-'
										? await readStdin()
										: positionalModule || undefined
			const credentials = parseCredentialFlags(
				Array.isArray(parsed.values.credential)
					? parsed.values.credential.filter(
							(value): value is string => typeof value === 'string',
						)
					: typeof parsed.values.credential === 'string'
						? [parsed.values.credential]
						: undefined,
			)
			const params = await readParamsFlags(parsed.values)
			const args = buildExecuteToolArgs({
				// Already minted into `code` for local runs.
				invoke:
					localPackageInvoke || publishedInvokeCode !== undefined
						? undefined
						: invoke,
				code: typeof code === 'string' ? code : undefined,
				params,
				conversationId:
					typeof parsed.values['conversation-id'] === 'string'
						? parsed.values['conversation-id']
						: undefined,
				credentials,
			})
			const prodApiUrl = destination.apiUrl
			const production = target !== 'mock' && prodApiUrl === defaultApiUrl
			const finishExecute = async (result: ToolCallResult) => {
				if (production && result.isError) await annotateExecuteFailure(result)
				write(formatToolResult(result, json))
				return result.isError ? 1 : 0
			}
			let apiUrl = prodApiUrl
			const { parsePassthroughHosts } =
				await import('./mock/mock-fetch-gateway.js')
			const passthroughHosts = parsePassthroughHosts(
				typeof parsed.values.passthrough === 'string'
					? parsed.values.passthrough
					: undefined,
			)
			if (passthroughHosts.length > 0 && target !== 'mock') {
				// Help documents --passthrough as ignored on prod (mock-only).
				writeErr(
					'note: `--passthrough` is ignored on `--target prod` (outbound fetch mocking is mock-only).\n',
				)
			}
			let closeMock: (() => Promise<void>) | undefined
			let mockToken: string | undefined
			let mockDepResolve:
				| { apiUrl: string; token: string; org?: string }
				| undefined
			/** Package context for --invoke or --file inside a package directory. */
			let localPackageRun: {
				modulePath: string
				kodyId: string
				packageRoot: string
			} | null = localPackageInvoke
			// The package runtime has no --credential support yet; run a plain
			// module so the picks still apply.
			// Remove when: runLocalPackageModule accepts and forwards credentials.
			if (
				!localPackageRun &&
				local &&
				modulePath !== undefined &&
				credentials === undefined
			) {
				try {
					const { loadPackageManifest } = await import('./package-manifest.js')
					const manifest = await loadPackageManifest(process.cwd())
					localPackageRun = {
						modulePath,
						kodyId: manifest.kodyId,
						packageRoot: manifest.root,
					}
				} catch {
					localPackageRun = null
				}
			}
			try {
				if (local && target === 'mock' && modulePath !== undefined) {
					const { findLocalPackageExport, executeLocalPackageExport } =
						await import('./dev/execute-local-package.js')
					const localExport = await findLocalPackageExport({
						modulePath,
						...(localPackageInvoke && invoke ? { exportKey: invoke } : {}),
					})
					if (localExport) {
						const result = await executeLocalPackageExport({
							export: localExport,
							resetStorage: parsed.values['reset-storage'] === true,
							params: args.params,
							conversationId: args.conversationId as string | undefined,
							credentials,
							passthroughHosts,
							allowPrivateNetwork:
								parsed.values['allow-private-network'] === true,
							onStatus: (message) => writeErr(`${message}\n`),
						})
						return await finishExecute(result)
					}
				}
				if (target === 'mock') {
					const { ensureMockTarget } = await import('./mock/mock-server.js')
					const mock = await ensureMockTarget({
						resetStorage: parsed.values['reset-storage'] === true,
						onStatus: (message) => writeErr(`${message}\n`),
						packageId: localPackageRun
							? `local:${localPackageRun.kodyId}`
							: undefined,
						allowPackageStorage: false,
						...(org ? { orgSlug: org } : {}),
					})
					apiUrl = mock.apiUrl
					mockToken = mock.token
					closeMock = mock.started ? () => mock.server.close() : undefined
					const { tryResolveMockDepResolve } =
						await import('./mock-dep-resolve.js')
					mockDepResolve = await tryResolveMockDepResolve({
						tokenValues,
						apiUrl: prodApiUrl,
						mcpUrl,
						...(org ? { org } : {}),
					})
				}
				const reportLocalRun = async <T extends ToolCallResult>(
					token: string,
					run: () => Promise<T>,
				): Promise<T> =>
					withLocalRanOn(
						target === 'mock'
							? await run()
							: await (
									await import('./local-execute-run-record.js')
								).withLocalExecuteRunRecord(
									{
										apiUrl,
										token,
										...(org ? { org } : {}),
										...(typeof args.conversationId === 'string'
											? { conversationId: args.conversationId }
											: {}),
										onWarning: (message) => writeErr(`${message}\n`),
									},
									run,
								),
					)
				if (localPackageRun) {
					const packageRun = localPackageRun
					const { buildLocalPackageContext, runLocalPackageModule } =
						await import('./local-package-run.js')
					const packageToken =
						mockToken ??
						(await resolveLocalExecuteBearer({
							tokenValues,
							mcpUrl,
							apiUrl,
							purpose: 'execute local package export',
							...(org ? { org } : {}),
						}))
					const result = await reportLocalRun(
						packageToken,
						async () =>
							await runLocalPackageModule({
								modulePath: packageRun.modulePath,
								params: args.params,
								token: packageToken,
								apiUrl,
								target,
								packageContext: buildLocalPackageContext({
									kodyId: packageRun.kodyId,
									hostedUrl: 'http://127.0.0.1:0',
								}),
								packageRoot: packageRun.packageRoot,
								...(org ? { org } : {}),
								...(mockDepResolve ? { depResolve: mockDepResolve } : {}),
								...(passthroughHosts.length > 0 && target === 'mock'
									? { passthroughHosts }
									: {}),
								allowPrivateNetwork:
									parsed.values['allow-private-network'] === true,
								onStatus: (message) => writeErr(`${message}\n`),
							}),
					)
					return await finishExecute(result)
				}
				const cloudCredential = local
					? null
					: resolveCliCredential({
							tokenValues,
							mcpUrl,
							apiUrl,
							purpose: 'session',
							...(org ? { org } : {}),
						})
				const cloudToken = cloudCredential?.token ?? null
				let packageRootForMocks: string | undefined
				if (target === 'mock') {
					try {
						const { loadPackageManifest } =
							await import('./package-manifest.js')
						packageRootForMocks = (await loadPackageManifest(process.cwd()))
							.root
					} catch {
						packageRootForMocks = undefined
					}
				}
				const localToken = local
					? (mockToken ??
						(await resolveLocalExecuteBearer({
							tokenValues,
							mcpUrl,
							apiUrl,
							...(org ? { org } : {}),
						})))
					: null
				const runLocal = async () => {
					const packageGraphCache =
						target === 'mock'
							? null
							: (
									await import('./execution-context/package-graph-cache.js')
								).createPackageGraphCache()
					return await (
						await import('./local-execute.js')
					).runLocalExecute({
						code: args.code as string,
						...(modulePath !== undefined ? { modulePath } : {}),
						params: args.params,
						conversationId: args.conversationId as string | undefined,
						...(credentials !== undefined ? { credentials } : {}),
						token: localToken!,
						apiUrl,
						target,
						...(org ? { org } : {}),
						...(packageGraphCache
							? {
									packageGraphCache: (imports: ReadonlyArray<string>) =>
										packageGraphCache.slot({
											apiUrl,
											requester: org ?? '',
											imports,
										}),
								}
							: {}),
						...(mockDepResolve ? { depResolve: mockDepResolve } : {}),
						...(packageRootForMocks
							? { packageRoot: packageRootForMocks }
							: {}),
						...(passthroughHosts.length > 0 ? { passthroughHosts } : {}),
						allowPrivateNetwork:
							parsed.values['allow-private-network'] === true,
						onStatus: (message) => writeErr(`${message}\n`),
					})
				}
				const result = local
					? await reportLocalRun(localToken!, runLocal)
					: cloudToken
						? await (
								await import('./remote-execute.js')
							).runRemoteExecuteWithToken({
								code: typeof args.code === 'string' ? args.code : undefined,
								params: args.params,
								conversationId: args.conversationId as string | undefined,
								...(credentials !== undefined ? { credentials } : {}),
								...(executeRouting ? { routing: executeRouting } : {}),
								token: cloudToken,
								apiUrl,
								...(org ? { org } : {}),
							})
						: await (async () => {
								const { ensureOpenApiCredentials } = await import('./auth.js')
								const session = await ensureOpenApiCredentials({
									mcpUrl,
									org,
									apiUrl,
								})
								noteActiveLoginCredential({
									login: session,
									purpose: 'session',
								})
								return (
									await import('./remote-execute.js')
								).runRemoteExecuteWithToken({
									code: typeof args.code === 'string' ? args.code : undefined,
									params: args.params,
									conversationId: args.conversationId as string | undefined,
									...(credentials !== undefined ? { credentials } : {}),
									...(executeRouting ? { routing: executeRouting } : {}),
									token: session.accessToken,
									apiUrl,
									...(org ? { org } : {}),
								})
							})()
				return await finishExecute(result)
			} catch (error) {
				if (production && error instanceof Error) {
					error.message = await withIncidentNote(error.message)
				}
				// Package-graph runs before workerd starts. Under --json, keep
				// stdout machine-readable with a stable code instead of leaving it
				// empty (kody#4067). Human output stays on stderr via runCli.
				if (local) {
					const { LocalPackageGraphError, packageGraphErrorToolResult } =
						await import('./local-package-graph.js')
					if (error instanceof LocalPackageGraphError) {
						const message =
							target !== 'mock' && error.sent !== undefined
								? `${error.message} ${remoteExecuteHint}`
								: error.message
						if (json) {
							const redacted = redactError(new Error(message)).message
							const result = packageGraphErrorToolResult(error)
							result.content = [{ type: 'text', text: redacted }]
							result.structuredContent.error.message = redacted
							write(formatToolResult(result, true))
							writeErr(`${redacted}\n`)
							return 1
						}
						if (message !== error.message) {
							throw new Error(message, { cause: error })
						}
					}
				}
				if (local && target !== 'mock') {
					const { WorkerdEnvironmentError } =
						await import('./workerd-binary.js')
					if (error instanceof WorkerdEnvironmentError) {
						throw new Error(`${error.message} ${remoteExecuteHint}`, {
							cause: error,
						})
					}
				}
				throw error
			} finally {
				await closeMock?.()
			}
		}
		case 'app': {
			const [subcommand, packageDir, ...extra] = parsed.positionals
			if (
				subcommand === 'fetch' ||
				subcommand === 'list' ||
				subcommand === 'open-link'
			) {
				const {
					appFetchUsage,
					appListUsage,
					parseAppFetchCommand,
					parseAppOpenLinkCommand,
					runAppFetchPlan,
					runAppList,
					runAppOpenLinkPlan,
				} = await import('./app-commands.js')
				if (subcommand === 'list' && parsed.positionals.length > 1) {
					throw new Error(appListUsage)
				}
				// The app address names the org, so only an --org the person typed
				// counts here; KODY_ORG and the stored active org never apply.
				const plan =
					subcommand === 'fetch'
						? parseAppFetchCommand({
								positionals: parsed.positionals.slice(1),
								values: parsed.values,
								...(orgFlagOnly ? { org: orgFlagOnly } : {}),
							})
						: null
				if (subcommand === 'fetch' && !plan) throw new Error(appFetchUsage)
				const openLinkPlan =
					subcommand === 'open-link'
						? parseAppOpenLinkCommand({
								positionals: parsed.positionals.slice(1),
								...(orgFlagOnly ? { org: orgFlagOnly } : {}),
							})
						: null
				const apiUrl = destination.apiUrl
				const token = await accessTokenForOpenApi({
					tokenValues: tokenFlagValues(parsed.values),
					apiUrl,
					mcpUrl,
				})
				const { callOpenApiOperation } = await import('./open-api-client.js')
				// These operations look across orgs, so the request is not bound
				// to one: the token reaches the Kody API only.
				const call = (operationId: string, params: Record<string, unknown>) =>
					callOpenApiOperation({ operationId, params, token, apiUrl })
				if (plan) {
					return await runAppFetchPlan({
						plan,
						call,
						json,
						stdout: write,
						stderr: writeErr,
					})
				}
				if (openLinkPlan) {
					return await runAppOpenLinkPlan({
						plan: openLinkPlan,
						call,
						json,
						stdout: write,
						stderr: writeErr,
					})
				}
				write(
					await runAppList({
						call,
						json,
						...(orgFlagOnly ? { org: orgFlagOnly } : {}),
					}),
				)
				return 0
			}
			if (subcommand !== 'check' || extra.length > 0) {
				throw new Error(
					'Usage: kody app check [<package-dir>] [--out <dir>] [--target prod|mock] [--json]\n       kody app fetch <@org/app | hosted-url> [path] [--method <verb>] [--header "Name: value"] [--body <text | @file>] [--out <file>] [--json]\n       kody app list [--org <slug>] [--json]\n       kody app open-link <@org/app | hosted-url> [path] [--json]',
				)
			}
			assertNodeEngine(appCheckNodeEngine)
			const [{ resolveTarget }, { runAppCheck }] = await Promise.all([
				import('./target.js'),
				import('./app-check/run-app-check.js'),
			])
			const target = resolveTarget({
				command: 'dev',
				flag:
					typeof parsed.values.target === 'string'
						? parsed.values.target
						: undefined,
			})
			return await runAppCheck({
				async guide(name, appId) {
					const apiUrl = destination.apiUrl
					// Optional guidance must never start or interrupt credential rotation.
					const credential = resolveCliCredential({
						tokenValues: tokenFlagValues(parsed.values),
						apiUrl,
						mcpUrl,
						org,
					})
					const token = credential?.token ?? credential?.login?.accessToken
					if (!token || !isScopedApiToken(token)) return undefined
					const signal = AbortSignal.timeout(5000)
					const { callOpenApiOperation } = await import('./open-api-client.js')
					const response = await callOpenApiOperation({
						operationId: 'packageAppGuide',
						params: { name, app_id: appId },
						token,
						apiUrl,
						org,
						signal,
					})
					if (
						response &&
						typeof response === 'object' &&
						'app_guide' in response &&
						typeof response.app_guide === 'string'
					)
						return response.app_guide
					return undefined
				},
				target,
				json,
				io: { stdout: write, stderr: writeErr },
				...(packageDir ? { packageDir } : {}),
				...(typeof parsed.values.out === 'string'
					? { outputDir: parsed.values.out }
					: {}),
				...(org ? { org } : {}),
			})
		}
		case 'chat': {
			const { parseChatCommand, runChatCommand } =
				await import('./chat-commands.js')
			const plan = await parseChatCommand(parsed, stdin ?? process.stdin)
			const token = await accessTokenForOpenApi({
				tokenValues: tokenFlagValues(parsed.values),
				apiUrl: earlyApiUrl,
				mcpUrl,
				org,
			})
			return await runChatCommand({
				plan,
				client: { token, apiUrl: earlyApiUrl, org },
				json,
				stdout: write === writeStdout ? undefined : write,
				stderr: writeErr,
			})
		}
		case 'billing': {
			const {
				billingManageLinkUsage,
				billingUsage,
				parseBillingCheckoutLinkCommand,
				runBillingCheckoutLink,
				runBillingManageLink,
			} = await import('./billing-commands.js')
			const [subcommand, ...positionals] = parsed.positionals
			if (subcommand !== 'checkout-link' && subcommand !== 'manage-link') {
				throw new Error(billingUsage)
			}
			if (subcommand === 'manage-link' && positionals.length > 0) {
				throw new Error(billingManageLinkUsage)
			}
			const plan =
				subcommand === 'checkout-link'
					? parseBillingCheckoutLinkCommand({
							positionals,
							values: parsed.values,
						})
					: null
			const apiUrl = earlyApiUrl
			const token = await accessTokenForOpenApi({
				tokenValues: tokenFlagValues(parsed.values),
				apiUrl,
				mcpUrl,
				org,
			})
			const { callOpenApiOperation } = await import('./open-api-client.js')
			const call = (operationId: string, params: Record<string, unknown>) =>
				callOpenApiOperation({
					operationId,
					params,
					token,
					apiUrl,
					...(org ? { org } : {}),
				})
			const { output, exitCode } = plan
				? await runBillingCheckoutLink({ ...plan, json, call })
				: await runBillingManageLink({ json, call })
			write(output)
			return exitCode
		}
		case 'preview': {
			const { runPreview } = await import('./preview.js')
			const { terminalConfirm } =
				await import('./execution-context/service-commands.js')
			const targetFlag = parsed.values.target
			const apiUrl = destination.apiUrl
			const result = await runPreview({
				args: parsed.positionals,
				dryRun: parsed.values['dry-run'] === true,
				noWait: parsed.values['no-wait'] === true,
				follow: parsed.values.follow === true,
				write,
				method:
					typeof parsed.values.method === 'string'
						? parsed.values.method
						: undefined,
				bodyPath:
					typeof parsed.values.body === 'string'
						? parsed.values.body
						: undefined,
				yes: parsed.values.yes === true,
				resetStorage: parsed.values['reset-storage'] === true,
				confirm: parsed.values.json
					? undefined
					: (terminalConfirm() ?? undefined),
				target:
					typeof targetFlag === 'string'
						? targetFlag
						: parsed.positionals[0] === 'create'
							? process.env.KODY_TARGET
							: undefined,
				apiUrl,
				org,
				token: () =>
					accessTokenForOpenApi({
						tokenValues: tokenFlagValues(parsed.values),
						apiUrl,
						mcpUrl,
						org,
					}),
			})
			write(`${JSON.stringify(result, null, 2)}\n`)
			return result &&
				typeof result === 'object' &&
				'status' in result &&
				result.status === 'error'
				? 1
				: 0
		}
		case 'dev': {
			const { resolveTarget } = await import('./target.js')
			const {
				parseDevHost,
				parseDevPort,
				parseDevSubcommand,
				resolveDevAuth,
				runDevCheck,
				runDevEmit,
				runDevFetch,
				runDevJob,
				runDevServe,
				runDevWebhook,
				tryAttachedDevFetch,
			} = await import('./dev-command.js')
			const target = resolveTarget({
				command: 'dev',
				flag:
					typeof parsed.values.target === 'string'
						? parsed.values.target
						: undefined,
			})
			const { subcommand, rest } = parseDevSubcommand(parsed.positionals)
			const tokenValues = tokenFlagValues(parsed.values)
			const prodApiUrl = destination.apiUrl
			const io = { stdout: write, stderr: writeErr }
			const bodyPath =
				typeof parsed.values.body === 'string' ? parsed.values.body : undefined
			const devHost =
				typeof parsed.values.host === 'string'
					? parseDevHost(parsed.values.host)
					: undefined
			if (devHost !== undefined && subcommand !== 'serve') {
				throw new Error(
					'`--host` applies to `kody dev serve` only (the address the dev server listens on).',
				)
			}
			const exposeProd = parsed.values['expose-prod'] === true
			if (exposeProd && devHost === undefined) {
				throw new Error(
					'`--expose-prod` only applies together with a non-loopback `kody dev --host`.',
				)
			}
			if (devHost !== undefined) {
				const { assertDevHostAllowed } = await import('./dev/dev-host.js')
				assertDevHostAllowed({ bindHost: devHost, target, exposeProd })
			}
			// `check` bundles + validates the package tree locally, then runs the
			// server publish checks (`packageCheck`) on prod with the stored login,
			// whatever the target: those checks run no package code and read no
			// secrets. It never starts the mock server, so no listen handle keeps
			// the process alive after printing results.
			if (subcommand === 'check') {
				const offline = parsed.values.offline === true
				const debug = parsed.values.debug === true
				return await runDevCheck({
					target,
					json,
					io,
					offline,
					...(parsed.values.build === 'local'
						? { localBuild: { apiUrl: prodApiUrl } }
						: {}),
					...(offline
						? {}
						: {
								runPublishChecks: async (tree, options) => {
									const [
										{ formatOpenApiHttpDebugLine },
										{ parsePackageCheckResult, PublishChecksAuthError },
										{
											abortOnInterrupt,
											formatPackageRunProgress,
											runDurablePackageCheck,
										},
									] = await Promise.all([
										import('./open-api-client.js'),
										import('./dev-command.js'),
										import('./package-run.js'),
									])
									let token: string
									try {
										token = await accessTokenForOpenApi({
											tokenValues,
											apiUrl: prodApiUrl,
											mcpUrl,
											org,
										})
									} catch (error) {
										throw new PublishChecksAuthError(
											error instanceof Error ? error.message : String(error),
											{ cause: error },
										)
									}
									// Ctrl-C cancels the durable run instead of leaving it going.
									const interrupt = abortOnInterrupt()
									try {
										return parsePackageCheckResult(
											await runDurablePackageCheck({
												tree,
												...(options?.skipArtifactBuild
													? { skipArtifactBuild: true }
													: {}),
												token,
												apiUrl: prodApiUrl,
												...(org ? { org } : {}),
												signal: interrupt.signal,
												onProgress: (progress) =>
													writeErr(
														`kody dev check: ${formatPackageRunProgress(progress)}\n`,
													),
												...(debug
													? {
															onHttpDebug: (event) =>
																writeErr(
																	`${formatOpenApiHttpDebugLine(event)}\n`,
																),
														}
													: {}),
											}),
										)
									} finally {
										interrupt.dispose()
									}
								},
							}),
				})
			}
			const dryRun = parsed.values['dry-run'] === true
			if (
				dryRun &&
				subcommand !== 'job' &&
				subcommand !== 'webhook' &&
				subcommand !== 'emit'
			) {
				throw new Error(
					'`--dry-run` applies to `kody dev job|webhook|emit` only (shows the plan without invoking).',
				)
			}
			// Plan-only dry-run: no login, no mock listen, no --reset-storage.
			if (dryRun) {
				const dryAuth = { token: 'dry-run', apiUrl: prodApiUrl }
				switch (subcommand) {
					case 'job': {
						const jobName = rest[0]
						if (!jobName) throw new Error('Usage: kody dev job <name>')
						return await runDevJob({
							target,
							auth: dryAuth,
							jobName,
							json,
							dryRun: true,
							io,
						})
					}
					case 'webhook': {
						const webhookName = rest[0]
						if (!webhookName || !bodyPath) {
							throw new Error('Usage: kody dev webhook <name> --body file.json')
						}
						return await runDevWebhook({
							target,
							auth: dryAuth,
							webhookName,
							bodyPath,
							json,
							dryRun: true,
							io,
						})
					}
					case 'emit': {
						const event = rest[0]
						if (!event || !bodyPath) {
							throw new Error('Usage: kody dev emit <event> --body event.json')
						}
						return await runDevEmit({
							target,
							auth: dryAuth,
							event,
							bodyPath,
							json,
							dryRun: true,
							io,
						})
					}
					default: {
						throw new Error(
							'`--dry-run` applies to `kody dev job|webhook|emit` only (shows the plan without invoking).',
						)
					}
				}
			}
			if (
				subcommand === 'fetch' &&
				parsed.values['no-attach'] !== true &&
				rest[0]
			) {
				const attached = await tryAttachedDevFetch({
					target,
					path: rest[0],
					method:
						typeof parsed.values.method === 'string'
							? parsed.values.method
							: undefined,
					body: bodyPath ? await readFile(bodyPath, 'utf8') : undefined,
					json,
					io,
				})
				if (attached !== null) return attached
			}
			const token =
				target === 'prod'
					? await resolveLocalExecuteBearer({
							tokenValues,
							mcpUrl,
							apiUrl: prodApiUrl,
							purpose: 'kody dev',
							...(org ? { org } : {}),
						})
					: 'mock'
			const mockDepResolve =
				target === 'mock'
					? await (
							await import('./mock-dep-resolve.js')
						).tryResolveMockDepResolve({
							tokenValues,
							apiUrl: prodApiUrl,
							mcpUrl,
							...(org ? { org } : {}),
						})
					: undefined
			const { parsePassthroughHosts } =
				await import('./mock/mock-fetch-gateway.js')
			const passthroughHosts = parsePassthroughHosts(
				typeof parsed.values.passthrough === 'string'
					? parsed.values.passthrough
					: undefined,
			)
			if (passthroughHosts.length > 0 && target !== 'mock') {
				writeErr(
					'note: `--passthrough` is ignored on `--target prod` (outbound fetch mocking is mock-only).\n',
				)
			}
			const allowPrivateNetwork =
				parsed.values['allow-private-network'] === true
			let packageId: string | undefined
			try {
				const { loadPackageManifest } = await import('./package-manifest.js')
				const manifest = await loadPackageManifest(process.cwd())
				packageId = `local:${manifest.kodyId}`
			} catch {
				packageId = undefined
			}
			const port =
				typeof parsed.values.port === 'string'
					? parseDevPort(parsed.values.port)
					: undefined
			const auth = await resolveDevAuth({
				target,
				token,
				apiUrl: prodApiUrl,
				...(org ? { org } : {}),
				...(mockDepResolve ? { depResolve: mockDepResolve } : {}),
				...(passthroughHosts.length > 0 && target === 'mock'
					? { passthroughHosts }
					: {}),
				resetStorage: parsed.values['reset-storage'] === true,
				onStatus: (message) => io.stderr(`${message}\n`),
				...(packageId ? { packageId } : {}),
				...(org && target === 'mock' ? { orgSlug: org } : {}),
			})
			const appBasePath =
				typeof parsed.values['app-base-path'] === 'string'
					? parsed.values['app-base-path']
					: undefined
			try {
				switch (subcommand) {
					case 'serve':
						return await runDevServe({
							target,
							auth,
							...(devHost !== undefined ? { host: devHost, exposeProd } : {}),
							port,
							appBasePath,
							allowPrivateNetwork,
							liveReload: parsed.values['no-live-reload'] !== true,
							...(typeof parsed.values['cpu-limit-ms'] === 'string'
								? {
										cpuLimitMs: parseDevCpuLimitMs(
											parsed.values['cpu-limit-ms'],
										),
									}
								: {}),
							json,
							...(typeof parsed.values['ready-file'] === 'string'
								? { readyFile: parsed.values['ready-file'] }
								: {}),
							...(target === 'mock' && process.env.KODY_DEV_STUB_RUNTIME !== '1'
								? {
										startLocalKody: async (
											manifest,
											packageAppPort,
											onEvent,
										) => {
											const local = await import('./dev/local-kody.js')
											const kody = await local.startLocalKody({
												manifest,
												packageAppPort,
												passthroughHosts,
												allowPrivateNetwork,
												simulation: local.parseDevSimulation({
													simulateLatency: parsed.values['simulate-latency'],
													latencyMs: parsed.values['latency-ms'],
													cold: parsed.values.cold,
													clock: parsed.values.clock,
												}),
												onStatus: (message) => io.stderr(`${message}\n`),
												onEvent,
											})
											return {
												api: { origin: kody.origin, apiToken: kody.apiToken },
												upstream: local.createLocalKodyUpstream({
													kody,
													manifest,
													runJobs: parsed.values['run-jobs'] === true,
													onWarning: (message) =>
														onEvent?.({
															type: 'log',
															source: 'workerd',
															level: 'warn',
															message,
															request: null,
														}),
												}),
												close: kody.close,
											}
										},
									}
								: {}),
							io,
						})
					case 'fetch': {
						const path = rest[0]
						if (!path) {
							throw new Error(
								'Usage: kody dev fetch <path> [--method GET] [--body file.json]',
							)
						}
						let body: string | undefined
						if (bodyPath) body = await readFile(bodyPath, 'utf8')
						return await runDevFetch({
							target,
							auth,
							path,
							method:
								typeof parsed.values.method === 'string'
									? parsed.values.method
									: undefined,
							body,
							port,
							appBasePath,
							allowPrivateNetwork,
							json,
							io,
						})
					}
					case 'job': {
						const jobName = rest[0]
						if (!jobName) throw new Error('Usage: kody dev job <name>')
						return await runDevJob({
							target,
							auth,
							jobName,
							json,
							allowPrivateNetwork,
							wait: parsed.values['no-wait'] === true ? false : undefined,
							io,
						})
					}
					case 'webhook': {
						const webhookName = rest[0]
						if (!webhookName || !bodyPath) {
							throw new Error('Usage: kody dev webhook <name> --body file.json')
						}
						return await runDevWebhook({
							target,
							auth,
							webhookName,
							bodyPath,
							json,
							allowPrivateNetwork,
							io,
						})
					}
					case 'emit': {
						const event = rest[0]
						if (!event || !bodyPath) {
							throw new Error('Usage: kody dev emit <event> --body event.json')
						}
						return await runDevEmit({
							target,
							auth,
							event,
							bodyPath,
							json,
							allowPrivateNetwork,
							io,
						})
					}
					default: {
						const exhaustive: never = subcommand
						throw new Error(
							`Unhandled kody dev subcommand: ${String(exhaustive)}`,
						)
					}
				}
			} catch (error) {
				// Usage / surface errors after the mock started must still close it,
				// or the listen handle keeps the process alive (same hang as check).
				await auth.closeMock?.()
				throw error
			}
		}
		case 'secret':
		case 'run': {
			const apiUrl = destination.apiUrl
			const local = await import('./local-secrets.js')
			const token = () =>
				accessTokenForOpenApi({
					tokenValues: tokenFlagValues(parsed.values),
					apiUrl,
					mcpUrl,
					org,
				})
			if (parsed.command === 'secret') {
				const [action, ...names] = parsed.positionals
				if (action !== 'get' || names.length === 0) {
					throw new Error(
						'Usage: kody secret get <name>… [--format raw|env|json] [--reveal] [--org <slug>]',
					)
				}
				const format = local.parseSecretFormat(parsed.values.format)
				if (format === 'raw' && names.length > 1) {
					throw new Error(
						'Raw output prints one secret. Use --format env or --format json for more.',
					)
				}
				const isTTY = stdoutIsTTY ?? process.stdout.isTTY === true
				if (isTTY && parsed.values.reveal !== true) {
					throw new Error(local.revealRequiredMessage)
				}
				const secrets = await local.fetchLocalSecrets({
					token: await token(),
					apiUrl,
					...(org ? { org } : {}),
					names,
					command: 'get',
				})
				write(local.formatLocalSecrets(secrets, format))
				return 0
			}
			const flags = Array.isArray(parsed.values.secret)
				? parsed.values.secret.filter(
						(value): value is string => typeof value === 'string',
					)
				: []
			if (flags.length === 0 || parsed.positionals.length === 0) {
				throw new Error(
					'Usage: kody run --secret <name>[=ENV_NAME]… [--org <slug>] -- <command> [args…]',
				)
			}
			const wanted = local.parseRunSecretFlags(flags)
			const secrets = await local.fetchLocalSecrets({
				token: await token(),
				apiUrl,
				...(org ? { org } : {}),
				names: wanted.map((entry) => entry.name),
				command: 'run',
			})
			const values = new Map(secrets.map((entry) => [entry.name, entry.value]))
			const env: Record<string, string> = {}
			for (const entry of wanted) {
				const value = values.get(entry.name)
				if (value === undefined) {
					throw new Error(`Kody did not return "${entry.name}".`)
				}
				env[entry.envName] = value
			}
			return await local.runWithSecrets({ argv: parsed.positionals, env })
		}
		case 'api': {
			const operationId = parsed.positionals[0]?.trim() ?? ''
			if (!operationId || parsed.positionals.length > 1) {
				throw new Error(
					'Usage: kody api <operationId> [--params <json> | --params-file <path|->] [--token <token>] [--api-url <url>] [--json]',
				)
			}
			const apiUrl = destination.apiUrl
			const tokenValues = tokenFlagValues(parsed.values)
			const params = (await readParamsFlags(parsed.values)) ?? {}
			const { callOpenApiOperation } = await import('./open-api-client.js')
			const result = await callOpenApiOperation({
				operationId,
				params,
				token: await accessTokenForOpenApi({
					tokenValues,
					apiUrl,
					mcpUrl,
					org,
				}),
				apiUrl,
				...(org ? { org } : {}),
			})
			// Always JSON: mirrors MCP `api` structured results for agents/scripts.
			write(`${JSON.stringify(result, null, 2)}\n`)
			return 0
		}
		case 'package': {
			const action = parsed.positionals[0]
			const apiUrl = destination.apiUrl
			const tokenValues = tokenFlagValues(parsed.values)
			if (action === 'upload-build') {
				if (process.stdin.isTTY)
					throw new Error(
						'Pipe the provider build request to kody package upload-build.',
					)
				const { uploadProviderBuild } = await import('./provider-upload.js')
				const job = await readParamsFlags({ 'params-file': '-' })
				const built = await uploadProviderBuild({
					job: job ?? {},
					dir: process.cwd(),
					apiUrl,
				})
				write(JSON.stringify(built) + '\n')
				return 0
			}
			if (isPackageCollaboratorAction(action)) {
				const plan = parsePackageCollaboratorCommand({
					action,
					positionals: parsed.positionals.slice(1),
					values: parsed.values,
				})
				const token = await accessTokenForOpenApi({
					tokenValues,
					apiUrl,
					mcpUrl,
					org,
				})
				const { callOpenApiOperation } = await import('./open-api-client.js')
				write(
					await runPackageCollaboratorPlan({
						plan,
						json,
						call: (operationId, params) =>
							callOpenApiOperation({
								operationId,
								params,
								token,
								apiUrl,
								...(org ? { org } : {}),
							}),
					}),
				)
				return 0
			}
			if (action === 'mr') {
				const mrAction = parsed.positionals[1]
				if (!isPackageMergeRequestAction(mrAction)) {
					throw new Error(packageMergeRequestUsage)
				}
				const plan = parsePackageMergeRequestCommand({
					action: mrAction,
					positionals: parsed.positionals.slice(2),
					values: parsed.values,
				})
				const token = await accessTokenForOpenApi({
					tokenValues,
					apiUrl,
					mcpUrl,
					org,
				})
				const { callOpenApiOperation } = await import('./open-api-client.js')
				write(
					await runPackageMergeRequestPlan({
						plan,
						json,
						call: (operationId, params) =>
							callOpenApiOperation({
								operationId,
								params,
								token,
								apiUrl,
								...(org ? { org } : {}),
							}),
					}),
				)
				return 0
			}
			if (action !== 'publish') {
				throw new Error(
					`Usage: kody package publish [<@owner/leaf|package_id>] [--build local|context] [--context <name|cloud>] [--params <json> | --params-file <path|->] [--token <token>] [--api-url <url>] [--org <slug>]\n${packageCollaboratorUsage}\n${packageMergeRequestUsage}`,
				)
			}
			if (parsed.values['dry-run']) {
				const { discoverAssetSizes, sourceSizes } =
					await import('./publish-assets.js')
				const { collectPackageCheckFiles } =
					await import('./package-check-files.js')
				const { publishGitSizes } = await import('./publish-git-sizes.js')
				const [assets, tree, git] = await Promise.all([
					discoverAssetSizes(process.cwd()),
					collectPackageCheckFiles(process.cwd(), {
						includeTrackedNodeModules: true,
					}),
					publishGitSizes(process.cwd()),
				])
				if (assets && !assets.tracked) tree.externalAssets = assets.manifest
				const source = sourceSizes(tree)
				if (!json) writeErr(`Filtered source files: ${source.files}\n`)
				write(
					JSON.stringify(
						{
							git,
							...source,
							external_bytes: assets?.tracked ? 0 : (assets?.total ?? 0),
							asset_largest: assets?.manifest.files
								.sort((a, b) => b.bytes - a.bytes)
								.slice(0, 5)
								.map((file) => [file.path, file.bytes]),
							tracked_asset_bytes: assets?.tracked ? assets.total : 0,
							external_files: assets?.tracked
								? 0
								: (assets?.manifest.files.length ?? 0),
						},
						null,
						2,
					) + '\n',
				)
				return 0
			}
			const params = packagePublishParams({
				positional: parsed.positionals[1],
				params: await readParamsFlags(parsed.values),
				workingDirectoryPackageName: parsed.positionals[1]
					? undefined
					: await readWorkingDirectoryPackageName(),
			})
			const { callOpenApiOperation } = await import('./open-api-client.js')
			const publishToken = await accessTokenForOpenApi({
				tokenValues,
				apiUrl,
				mcpUrl,
				org,
			})
			const call = (
				operationId: string,
				operationParams: Record<string, unknown>,
			) =>
				callOpenApiOperation({
					operationId,
					params: operationParams,
					token: publishToken,
					apiUrl,
					...(org ? { org } : {}),
				})
			const buildMode =
				typeof parsed.values.build === 'string' ? parsed.values.build : null
			const publishTarget = await resolvePackagePublishTarget(params, call)
			const { runPublishWithBuild } = await import('./publish-offload.js')
			const {
				abortOnInterrupt,
				followPackageRun,
				formatPackageRunProgress,
				readDispatchedWorkflowId,
				reconcilePublishRunFailure,
			} = await import('./package-run.js')
			let trackedPackageId =
				typeof publishTarget.package_id === 'string' && publishTarget.package_id
					? publishTarget.package_id
					: null
			let trackedCommit: string | null = null
			// Publish always runs as a durable workflow: a publish call is
			// followed to the run's end, so its answer is the final result
			// (the build-here offer after a compute limit reads it too).
			// Ctrl-C cancels the run instead of leaving it going.
			const callAndFollowPublish: typeof call = async (
				operationId,
				operationParams,
			) => {
				const dispatched = await call(operationId, operationParams)
				if (
					operationId === 'packagePublishBuildCreate' &&
					dispatched &&
					typeof dispatched === 'object'
				) {
					const created = dispatched as {
						package_id?: unknown
						commit?: unknown
					}
					if (typeof created.package_id === 'string' && created.package_id) {
						trackedPackageId = created.package_id
					}
					if (typeof created.commit === 'string' && created.commit) {
						trackedCommit = created.commit
					}
					return dispatched
				}
				if (operationId !== 'packagePublishExternalPush') return dispatched
				if (
					!trackedPackageId &&
					typeof operationParams.package_id === 'string' &&
					operationParams.package_id
				) {
					trackedPackageId = operationParams.package_id
				}
				const publishWorkflowId = readDispatchedWorkflowId(dispatched)
				if (!publishWorkflowId) return dispatched
				writeErr(
					`kody package publish: running as workflow ${publishWorkflowId}.\n`,
				)
				const interrupt = abortOnInterrupt()
				try {
					return await followPackageRun({
						workflowId: publishWorkflowId,
						token: publishToken,
						apiUrl,
						...(org ? { org } : {}),
						signal: interrupt.signal,
						onProgress: (progress) =>
							writeErr(
								`kody package publish: ${formatPackageRunProgress(progress)}\n`,
							),
					})
				} catch (error) {
					const hasAssetChanges = Boolean(
						operationParams.assets_build_id ||
						operationParams.assets_manifest_digest,
					)
					const reconciled = await reconcilePublishRunFailure({
						error,
						workflowId: publishWorkflowId,
						packageId: trackedPackageId,
						intendedCommit: trackedCommit,
						hasAssetChanges,
						readPackageState: async (packageId) => {
							const pkg = await call('packageGet', { package_id: packageId })
							if (!pkg || typeof pkg !== 'object') return null
							const record = pkg as {
								published_commit?: unknown
								serving_commit?: unknown
							}
							return {
								published_commit:
									typeof record.published_commit === 'string'
										? record.published_commit
										: null,
								serving_commit:
									typeof record.serving_commit === 'string'
										? record.serving_commit
										: null,
							}
						},
					})
					if (reconciled) return reconciled
					throw error
				} finally {
					interrupt.dispose()
				}
			}
			const result: unknown = await runPublishWithBuild({
				build: buildMode,
				context:
					typeof parsed.values.context === 'string'
						? parsed.values.context
						: null,
				target: publishTarget,
				call: callAndFollowPublish,
				apiUrl,
				cwd: process.cwd(),
				interactive: Boolean(process.stdin.isTTY && process.stdout.isTTY),
				writeErr,
			})
			// Always print the API body (agents/scripts inspect `status`).
			write(`${JSON.stringify(result, null, 2)}\n`)
			const unmappableNotice =
				result && typeof result === 'object'
					? (result as { unmappable_credentials_notice?: unknown })
							.unmappable_credentials_notice
					: null
			if (typeof unmappableNotice === 'string' && unmappableNotice) {
				writeErr(`Notice: ${unmappableNotice}\n`)
			}
			const partialFollowUpNotice =
				result &&
				typeof result === 'object' &&
				(result as { partial_follow_up?: unknown }).partial_follow_up ===
					true &&
				typeof (result as { message?: unknown }).message === 'string'
					? (result as { message: string }).message
					: null
			if (partialFollowUpNotice) {
				writeErr(`Notice: ${partialFollowUpNotice}\n`)
			}
			const code = publishCliExitCode(result)
			const deduplication = publishDeduplicationMessage(result)
			if (deduplication) writeErr(`${deduplication}\n`)
			if (code !== 0) {
				writeErr(`${publishRefusalMessage(result)}\n`)
			}
			return code
		}
		case 'install': {
			const { runInstall } = await import('./install.js')
			const result = await runInstall(
				{
					mcpUrl,
					clients:
						typeof parsed.values.clients === 'string'
							? parsed.values.clients
							: undefined,
					yes: parsed.values.yes === true,
					project: parsed.values.project === true,
					json,
				},
				{ stdout: write },
			)
			return result.code
		}
		case 'skill': {
			const action = parsed.positionals[0] ?? 'install'
			if (action !== 'install') {
				throw new Error('Usage: kody skill install [--project]')
			}
			const { installSkill } = await import('./skill.js')
			const targets = await installSkill({
				project: parsed.values.project === true,
			})
			write(
				`Installed the Kody skill to:\n${targets.map((target) => `- ${target.host}: ${target.path}`).join('\n')}\n`,
			)
			return 0
		}
		default: {
			const exhaustive: never = parsed.command
			throw new Error(`Unhandled command: ${String(exhaustive)}`)
		}
	}
}

async function tryResolveLocalPackageInvoke(
	invoke: string,
): Promise<{ modulePath: string; kodyId: string; packageRoot: string } | null> {
	const trimmed = invoke.trim()
	if (!trimmed) return null
	// Published forms (`kody:@…`, `@scope/pkg#export`) must mint passthrough —
	// never treat them as package.json#exports keys (Bugbot: hash invoke in
	// package dirs threw before resolveExecuteInvokeCode).
	if (isPublishedPackageInvokeSpecifier(trimmed)) return null
	const { loadPackageManifest, resolveExportModulePath } =
		await import('./package-manifest.js')
	const { StructuredCliError } = await import('./structured-error.js')
	let manifest: Awaited<ReturnType<typeof loadPackageManifest>>
	try {
		manifest = await loadPackageManifest(process.cwd())
	} catch {
		return null
	}
	try {
		const modulePath = resolveExportModulePath(manifest, trimmed, {
			exportsOnly: true,
		})
		const { access } = await import('node:fs/promises')
		try {
			await access(modulePath)
		} catch {
			throw new StructuredCliError({
				code: 'dev_surface_missing',
				message: `No package export ${JSON.stringify(trimmed)} (path missing: ${modulePath}).`,
				where: manifest.packageJsonPath,
				fix: `Known exports: ${Object.keys(manifest.exports).join(', ') || '(none)'}.`,
			})
		}
		return { modulePath, kodyId: manifest.kodyId, packageRoot: manifest.root }
	} catch (error) {
		if (error instanceof StructuredCliError) throw error
		return null
	}
}

const remoteExecuteHint = 'Pass --remote to run on Kody instead.'

function requestsRemoteExecute(
	values: ReturnType<typeof parseKnown>['values'],
) {
	return (
		values.remote === true ||
		values.context !== undefined ||
		values.chain !== undefined ||
		values.fallback !== undefined ||
		values.requires !== undefined
	)
}

/** True when --invoke is set alongside any code source (--code, --file, or positional). */
export function executeSourcesConflict(input: {
	invoke?: string
	hasCodeFlag: boolean
	hasFileFlag: boolean
	positionalModule: string
}): boolean {
	return (
		input.invoke !== undefined &&
		(input.hasCodeFlag ||
			input.hasFileFlag ||
			input.positionalModule.length > 0)
	)
}

const moduleFileExtension = /\.(?:[cm]?[jt]sx?)$/i

/**
 * A lone positional that names a module file is a path, not source text
 * (`kody execute ./tick.ts` behaves like `--file ./tick.ts`).
 */
export function positionalModuleFile(
	positionalModule: string,
	exists: (path: string) => boolean = (path) => {
		try {
			return statSync(path).isFile()
		} catch {
			return false
		}
	},
): string | undefined {
	if (!positionalModule || /\s/.test(positionalModule)) return undefined
	if (exists(positionalModule)) return positionalModule
	if (moduleFileExtension.test(positionalModule)) {
		throw new Error(
			`No module file at ${JSON.stringify(positionalModule)}. Pass an existing path (or --file <path>), or the module source with --code.`,
		)
	}
	return undefined
}

/**
 * Build MCP `execute` tool args from CLI inputs.
 * Pass either `invoke` or resolved `code` (from --code, --file, or a module string).
 */
export function buildExecuteToolArgs(input: {
	invoke?: string
	code?: string
	params?: Record<string, unknown>
	conversationId?: string
	credentials?: CredentialCallMapInput
}): Record<string, unknown> {
	const invoke = input.invoke
	const code = input.code
	if (invoke !== undefined && code !== undefined && code.length > 0) {
		throw new Error(
			'--invoke cannot be combined with --code, --file, or a module string.',
		)
	}
	if (invoke !== undefined) {
		if (!invoke) {
			throw new Error('Provide a non-empty --invoke value.')
		}
		// Hosted execute takes only `code`; --invoke is client-side sugar.
		return attachExecuteCommonArgs(
			{ code: resolveExecuteInvokeCode(invoke) },
			input,
		)
	}
	if (code) {
		return attachExecuteCommonArgs({ code }, input)
	}
	throw new Error('Provide --invoke, --code, --file, or a module string.')
}

function attachExecuteCommonArgs(
	args: Record<string, unknown>,
	input: {
		params?: Record<string, unknown>
		conversationId?: string
		credentials?: CredentialCallMapInput
	},
): Record<string, unknown> {
	if (input.params !== undefined) {
		args.params = input.params
	}
	if (input.conversationId !== undefined) {
		args.conversationId = input.conversationId
	}
	if (input.credentials !== undefined) {
		args.credentials = input.credentials
	}
	return args
}

async function runAuthOidc(input: {
	values: ReturnType<typeof parseKnown>['values']
	mcpUrl: string
	apiUrl: string
	write: (text: string) => void
	org?: string
}): Promise<number> {
	const { authOidc, githubOidcAvailable } = await import('./oidc-exchange.js')
	const text = (key: 'profile' | 'token-env' | 'token-file' | 'audience') =>
		typeof input.values[key] === 'string' && input.values[key].trim()
			? input.values[key].trim()
			: undefined
	const profile = text('profile')
	if (!input.org || !profile) {
		throw new Error(
			'Usage: kody auth oidc --org <slug> --profile <name|prf_id> [--token-env <VAR> | --token-file <path>] [--audience <aud>] [--api-url <url>]',
		)
	}
	const tokenEnv = text('token-env')
	const tokenFile = text('token-file')
	if (tokenEnv && tokenFile) {
		throw new Error('Pass --token-env or --token-file, not both.')
	}
	const source = tokenEnv
		? { kind: 'env' as const, name: tokenEnv }
		: tokenFile
			? { kind: 'file' as const, path: tokenFile }
			: githubOidcAvailable()
				? { kind: 'github-actions' as const }
				: null
	if (!source) {
		throw new Error(
			'No CI OIDC token found. In GitHub Actions, grant `permissions: id-token: write`. Elsewhere, pass --token-env <VAR> or --token-file <path> with your CI OIDC token.',
		)
	}
	const audience = text('audience')
	const { result } = await authOidc({
		org: input.org,
		profile,
		source,
		apiUrl: input.apiUrl,
		mcpUrl: input.mcpUrl,
		...(audience ? { audience } : {}),
	})
	if (input.values.json === true) {
		input.write(
			`${JSON.stringify({
				profile: result.profile,
				org: result.org,
				token_id: result.tokenId,
				scopes: result.scopes,
				expires_at: new Date(result.expiresAt).toISOString(),
				reexchange: source.kind === 'github-actions' ? 'automatic' : 'manual',
			})}\n`,
		)
		return 0
	}
	input.write(
		[
			`Exchanged a CI OIDC token for profile ${result.profile.name} (${result.profile.id}) in ${result.org.slug}.`,
			'Saved as the CLI credential for this org. Later commands use it.',
			`token id: ${result.tokenId}`,
			`scopes: ${result.scopes.join(', ') || '(none)'}`,
			`expires: ${new Date(result.expiresAt).toISOString()}`,
			source.kind === 'github-actions'
				? 'When it expires, the CLI requests a fresh GitHub ID token and exchanges again.'
				: 'When it expires, run `kody auth oidc` again with a fresh CI OIDC token.',
			'',
		].join('\n'),
	)
	return 0
}

async function runAuthSetupGit(input: {
	values: ReturnType<typeof parseKnown>['values']
	mcpUrl: string
	apiUrl: string
	write: (text: string) => void
	org?: string
}): Promise<number> {
	const { authSetupGit } = await import('./setup-git.js')
	const apiUrl = input.apiUrl
	if (
		typeof input.values.scopes === 'string' ||
		typeof input.values.lifetime === 'string'
	) {
		throw new Error(
			'auth setup-git no longer mints a token, so --scopes and --lifetime do not apply. It uses the saved CLI credential from `kody login` or `kody auth bootstrap`.',
		)
	}
	const tokenValues = tokenFlagValues(input.values)
	const result = await authSetupGit({
		apiUrl,
		mcpUrl: input.mcpUrl,
		token: tokenValues.token,
	})
	input.write(
		[
			`Git HTTPS credential helper installed for https://${result.host}/`,
			`helper: ${result.helperCommand}`,
			`credential: saved CLI credential ${result.tokenId} (org_binding=user)`,
			`scopes: ${result.scopes.join(', ') || '(none)'}`,
			`expires: ${result.expiresAt ?? 'unknown'}`,
			'',
			'This user-owned credential authorizes every @owner/name.git you can access (all orgs).',
			'Try: git clone https://kody.codes/@owner/name.git',
			'Undo later: kody auth remove-git',
			'',
		].join('\n'),
	)
	return 0
}

async function runAuthRemoveGit(input: {
	values: ReturnType<typeof parseKnown>['values']
	mcpUrl: string
	apiUrl: string
	write: (text: string) => void
}): Promise<number> {
	const { authRemoveGit, formatAuthRemoveGitReport } =
		await import('./setup-git.js')
	const apiUrl = input.apiUrl
	const result = await authRemoveGit({
		apiUrl,
		mcpUrl: input.mcpUrl,
	})
	input.write(formatAuthRemoveGitReport(result))
	return 0
}

/**
 * Pick the credential that mints a scoped bootstrap code: `--token`, else the
 * `kody login` session (MCP `api`), else KODY_API_TOKEN / a stored token (Open
 * API). A token can only mint scopes it already holds; a login session can mint
 * any scope the account's org role grants.
 */
function bootstrapMinter(input: {
	scopes: ReadonlyArray<string>
	lifetime: ResolvedCliTokenLifetime
	mcpUrl: string
	apiUrl: string
	tokenValues: { token?: string }
	org?: string
}): (params: Record<string, unknown>) => Promise<unknown> {
	// Resolve credentials lazily so `auth setup-git` can validate login/token
	// presence (and print its own guidance) before mint runs.
	return async (params) => {
		const minter = resolveCliCredential({
			tokenValues: input.tokenValues,
			mcpUrl: input.mcpUrl,
			apiUrl: input.apiUrl,
			purpose: 'mint',
			...(input.org ? { org: input.org } : {}),
		})
		if (minter?.token) {
			const token = minter.token
			const { callOpenApiOperation } = await import('./open-api-client.js')
			try {
				return await callOpenApiOperation({
					token,
					apiUrl: input.apiUrl,
					operationId: cliCredentialBootstrapOperationId,
					params,
					...(input.org ? { org: input.org } : {}),
				})
			} catch (error) {
				if (
					error instanceof Error &&
					/cannot grant scopes it does not hold/i.test(error.message)
				) {
					throw new Error(
						`${error.message} A token can only mint scopes it already holds. Run \`kody login\` and retry without --token (a login session can mint any scope your org role grants), or from Kody MCP call \`${cliBootstrapMintCall(input.scopes, bootstrapMintLifetimeFields(input.lifetime))}\` and run the returned cli_command.`,
					)
				}
				throw error
			}
		}
		if (minter) {
			const { ensureOpenApiCredentials } = await import('./auth.js')
			const session = await ensureOpenApiCredentials({
				mcpUrl: input.mcpUrl,
				apiUrl: input.apiUrl,
				...(input.org ? { org: input.org } : {}),
			})
			const { callOpenApiOperation } = await import('./open-api-client.js')
			return callOpenApiOperation({
				operationId: cliCredentialBootstrapOperationId,
				params,
				token: session.accessToken,
				apiUrl: input.apiUrl,
				...(input.org ? { org: input.org } : {}),
			})
		}
		throw new Error(
			`auth bootstrap --scopes mints with your current Kody credential, and none was found. Run \`kody login\` and retry, or from Kody MCP call \`${cliBootstrapMintCall(input.scopes, bootstrapMintLifetimeFields(input.lifetime))}\` and run the returned cli_command.`,
		)
	}
}

function tokenFlagValues(values: ReturnType<typeof parseKnown>['values']): {
	token?: string
} {
	return {
		token: typeof values.token === 'string' ? values.token : undefined,
	}
}

/**
 * Bearer for Open API commands: `--token`, `KODY_API_TOKEN`, the stored API
 * token, else the login device token (see `resolveCliCredential`).
 */
async function accessTokenForOpenApi(input: {
	tokenValues: { token?: string }
	apiUrl: string
	mcpUrl: string
	org?: string
}): Promise<string> {
	const credential = resolveCliCredential({
		tokenValues: input.tokenValues,
		apiUrl: input.apiUrl,
		mcpUrl: input.mcpUrl,
		...(input.org ? { org: input.org } : {}),
	})
	if (credential?.token) return credential.token
	const { ensureOpenApiCredentials } = await import('./auth.js')
	const session = await ensureOpenApiCredentials({
		mcpUrl: input.mcpUrl,
		apiUrl: input.apiUrl,
		...(input.org ? { org: input.org } : {}),
	})
	noteActiveLoginCredential({ login: session })
	return session.accessToken
}

async function runnerLoginToken(input: {
	account: string
	apiUrl: string
	mcpUrl: string
	org?: string
}): Promise<string> {
	const { account, ...target } = input
	const accounts = listStoredAccounts(
		target.mcpUrl,
		undefined,
		undefined,
		target,
	)
	const downgraded =
		/^[a-f0-9]{64}$/.test(account) &&
		!accounts.some((row) => row.key === account) &&
		accounts.some((row) => row.key === legacyCredentialAccount)
	if (!downgraded)
		return withCredentialAccount(account, () =>
			accessTokenForOpenApi({ ...target, tokenValues: {} }),
		)
	return verifiedLegacyRunnerLogin(target, account)
}

function verifiedLegacyRunnerLogin(
	target: { apiUrl: string; mcpUrl: string; org?: string },
	operator: string,
) {
	return withCredentialAccount(legacyCredentialAccount, async () => {
		const { ensureOpenApiCredentials } = await import('./auth.js')
		const { discoverLoginIdentity } =
			await import('./discover-login-identity.js')
		const { accessToken } = await ensureOpenApiCredentials(target)
		const { personId } = await discoverLoginIdentity({
			...target,
			accessToken,
		})
		if (personId !== operator)
			throw new Error('The saved legacy login does not belong to this runner.')
		return accessToken
	})
}

const packageIdUuidPattern =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Build `packagePublishExternalPush` params for `kody package publish`.
 * Optional positional is `package_id` when UUID-shaped, otherwise `kody_id`.
 * Without a positional, the package in the working directory is published.
 * Explicit `--params` / `--params-file` keys win over the positional.
 */
export function packagePublishParams(input: {
	positional?: string
	params?: Record<string, unknown>
	/** Scoped `package.json#name` of the Kody package in the working directory. */
	workingDirectoryPackageName?: string
}): Record<string, unknown> {
	const params = { ...input.params }
	const ref = input.positional?.trim()
	if (!ref) {
		const hasTarget =
			params.package_id !== undefined ||
			params.kody_id !== undefined ||
			params.name !== undefined
		const inferred = input.workingDirectoryPackageName?.trim()
		// Kody resolves an exact `name` itself (package:write is enough).
		if (!hasTarget && inferred) params.name = inferred
		return params
	}
	if (packageIdUuidPattern.test(ref)) {
		if (params.package_id === undefined) params.package_id = ref
	} else if (params.kody_id === undefined) {
		params.kody_id = ref
	}
	return params
}

/** Only a Kody package (a `kody` field and a scoped name) names a publish target. */
export async function readWorkingDirectoryPackageName(cwd = process.cwd()) {
	const { loadPackageManifest } = await import('./package-manifest.js')
	const manifest = await loadPackageManifest(cwd).catch(() => null)
	if (!manifest) return undefined
	const raw = await readFile(manifest.packageJsonPath, 'utf8')
		.then((text) => JSON.parse(text) as Record<string, unknown>)
		.catch(() => null)
	const kody = raw?.kody
	if (!kody || typeof kody !== 'object' || Array.isArray(kody)) return undefined
	return typeof raw.name === 'string' && /^@[^/]+\/[^/]+$/.test(raw.name)
		? raw.name
		: undefined
}

/**
 * The publish route is `POST /v1/packages/{package_id}/external-push`, so a
 * package name (`@owner/leaf` or bare leaf) is resolved to its `package_id`
 * through `packageList` first.
 */
export async function resolvePackagePublishTarget(
	params: Record<string, unknown>,
	call: (
		operationId: string,
		params: Record<string, unknown>,
	) => Promise<unknown>,
): Promise<Record<string, unknown>> {
	if (params.package_id !== undefined || typeof params.kody_id !== 'string')
		return params
	const ref = params.kody_id.trim()
	const listed = (await call('packageList', {})) as {
		packages?: Array<{ package_id: string; kody_id: string; name: string }>
	}
	const packages = listed.packages ?? []
	const leaf = ref.includes('/') ? ref.slice(ref.lastIndexOf('/') + 1) : ref
	const byName = packages.filter((pkg) => pkg.name === ref)
	const matches =
		byName.length > 0
			? byName
			: ref.startsWith('@')
				? []
				: packages.filter((pkg) => pkg.kody_id === leaf)
	if (matches.length !== 1) {
		const known = packages
			.map((pkg) => pkg.name)
			.slice(0, 20)
			.join(', ')
		throw new Error(
			matches.length === 0
				? `No saved package named "${ref}" in this org.${known ? ` Saved packages: ${known}.` : ''} Pass the scoped name (@owner/leaf), the package_id, or --org <slug> for another org.`
				: `"${ref}" matches several saved packages (${matches.map((pkg) => `${pkg.name} = ${pkg.package_id}`).join(', ')}). Pass the scoped name or the package_id.`,
		)
	}
	const { kody_id: _name, ...rest } = params
	return { ...rest, package_id: matches[0]!.package_id }
}

/**
 * After an explicit `kody login`: delete the token left in the pre-unification
 * slot. The saved login already wins; this only clears the leftover. Desktop logins
 * (`KODY_CREDENTIAL_SOURCE=login`) leave it alone. `--token` /
 * `KODY_API_TOKEN` still outrank the login, so say so when one is set.
 */
export function supersedeStoredApiTokenAfterLogin(
	apiUrl: string,
	deps: {
		env?: NodeJS.ProcessEnv
		loadApiToken?: typeof loadStoredApiToken
		deleteApiToken?: typeof deleteStoredApiToken
	} = {},
): string {
	const env = deps.env ?? process.env
	const envTokenNote = env.KODY_API_TOKEN?.trim()
		? 'Note: KODY_API_TOKEN is set in this shell and still takes precedence over this login. Unset it to use the login.\n'
		: ''
	if (env.KODY_CREDENTIAL_SOURCE?.trim()) return envTokenNote
	let stored: ReturnType<typeof loadStoredApiToken>
	try {
		stored = (deps.loadApiToken ?? loadStoredApiToken)(apiUrl)
	} catch {
		return envTokenNote
	}
	if (!stored) return envTokenNote
	const label = `old stored API token ${stored.tokenId}`
	const scopes = stored.scopes?.join(', ') || 'unknown'
	let deleted = false
	try {
		deleted = (deps.deleteApiToken ?? deleteStoredApiToken)(apiUrl).deleted
	} catch {
		deleted = false
	}
	if (!deleted) {
		return `${envTokenNote}Note: could not remove the ${label} (scopes: ${scopes}). It is ignored: every command, including git, uses this login.\n`
	}
	return `${envTokenNote}Removed the ${label} (scopes: ${scopes}); every command, including git, uses this login.\n`
}

function parseDevCpuLimitMs(raw: string) {
	const ms = Number(raw.trim())
	if (!Number.isSafeInteger(ms) || ms < 0) {
		throw new Error(
			`--cpu-limit-ms expects whole milliseconds, got ${JSON.stringify(raw)}.`,
		)
	}
	return ms
}
