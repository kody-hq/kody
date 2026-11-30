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
 * Boundary helpers that do outbound I/O inside (D1, Durable Objects, the
 * Artifacts repo, routed context runs). A call to one is an outbound call.
 * Keys are repo-relative module paths; widen as more boundaries are covered.
 */
const OUTBOUND_IMPORTS = {
	'packages/worker/src/authorization/authorize.ts': [
		'authorizePackageWrite',
		'computeEffectivePermissions',
	],
	'packages/worker/src/execution-contexts/flag.ts': [
		'isExecutionContextsEnabledFor',
	],
	'packages/worker/src/execution-contexts/routing.ts': ['routeExecute'],
	'packages/worker/src/execution-contexts/store.ts': ['getChain'],
	'packages/worker/src/feature-flags/service.ts': ['isFeatureEnabled'],
	'packages/worker/src/mcp/capabilities/packages/resolve-package-source.ts': [
		'resolveOwnedPackageSource',
	],
	'packages/worker/src/package-registry/package-owner.ts': [
		'resolvePackageOwnerContext',
	],
	'packages/worker/src/package-runtime/module-graph-hydration.ts': [
		'resolveCurrentDynamicPackageArtifact',
	],
	'packages/worker/src/package-runtime/module-graph-workspace.ts': [
		'resolveKodyDependenciesForEntryPoint',
	],
	'packages/worker/src/package-runtime/published-bundle-artifact-persist.ts': [
		'persistPublishedPackageArtifactTargets',
	],
	'packages/worker/src/repo/artifact-file.ts': ['readArtifactFileAtCommit'],
	'packages/worker/src/repo/artifacts.ts': [
		'resolveArtifactSourceHead',
		'resolveArtifactSourceRepo',
	],
	'packages/worker/src/run-records/service.ts': ['getRunRecord'],
	'packages/worker/src/webhooks/delivery.ts': [
		'dispatchWebhookInvocation',
		'markAckWebhookDelivery',
		'recordWebhookDelivery',
		'startAckWebhookDeliveryAttempt',
	],
	'packages/worker/src/webhooks/dispatch-payload-store.ts': [
		'deleteWebhookDispatchPayload',
		'hydrateWebhookDispatchQueueMessage',
	],
	'packages/jobs-worker/src/store.ts': [
		'advanceStuckSkippedJobNextRunAt',
		'getWorkerStateValue',
		'putWorkerStateValue',
	],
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
const STORAGE_RECEIVER_PATTERN =
	/^(?:kv|blobs|bucket|storage|r2)$|(?:_KV|_BLOBS|_BUCKET|_R2|Kv|KV|Blobs|Bucket)$/
/** Queue producer bindings (`env.WEBHOOK_DISPATCH_QUEUE`, `queue`, `dispatchQueue`). */
const QUEUE_PRODUCER_METHODS = new Set(['send', 'sendBatch'])
const QUEUE_RECEIVER_PATTERN = /^queue$|_QUEUE$|Queue$/
const RPC_FACTORY_PATTERN = /Rpc$/
const STUB_PATTERN = /^stub$|Stub$/
const DB_RECEIVER_PATTERN = /db$/i
const PROMISE_CHAIN_METHODS = new Set(['then', 'catch', 'finally'])
const PROMISE_STATICS = new Set(['all', 'allSettled', 'any', 'race'])
/** Error collectors, e.g. `warnings`, `taskErrors`, `followUpFailures`. */
const ERROR_COLLECTOR_PATTERN =
	/^(?:warnings|errors|failures)$|(?:Errors|Failures)$/
const LOG_METHODS = new Set(['error', 'warn', 'info'])
const SENTRY_METHODS = new Set(['captureException', 'captureMessage'])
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

function isOutboundCall(call, outboundNames = new Set()) {
	const callee = call.callee
	if (callee.type === 'Identifier') {
		return (
			callee.name === 'fetch' ||
			RPC_FACTORY_PATTERN.test(callee.name) ||
			outboundNames.has(callee.name)
		)
	}
	const method = propertyName(callee)
	if (!method) return false
	if (method === 'fetch' || method === 'batch') return true
	const receiver = receiverName(callee.object)
	if (
		D1_TERMINAL_METHODS.has(method) &&
		chainCalls(callee.object, D1_STATEMENT_METHODS)
	) {
		return true
	}
	if (method === 'exec' && receiver && DB_RECEIVER_PATTERN.test(receiver))
		return true
	if (
		STORAGE_METHODS.has(method) &&
		receiver &&
		STORAGE_RECEIVER_PATTERN.test(receiver)
	) {
		return true
	}
	if (receiver && ARTIFACT_REPO_RECEIVER_PATTERN.test(receiver)) return true
	if (
		QUEUE_PRODUCER_METHODS.has(method) &&
		receiver &&
		QUEUE_RECEIVER_PATTERN.test(receiver)
	) {
		return true
	}
	if (callee.object.type === 'CallExpression') {
		const factory = calleeName(callee.object)
		return Boolean(factory && STUB_PATTERN.test(factory))
	}
	return (
		callee.object.type === 'Identifier' &&
		(STUB_PATTERN.test(callee.object.name) ||
			outboundNames.has(callee.object.name))
	)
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

/** `const session = sessionStub(env, id)` makes `session` a stub receiver. */
function stubBinding(node) {
	if (node.id.type !== 'Identifier' || !node.init) return null
	const init =
		node.init.type === 'AwaitExpression' ? node.init.argument : node.init
	if (init.type !== 'CallExpression') return null
	const factory = calleeName(init)
	return factory && STUB_PATTERN.test(factory) ? node.id.name : null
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

/** `value as T`, `value satisfies T`, and `value!` read as `value`. */
function unwrapTypeAssertion(expression) {
	while (
		expression?.type === 'TSAsExpression' ||
		expression?.type === 'TSSatisfiesExpression' ||
		expression?.type === 'TSNonNullExpression' ||
		expression?.type === 'ParenthesizedExpression'
	) {
		expression = expression.expression
	}
	return expression
}

/** `{ kind: ... }` or `{ ok: false, ... }`: a typed failure for the caller. */
function isTypedFailure(expression) {
	expression = unwrapTypeAssertion(expression)
	return (
		expression?.type === 'ObjectExpression' &&
		expression.properties.some(
			(property) =>
				property.type === 'Property' &&
				!property.computed &&
				property.key.type === 'Identifier' &&
				(property.key.name === 'kind' ||
					(property.key.name === 'ok' &&
						unwrapTypeAssertion(property.value).type === 'Literal' &&
						unwrapTypeAssertion(property.value).value === false)),
		)
	)
}

/** A typed failure, or an object literal that carries the caught error to the caller. */
function returnsFailure(expression, scope) {
	if (isTypedFailure(expression)) return true
	const object = unwrapTypeAssertion(expression)
	return (
		object?.type === 'ObjectExpression' &&
		referencesIdentifier(object, scope.errorName)
	)
}

/** True when `node` reads the variable `name` (not a property key or member name). */
function referencesIdentifier(node, name) {
	if (!name || !isNode(node)) return false
	if (node.type === 'Identifier') return node.name === name
	for (const key of Object.keys(node)) {
		if (key === 'parent') continue
		if (
			key === 'key' &&
			node.type === 'Property' &&
			!node.computed &&
			!node.shorthand
		)
			continue
		if (
			key === 'property' &&
			node.type === 'MemberExpression' &&
			!node.computed
		)
			continue
		const value = node[key]
		const children = Array.isArray(value) ? value : [value]
		for (const child of children) {
			if (referencesIdentifier(child, name)) return true
		}
	}
	return false
}

/** `console.error|warn|info(...)` or Sentry `captureException|captureMessage(...)`. */
function isErrorLogCall(call) {
	const callee = call.callee
	if (callee.type === 'Identifier') return SENTRY_METHODS.has(callee.name)
	const method = propertyName(callee)
	const receiver = receiverName(callee.object)
	return (
		(receiver === 'console' && LOG_METHODS.has(method ?? '')) ||
		(receiver === 'Sentry' && SENTRY_METHODS.has(method ?? ''))
	)
}

function enclosingClassBody(node) {
	let current = node.parent
	while (current && current.type !== 'ClassBody') current = current.parent
	return current ?? null
}

/**
 * True when `node` handles the caught error bound to `scope.errorName`:
 * rethrow, typed failure or a returned object carrying the error, reporter,
 * collector, a function or `this` method declared to return `never`, or a
 * log call that passes the error.
 */
function handlesError(node, scope) {
	if (node.type === 'ThrowStatement') return true
	if (node.type === 'ReturnStatement')
		return returnsFailure(node.argument, scope)
	if (node.type !== 'CallExpression') return false
	const name = calleeName(node)
	if (
		node.callee.type === 'MemberExpression' &&
		node.callee.object.type === 'ThisExpression' &&
		scope.neverMethods.get(enclosingClassBody(node))?.has(name)
	) {
		return true
	}
	if (
		ERROR_REPORTERS.has(name ?? '') ||
		FAILURE_CALL_PATTERN.test(name ?? '') ||
		ERROR_RECORDER_PATTERN.test(name ?? '') ||
		ERROR_RESPONSE_PATTERN.test(name ?? '') ||
		(node.callee.type === 'Identifier' && scope.neverNames.has(name))
	) {
		return true
	}
	if (isErrorLogCall(node)) {
		return node.arguments.some((argument) =>
			referencesIdentifier(argument, scope.errorName),
		)
	}
	return (
		propertyName(node.callee) === 'push' &&
		ERROR_COLLECTOR_PATTERN.test(receiverName(node.callee.object) ?? '')
	)
}

function bodyHandlesError(body, scope) {
	return someDescendant(body, (node) => handlesError(node, scope))
}

function firstParamName(fn) {
	const param = fn.params[0]
	return param?.type === 'Identifier' ? param.name : null
}

function functionHandlesError(fn, scope) {
	const fnScope = { ...scope, errorName: firstParamName(fn) }
	if (fn.body.type !== 'BlockStatement') {
		return (
			returnsFailure(fn.body, fnScope) || bodyHandlesError(fn.body, fnScope)
		)
	}
	return bodyHandlesError(fn.body, fnScope)
}

function handlerHandlesError(handler, scope) {
	if (handler.type === 'Identifier') {
		if (scope.neverNames.has(handler.name)) return true
		if (scope.importedHandlers.has(handler.name)) return true
		const local = scope.localFunctions.get(handler.name)
		return Boolean(local && functionHandlesError(local, scope))
	}
	if (!isFunction(handler)) return false
	return functionHandlesError(handler, scope)
}

function isEmptyHandler(handler) {
	return (
		isFunction(handler) &&
		handler.body.type === 'BlockStatement' &&
		handler.body.body.length === 0
	)
}

/** A plain comment (not a lint directive) on the handler's line, the line above, or inside it. */
function hasReasonComment(handler, sourceCode) {
	const line = sourceCode.getLocFromIndex(handler.range[0]).line
	return sourceCode.getAllComments().some((comment) => {
		if (/^\s*(?:oxlint|eslint)-/.test(comment.value)) return false
		if (
			comment.range[0] >= handler.range[0] &&
			comment.range[1] <= handler.range[1]
		)
			return true
		const commentLine = sourceCode.getLocFromIndex(comment.range[1]).line
		if (commentLine === line) return true
		if (commentLine !== line - 1) return false
		const lineStart = sourceCode.text.lastIndexOf('\n', comment.range[0]) + 1
		return sourceCode.text.slice(lineStart, comment.range[0]).trim() === ''
	})
}

function tryAwaits(tryStatement) {
	return someDescendant(
		tryStatement.block,
		(node) =>
			node.type === 'AwaitExpression' ||
			(node.type === 'ForOfStatement' && node.await === true),
	)
}

/** Text of the `{ ... }` block that starts at or after `from`, or null. */
function braceBlockFrom(text, from) {
	const start = text.indexOf('{', from)
	if (start === -1) return null
	let depth = 0
	for (let index = start; index < text.length; index += 1) {
		if (text[index] === '{') depth += 1
		else if (text[index] === '}') {
			depth -= 1
			if (depth === 0) return text.slice(start, index + 1)
		}
	}
	return null
}

/** Index just past the `)` that closes the `(` at `open`, or -1. */
function closingParen(text, open) {
	let depth = 0
	for (let index = open; index < text.length; index += 1) {
		if (text[index] === '(') depth += 1
		else if (text[index] === ')') {
			depth -= 1
			if (depth === 0) return index + 1
		}
	}
	return -1
}

const EXPORTED_FUNCTION_PATTERN =
	/export\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\(/g
const HANDLER_TEXT_PATTERNS = [
	/\b(?:reportHandledError|reportConsumerError|reportConsumerWarning)\(/,
	/\bthrow\b/,
]
const exportedFunctionCache = new Map()

/**
 * Exported functions of a module read from its source text: the names
 * declared to return `never`, and the one-parameter handlers whose body
 * rethrows, reports, or logs that parameter.
 */
function exportedFunctionsOf(absolutePath) {
	let result = exportedFunctionCache.get(absolutePath)
	if (result) return result
	result = { never: new Set(), handlers: new Set() }
	if (existsSync(absolutePath)) {
		const text = readFileSync(absolutePath, 'utf8')
		for (const match of text.matchAll(EXPORTED_FUNCTION_PATTERN)) {
			const open = match.index + match[0].length - 1
			const close = closingParen(text, open)
			if (close === -1) continue
			const block = braceBlockFrom(text, close)
			if (!block) continue
			const body = block.replace(
				/\/\*[\s\S]*?\*\/|(^|\s)\/\/[^\n]*/gm,
				(_comment, lead = '') => lead,
			)
			const signatureTail = text.slice(close, text.indexOf('{', close))
			if (/^\s*:\s*never\s*$/.test(signatureTail)) {
				result.never.add(match[1])
				continue
			}
			const param = /^\(\s*([A-Za-z_$][\w$]*)/.exec(text.slice(open))?.[1]
			const logsParam =
				param &&
				new RegExp(
					`(?:console\\.(?:error|warn|info)|captureException|captureMessage)\\([^;]*\\b${param}\\b`,
				).test(body)
			if (
				logsParam ||
				HANDLER_TEXT_PATTERNS.some((pattern) => pattern.test(body))
			) {
				result.handlers.add(match[1])
			}
		}
	}
	exportedFunctionCache.set(absolutePath, result)
	return result
}

/** Local names this import binds to never-returning functions and to error handlers. */
function importedErrorHelpers(filename, node) {
	const resolved = resolveImport(filename, node.source.value)
	if (!resolved || node.importKind === 'type')
		return { never: [], handlers: [] }
	const exported = exportedFunctionsOf(resolved)
	const never = []
	const handlers = []
	for (const specifier of node.specifiers) {
		const name = importedName(specifier)
		if (exported.never.has(name)) never.push(specifier.local.name)
		if (exported.handlers.has(name)) handlers.push(specifier.local.name)
	}
	return { never, handlers }
}

function returnsNever(fn) {
	return fn.returnType?.typeAnnotation?.type === 'TSNeverKeyword'
}

export const requireOutboundDeadlineRule = {
	meta: {
		type: 'problem',
		docs: {
			description:
				'Require outbound calls (D1, KV, R2, Durable Object RPC, Artifacts repo, routed context runs, fetch) to run inside withDeadline.',
		},
		schema: [],
		messages: {
			missingDeadline:
				'Wrap this outbound call in withDeadline({ label, timeoutMs }, (signal) => ...) from @kody-internal/shared/with-deadline.ts so a hung call fails with a typed DeadlineExceededError. Pick timeoutMs explicitly; there is no default. See docs/contributing/request-handlers.md.',
		},
	},
	createOnce(context) {
		let outboundNames = new Set()
		return {
			before() {
				outboundNames = new Set()
			},
			ImportDeclaration(node) {
				for (const name of outboundLocals(context.filename, node)) {
					outboundNames.add(name)
				}
			},
			VariableDeclarator(node) {
				const name = stubBinding(node)
				if (name) outboundNames.add(name)
			},
			CallExpression(node) {
				if (!isOutboundCall(node, outboundNames) || isInsideDeadline(node))
					return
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
							isOutboundCall(expression, outboundNames))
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
				'Forbid catch blocks around awaited work and promise rejection handlers that neither rethrow, return a typed failure, nor report the error.',
		},
		schema: [],
		messages: {
			swallowed:
				'This handler swallows the error. Rethrow it, return a typed failure ({ kind: ... }, { ok: false, ... } or a ...Failure(...) builder), map it with an ...ErrorResponse(...) edge mapper or a helper declared to return never, push it onto an ...Errors/...Failures collector, log it with console.error/warn/info or Sentry.captureException passing the error, or report it with reportHandledError from #worker/outbound/typed-failure.ts (reportConsumerError or reportConsumerWarning from #worker/outbound/consumer-errors.ts in queue consumers, alarms, and crons). An empty .catch(() => {}) needs a reason comment on its line or the line above. See docs/contributing/request-handlers.md.',
		},
	},
	createOnce(context) {
		let scope
		let catchClauses = []
		let handlers = []
		return {
			before() {
				scope = {
					errorName: null,
					neverNames: new Set(),
					neverMethods: new Map(),
					importedHandlers: new Set(),
					localFunctions: new Map(),
				}
				catchClauses = []
				handlers = []
			},
			ImportDeclaration(node) {
				const helpers = importedErrorHelpers(context.filename, node)
				for (const name of helpers.never) scope.neverNames.add(name)
				for (const name of helpers.handlers) scope.importedHandlers.add(name)
			},
			FunctionDeclaration(node) {
				if (!node.id) return
				if (returnsNever(node)) scope.neverNames.add(node.id.name)
				scope.localFunctions.set(node.id.name, node)
			},
			VariableDeclarator(node) {
				if (node.id.type !== 'Identifier' || !isFunction(node.init)) return
				if (returnsNever(node.init)) scope.neverNames.add(node.id.name)
				scope.localFunctions.set(node.id.name, node.init)
			},
			MethodDefinition(node) {
				const name = propertyName({
					type: 'MemberExpression',
					computed: node.computed,
					property: node.key,
				})
				if (!name || !returnsNever(node.value)) return
				const names = scope.neverMethods.get(node.parent) ?? new Set()
				names.add(name)
				scope.neverMethods.set(node.parent, names)
			},
			CatchClause(node) {
				if (node.parent?.type === 'TryStatement' && !tryAwaits(node.parent))
					return
				catchClauses.push(node)
			},
			CallExpression(node) {
				const method = propertyName(node.callee)
				const handler =
					method === 'catch'
						? node.arguments[0]
						: method === 'then'
							? node.arguments[1]
							: undefined
				if (handler && isPresentPromiseRejectionHandler(handler))
					handlers.push(handler)
			},
			'Program:exit'() {
				for (const node of catchClauses) {
					const errorName =
						node.param?.type === 'Identifier' ? node.param.name : null
					if (bodyHandlesError(node.body, { ...scope, errorName })) continue
					context.report({ node, messageId: 'swallowed' })
				}
				for (const handler of handlers) {
					if (handlerHandlesError(handler, scope)) continue
					if (
						isEmptyHandler(handler) &&
						hasReasonComment(handler, context.sourceCode)
					)
						continue
					context.report({ node: handler, messageId: 'swallowed' })
				}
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
