import {
	type AstNode,
	forEachScannableModule,
	getNodeName,
	walkAst,
} from './module-placeholder-scan.ts'

async function readRewriteModule(path: string, source: string) {
	let result: { shape: string; keys: Array<string> } | undefined
	await forEachScannableModule({ [path]: source }, (_path, ast) => {
		if (!ast) return
		const imports = new Map<string, AstNode>()
		const identifiers = new Map<string, number>()
		const requests = new Map<
			string,
			Array<{ argument: AstNode; callee: AstNode }>
		>()
		walkAst(ast, (node) => {
			if (node.type === 'Identifier') {
				const name = getNodeName(node)!
				identifiers.set(name, (identifiers.get(name) ?? 0) + 1)
			}
			if (
				node.type === 'ImportDeclaration' &&
				getNodeName(node.source) === 'kody:runtime' &&
				node['importKind'] !== 'type'
			) {
				for (const specifier of node.specifiers ?? []) {
					if (
						specifier.type === 'ImportSpecifier' &&
						specifier['importKind'] !== 'type' &&
						getNodeName(specifier.imported) === 'credential' &&
						specifier.local?.type === 'Identifier'
					)
						imports.set(getNodeName(specifier.local)!, specifier)
				}
			}
			if (node.type !== 'CallExpression') return
			const fetch = node.callee
			if (
				fetch?.type !== 'MemberExpression' ||
				fetch.computed ||
				getNodeName(fetch.property) !== 'fetch' ||
				fetch.object?.type !== 'AwaitExpression'
			)
				return
			const open = fetch.object.argument
			const callee = open?.callee
			const [argument] = open?.arguments ?? []
			if (
				open?.type !== 'CallExpression' ||
				callee?.type !== 'Identifier' ||
				open.arguments?.length !== 1 ||
				argument?.type !== 'StringLiteral'
			)
				return
			const name = getNodeName(callee)!
			const sites = requests.get(name) ?? []
			sites.push({ argument, callee })
			requests.set(name, sites)
		})
		const remove = new Set<AstNode>()
		const replace = new Map<AstNode, 'name' | 'key'>()
		const sites: Array<AstNode> = []
		for (const [name, specifier] of imports) {
			const calls = requests.get(name)
			if (!calls?.length) continue
			const importUses = name === 'credential' ? 2 : 1
			if (identifiers.get(name) !== importUses + calls.length) continue
			remove.add(specifier)
			for (const { argument, callee } of calls) {
				sites.push(argument)
				replace.set(argument, 'key')
				replace.set(callee, 'name')
			}
		}
		const keys = sites
			.sort((left, right) => Number(left.start) - Number(right.start))
			.map((node) => getNodeName(node)!)
		const omit = new Set([
			'start',
			'end',
			'loc',
			'range',
			'extra',
			'comments',
			'leadingComments',
			'trailingComments',
			'innerComments',
			'tokens',
		])
		function normalize(value: unknown): unknown {
			if (!value || typeof value !== 'object') return value
			if (Array.isArray(value))
				return value.filter((entry) => !remove.has(entry)).map(normalize)
			const node = value as AstNode
			const role = replace.get(node)
			if (role) return { credentialMigration: role }
			if (node.type === 'Program') {
				return normalizeRecord(node, {
					body: (node['body'] as Array<AstNode>).filter(
						(statement) =>
							statement.type !== 'ImportDeclaration' ||
							!statement.specifiers?.length ||
							!statement.specifiers.every((specifier) => remove.has(specifier)),
					),
				})
			}
			return normalizeRecord(node)
		}
		function normalizeRecord(
			node: AstNode,
			overrides: Record<string, unknown> = {},
		) {
			return Object.fromEntries(
				Object.keys(node)
					.filter((key) => !omit.has(key))
					.sort()
					.map((key) => [
						key,
						normalize(
							Object.hasOwn(overrides, key) ? overrides[key] : node[key],
						),
					]),
			)
		}
		result = { shape: JSON.stringify(normalize(ast)), keys }
	})
	return result
}

export async function matchLegacyMigrationSiteRewrites(input: {
	expected: Record<string, string>
	actual: Record<string, string>
	rewrittenPaths: ReadonlySet<string>
}) {
	const { expected, actual } = input
	const needs = new Map<string, string>()
	for (const path of new Set([
		...Object.keys(expected),
		...Object.keys(actual),
	])) {
		if (path === 'package.json') continue
		const before = expected[path]
		const after = actual[path]
		if (!input.rewrittenPaths.has(path)) {
			if (before !== after) return null
			continue
		}
		if (before === undefined || after === undefined) return null
		const old = await readRewriteModule(path, before)
		const next = before === after ? old : await readRewriteModule(path, after)
		if (!old || !next || old.shape !== next.shape || !old.keys.length)
			return null
		for (const [index, name] of old.keys.entries()) {
			const key = next.keys[index]
			if (!key || (needs.has(name) && needs.get(name) !== key)) return null
			needs.set(name, key)
		}
	}
	return needs
}
