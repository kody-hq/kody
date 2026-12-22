import { scanParsedCredentialKeys } from './legacy-credential-stamp-scan.ts'
import {
	collectStatementBindingNames,
	constantsWithoutShadows,
	forEachScannableModule,
	getNodeName,
	resolveStringExpression,
	shadowedConstantNames,
	templateElementText,
	unwrapExpression,
	walkAst,
	type AstNode,
} from './module-placeholder-scan.ts'

const callTypes = new Set(['CallExpression', 'OptionalCallExpression'])
const memberTypes = new Set(['MemberExpression', 'OptionalMemberExpression'])

export async function scanLiteralLegacyOAuthNames(
	files: Record<string, string>,
) {
	const names = new Set<string>()
	await forEachScannableModule(files, (_path, parsed) => {
		if (!parsed) return
		const helpers = new Map<string, string>()
		for (const declaration of parsed.program?.body ?? []) {
			if (
				declaration.type !== 'ImportDeclaration' ||
				getNodeName(declaration.source) !== 'kody:runtime' ||
				declaration['importKind'] === 'type'
			)
				continue
			for (const specifier of declaration.specifiers ?? []) {
				const local = getNodeName(specifier.local)
				if (
					local &&
					specifier['importKind'] !== 'type' &&
					specifier.type === 'ImportSpecifier' &&
					getNodeName(specifier.imported) === 'createAuthenticatedFetch'
				)
					helpers.set(local, local)
			}
		}
		if (!helpers.size) return
		walkAst(parsed, (node, ancestors) => {
			if (!callTypes.has(node.type)) return
			const callee = unwrapExpression(node.callee)
			const name = getNodeName(callee)
			if (
				callee?.type !== 'Identifier' ||
				!name ||
				!constantsWithoutShadows(helpers, ancestors).has(name)
			)
				return
			const argument = unwrapExpression(node.arguments?.[0])
			if (
				argument?.type !== 'StringLiteral' &&
				!(argument?.type === 'TemplateLiteral' && !argument.expressions?.length)
			)
				return
			const identity = resolveStringExpression(argument, new Map())
			if (identity) names.add(identity)
		})
	})
	return names
}

function literalRequestHost(
	argument: AstNode | undefined,
	constants: ReadonlyMap<string, string>,
	shadowed: ReadonlySet<string>,
	moduleBindings: ReadonlySet<string>,
) {
	let node = unwrapExpression(argument)
	if (node?.type === 'NewExpression') {
		const name = getNodeName(node.callee)
		if (
			!name ||
			!['URL', 'Request'].includes(name) ||
			shadowed.has(name) ||
			moduleBindings.has(name)
		)
			return null
		node = unwrapExpression(node.arguments?.[0])
	}
	let url = resolveStringExpression(node, constants)
	if (url === null && node?.type === 'TemplateLiteral' && node.quasis?.[0]) {
		const prefix = templateElementText(node.quasis[0])
		if (/^https?:\/\/[^/?#]+[/?#]/i.test(prefix)) url = prefix
	}
	if (!url) return null
	try {
		return new URL(url).hostname || null
	} catch {
		return null
	}
}

export async function scanProvenMigrationOperations(
	files: Record<string, string>,
) {
	const operations = new Map<
		string,
		{ hosts: Set<string>; unsupported: boolean }
	>()
	await forEachScannableModule(files, (_path, parsed, constants) => {
		if (!parsed) return
		const moduleBindings = new Set<string>()
		for (const declaration of parsed.program?.body ?? []) {
			if (declaration.type === 'ImportDeclaration') {
				for (const specifier of declaration.specifiers ?? []) {
					const name = getNodeName(specifier.local)
					if (name) moduleBindings.add(name)
				}
			} else {
				collectStatementBindingNames(
					declaration.declaration ?? declaration,
					moduleBindings,
				)
			}
		}
		const handles = new WeakMap<AstNode, string>()
		scanParsedCredentialKeys(parsed, constants, {
			key() {},
			computed() {},
			indirect() {},
			named() {},
			site(key, node) {
				if (key !== null) handles.set(node, key)
			},
		})
		type Value = { key: string; method?: string }
		const bindings = new WeakMap<AstNode, Map<string, Value | null>>()
		const scopes = new Set([
			'Program',
			'BlockStatement',
			'ArrowFunctionExpression',
			'FunctionExpression',
			'FunctionDeclaration',
		])
		const resolve = (
			argument: AstNode | undefined,
			ancestors: ReadonlyArray<AstNode>,
		): Value | undefined => {
			const node = unwrapExpression(argument)
			if (!node) return
			const direct = handles.get(node)
			if (direct !== undefined) return { key: direct }
			if (node.type === 'AwaitExpression')
				return resolve(node.argument, ancestors)
			if (node.type === 'Identifier') {
				const name = getNodeName(node)!
				for (let i = ancestors.length - 1; i >= 0; i--) {
					const scope = ancestors[i]!
					const values = bindings.get(scope)
					if (values?.has(name)) return values.get(name) ?? undefined
					if (
						!constantsWithoutShadows(new Map([[name, name]]), [scope]).has(name)
					)
						return
				}
			}
			if (memberTypes.has(node.type)) {
				const handle = resolve(node.object, ancestors)
				const method = node.computed
					? resolveStringExpression(node.property, new Map())
					: getNodeName(node.property)
				if (handle && !handle.method && method)
					return { key: handle.key, method }
			}
		}
		walkAst(parsed, (node, ancestors) => {
			if (node.type === 'VariableDeclarator') {
				const scope = ancestors.findLast((ancestor) =>
					scopes.has(ancestor.type),
				)
				if (!scope) return
				const value =
					ancestors.at(-1)?.kind === 'const'
						? resolve(node.init, ancestors)
						: null
				let entries = bindings.get(scope)
				if (!entries) bindings.set(scope, (entries = new Map()))
				if (node.id?.type === 'Identifier') {
					const name = getNodeName(node.id)
					if (name) entries.set(name, value ?? null)
				} else if (node.id?.type === 'ObjectPattern') {
					for (const property of node.id.properties ?? []) {
						if (property.type !== 'ObjectProperty') continue
						const name = getNodeName(property.value as AstNode)
						if (!name) continue
						const method = property.computed
							? resolveStringExpression(property.key as AstNode, new Map())
							: getNodeName(property.key as AstNode)
						entries.set(
							name,
							value && !value.method && method
								? { key: value.key, method }
								: null,
						)
					}
				}
			}
			if (!callTypes.has(node.type)) return
			const use = resolve(node.callee, ancestors)
			if (!use?.method) return
			let operation = operations.get(use.key)
			if (!operation)
				operations.set(
					use.key,
					(operation = { hosts: new Set(), unsupported: false }),
				)
			if (use.method !== 'fetch') {
				operation.unsupported = true
				return
			}
			const host = literalRequestHost(
				node.arguments?.[0],
				constantsWithoutShadows(constants, ancestors),
				shadowedConstantNames(ancestors, node),
				moduleBindings,
			)
			if (host) operation.hosts.add(host)
		})
	})
	return operations
}
