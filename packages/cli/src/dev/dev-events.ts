/**
 * Events a running `kody dev` server reports: rebuilds, build and runtime
 * errors, and app logs. Humans get {@link formatDevEvent}; agents get the
 * same objects as NDJSON.
 */

import {
	formatBundleDiagnostic,
	type BundleDiagnostic,
} from '../local-bundle.js'
import { packageAppCookieNameDroppedLabel } from '@kody-internal/shared/package-app-cookie-name.ts'
import { appLogMarker } from './dev-protocol.js'

export type DevRequestTag = { id: string; method: string; path: string }

type DevLogLevel = 'log' | 'info' | 'warn' | 'error' | 'debug'

export type DevEvent =
	| { type: 'rebuild_start'; files: Array<string> }
	| { type: 'rebuild_ok'; ms: number; buildId: number; restarted: boolean }
	| {
			type: 'build_error'
			ms: number
			message: string
			file: string | null
			line: number | null
			col: number | null
			diagnostics: Array<BundleDiagnostic>
	  }
	| {
			type: 'runtime_error'
			message: string
			stack: string
			request: DevRequestTag | null
			/** Present when the error has a known, actionable cause. */
			fix?: string
	  }
	| {
			type: 'log'
			source: 'app' | 'workerd' | 'prebuild'
			level: DevLogLevel
			message: string
			request: DevRequestTag | null
	  }
	| {
			/** The app set cookies without `packageContext.cookiePrefix`; the host dropped them. */
			type: 'cookie_dropped'
			cookies: Array<string>
			request: DevRequestTag | null
			/** Request path when there is no request tag (local Kody logs). */
			path: string | null
	  }

const logLevels = new Set<DevLogLevel>([
	'log',
	'info',
	'warn',
	'error',
	'debug',
])

const ansiEscape = /\u001b\[[0-9;]*m/g
const wranglerErrorLine = /^(?:\u2718\s+)?\[ERROR\]\s+(.+)$/
const wranglerCookieDroppedLine = new RegExp(
	`^(?:\u25b2\\s+)?\\[WARNING\\]\\s+${packageAppCookieNameDroppedLabel}\\s+(\\{.*\\})$`,
)

type LocalKodyLogEvent = Extract<DevEvent, { type: 'log' | 'cookie_dropped' }>

/** The cookie-dropped event for a local Kody `[WARNING]` line, or null. */
function parseLocalKodyCookieDropped(
	line: string,
): Extract<DevEvent, { type: 'cookie_dropped' }> | null {
	const json = wranglerCookieDroppedLine.exec(line.trim())?.[1]
	if (!json) return null
	try {
		const parsed = JSON.parse(json) as { pathname?: unknown; dropped?: unknown }
		const cookies = Array.isArray(parsed.dropped)
			? parsed.dropped.filter(
					(name): name is string => typeof name === 'string',
				)
			: []
		if (cookies.length === 0) return null
		return {
			type: 'cookie_dropped',
			cookies,
			request: null,
			path: typeof parsed.pathname === 'string' ? parsed.pathname : null,
		}
	} catch {
		return null
	}
}

/**
 * Local Kody (`--target mock`) runs the app inside wrangler, which prints a
 * worker's `console.error` as `✘ [ERROR] <message>`, with objects, stacks and
 * other multi-line values on the indented or blank lines after it. Feed it
 * wrangler output one line at a time: each `[ERROR]` block becomes one error
 * log event carrying every line of the block. The host's warning that it
 * dropped an unprefixed `Set-Cookie` becomes a `cookie_dropped` event.
 * Everything else stays in `runtime.log` only. A block ends at the next unindented line, or once
 * `idleMs` passes without more output.
 */
/**
 * Wrangler's local ProxyWorker can log a transient `Network connection lost`
 * error for `POST /v1/capability-proxy/call` during startup/publish while
 * `local-kody.ts` retries the poll and succeeds. Wrangler prints it as one
 * `Error inside ProxyWorker ...: <method> <url> ...: <cause>` header line.
 * Keep it in `runtime.log`, not as a user-facing app error. Only the header
 * counts, so an app error that mentions these strings in its details still
 * surfaces.
 */
function isTransientLocalCapabilityProxyDisconnect(message: string): boolean {
	const header = message.split('\n', 1)[0] ?? ''
	return (
		header.startsWith('Error inside ProxyWorker') &&
		header.includes('/v1/capability-proxy/call') &&
		header.includes('Network connection lost')
	)
}

export function createLocalKodyLogParser(
	onEvent: (event: LocalKodyLogEvent) => void,
	options: { idleMs?: number } = {},
) {
	const idleMs = options.idleMs ?? 50
	let block: Array<string> | null = null
	let timer: ReturnType<typeof setTimeout> | null = null
	const flush = () => {
		if (timer) clearTimeout(timer)
		timer = null
		if (!block) return
		const lines = block
		block = null
		while (lines.length > 1 && !lines.at(-1)?.trim()) lines.pop()
		const indent = Math.min(
			...lines
				.slice(1)
				.filter((line) => line.trim())
				.map((line) => /^\s*/.exec(line)?.[0].length ?? 0),
		)
		const message = [
			lines[0],
			...lines
				.slice(1)
				.map((line) => (line.trim() ? line.slice(indent) : ''))
				.filter((line, index) => index > 0 || line),
		].join('\n')
		if (isTransientLocalCapabilityProxyDisconnect(message)) return
		onEvent({
			type: 'log',
			source: 'workerd',
			level: 'error',
			message,
			request: null,
		})
	}
	return {
		push(raw: string) {
			const line = raw.replace(ansiEscape, '').trimEnd()
			if (block && (!line || /^\s/.test(line))) {
				block.push(line)
			} else {
				flush()
				const cookieDropped = parseLocalKodyCookieDropped(line)
				if (cookieDropped) onEvent(cookieDropped)
				const message = wranglerErrorLine.exec(line.trim())?.[1]?.trim()
				if (message) block = [message]
			}
			if (!block) return
			if (timer) clearTimeout(timer)
			timer = setTimeout(flush, idleMs)
			timer.unref?.()
		},
		flush,
	}
}

/** The server-side error an event reports, as one line, or null. */
export function devEventServerError(event: DevEvent): string | null {
	switch (event.type) {
		case 'runtime_error':
			return event.request
				? `${event.message} (${event.request.method} ${event.request.path})`
				: event.message
		case 'build_error':
			return event.file
				? `Build error in ${event.file}${event.line !== null ? `:${event.line}` : ''}: ${event.message}`
				: `Build error: ${event.message}`
		case 'log':
			return event.level === 'error' ? event.message : null
		case 'cookie_dropped': {
			const where = event.request?.path ?? event.path
			return `${cookieDroppedMessage(event.cookies)}${where ? ` (${where})` : ''}`
		}
		default:
			return null
	}
}

/**
 * Why a cookie never reaches the browser on the hosted app, and the rename
 * that fixes it.
 */
function cookieDroppedMessage(cookies: ReadonlyArray<string>): string {
	const names = cookies.map((name) => JSON.stringify(name)).join(', ')
	const [first = 'name'] = cookies
	return (
		`Dropped Set-Cookie ${names}: the Kody app host only keeps cookies whose names start with packageContext.cookiePrefix, so ${cookies.length === 1 ? 'this cookie never reaches' : 'these cookies never reach'} the browser. ` +
		`Name it \`\${packageContext.cookiePrefix}${first}\` (the __Host- and __Secure- forms work too). ` +
		'https://kody.codes/docs/package-apps#cookies-and-bringing-your-own-login'
	)
}

/** Parse one workerd stdout line; plain lines become untagged `log` events. */
export function parseWorkerdStdoutLine(
	line: string,
): Extract<DevEvent, { type: 'log' | 'cookie_dropped' }> {
	if (line.startsWith(appLogMarker)) {
		try {
			const parsed = JSON.parse(line.slice(appLogMarker.length)) as {
				kind?: unknown
				cookies?: unknown
				level?: unknown
				message?: unknown
				request?: unknown
			}
			if (parsed.kind === 'cookie_dropped' && Array.isArray(parsed.cookies)) {
				return {
					type: 'cookie_dropped',
					cookies: parsed.cookies.filter(
						(name): name is string => typeof name === 'string',
					),
					request: readRequestTag(parsed.request),
					path: null,
				}
			}
			const level =
				typeof parsed.level === 'string' &&
				logLevels.has(parsed.level as DevLogLevel)
					? (parsed.level as DevLogLevel)
					: 'log'
			return {
				type: 'log',
				source: 'app',
				level,
				message:
					typeof parsed.message === 'string'
						? parsed.message
						: String(parsed.message),
				request: readRequestTag(parsed.request),
			}
		} catch {}
	}
	return {
		type: 'log',
		source: 'app',
		level: 'log',
		message: line,
		request: null,
	}
}

function readRequestTag(value: unknown): DevRequestTag | null {
	if (!value || typeof value !== 'object') return null
	const record = value as Record<string, unknown>
	if (typeof record.id !== 'string') return null
	return {
		id: record.id,
		method: typeof record.method === 'string' ? record.method : 'GET',
		path: typeof record.path === 'string' ? record.path : '/',
	}
}

/**
 * A fix line for runtime errors with a known cause, or undefined. esbuild's ESM
 * output turns a CommonJS `require()` of an external (a Node builtin) into a
 * shim that throws in Workers — hosted apps fail the same way.
 */
export function runtimeErrorFix(message: string): string | undefined {
	const dynamicRequire = /Dynamic require of "([^"]+)" is not supported/.exec(
		message,
	)
	if (dynamicRequire) {
		return (
			`A CommonJS dependency calls require("${dynamicRequire[1]}"), which an ESM Worker cannot run (hosted apps fail the same way). ` +
			'It likely resolved to its Node build: import the package’s Workers/edge entry (an exports subpath or condition like `edge`, `worker`, or `workerd`) or an ESM build instead.'
		)
	}
	return undefined
}

function formatRequestTag(request: DevRequestTag | null): string {
	return request
		? `[${request.method} ${request.path} #${request.id}]`
		: '[app]'
}

/** One human-readable block for terminals. */
export function formatDevEvent(event: DevEvent): {
	stream: 'stdout' | 'stderr'
	text: string
} {
	switch (event.type) {
		case 'rebuild_start':
			return {
				stream: 'stderr',
				text:
					event.files.length > 0
						? `Rebuilding (${event.files.join(', ')})…`
						: 'Building…',
			}
		case 'rebuild_ok':
			return {
				stream: 'stderr',
				text: event.restarted
					? `Ready in ${event.ms}ms (build ${event.buildId})`
					: `No bundle changes (${event.ms}ms)`,
			}
		case 'build_error':
			return {
				stream: 'stderr',
				text: `Build failed${event.diagnostics.length > 0 ? `:\n${event.diagnostics.map(formatBundleDiagnostic).join('\n')}` : `: ${event.message}`}\nThe last good build is paused until this is fixed; requests get the error page.`,
			}
		case 'runtime_error':
			return {
				stream: 'stderr',
				text: `${formatRequestTag(event.request)} Uncaught ${event.stack || event.message}${event.fix ? `\nfix: ${event.fix}` : ''}`,
			}
		case 'cookie_dropped': {
			const tag = event.request
				? formatRequestTag(event.request)
				: event.path
					? `[${event.path}]`
					: '[app]'
			return {
				stream: 'stderr',
				text: `${tag} warn: ${cookieDroppedMessage(event.cookies)}`,
			}
		}
		case 'log': {
			const tag =
				event.source === 'app'
					? formatRequestTag(event.request)
					: `[${event.source}]`
			const level =
				event.level === 'log' || event.level === 'info'
					? ''
					: `${event.level}: `
			const stream =
				event.level === 'error' || event.level === 'warn' ? 'stderr' : 'stdout'
			return { stream, text: `${tag} ${level}${event.message}` }
		}
		default: {
			const exhaustive: never = event
			throw new Error(`Unhandled dev event: ${JSON.stringify(exhaustive)}`)
		}
	}
}
