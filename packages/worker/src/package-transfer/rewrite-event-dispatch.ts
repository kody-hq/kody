import { parseModuleSource, type ModuleAstNode } from '#worker/module-source.ts'
import { normalizePackageSubscriptionTopic } from '#worker/package-runtime/subscription-artifacts.ts'

type TopicEdit = { start: number; end: number; topic: string }

const maxDispatchSourceLength = 128 * 1024
const maxDispatchAstNodes = 20_000
const buildOutputFolder = /(?:^|\/)(?:dist|_assets)\//iu
const minifiedScript = /\.min\.[cm]?jsx?$/iu
const bundleHash = /[-.]([a-z\d_]{8,})\.[cm]?jsx?$/iu

function isGeneratedScript(filePath: string) {
	if (buildOutputFolder.test(filePath) || minifiedScript.test(filePath))
		return true
	const hash = bundleHash.exec(filePath)?.[1]
	return (
		hash !== undefined &&
		(/^[A-Z\d_]+$/u.test(hash) ||
			/^[a-f\d]+$/iu.test(hash) ||
			(/[A-Z]/u.test(hash) && /\d/u.test(hash)))
	)
}

export class UnverifiedTransferEventDispatch extends Error {
	constructor(
		message = 'Could not verify dispatch of the required destination topics. Use direct events.dispatch calls with literal topics in the published emitter release.',
	) {
		super(message)
	}
}

function ast(value: unknown): ModuleAstNode | undefined {
	if (
		value &&
		typeof value === 'object' &&
		'type' in value &&
		typeof value.type === 'string'
	)
		return value as ModuleAstNode
}

function literalText(node: ModuleAstNode | undefined) {
	if (node?.type === 'StringLiteral' && typeof node.value === 'string')
		return node.value
	if (
		node?.type === 'TemplateLiteral' &&
		Array.isArray(node.expressions) &&
		node.expressions.length === 0 &&
		Array.isArray(node.quasis)
	) {
		const value = ast(node.quasis[0])?.value as { cooked?: unknown } | undefined
		if (typeof value?.cooked === 'string') return value.cooked
	}
}

export async function collectEventDispatchEdits(
	source: string,
	filePath: string,
	topics: ReadonlyMap<string, string>,
	verified: Set<string>,
): Promise<Array<TopicEdit>> {
	if (isGeneratedScript(filePath)) {
		const decoded = source.replace(
			/\\(?:x([a-f\d]{2})|u([a-f\d]{4})|u\{([a-f\d]{1,6})\}|\r?\n|([^\r\n]))/giu,
			(escape, hex, unicode, codePoint, char) => {
				if (char) return char
				const value = hex ?? unicode ?? codePoint
				if (value === undefined) return ''
				const number = Number.parseInt(value, 16)
				return number <= 0x10ffff ? String.fromCodePoint(number) : escape
			},
		)
		for (const topic of topics.keys()) {
			if (source.includes(topic) || decoded.includes(topic))
				throw new UnverifiedTransferEventDispatch(
					`Generated output "${filePath}" contains a repointed dispatch topic. Remove or regenerate it before transferring.`,
				)
		}
		if (
			decoded.includes('kody:runtime') ||
			/\bevents\s*(?:(?:\?\.|\.)\s*dispatch\b|(?:\?\.\s*)?\[\s*(['"`])dispatch\1\s*\])/u.test(
				decoded,
			)
		)
			throw new UnverifiedTransferEventDispatch(
				`Generated output "${filePath}" may dispatch an unverifiable topic. Remove or regenerate it before transferring.`,
			)
		return []
	}
	if (source.length > maxDispatchSourceLength)
		throw new UnverifiedTransferEventDispatch(
			'Could not verify dispatch: an emitter source file exceeds the 128 Ki code unit scan limit.',
		)
	let root: unknown
	try {
		root = await parseModuleSource(source, { filePath })
	} catch {
		throw new UnverifiedTransferEventDispatch()
	}
	const nodes: Array<ModuleAstNode> = []
	const pending = [{ value: root, erased: false }]
	let visited = 0
	while (pending.length) {
		const { value, erased } = pending.pop()!
		if (Array.isArray(value)) {
			for (const item of value) pending.push({ value: item, erased })
			continue
		}
		const node = ast(value)
		if (!node) continue
		if (++visited > maxDispatchAstNodes)
			throw new UnverifiedTransferEventDispatch(
				'Could not verify dispatch: an emitter source file exceeds the 20,000 syntax node scan limit.',
			)
		const typeOnly =
			erased ||
			(node.type.startsWith('TSType') && node.type !== 'TSTypeAssertion') ||
			node.type === 'TSInterfaceDeclaration' ||
			node.type === 'TSInterfaceBody' ||
			node.type === 'TSExpressionWithTypeArguments'
		if (!typeOnly) nodes.push(node)
		for (const child of Object.values(node))
			pending.push({ value: child, erased: typeOnly })
	}
	const bindings = new Set<string>()
	const verifiedUses = new Set<ModuleAstNode>()
	const runtimeSources = new Set<ModuleAstNode>()
	const edits: Array<TopicEdit> = []
	for (const node of nodes) {
		const module = ast(node.source)
		if (node.type !== 'ImportDeclaration' || module?.value !== 'kody:runtime')
			continue
		runtimeSources.add(module)
		if (node.importKind === 'type') continue
		for (const specifier of node.specifiers as Array<ModuleAstNode>) {
			const imported = ast(specifier.imported)
			if (specifier.type === 'ImportNamespaceSpecifier')
				throw new UnverifiedTransferEventDispatch()
			if (
				!imported ||
				(imported.name !== 'events' && imported.value !== 'events')
			)
				continue
			const binding = ast(specifier.local)!
			bindings.add(String(binding.name))
			verifiedUses.add(binding)
			verifiedUses.add(imported)
		}
	}
	if (
		nodes.some(
			(node) =>
				literalText(node) === 'kody:runtime' && !runtimeSources.has(node),
		)
	)
		throw new UnverifiedTransferEventDispatch()
	for (const node of nodes) {
		if (
			(node.type === 'ObjectProperty' || node.type === 'ObjectMethod') &&
			!node.computed &&
			!node.shorthand
		) {
			const key = ast(node.key)
			if (key) verifiedUses.add(key)
		}
		const safeUse =
			node.type === 'IfStatement' || node.type === 'ConditionalExpression'
				? ast(node.test)
				: (node.type === 'MemberExpression' ||
							node.type === 'OptionalMemberExpression') &&
					  !node.computed
					? ast(node.property)
					: undefined
		if (safeUse) verifiedUses.add(safeUse)
		if (node.type !== 'CallExpression') continue
		const callee = ast(node.callee)
		const receiver = ast(callee?.object)
		if (
			callee?.type !== 'MemberExpression' ||
			callee.computed ||
			receiver?.type !== 'Identifier' ||
			!bindings.has(String(receiver.name)) ||
			ast(callee.property)?.name !== 'dispatch'
		)
			continue
		const argument = ast((node.arguments as Array<unknown>)[0])
		const properties = argument?.properties
		if (
			argument?.type !== 'ObjectExpression' ||
			!Array.isArray(properties) ||
			properties.some(
				(property) =>
					ast(property)?.type === 'SpreadElement' || ast(property)?.computed,
			)
		)
			throw new UnverifiedTransferEventDispatch()
		const topicProperties = properties.filter((property) => {
			const key = ast(ast(property)?.key)
			return key?.name === 'topic' || key?.value === 'topic'
		})
		const literal = ast(ast(topicProperties[0])?.value)
		const oldTopic = literalText(literal)
		if (
			topicProperties.length !== 1 ||
			oldTopic === undefined ||
			typeof literal?.start !== 'number' ||
			typeof literal.end !== 'number'
		)
			throw new UnverifiedTransferEventDispatch()
		verifiedUses.add(receiver)
		const topic = topics.get(normalizePackageSubscriptionTopic(oldTopic))
		if (!topic) continue
		verified.add(topic)
		edits.push({ start: literal.start, end: literal.end, topic })
	}
	if (
		nodes.some(
			(node) =>
				node.type === 'Identifier' &&
				bindings.has(String(node.name)) &&
				!verifiedUses.has(node),
		)
	)
		throw new UnverifiedTransferEventDispatch()
	return edits
}
