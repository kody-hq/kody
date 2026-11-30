/**
 * Request-path safety rules: outbound deadlines, floating promises, and
 * swallowed errors. They are syntactic on purpose (no type information), so
 * each rule names the shapes it checks. Files in scope are listed in the
 * request-path-safety override in `tools/oxlint/oxlint-rules.json`.
 */
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

const repoRoot = path.resolve(import.meta.dirname, '../..')
const DEADLINE_HELPER = 'withDeadline'
const ERROR_REPORTERS = new Set([
	'reportHandledError',
	'reportConsumerError',
	'reportConsumerWarning',
])
/** Queue message settlement calls; only `settleQueueBatch` may make them. */
const QUEUE_SETTLEMENT_METHODS = new Set(['ack', 'retry', 'ackAll', 'retryAll'])
/**
 * Boundary helpers that do Durable Object, Artifacts repo, or routed context
 * I/O inside. A call to one is an outbound call. Helpers that only touch D1 or
 * KV are not listed (see `requireOutboundDeadlineRule`). Keys are repo-relative
 * module paths.
 */
const OUTBOUND_IMPORTS = {
	'packages/worker/src/execution-contexts/routing.ts': ['routeExecute'],
	'packages/worker/src/repo/artifact-file.ts': ['readArtifactFileAtCommit'],
	'packages/worker/src/repo/artifacts.ts': [
		'resolveArtifactSourceHead',
		'resolveArtifactSourceRepo',
	],
	'packages/worker/src/run-records/service.ts': ['getRunRecord'],
	'packages/worker/src/webhooks/delivery.ts': ['dispatchWebhookInvocation'],
}
/** Artifacts repo handles: every method is an RPC. */
const ARTIFACT_REPO_RECEIVER_PATTERN = /^repo$|ArtifactRepo$/
const D1_TERMINAL_METHODS = new Set(['run', 'all', 'first', 'raw'])
const D1_STATEMENT_METHODS = new Set(['prepare', 'bind'])
const STORAGE_METHODS = new Set([
	'get',
	'getWithMetadata',
	'put',
	'list',
	'delete',
	'head',
])
const R2_RECEIVER_PATTERN =
	/^(?:blobs|bucket|r2)$|(?:_ASSETS|_BLOBS|_BUCKET|_R2|Blobs|Bucket)$/
const KV_RECEIVER_PATTERN = /^kv$|(?:_KV|Kv|KV)$/
/** Durable Object local storage: `this.ctx.storage`, `state.storage`, `this.storage`. */
const DO_STORAGE_RECEIVER = 'storage'
/** Queue producer bindings (`env.WEBHOOK_DISPATCH_QUEUE`, `queue`, `dispatchQueue`). */
const QUEUE_PRODUCER_METHODS = new Set(['send', 'sendBatch'])
const QUEUE_RECEIVER_PATTERN = /^queue$|_QUEUE$|Queue$/
/** `repoSessionRpc(env, id)` builds a Durable Object stub; it does no I/O itself. */
const RPC_FACTORY_PATTERN = /Rpc$/
const STUB_PATTERN = /^stub$|Stub$/
const DB_RECEIVER_PATTERN = /db$/i
/**
 * `.fetch` receivers that forward the request inside the same Worker: the
 * static assets binding, the OAuth provider wrapper, and entrypoint or handler
 * objects (`handler.fetch(request, env, ctx)`).
 */
const IN_PROCESS_FETCH_RECEIVER_PATTERN =
	/^(?:ASSETS|assets|oauthProvider|handler|entrypoint)$|(?:Handler|Entrypoint)$/
/** `ctx.exports`, `workerExports`, `loopbackExports`. */
const LOOPBACK_EXPORTS_PATTERN = /^exports$|Exports$/
/** Call kinds `require-outbound-deadline` reports; see its description. */
const DEADLINE_CALL_KINDS = new Set([
	'fetch',
	'r2',
	'stub',
	'artifacts',
	'queue',
	'boundary',
])
const PROMISE_CHAIN_METHODS = new Set(['then', 'catch', 'finally'])
const PROMISE_STATICS = new Set(['all', 'allSettled', 'any', 'race'])
const ERROR_COLLECTORS = new Set(['warnings', 'failures'])
/** Typed-failure builders and exhaustive mappers, e.g. `deadlineFailure`, `mapGuestPurgeFailure`. */
const FAILURE_CALL_PATTERN = /Failure$/
/** Local collectors that gather errors the caller later throws, e.g. `recordInventoryError`. */
const ERROR_RECORDER_PATTERN = /^record\w*Error$/
/** Edge mappers that turn an error into the error response, e.g. `apiErrorResponse`. */
const ERROR_RESPONSE_PATTERN = /ErrorResponse$/

const importAliases = [
	['#worker/', 'packages/worker/src/'],
	['#mcp/', 'packages/worker/src/mcp/'],
	['#app/', 'packages/worker/src/app/'],
	['#universal/', 'packages/worker/universal/'],
	['@kody-internal/shared/', 'packages/shared/src/'],
]

/** Absolute path of a relative or aliased `.ts` import, or null. */
function resolveImport(filename, source) {
	let resolved = null
	if (source.startsWith('./') || source.startsWith('../')) {
		resolved = path.resolve(path.dirname(filename), source)
	} else {
		const alias = importAliases.find(([prefix]) => source.startsWith(prefix))
		if (alias) {
			resolved = path.join(repoRoot, alias[1], source.slice(alias[0].length))
		}
	}
	return resolved?.endsWith('.ts') ? resolved : null
}

function repoPath(absolutePath) {
	return path.relative(repoRoot, absolutePath).split(path.sep).join('/')
}

const ASYNC_EXPORT_PATTERNS = [
	/export\s+async\s+function\s*\*?\s*([A-Za-z_$][\w$]*)/g,
	/export\s+const\s+([A-Za-z_$][\w$]*)\s*(?::[^=\n]+)?=\s*async\b/g,
]
const asyncExportCache = new Map()

/** Names a module exports as async functions (read from its source text). */
function asyncExportsOf(absolutePath) {
	let names = asyncExportCache.get(absolutePath)
	if (names) return names
	names = new Set()
	if (existsSync(absolutePath)) {
		const text = readFileSync(absolutePath, 'utf8')
		for (const pattern of ASYNC_EXPORT_PATTERNS) {
			for (const match of text.matchAll(pattern)) names.add(match[1])
		}
	}
	asyncExportCache.set(absolutePath, names)
	return names
}

function importedName(specifier) {
	if (specifier.type === 'ImportDefaultSpecifier') return 'default'
	if (specifier.type !== 'ImportSpecifier') return null
	return specifier.imported.type === 'Identifier'
		? specifier.imported.name
		: specifier.imported.value
}

/** Local names this import binds to outbound boundary helpers. */
function outboundLocals(filename, node) {
	const resolved = resolveImport(filename, node.source.value)
	const names = resolved ? OUTBOUND_IMPORTS[repoPath(resolved)] : undefined
	if (!names || node.importKind === 'type') return []
	return node.specifiers
		.filter((specifier) => names.includes(importedName(specifier)))
		.map((specifier) => specifier.local.name)
}

/** Local names this import binds to async functions. */
function asyncLocals(filename, node) {
	const resolved = resolveImport(filename, node.source.value)
	if (!resolved || node.importKind === 'type') return []
	const asyncNames = asyncExportsOf(resolved)
	return node.specifiers
		.filter((specifier) => asyncNames.has(importedName(specifier)))
		.map((specifier) => specifier.local.name)
}

function isNode(value) {
	return (
		value !== null &&
		typeof value === 'object' &&
		typeof value.type === 'string'
	)
}

function isFunction(node) {
	return (
		node?.type === 'ArrowFunctionExpression' ||
		node?.type === 'FunctionExpression' ||
		node?.type === 'FunctionDeclaration'
	)
}

function propertyName(member) {
	if (member?.type !== 'MemberExpression' || member.computed) return null
	return member.property.type === 'Identifier' ? member.property.name : null
}

function receiverName(expression) {
	if (expression?.type === 'Identifier') return expression.name
	if (expression?.type === 'MemberExpression') return propertyName(expression)
	return null
}

function calleeName(call) {
	if (call.callee.type === 'Identifier') return call.callee.name
	return propertyName(call.callee)
}

function isPresentPromiseRejectionHandler(argument) {
	if (!argument || argument.type === 'SpreadElement') return false
	if (argument.type === 'Identifier' && argument.name === 'undefined')
		return false
	if (argument.type === 'Literal' && argument.value === null) return false
	if (argument.type === 'UnaryExpression' && argument.operator === 'void')
		return false
	return true
}

function isHandledPromiseChain(expression) {
	if (expression?.type === 'ChainExpression') expression = expression.expression
	if (expression?.type !== 'CallExpression') return false
	if (expression.callee.type !== 'MemberExpression') return false
	const name = propertyName(expression.callee)
	return (
		(name === 'catch' &&
			isPresentPromiseRejectionHandler(expression.arguments[0])) ||
		(name === 'then' &&
			expression.arguments.length >= 2 &&
			isPresentPromiseRejectionHandler(expression.arguments[1]))
	)
}

/** True when a member-call chain below `expression` calls one of `methods`. */
function chainCalls(expression, methods) {
	let current = expression
	while (current) {
		if (current.type === 'CallExpression') {
			const name = propertyName(current.callee)
			if (name && methods.has(name)) return true
			current =
				current.callee.type === 'MemberExpression'
					? current.callee.object
					: null
		} else if (current.type === 'MemberExpression') {
			current = current.object
		} else {
			return false
		}
	}
	return false
}

function isRpcFactoryCall(expression) {
	if (expression?.type !== 'CallExpression') return false
	const factory = calleeName(expression)
	return Boolean(
		factory &&
		(STUB_PATTERN.test(factory) || RPC_FACTORY_PATTERN.test(factory)),
	)
}

/** `ctx.exports.KodyFetchGateway({ props })`: a loopback entrypoint in this Worker. */
function isLoopbackExportCall(expression) {
	if (expression?.type !== 'CallExpression') return false
	const callee = expression.callee
	if (callee.type !== 'MemberExpression') return false
	const owner = receiverName(callee.object)
	return Boolean(owner && LOOPBACK_EXPORTS_PATTERN.test(owner))
}

/** Strips `as`, `satisfies` and `!` wrappers from an expression. */
function unwrapTypeAssertion(expression) {
	let current = expression
	while (
		current?.type === 'TSAsExpression' ||
		current?.type === 'TSSatisfiesExpression' ||
		current?.type === 'TSNonNullExpression'
	) {
		current = current.expression
	}
	return current
}

function hasSignalProperty(node) {
	const expression = unwrapTypeAssertion(node)
	return (
		expression?.type === 'ObjectExpression' &&
		expression.properties.some(
			(property) =>
				property.type === 'Property' &&
				!property.computed &&
				((property.key.type === 'Identifier' &&
					property.key.name === 'signal') ||
					(property.key.type === 'Literal' && property.key.value === 'signal')),
		)
	)
}

/** `new Request(url, { signal })`. */
function isSignaledRequest(expression) {
	return (
		expression?.type === 'NewExpression' &&
		expression.callee.type === 'Identifier' &&
		expression.callee.name === 'Request' &&
		hasSignalProperty(expression.arguments[1])
	)
}

/**
 * `fetch(url, { signal })`, `fetch(url, init)` where `init` is bound to an
 * object literal with a `signal`, or `fetch(request)` where `request` is built
 * with one.
 */
function fetchCarriesSignal(call, signaled) {
	const [target, init] = call.arguments
	if (hasSignalProperty(init) || isSignaledRequest(target)) return true
	return [target, init].some(
		(argument) =>
			argument?.type === 'Identifier' && signaled.has(argument.name),
	)
}

function isDurableObjectStorageReceiver(expression) {
	if (propertyName(expression) !== DO_STORAGE_RECEIVER) return false
	const owner = expression.object
	return (
		owner.type === 'ThisExpression' ||
		(owner.type === 'Identifier' &&
			(owner.name === 'ctx' || owner.name === 'state')) ||
		(owner.type === 'MemberExpression' &&
			owner.object.type === 'ThisExpression' &&
			['ctx', 'state'].includes(propertyName(owner)))
	)
}

/**
 * The I/O kind of a call, or null: `d1`, `kv`, `do-storage`, `r2`, `fetch`,
 * `forward` (in-process `.fetch`), `rpc-factory`, `stub`, `artifacts`,
 * `queue`, or `boundary` (an `OUTBOUND_IMPORTS` helper).
 */
function ioCallKind(call, outboundNames = new Set()) {
	const callee = call.callee
	if (callee.type === 'Identifier') {
		if (callee.name === 'fetch') return 'fetch'
		if (outboundNames.has(callee.name)) return 'boundary'
		if (RPC_FACTORY_PATTERN.test(callee.name)) return 'rpc-factory'
		return null
	}
	const method = propertyName(callee)
	if (!method || PROMISE_CHAIN_METHODS.has(method)) return null
	if (method === 'fetch') {
		if (callee.object.type === 'Super' || isLoopbackExportCall(callee.object))
			return 'forward'
		const receiver = receiverName(callee.object)
		if (receiver && IN_PROCESS_FETCH_RECEIVER_PATTERN.test(receiver))
			return 'forward'
		return 'fetch'
	}
	const receiver = receiverName(callee.object)
	if (method === 'batch') return 'd1'
	if (
		D1_TERMINAL_METHODS.has(method) &&
		chainCalls(callee.object, D1_STATEMENT_METHODS)
	) {
		return 'd1'
	}
	if (method === 'exec' && receiver && DB_RECEIVER_PATTERN.test(receiver))
		return 'd1'
	if (STORAGE_METHODS.has(method) && receiver) {
		if (isDurableObjectStorageReceiver(callee.object)) return 'do-storage'
		if (R2_RECEIVER_PATTERN.test(receiver)) return 'r2'
		if (KV_RECEIVER_PATTERN.test(receiver)) return 'kv'
		if (receiver === DO_STORAGE_RECEIVER) return 'do-storage'
	}
	if (receiver && ARTIFACT_REPO_RECEIVER_PATTERN.test(receiver))
		return 'artifacts'
	if (
		QUEUE_PRODUCER_METHODS.has(method) &&
		receiver &&
		QUEUE_RECEIVER_PATTERN.test(receiver)
	) {
		return 'queue'
	}
	if (isRpcFactoryCall(callee.object)) return 'stub'
	return callee.object.type === 'Identifier' &&
		(STUB_PATTERN.test(callee.object.name) ||
			outboundNames.has(callee.object.name))
		? 'stub'
		: null
}

function isSynchronousDurableObjectKvCall(call) {
	const callee = call.callee
	if (
		callee.type !== 'MemberExpression' ||
		!STORAGE_METHODS.has(propertyName(callee) ?? '')
	) {
		return false
	}
	const kv = callee.object
	const storage = kv.type === 'MemberExpression' ? kv.object : null
	return (
		kv.type === 'MemberExpression' &&
		propertyName(kv) === 'kv' &&
		storage?.type === 'MemberExpression' &&
		propertyName(storage) === 'storage'
	)
}

/**
 * `const session = sessionStub(env, id)` or `const meter = userMeterRpc(...)`
 * makes the bound name a stub receiver.
 */
function stubBinding(node) {
	if (node.id.type !== 'Identifier' || !node.init) return null
	const init =
		node.init.type === 'AwaitExpression' ? node.init.argument : node.init
	return isRpcFactoryCall(init) ? node.id.name : null
}

/** `const request = new Request(url, { signal })` or `const init = { signal }`. */
function signaledBinding(node) {
	return node.id.type === 'Identifier' &&
		(isSignaledRequest(node.init) || hasSignalProperty(node.init))
		? node.id.name
		: null
}

function isInsideDeadline(node) {
	let child = node
	let current = node.parent
	while (current) {
		if (
			current.type === 'CallExpression' &&
			current.arguments[1] === child &&
			calleeName(current) === DEADLINE_HELPER
		) {
			return true
		}
		child = current
		current = current.parent
	}
	return false
}

/** Visit `node` and its descendants, skipping nested function bodies. */
function someDescendant(node, predicate) {
	if (predicate(node)) return true
	for (const key of Object.keys(node)) {
		if (key === 'parent') continue
		const value = node[key]
		const children = Array.isArray(value) ? value : [value]
		for (const child of children) {
			if (!isNode(child) || isFunction(child)) continue
			if (someDescendant(child, predicate)) return true
		}
	}
	return false
}

function isTypedFailure(expression) {
	return (
		expression?.type === 'ObjectExpression' &&
		expression.properties.some(
			(property) =>
				property.type === 'Property' &&
				!property.computed &&
				property.key.type === 'Identifier' &&
				property.key.name === 'kind',
		)
	)
}

function handlesError(node) {
	if (node.type === 'ThrowStatement') return true
	if (node.type === 'ReturnStatement') return isTypedFailure(node.argument)
	if (node.type !== 'CallExpression') return false
	const name = calleeName(node)
	if (
		ERROR_REPORTERS.has(name ?? '') ||
		FAILURE_CALL_PATTERN.test(name ?? '') ||
		ERROR_RECORDER_PATTERN.test(name ?? '') ||
		ERROR_RESPONSE_PATTERN.test(name ?? '')
	) {
		return true
	}
	return (
		propertyName(node.callee) === 'push' &&
		ERROR_COLLECTORS.has(receiverName(node.callee.object))
	)
}

function handlerHandlesError(handler) {
	if (!isFunction(handler)) return false
	if (handler.body.type !== 'BlockStatement') {
		return (
			isTypedFailure(handler.body) || someDescendant(handler.body, handlesError)
		)
	}
	return someDescendant(handler.body, handlesError)
}

/**
 * Reports outbound calls that can hang outside `withDeadline`: `fetch` (bare
 * or a `.fetch` on a binding or stub) without a `signal`, R2, Durable Object
 * stub methods, Artifacts repo calls, queue producer sends, and the
 * `OUTBOUND_IMPORTS` boundary helpers.
 *
 * Not reported, because a deadline adds nothing there:
 * - D1 (`prepare(...).run/all/first/raw`, `batch`, `exec`): D1 caps a query at
 *   30s itself, and a deadline cannot cancel the query.
 * - KV (`kv`, `*_KV`, `*Kv` receivers): Workers KV calls are bounded by the
 *   platform.
 * - Durable Object local storage (`ctx.storage`, `state.storage`,
 *   `this.storage`): it runs inside the object, not over the network.
 * - `*Rpc(...)` factory calls: they build a stub. The method call on the
 *   result (or on a name bound from it) is reported instead.
 * - `fetch(url, { signal })`, `fetch(url, init)` with `init = { signal }`, and
 *   `fetch(request)` with `request = new Request(url, { signal })` (declared
 *   or assigned): the call already has a cancel path.
 * - In-process forwarding: `env.ASSETS.fetch`, `assets.fetch`,
 *   `oauthProvider.fetch`, `super.fetch`, `handler.fetch` or
 *   `entrypoint.fetch` (also `*Handler` and `*Entrypoint`), and `.fetch` on a
 *   loopback entrypoint (`ctx.exports.X(...)`, `workerExports.X(...)`) inside
 *   the same Worker.
 */
export const requireOutboundDeadlineRule = {
	meta: {
		type: 'problem',
		docs: {
			description:
				'Require outbound calls that can hang (fetch, R2, Durable Object RPC, Artifacts repo, queue sends, routed context runs) to run inside withDeadline.',
		},
		schema: [],
		messages: {
			missingDeadline:
				'Wrap this outbound call in withDeadline({ label, timeoutMs }, (signal) => ...) from @kody-internal/shared/with-deadline.ts so a hung call fails with a typed DeadlineExceededError. Pick timeoutMs explicitly; there is no default. See docs/contributing/request-handlers.md.',
		},
	},
	createOnce(context) {
		let outboundNames = new Set()
		let signaled = new Set()
		return {
			before() {
				outboundNames = new Set()
				signaled = new Set()
			},
			ImportDeclaration(node) {
				for (const name of outboundLocals(context.filename, node)) {
					outboundNames.add(name)
				}
			},
			VariableDeclarator(node) {
				const stub = stubBinding(node)
				if (stub) outboundNames.add(stub)
				const carrier = signaledBinding(node)
				if (carrier) signaled.add(carrier)
			},
			AssignmentExpression(node) {
				if (node.left.type !== 'Identifier') return
				if (isSignaledRequest(node.right) || hasSignalProperty(node.right)) {
					signaled.add(node.left.name)
				} else {
					signaled.delete(node.left.name)
				}
			},
			CallExpression(node) {
				const kind = ioCallKind(node, outboundNames)
				if (!DEADLINE_CALL_KINDS.has(kind)) return
				if (kind === 'fetch' && fetchCarriesSignal(node, signaled)) return
				if (isInsideDeadline(node)) return
				context.report({ node, messageId: 'missingDeadline' })
			},
		}
	},
}

export const noFloatingPromiseRule = {
	meta: {
		type: 'problem',
		docs: {
			description:
				'Forbid promises that are not awaited, returned, or handed to waitUntil, including calls to imported async functions.',
		},
		schema: [],
		messages: {
			floating:
				'This promise floats: await it, return it, or pass it to waitUntil. The request can finish (and the isolate stop) before a floating promise settles, and its rejection is never observed. See docs/contributing/request-handlers.md.',
		},
	},
	createOnce(context) {
		let asyncNames = new Set()
		let outboundNames = new Set()
		let statements = []
		return {
			before() {
				asyncNames = new Set()
				outboundNames = new Set()
				statements = []
			},
			ImportDeclaration(node) {
				for (const name of asyncLocals(context.filename, node)) {
					asyncNames.add(name)
				}
				for (const name of outboundLocals(context.filename, node)) {
					outboundNames.add(name)
				}
			},
			FunctionDeclaration(node) {
				if (node.async && node.id) asyncNames.add(node.id.name)
			},
			VariableDeclarator(node) {
				if (
					node.id.type === 'Identifier' &&
					isFunction(node.init) &&
					node.init.async
				) {
					asyncNames.add(node.id.name)
				}
			},
			ExpressionStatement(node) {
				statements.push(node)
			},
			'Program:exit'() {
				for (const statement of statements) {
					let expression = statement.expression
					if (
						expression.type === 'UnaryExpression' &&
						expression.operator === 'void'
					) {
						expression = expression.argument
						if (expression.type === 'ChainExpression')
							expression = expression.expression
						if (isHandledPromiseChain(expression)) continue
						if (
							expression.type === 'CallExpression' &&
							!(
								expression.callee.type === 'Identifier' &&
								expression.callee.name === 'deferWork'
							)
						) {
							context.report({ node: statement, messageId: 'floating' })
						}
						continue
					}
					if (expression.type === 'ChainExpression')
						expression = expression.expression
					if (isHandledPromiseChain(expression)) continue
					if (expression.type === 'NewExpression') {
						if (
							expression.callee.type === 'Identifier' &&
							expression.callee.name === 'Promise'
						) {
							context.report({ node: statement, messageId: 'floating' })
						}
						continue
					}
					if (expression.type !== 'CallExpression') continue
					const name = calleeName(expression)
					if (name === 'deferWork') continue
					const receiver =
						expression.callee.type === 'MemberExpression'
							? receiverName(expression.callee.object)
							: null
					const returnsPromise =
						(name !== null &&
							PROMISE_CHAIN_METHODS.has(name) &&
							expression.callee.type === 'MemberExpression') ||
						(receiver === 'Promise' && PROMISE_STATICS.has(name)) ||
						(expression.callee.type === 'Identifier' && asyncNames.has(name)) ||
						name === DEADLINE_HELPER ||
						name === 'runD1WithRetry' ||
						(!isSynchronousDurableObjectKvCall(expression) &&
							ioCallKind(expression, outboundNames) !== null)
					if (returnsPromise)
						context.report({ node: statement, messageId: 'floating' })
				}
			},
		}
	},
}

export const noSwallowedErrorRule = {
	meta: {
		type: 'problem',
		docs: {
			description:
				'Forbid catch blocks and .catch handlers that neither rethrow, return a typed failure, nor report through reportHandledError.',
		},
		schema: [],
		messages: {
			swallowed:
				'This handler swallows the error. Rethrow it, return a typed failure ({ kind: ... } or a ...Failure(...) builder) for the edge mapper, map it with an ...ErrorResponse(...) edge mapper, push it onto warnings/failures, or report it with reportHandledError from #worker/outbound/typed-failure.ts (reportConsumerError or reportConsumerWarning from #worker/outbound/consumer-errors.ts in queue consumers, alarms, and crons). See docs/contributing/request-handlers.md.',
		},
	},
	createOnce(context) {
		return {
			CatchClause(node) {
				if (someDescendant(node.body, handlesError)) return
				context.report({ node, messageId: 'swallowed' })
			},
			CallExpression(node) {
				const method = propertyName(node.callee)
				const handler =
					method === 'catch'
						? node.arguments[0]
						: method === 'then'
							? node.arguments[1]
							: undefined
				if (!handler || handlerHandlesError(handler)) return
				context.report({ node: handler, messageId: 'swallowed' })
			},
		}
	},
}

export const noDirectQueueSettlementRule = {
	meta: {
		type: 'problem',
		docs: {
			description:
				'Queue consumers settle messages through settleQueueBatch, not by calling ack/retry directly.',
		},
		schema: [],
		messages: {
			direct:
				'Return a QueueDisposition from the decide callback of settleQueueBatch (#worker/outbound/queue-settlement.ts) instead of calling {{method}}() here. It settles every message exactly once, retries a thrown decision, and runs afterAck cleanup only after the ack. See docs/contributing/request-handlers.md.',
		},
	},
	createOnce(context) {
		return {
			CallExpression(node) {
				if (node.callee.type !== 'MemberExpression') return
				const method = propertyName(node.callee)
				if (!QUEUE_SETTLEMENT_METHODS.has(method ?? '')) return
				if (node.arguments.length > 1) return
				context.report({ node, messageId: 'direct', data: { method } })
			},
		}
	},
}
