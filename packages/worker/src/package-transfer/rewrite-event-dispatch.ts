import { parseModuleSource, type ModuleAstNode } from '#worker/module-source.ts'
import { normalizePackageSubscriptionTopic } from '#worker/package-runtime/subscription-artifacts.ts'

type TopicEdit = { start: number; end: number; topic: string }

export class UnverifiedTransferEventDispatch extends Error {
	constructor() {
		super(
			'Could not verify dispatch of the required destination topics. Use direct events.dispatch calls with literal topics in the published emitter release.',
		)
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
	let root: unknown
	try {
		root = await parseModuleSource(source, { filePath })
	} catch {
		throw new UnverifiedTransferEventDispatch()
	}
	const nodes: Array<ModuleAstNode> = []
	const pending = [root]
	while (pending.length) {
		const value = pending.pop()
		if (Array.isArray(value)) {
			for (const item of value) pending.push(item)
			continue
		}
		const node = ast(value)
		if (!node) continue
		nodes.push(node)
		for (const child of Object.values(node)) pending.push(child)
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
