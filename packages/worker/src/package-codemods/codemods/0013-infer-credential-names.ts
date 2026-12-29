/**
 * Name inference for `0013-declare-credential-needs`: what a credential name
 * built at run time can be, read from the package's own source.
 *
 * Each module is reduced to a small summary (never its AST), and a name is
 * traced through variables, parameters and their call sites, returned values,
 * and object fields, by name. The result is the literal names it can be and
 * the `<literal>-<suffix>` conventions it follows. Anything else is `unknown`.
 * Nothing is guessed: a prefix comes only from a literal followed by a
 * hyphen in the traced value.
 */
import {
	type AstNode,
	constantsWithoutShadows,
	getCalleeName,
	getNodeName,
	type NameKind,
	resolveStringExpression,
	templateElementText,
	unwrapExpression,
	walkAst,
} from '#worker/credentials/module-placeholder-scan.ts'

/** A value a name expression can take, as far as source says. */
type Value =
	| { t: 'lit'; value: string }
	| { t: 'any'; of: Array<Value> }
	/** `head`, a hyphen, then anything. */
	| { t: 'prefix'; head: Value }
	| { t: 'lower'; of: Value }
	/** A name in `scope`: the function that declares it, or `module`. */
	| { t: 'ref'; name: string; scope?: string }
	| { t: 'field'; name: string }
	/** `args` are the values this call passes, when it has any. */
	| { t: 'call'; name: string; args?: Array<Value>; open?: true }
	| { t: 'unknown' }

type FunctionSummary = {
	exported: boolean
	returns: Array<Value>
	/** The scope its parameters and locals are bound in. */
	scope?: string
}
type ParameterSummary = { fn: string | null; index: number }

type CredentialNameSite = {
	kind: NameKind
	value: Value
	/** `integrationTokenRefresh`: resolves outside the fetch gateway. */
	refresh?: true
}

export type ModuleNameSummary = {
	bindings: Map<string, Array<Value>>
	/** Parameter defaults, by scoped name: what a call that omits it gets. */
	defaults: Map<string, Array<Value>>
	fields: Map<string, Array<Value>>
	functions: Map<string, Array<FunctionSummary>>
	parameters: Map<string, Array<ParameterSummary>>
	calls: Map<string, Array<Array<Value>>>
	/**
	 * `name.startsWith(prefix)` checks, by the name checked: the package tests
	 * the name against a convention before it uses it.
	 */
	guards: Map<string, Array<Value>>
	/** Too many calls to keep: parameters of this package are unknown. */
	callsTruncated: boolean
	sites: Array<CredentialNameSite>
}

type InferredCredentialNames = {
	exact: Set<string>
	prefix: Set<string>
	unknown: boolean
}

const unknownValue: Value = { t: 'unknown' }
const maxValueDepth = 8
const maxCallsPerModule = 2000
const maxResolveSteps = 20_000

const functionTypes = new Set([
	'FunctionDeclaration',
	'FunctionExpression',
	'ArrowFunctionExpression',
	'ObjectMethod',
	'ClassMethod',
	'ClassPrivateMethod',
])
const callTypes = new Set(['CallExpression', 'OptionalCallExpression'])
const memberTypes = new Set(['MemberExpression', 'OptionalMemberExpression'])
/** String methods that return the same name. */
const sameStringMethods = new Set(['trim', 'toString', 'valueOf', 'normalize'])
/** Array methods whose callback takes one element first. */
const elementCallbackMethods = new Set([
	'some',
	'every',
	'find',
	'filter',
	'map',
	'flatMap',
	'forEach',
])
const placeholderOpenerAtEndPattern =
	/\{\{(?:(secret)|integration-token):([^{}|]*)$/
const prefixHeadPattern = /^([A-Za-z][A-Za-z0-9._-]*)-$/

function push<Key, Item>(map: Map<Key, Array<Item>>, key: Key, item: Item) {
	const items = map.get(key)
	if (items) items.push(item)
	else map.set(key, [item])
}

const blockScopeTypes = new Set([
	'BlockStatement',
	'StaticBlock',
	'ForStatement',
	'ForInStatement',
	'ForOfStatement',
	'SwitchStatement',
	'CatchClause',
])

function patternNames(pattern: AstNode | null | undefined, into: Set<string>) {
	if (!pattern) return
	switch (pattern.type) {
		case 'Identifier': {
			const name = getNodeName(pattern)
			if (name) into.add(name)
			return
		}
		case 'AssignmentPattern':
			patternNames(pattern.left, into)
			return
		case 'ObjectPattern':
			for (const property of pattern.properties ?? []) {
				patternNames(
					property.type === 'RestElement'
						? property.argument
						: ((property as { value?: AstNode }).value ?? null),
					into,
				)
			}
			return
		case 'ArrayPattern':
			for (const element of pattern.elements ?? []) patternNames(element, into)
			return
		case 'RestElement':
			patternNames(pattern.argument, into)
			return
		case 'TSParameterProperty':
			patternNames(pattern.parameter, into)
			return
		default:
			return
	}
}

function declareStatement(
	statement: AstNode | null | undefined,
	into: Set<string>,
) {
	if (!statement) return
	if (statement.type === 'VariableDeclaration' && statement.kind !== 'var') {
		for (const declarator of statement.declarations ?? []) {
			patternNames(declarator.id, into)
		}
	} else if (
		statement.type === 'FunctionDeclaration' ||
		statement.type === 'ClassDeclaration'
	) {
		patternNames(statement.id, into)
	} else if (statement.type === 'ExportNamedDeclaration') {
		declareStatement(statement.declaration, into)
	}
}

/**
 * Names a scope declares itself: a function's parameters and `var`s, or a
 * block's `let`, `const`, class, and function declarations.
 */
function ownDeclaredNames(scope: AstNode) {
	const names = new Set<string>()
	if (functionTypes.has(scope.type)) {
		for (const parameter of scope.params ?? []) patternNames(parameter, names)
		if (scope.type === 'FunctionExpression') patternNames(scope.id, names)
		const body = scope.body
		if (body && !Array.isArray(body)) {
			walkAst(body, (node, ancestors) => {
				if (ancestors.some((ancestor) => functionTypes.has(ancestor.type))) {
					return
				}
				if (node.type !== 'VariableDeclaration' || node.kind !== 'var') return
				for (const declarator of node.declarations ?? []) {
					patternNames(declarator.id, names)
				}
			})
		}
		return names
	}
	const node = scope as AstNode & {
		body?: unknown
		cases?: Array<{ consequent?: Array<AstNode> }>
		param?: AstNode
	}
	const statements =
		scope.type === 'SwitchStatement'
			? (node.cases ?? []).flatMap((entry) => entry.consequent ?? [])
			: Array.isArray(node.body)
				? (node.body as Array<AstNode>)
				: []
	for (const statement of statements) declareStatement(statement, names)
	if (scope.type === 'ForStatement') declareStatement(scope.init, names)
	if (scope.type === 'ForInStatement' || scope.type === 'ForOfStatement') {
		declareStatement(scope.left, names)
	}
	if (scope.type === 'CatchClause') patternNames(node.param, names)
	return names
}

/**
 * The scopes of one module walk: each name is bound to the innermost
 * enclosing function or block that declares it, else `module`.
 */
function createScopes() {
	const declared = new WeakMap<AstNode, Set<string>>()
	const ids = new WeakMap<AstNode, string>()
	let nextId = 0
	const scopeIdOf = (scope: AstNode) => {
		let id = ids.get(scope)
		if (id == null) {
			id = `s${nextId++}`
			ids.set(scope, id)
		}
		return id
	}
	const scopeOf = (name: string, ancestors: ReadonlyArray<AstNode>) => {
		for (let index = ancestors.length - 1; index >= 0; index -= 1) {
			const ancestor = ancestors[index]!
			if (
				!functionTypes.has(ancestor.type) &&
				!blockScopeTypes.has(ancestor.type)
			) {
				continue
			}
			let names = declared.get(ancestor)
			if (!names) {
				names = ownDeclaredNames(ancestor)
				declared.set(ancestor, names)
			}
			if (names.has(name)) return scopeIdOf(ancestor)
		}
		return 'module'
	}
	/** `value` with each name bound to the scope it is read in. */
	const scopeValue = (
		value: Value,
		ancestors: ReadonlyArray<AstNode>,
	): Value => {
		switch (value.t) {
			case 'ref':
				return value.scope != null
					? value
					: { ...value, scope: scopeOf(value.name, ancestors) }
			case 'any':
				return {
					t: 'any',
					of: value.of.map((of) => scopeValue(of, ancestors)),
				}
			case 'prefix':
				return { t: 'prefix', head: scopeValue(value.head, ancestors) }
			case 'lower':
				return { t: 'lower', of: scopeValue(value.of, ancestors) }
			case 'call':
				return value.args
					? {
							...value,
							args: value.args.map((arg) => scopeValue(arg, ancestors)),
						}
					: value
			default:
				return value
		}
	}
	const scopedName = (name: string, ancestors: ReadonlyArray<AstNode>) =>
		`${scopeOf(name, ancestors)}:${name}`
	return { scopeIdOf, scopeValue, scopedName }
}

type Scopes = ReturnType<typeof createScopes>

type Part = string | AstNode

/** The literal and computed pieces of a template or `+` chain, in order. */
function stringParts(
	node: AstNode,
	constants: ReadonlyMap<string, string>,
): Array<Part> {
	const inner = unwrapExpression(node) ?? node
	const resolved = resolveStringExpression(inner, constants)
	if (resolved != null) return [resolved]
	if (inner.type === 'TemplateLiteral') {
		const parts: Array<Part> = []
		const expressions = inner.expressions ?? []
		for (const [index, quasi] of (inner.quasis ?? []).entries()) {
			parts.push(templateElementText(quasi))
			const expression = expressions[index]
			if (expression) parts.push(...stringParts(expression, constants))
		}
		return mergeParts(parts)
	}
	if (
		inner.type === 'BinaryExpression' &&
		inner.operator === '+' &&
		inner.left &&
		inner.right
	) {
		return mergeParts([
			...stringParts(inner.left, constants),
			...stringParts(inner.right, constants),
		])
	}
	return [inner]
}

function mergeParts(parts: Array<Part>) {
	const merged: Array<Part> = []
	for (const part of parts) {
		const last = merged.at(-1)
		if (typeof part === 'string' && typeof last === 'string') {
			merged[merged.length - 1] = last + part
		} else if (part !== '') {
			merged.push(part)
		}
	}
	return merged
}

function isComposite(node: AstNode) {
	if (node.type === 'TemplateLiteral') {
		return (node.expressions ?? []).length > 0
	}
	return node.type === 'BinaryExpression' && node.operator === '+'
}

function toValue(
	node: AstNode | null | undefined,
	constants: ReadonlyMap<string, string>,
	depth = 0,
): Value {
	const inner = unwrapExpression(node ?? undefined)
	if (!inner || depth > maxValueDepth) return unknownValue
	const next = (child: AstNode | null | undefined) =>
		toValue(child, constants, depth + 1)
	const literal = resolveStringExpression(inner, constants)
	if (literal != null) return { t: 'lit', value: literal }
	switch (inner.type) {
		case 'Identifier': {
			const name = getNodeName(inner)
			return name ? { t: 'ref', name } : unknownValue
		}
		case 'TemplateLiteral':
		case 'BinaryExpression': {
			if (!isComposite(inner)) return unknownValue
			const [first, second] = stringParts(inner, constants)
			if (typeof first === 'string') {
				const head = first.match(prefixHeadPattern)?.[1]
				return head && second !== undefined
					? { t: 'prefix', head: { t: 'lit', value: head } }
					: unknownValue
			}
			return first && typeof second === 'string' && second.startsWith('-')
				? { t: 'prefix', head: next(first) }
				: unknownValue
		}
		case 'ConditionalExpression':
			return {
				t: 'any',
				of: [
					next(inner.consequent as unknown as AstNode),
					next((inner as { alternate?: AstNode }).alternate),
				],
			}
		case 'LogicalExpression':
			return inner.operator === '&&'
				? next(inner.right)
				: { t: 'any', of: [next(inner.left), next(inner.right)] }
		case 'AwaitExpression':
			return next(inner.argument)
		case 'ArrayExpression':
			return { t: 'any', of: (inner.elements ?? []).map(next) }
		case 'MemberExpression':
		case 'OptionalMemberExpression': {
			const name = inner.computed === true ? null : getNodeName(inner.property)
			return name ? { t: 'field', name } : unknownValue
		}
		case 'CallExpression':
		case 'OptionalCallExpression': {
			const callee = inner.callee
			const name = getCalleeName(callee)
			if (!name) return unknownValue
			if (callee && memberTypes.has(callee.type)) {
				if (sameStringMethods.has(name)) return next(callee.object)
				if (name === 'toLowerCase') {
					return { t: 'lower', of: next(callee.object) }
				}
				if (name === 'replace' || name === 'replaceAll') {
					return { t: 'any', of: [next(callee.object), unknownValue] }
				}
			}
			if (name === 'String' && callee?.type === 'Identifier') {
				return next(inner.arguments?.[0])
			}
			const passed = inner.arguments ?? []
			// A spread can fill any parameter from its position on.
			const spread = passed.findIndex(
				(argument) => argument.type === 'SpreadElement',
			)
			if (spread < 0) return { t: 'call', name, args: passed.map(next) }
			return {
				t: 'call',
				name,
				args: passed.slice(0, spread).map(next),
				open: true,
			}
		}
		default:
			return unknownValue
	}
}

function functionName(node: AstNode, parent: AstNode | undefined) {
	if (node.type === 'FunctionDeclaration') return getNodeName(node.id)
	if (node.type === 'ObjectMethod' || node.type === 'ClassMethod') {
		return node.computed === true ? null : getNodeName(node.key)
	}
	if (parent?.type === 'VariableDeclarator' && parent.init === node) {
		return getNodeName(parent.id)
	}
	if (
		parent?.type === 'ObjectProperty' &&
		parent.computed !== true &&
		(parent as { value?: unknown }).value === node
	) {
		return getNodeName(parent.key)
	}
	return null
}

function returnedValues(
	fn: AstNode,
	moduleConstants: ReadonlyMap<string, string>,
	outer: ReadonlyArray<AstNode>,
	{ scopeValue }: Scopes,
) {
	const body = fn.body
	if (!body || Array.isArray(body)) return []
	// The function's own parameters and locals shadow module constants.
	const scope = [...outer, fn]
	// walkAst pushes onto the array it is given.
	const depth = scope.length
	if (body.type !== 'BlockStatement') {
		return [
			scopeValue(
				toValue(body, constantsWithoutShadows(moduleConstants, scope)),
				scope,
			),
		]
	}
	const returns: Array<Value> = []
	walkAst(
		body,
		(node, ancestors) => {
			if (node.type !== 'ReturnStatement') return
			if (
				ancestors
					.slice(depth)
					.some((ancestor) => functionTypes.has(ancestor.type))
			) {
				return
			}
			returns.push(
				node.argument
					? scopeValue(
							toValue(
								node.argument,
								constantsWithoutShadows(moduleConstants, ancestors),
							),
							ancestors,
						)
					: unknownValue,
			)
		},
		scope,
	)
	return returns
}

/** Binds each name a pattern declares to the value it takes from `value`. */
function bindPattern(
	pattern: AstNode | null | undefined,
	value: Value,
	constants: ReadonlyMap<string, string>,
	bind: (name: string, value: Value) => void,
) {
	if (!pattern) return
	switch (pattern.type) {
		case 'Identifier': {
			const name = getNodeName(pattern)
			if (name) bind(name, value)
			return
		}
		case 'AssignmentPattern':
			bindPattern(
				pattern.left,
				{ t: 'any', of: [value, toValue(pattern.right, constants)] },
				constants,
				bind,
			)
			return
		case 'ObjectPattern':
			for (const property of pattern.properties ?? []) {
				if (property.type !== 'ObjectProperty' || property.computed === true) {
					bindPattern(property.argument, unknownValue, constants, bind)
					continue
				}
				const key = getNodeName(property.key)
				bindPattern(
					(property as { value?: AstNode }).value,
					key ? { t: 'field', name: key } : unknownValue,
					constants,
					bind,
				)
			}
			return
		case 'ArrayPattern':
			for (const element of pattern.elements ?? []) {
				bindPattern(element, unknownValue, constants, bind)
			}
			return
		case 'RestElement':
			bindPattern(pattern.argument, unknownValue, constants, bind)
			return
		case 'TSParameterProperty':
			bindPattern(pattern.parameter, value, constants, bind)
			return
		default:
			return
	}
}

/** Helpers that take name fields, as `0010` reads them. */
const nameFieldsByCallee: Record<
	string,
	{ kind: NameKind; fields: ReadonlyArray<string>; refresh?: true }
> = {
	basic: { kind: 'secret', fields: ['usernameSecret', 'passwordSecret'] },
	oauthClientCredentials: {
		kind: 'secret',
		fields: ['clientIdSecret', 'clientSecretSecret'],
	},
	integrationTokenRefresh: {
		kind: 'integration',
		fields: ['name'],
		refresh: true,
	},
}

/**
 * The name sites of one composite string: each `{{secret:` or
 * `{{integration-token:` opener that a computed piece follows.
 */
function placeholderSites(
	node: AstNode,
	constants: ReadonlyMap<string, string>,
): Array<CredentialNameSite> {
	const parts = stringParts(node, constants)
	const sites: Array<CredentialNameSite> = []
	for (const [index, part] of parts.entries()) {
		if (typeof part !== 'string') continue
		const opener = part.match(placeholderOpenerAtEndPattern)
		const expression = parts[index + 1]
		if (!opener || expression === undefined) continue
		if (typeof expression === 'string') continue
		const kind: NameKind = opener[1] ? 'secret' : 'integration'
		const head = opener[2] ?? ''
		const after = parts[index + 2]
		let value: Value = unknownValue
		if (head !== '') {
			const literal = head.match(prefixHeadPattern)?.[1]
			if (literal) value = { t: 'prefix', head: { t: 'lit', value: literal } }
		} else if (typeof after === 'string' && /^(?:\}\}|\|)/.test(after)) {
			value = toValue(expression, constants)
		} else if (typeof after === 'string' && after.startsWith('-')) {
			value = { t: 'prefix', head: toValue(expression, constants) }
		}
		sites.push({ kind, value })
	}
	return sites
}

/** The prefix a `startsWith` argument names: a head, then a hyphen. */
function guardValue(
	node: AstNode | undefined,
	constants: ReadonlyMap<string, string>,
): Value | null {
	const literal = resolveStringExpression(node, constants)
	if (literal != null) {
		const head = literal.match(prefixHeadPattern)?.[1]
		return head ? { t: 'prefix', head: { t: 'lit', value: head } } : null
	}
	const inner = unwrapExpression(node)
	if (!inner || !isComposite(inner)) return null
	const parts = stringParts(inner, constants)
	const [first, second] = parts
	return parts.length === 2 &&
		first !== undefined &&
		typeof first !== 'string' &&
		second === '-'
		? { t: 'prefix', head: toValue(first, constants) }
		: null
}

export function summarizeModuleNames(
	parsed: AstNode,
	moduleConstants: ReadonlyMap<string, string>,
): ModuleNameSummary {
	const summary: ModuleNameSummary = {
		bindings: new Map(),
		defaults: new Map(),
		fields: new Map(),
		functions: new Map(),
		parameters: new Map(),
		calls: new Map(),
		guards: new Map(),
		callsTruncated: false,
		sites: [],
	}
	const exportedNames = new Set<string>()
	let callCount = 0
	const scopes = createScopes()
	const { scopeIdOf, scopeValue, scopedName } = scopes
	/** Binds names declared at `ancestors` (the last is their scope). */
	const bindAt =
		(ancestors: ReadonlyArray<AstNode>) => (name: string, value: Value) =>
			push(
				summary.bindings,
				scopedName(name, ancestors),
				scopeValue(value, ancestors),
			)
	const valueAt = (
		node: AstNode | null | undefined,
		ancestors: ReadonlyArray<AstNode>,
	) =>
		scopeValue(
			toValue(node, constantsWithoutShadows(moduleConstants, ancestors)),
			ancestors,
		)
	walkAst(parsed, (node, ancestors) => {
		const parent = ancestors.at(-1)
		const constants = () => constantsWithoutShadows(moduleConstants, ancestors)
		if (functionTypes.has(node.type)) {
			const name = functionName(node, parent)
			const exported = ancestors.some(
				(ancestor) =>
					ancestor.type === 'ExportNamedDeclaration' ||
					ancestor.type === 'ExportDefaultDeclaration',
			)
			if (name) {
				push(summary.functions, name, {
					exported,
					returns: returnedValues(node, moduleConstants, ancestors, scopes),
					scope: scopeIdOf(node),
				})
			}
			// An array method callback takes one element of the array.
			const isElementCallback =
				parent &&
				callTypes.has(parent.type) &&
				parent.arguments?.[0] === node &&
				parent.callee &&
				memberTypes.has(parent.callee.type) &&
				elementCallbackMethods.has(getCalleeName(parent.callee) ?? '')
			const inside = [...ancestors, node]
			const bind = bindAt(inside)
			for (const [index, parameter] of (node.params ?? []).entries()) {
				if (isElementCallback) {
					bindPattern(
						parameter,
						index === 0
							? valueAt(parent.callee?.object, ancestors)
							: unknownValue,
						constants(),
						bind,
					)
					continue
				}
				const target =
					parameter.type === 'AssignmentPattern' ? parameter.left : parameter
				if (target?.type === 'Identifier') {
					const local = getNodeName(target)
					if (local) {
						push(summary.parameters, scopedName(local, inside), {
							fn: name,
							index,
						})
					}
					if (parameter.type === 'AssignmentPattern' && local) {
						push(
							summary.defaults,
							scopedName(local, inside),
							scopeValue(toValue(parameter.right, constants()), inside),
						)
					}
					continue
				}
				bindPattern(parameter, unknownValue, constants(), bind)
			}
			return
		}
		switch (node.type) {
			case 'ExportSpecifier': {
				const local = getNodeName(node.local)
				if (local) exportedNames.add(local)
				return
			}
			case 'ExportDefaultDeclaration': {
				const local = getNodeName(node.declaration)
				if (local) exportedNames.add(local)
				return
			}
			case 'VariableDeclarator': {
				if (!node.init) {
					// `for (const item of items)` binds one element.
					const loop = ancestors.at(-2)
					if (loop?.type === 'ForOfStatement' && loop.left === parent) {
						bindPattern(
							node.id,
							toValue(loop.right, constants()),
							constants(),
							bindAt(ancestors),
						)
					}
					return
				}
				if (functionTypes.has(node.init.type)) return
				bindPattern(
					node.id,
					toValue(node.init, constants()),
					constants(),
					bindAt(ancestors),
				)
				return
			}
			case 'AssignmentExpression': {
				const value = valueAt(node.right, ancestors)
				if (node.left?.type === 'Identifier') {
					const name = getNodeName(node.left)
					if (name) bindAt(ancestors)(name, value)
				} else if (
					node.left &&
					memberTypes.has(node.left.type) &&
					node.left.computed !== true
				) {
					const name = getNodeName(node.left.property)
					if (name) push(summary.fields, name, value)
				}
				return
			}
			case 'ObjectProperty': {
				if (parent?.type !== 'ObjectExpression' || node.computed === true) {
					return
				}
				const name = getNodeName(node.key)
				const value = (node as { value?: AstNode }).value
				if (!name || !value || functionTypes.has(value.type)) return
				push(summary.fields, name, valueAt(value, ancestors))
				return
			}
			case 'CallExpression':
			case 'OptionalCallExpression': {
				const name = getCalleeName(node.callee)
				if (!name) return
				if (name === 'createAuthenticatedFetch') {
					const argument = node.arguments?.[0]
					if (
						argument &&
						resolveStringExpression(argument, constants()) == null
					) {
						summary.sites.push({
							kind: 'integration',
							value: valueAt(argument, ancestors),
						})
					}
				}
				if (
					name === 'startsWith' &&
					node.callee &&
					memberTypes.has(node.callee.type) &&
					node.callee.object?.type === 'Identifier'
				) {
					const checked = getNodeName(node.callee.object)
					const guard = guardValue(node.arguments?.[0], constants())
					if (checked && guard) {
						push(
							summary.guards,
							scopedName(checked, ancestors),
							scopeValue(guard, ancestors),
						)
					}
				}
				const nameFields = Object.hasOwn(nameFieldsByCallee, name)
					? nameFieldsByCallee[name]
					: undefined
				const options = unwrapExpression(node.arguments?.[0])
				if (nameFields && options?.type === 'ObjectExpression') {
					for (const property of options.properties ?? []) {
						if (property.type !== 'ObjectProperty') continue
						if (property.computed === true) continue
						if (!nameFields.fields.includes(getNodeName(property.key) ?? '')) {
							continue
						}
						const value = (property as { value?: AstNode }).value
						if (resolveStringExpression(value, constants()) != null) continue
						summary.sites.push({
							kind: nameFields.kind,
							value: valueAt(value, ancestors),
							...(nameFields.refresh ? { refresh: true as const } : {}),
						})
					}
				}
				if (callCount >= maxCallsPerModule) {
					summary.callsTruncated = true
					return
				}
				callCount += 1
				push(
					summary.calls,
					name,
					(node.arguments ?? []).map((argument) =>
						valueAt(argument, ancestors),
					),
				)
				return
			}
			case 'TemplateLiteral':
			case 'BinaryExpression': {
				if (!isComposite(node)) return
				// The outermost string of a chain owns its pieces.
				if (
					parent &&
					(parent.type === 'TemplateLiteral' ||
						(parent.type === 'BinaryExpression' && parent.operator === '+'))
				) {
					return
				}
				for (const site of placeholderSites(node, constants())) {
					summary.sites.push({
						...site,
						value: scopeValue(site.value, ancestors),
					})
				}
				return
			}
			default:
				return
		}
	})
	for (const name of exportedNames) {
		for (const fn of summary.functions.get(name) ?? []) fn.exported = true
	}
	return summary
}

/** A {@link ModuleNameSummary} as plain JSON, to cross an isolate or cache. */
export type StoredModuleNameSummary = {
	bindings: Array<[string, Array<Value>]>
	defaults: Array<[string, Array<Value>]>
	fields: Array<[string, Array<Value>]>
	functions: Array<[string, Array<FunctionSummary>]>
	parameters: Array<[string, Array<ParameterSummary>]>
	calls: Array<[string, Array<Array<Value>>]>
	guards: Array<[string, Array<Value>]>
	callsTruncated: boolean
	sites: Array<CredentialNameSite>
}

export function storeModuleNameSummary(
	summary: ModuleNameSummary,
): StoredModuleNameSummary {
	return {
		bindings: [...summary.bindings],
		defaults: [...summary.defaults],
		fields: [...summary.fields],
		functions: [...summary.functions],
		parameters: [...summary.parameters],
		calls: [...summary.calls],
		guards: [...summary.guards],
		callsTruncated: summary.callsTruncated,
		sites: summary.sites,
	}
}

export function loadModuleNameSummary(
	stored: StoredModuleNameSummary,
): ModuleNameSummary {
	return {
		bindings: new Map(stored.bindings),
		defaults: new Map(stored.defaults),
		fields: new Map(stored.fields),
		functions: new Map(stored.functions),
		parameters: new Map(stored.parameters),
		calls: new Map(stored.calls),
		guards: new Map(stored.guards),
		callsTruncated: stored.callsTruncated,
		sites: stored.sites,
	}
}

/**
 * What `value`, read in module `path`, can be across the package's modules.
 * Names are matched by spelling: the module's own first, then any module's
 * (an import keeps its name).
 */
export function inferCredentialNames(
	value: Value,
	path: string,
	modules: ReadonlyMap<string, ModuleNameSummary>,
): InferredCredentialNames {
	let steps = 0
	const callsTruncated = [...modules.values()].some(
		(summary) => summary.callsTruncated,
	)
	/** Names being resolved: a cycle adds nothing. */
	const active = new Set<string>()
	const everywhere = <Item>(
		home: string,
		read: (summary: ModuleNameSummary) => Array<Item> | undefined,
	) => {
		const own = read(modules.get(home)!)
		if (own && own.length > 0) {
			return own.map((item) => ({ item, path: home }))
		}
		return [...modules].flatMap(([modulePath, summary]) =>
			(read(summary) ?? []).map((item) => ({ item, path: modulePath })),
		)
	}
	/**
	 * The values one call passes to a function's parameters, by scoped name:
	 * a name traced through that call is what this call passes, not what
	 * every other caller of the function passes.
	 */
	type Bound = Map<string, Array<{ value: Value; path: string; env: Bound }>>
	const noBindings: Bound = new Map()
	const resolve = (
		current: Value,
		home: string,
		into: InferredCredentialNames,
		env: Bound = noBindings,
	) => {
		steps += 1
		if (steps > maxResolveSteps) {
			into.unknown = true
			return
		}
		switch (current.t) {
			case 'lit':
				into.exact.add(current.value)
				return
			case 'unknown':
				into.unknown = true
				return
			case 'any':
				for (const option of current.of) resolve(option, home, into, env)
				return
			case 'lower':
			case 'prefix': {
				const inner: InferredCredentialNames = {
					exact: new Set(),
					prefix: new Set(),
					unknown: false,
				}
				resolve(
					current.t === 'lower' ? current.of : current.head,
					home,
					inner,
					env,
				)
				if (current.t === 'lower') {
					for (const name of inner.exact) into.exact.add(name.toLowerCase())
					for (const name of inner.prefix) into.prefix.add(name.toLowerCase())
					if (inner.unknown) into.unknown = true
					return
				}
				// `<head>-<suffix>` is under every prefix the head is, or is under.
				for (const name of [...inner.exact, ...inner.prefix]) {
					into.prefix.add(name)
				}
				if (inner.unknown || inner.exact.size + inner.prefix.size === 0) {
					into.unknown = true
				}
				return
			}
			case 'field': {
				// An object can come from outside the package, so a field is
				// never fully known.
				into.unknown = true
				const key = `field:${current.name}`
				if (active.has(key)) return
				active.add(key)
				// Fields match by spelling across every object, so a literal one
				// holds is only a name when it also follows a convention: plain
				// strings like `content-type` or `default` in an unrelated object
				// are not credential names.
				const held: InferredCredentialNames = {
					exact: new Set(),
					prefix: new Set(),
					unknown: false,
				}
				for (const [modulePath, summary] of modules) {
					for (const option of summary.fields.get(current.name) ?? []) {
						resolve(option, modulePath, held)
					}
				}
				for (const name of held.prefix) into.prefix.add(name)
				for (const name of held.exact) {
					if ([...held.prefix].some((head) => name === head)) {
						into.exact.add(name)
					}
				}
				active.delete(key)
				return
			}
			case 'call': {
				const key = `call:${current.name}`
				if (active.has(key)) return
				active.add(key)
				const functions = everywhere(home, (summary) =>
					summary.functions.get(current.name),
				)
				if (functions.length === 0) into.unknown = true
				for (const fn of functions) {
					if (fn.item.returns.length === 0) into.unknown = true
					const scope = fn.item.scope
					const bound: Bound = new Map()
					if (current.args && scope != null) {
						const summary = modules.get(fn.path)!
						for (const [scoped, parameters] of summary.parameters) {
							if (!scoped.startsWith(`${scope}:`)) continue
							for (const parameter of parameters) {
								const value = current.args[parameter.index]
								const defaults = summary.defaults.get(scoped) ?? []
								// Only a literal argument rules out the default: anything
								// else can be undefined at run time.
								const fromDefaults = defaults.map((item) => ({
									value: item,
									path: fn.path,
									env: bound,
								}))
								if (value) {
									bound.set(scoped, [
										{ value, path: home, env },
										...(value.t === 'lit' ? [] : fromDefaults),
									])
									continue
								}
								// A parameter this call leaves out takes its default, and
								// one a spread may fill can be anything.
								bound.set(scoped, [
									...(current.open
										? [{ value: unknownValue, path: home, env }]
										: []),
									...fromDefaults,
								])
							}
						}
					}
					for (const returned of fn.item.returns) {
						resolve(returned, fn.path, into, bound)
					}
				}
				active.delete(key)
				return
			}
			case 'ref': {
				const scope = current.scope ?? 'module'
				const scoped = `${scope}:${current.name}`
				const key = `ref:${home}:${scoped}`
				if (active.has(key)) return
				active.add(key)
				// A function's own name is only in that function. A module name
				// can come from another module by import, which keeps its name.
				const read = <Item>(
					select: (summary: ModuleNameSummary) => Array<Item> | undefined,
				) =>
					scope === 'module'
						? everywhere(home, (summary) => select(summary))
						: (select(modules.get(home)!) ?? []).map((item) => ({
								item,
								path: home,
							}))
				const passed = env.get(scoped)
				const bindings = read((summary) => summary.bindings.get(scoped))
				const parameters = passed
					? []
					: read((summary) => summary.parameters.get(scoped))
				const defaults = passed
					? []
					: read((summary) => summary.defaults.get(scoped))
				// A name the package checks against a prefix is bounded by that
				// prefix and by the literals it can also be, whatever passes it.
				const guards = modules.get(home)?.guards.get(scoped) ?? []
				for (const guard of guards) resolve(guard, home, into, env)
				const target: InferredCredentialNames =
					guards.length > 0
						? { exact: into.exact, prefix: into.prefix, unknown: false }
						: into
				if (bindings.length === 0 && parameters.length === 0 && !passed) {
					target.unknown = true
				}
				for (const item of passed ?? []) {
					resolve(item.value, item.path, target, item.env)
				}
				for (const binding of [...bindings, ...defaults]) {
					resolve(binding.item, binding.path, target, env)
				}
				for (const parameter of parameters) {
					const fn = parameter.item.fn
					const declared = fn
						? [...modules.values()].flatMap(
								(summary) => summary.functions.get(fn) ?? [],
							)
						: []
					const calls = fn
						? [...modules].flatMap(([modulePath, summary]) =>
								(summary.calls.get(fn) ?? []).map((args) => ({
									args,
									path: modulePath,
								})),
							)
						: []
					// A caller outside the package can pass anything.
					if (
						callsTruncated ||
						calls.length === 0 ||
						declared.some((candidate) => candidate.exported)
					) {
						target.unknown = true
					}
					for (const call of calls) {
						const argument = call.args[parameter.item.index]
						if (argument) resolve(argument, call.path, target)
					}
				}
				active.delete(key)
				return
			}
			default: {
				const exhaustive: never = current
				throw new Error(`Unhandled value: ${String(exhaustive)}`)
			}
		}
	}
	const inferred: InferredCredentialNames = {
		exact: new Set(),
		prefix: new Set(),
		unknown: false,
	}
	resolve(value, path, inferred)
	return inferred
}

/** A single binding can be replaced only when the entire result is consumed. */
export function mintedBinding(id: AstNode, jwt: boolean) {
	if (id.type === 'Identifier') return { name: getNodeName(id), field: null }
	if (id.type !== 'ObjectPattern' || id.properties?.length !== 1) return null
	const entry = id.properties[0]
	if (entry?.type !== 'ObjectProperty' || entry.computed) return null
	const field = getNodeName(entry.key)
	const local = entry.value as AstNode
	if (
		local.type !== 'Identifier' ||
		!(jwt
			? field === 'jwt' || field === 'jwt_handle'
			: field === 'access_token')
	)
		return null
	return { name: getNodeName(local), field }
}
