import {
	type AstNode,
	getNodeName,
	listScannableModulePaths,
	parseModule,
	transparentExpressionTypes,
	walkAst,
} from '#worker/credentials/module-placeholder-scan.ts'
import type {
	PackageCodemod,
	PackageCodemodFinding,
	PackageCodemodTransformResult,
} from '../types.ts'
import {
	collectKodyAliases,
	isKodyObject,
} from './0017-detect-package-app-visitor-authority.ts'

const mcpToolsNamespaceCodemodId = '0023-mcp-tools-namespace'

const rewriteMessage =
	'Calls an MCP server tool directly on kody.mcp[server]; tools are now under $tools.'
const manualMessage =
	'Passes kody.mcp or one of its servers around as a value, so tool calls on it could not be followed. Call tools as kody.mcp[server].$tools[tool](args).'
const parseFailureMessage =
	'File references kody.mcp but could not be parsed; move tool calls to kody.mcp[server].$tools[tool](args) manually.'

const markdownFilePattern = /\.mdx?$/
const namespace = '.$tools'

type Positioned = AstNode & { start?: number; end?: number }

type FileClassification = {
	path: string
	/** Offsets where `.$tools` is inserted. */
	inserts: Array<number>
	needsManual: string | null
}

function isMember(node: AstNode | undefined) {
	return (
		node?.type === 'MemberExpression' ||
		node?.type === 'OptionalMemberExpression'
	)
}

function unwrap(node: AstNode | undefined): AstNode | undefined {
	let current = node
	while (current && transparentExpressionTypes.has(String(current.type))) {
		current = current.expression
	}
	return current
}

function staticName(member: AstNode) {
	if (member.computed !== true) {
		return member.property?.type === 'Identifier'
			? getNodeName(member.property)
			: null
	}
	return member.property?.type === 'StringLiteral'
		? getNodeName(member.property)
		: null
}

function patternNames(pattern: AstNode | undefined, names: Array<string>) {
	if (!pattern) return
	if (pattern.type === 'Identifier') {
		const name = getNodeName(pattern)
		if (name) names.push(name)
		return
	}
	walkAst(pattern, (node, ancestors) => {
		if (node.type !== 'Identifier') return
		const parent = ancestors.at(-1)
		// `{ key: local }` binds `local`, not `key`.
		if (
			parent?.type === 'ObjectProperty' &&
			parent.key === node &&
			parent.value !== node
		) {
			return
		}
		if (parent?.type === 'AssignmentPattern' && parent.right === node) return
		const name = getNodeName(node)
		if (name) names.push(name)
	})
}

/** How many times each name is bound anywhere in the module. */
function countBindings(program: AstNode) {
	const counts = new Map<string, number>()
	const add = (pattern: AstNode | undefined) => {
		const names: Array<string> = []
		patternNames(pattern, names)
		for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1)
	}
	walkAst(program, (node) => {
		switch (node.type) {
			case 'VariableDeclarator':
			case 'FunctionDeclaration':
			case 'ClassDeclaration':
				add(node.id)
				break
			case 'CatchClause':
				add((node as AstNode & { param?: AstNode }).param)
				break
			case 'ImportSpecifier':
			case 'ImportDefaultSpecifier':
			case 'ImportNamespaceSpecifier':
				add(node.local)
				break
		}
		if (
			node.type === 'FunctionDeclaration' ||
			node.type === 'FunctionExpression' ||
			node.type === 'ArrowFunctionExpression' ||
			node.type === 'ObjectMethod' ||
			node.type === 'ClassMethod' ||
			node.type === 'ClassPrivateMethod'
		) {
			for (const param of node.params ?? []) add(param)
		}
	})
	return counts
}

function classifyModule(
	path: string,
	parsed: AstNode,
): FileClassification | null {
	const program = (parsed.program ?? parsed) as AstNode
	const kodyAliases = collectKodyAliases(parsed.program?.body ?? [])
	const bindings = countBindings(program)
	const single = (name: string | null | undefined): name is string =>
		!!name && bindings.get(name) === 1
	const mcpNames = new Set<string>()
	const serverNames = new Set<string>()
	let manual = false

	const isMcp = (
		node: AstNode | undefined,
		ancestors: ReadonlyArray<AstNode>,
		usedIn: AstNode,
	): boolean => {
		const value = unwrap(node)
		if (!value) return false
		if (value.type === 'Identifier') {
			return mcpNames.has(getNodeName(value) ?? '')
		}
		return (
			isMember(value) &&
			staticName(value) === 'mcp' &&
			isKodyObject(unwrap(value.object), kodyAliases, ancestors, usedIn)
		)
	}
	const isServer = (
		node: AstNode | undefined,
		ancestors: ReadonlyArray<AstNode>,
		usedIn: AstNode,
	): boolean => {
		const value = unwrap(node)
		if (!value) return false
		if (value.type === 'Identifier') {
			return serverNames.has(getNodeName(value) ?? '')
		}
		return isMember(value) && isMcp(value.object, ancestors, usedIn)
	}

	// Local names for kody.mcp and for one server. Two rounds so a name
	// bound from another local name is found whatever the order.
	for (let round = 0; round < 2; round += 1) {
		walkAst(program, (node, ancestors) => {
			if (node.type !== 'VariableDeclarator' || !node.init) return
			const id = node.id
			if (id?.type === 'Identifier') {
				const name = getNodeName(id)
				const fromMcp = isMcp(node.init, ancestors, node)
				const fromServer = isServer(node.init, ancestors, node)
				if (!fromMcp && !fromServer) return
				if (!single(name)) {
					manual = true
					return
				}
				if (fromMcp) mcpNames.add(name)
				else serverNames.add(name)
				return
			}
			if (id?.type !== 'ObjectPattern') return
			const fromKody = isKodyObject(
				unwrap(node.init),
				kodyAliases,
				ancestors,
				node,
			)
			const fromMcp = isMcp(node.init, ancestors, node)
			if (isServer(node.init, ancestors, node)) {
				// `const { tool } = kody.mcp.server` binds tools directly.
				manual = true
				return
			}
			if (!fromKody && !fromMcp) return
			for (const property of id.properties ?? []) {
				const value = (property as AstNode & { value?: AstNode }).value
				if (property.type !== 'ObjectProperty' || property.computed === true) {
					if (fromMcp) manual = true
					continue
				}
				if (fromKody && getNodeName(property.key) !== 'mcp') continue
				const local = value?.type === 'Identifier' ? getNodeName(value) : null
				if (!single(local)) {
					manual = true
					continue
				}
				if (fromKody) mcpNames.add(local)
				else serverNames.add(local)
			}
		})
	}

	// A name assigned again may no longer hold kody.mcp or a server.
	const reassigned = new Set<string>()
	walkAst(program, (node) => {
		const target =
			node.type === 'AssignmentExpression'
				? node.left
				: node.type === 'UpdateExpression'
					? node.argument
					: node.type === 'ForInStatement' || node.type === 'ForOfStatement'
						? node.left
						: undefined
		const name = target?.type === 'Identifier' ? getNodeName(target) : null
		if (name && (mcpNames.has(name) || serverNames.has(name))) {
			reassigned.add(name)
		}
	})
	for (const name of reassigned) {
		mcpNames.delete(name)
		serverNames.delete(name)
		manual = true
	}

	const inserts = new Set<number>()
	const passesValue = (
		node: AstNode,
		ancestors: ReadonlyArray<AstNode>,
	): boolean => {
		let child = node
		for (let index = ancestors.length - 1; index >= 0; index -= 1) {
			const parent = ancestors[index]!
			if (transparentExpressionTypes.has(String(parent.type))) {
				child = parent
				continue
			}
			if (isMember(parent)) return parent.object !== child
			if (parent.type === 'VariableDeclarator') {
				// The binding itself, or a `const x = ...` followed above.
				if (parent.id === child) return false
				return (
					parent.id?.type !== 'Identifier' &&
					parent.id?.type !== 'ObjectPattern'
				)
			}
			if (
				parent.type === 'ObjectProperty' &&
				ancestors[index - 1]?.type === 'ObjectPattern'
			) {
				return false
			}
			if (
				parent.type === 'ObjectProperty' &&
				parent.key === child &&
				parent.computed !== true
			) {
				return false
			}
			if (
				parent.type === 'ImportSpecifier' ||
				parent.type === 'ExportSpecifier'
			) {
				return parent.type === 'ExportSpecifier'
			}
			return true
		}
		return false
	}

	walkAst(program, (node, ancestors) => {
		if (isMember(node)) {
			const parent = ancestors.at(-1)
			const isProperty =
				isMember(parent) && parent?.property === node && !parent.computed
			if (!isProperty && isServer(node.object, ancestors, node)) {
				const name = staticName(node)
				if (name == null || !name.startsWith('$')) {
					const end = (unwrap(node.object) as Positioned).end
					if (typeof end === 'number') inserts.add(end)
					else manual = true
				}
			}
		}
		// kody.mcp, a server, or a local name for either, used as a value.
		const tracked =
			node.type === 'Identifier'
				? mcpNames.has(getNodeName(node) ?? '') ||
					serverNames.has(getNodeName(node) ?? '')
				: isMember(node) &&
					(isMcp(node, ancestors, node) || isServer(node, ancestors, node))
		if (!tracked) return
		const parent = ancestors.at(-1)
		if (
			node.type === 'Identifier' &&
			isMember(parent) &&
			parent?.property === node &&
			parent.computed !== true
		) {
			return
		}
		if (passesValue(node, ancestors)) manual = true
	})

	if (inserts.size === 0 && !manual) return null
	return {
		path,
		inserts: [...inserts],
		needsManual: manual ? manualMessage : null,
	}
}

// `kody.mcp.server.tool` and `kody.mcp["server"].tool` in prose and examples.
const markdownDirectCallPattern =
	/(\bkody\.mcp(?:\.[A-Za-z_][\w-]*|\[(?:"[^"\n]+"|'[^'\n]+'|[A-Za-z_]\w*)\]))(?=(?:\?\.|\.)[A-Za-z_]\w*\s*\(|\[)/g

function classifyMarkdown(
	path: string,
	source: string,
): FileClassification | null {
	const inserts: Array<number> = []
	for (const match of source.matchAll(markdownDirectCallPattern)) {
		inserts.push(match.index + match[1]!.length)
	}
	return inserts.length > 0 ? { path, inserts, needsManual: null } : null
}

async function classifyFiles(files: Record<string, string>) {
	const classifications: Array<FileClassification> = []
	const modulePaths = new Set(await listScannableModulePaths(files))
	for (const [path, source] of Object.entries(files)) {
		if (!source.includes('mcp')) continue
		if (markdownFilePattern.test(path)) {
			const classification = classifyMarkdown(path, source)
			if (classification) classifications.push(classification)
			continue
		}
		if (!modulePaths.has(path)) continue
		const parsed = await parseModule(source, path)
		if (!parsed) {
			if (/\bkody\s*(?:\?\.|\.)\s*mcp\b/u.test(source)) {
				classifications.push({
					path,
					inserts: [],
					needsManual: parseFailureMessage,
				})
			}
			continue
		}
		const classification = classifyModule(path, parsed)
		if (classification) classifications.push(classification)
	}
	return classifications.sort((left, right) =>
		left.path.localeCompare(right.path),
	)
}

async function detect(
	files: Record<string, string>,
): Promise<Array<PackageCodemodFinding>> {
	return (await classifyFiles(files)).map((classification) => ({
		path: classification.path,
		message: classification.needsManual ?? rewriteMessage,
	}))
}

async function transform(
	files: Record<string, string>,
): Promise<PackageCodemodTransformResult> {
	const nextFiles = { ...files }
	const changedPaths: Array<string> = []
	const needsManual: Array<PackageCodemodFinding> = []
	for (const classification of await classifyFiles(files)) {
		let source = files[classification.path]!
		for (const offset of [...classification.inserts].sort((a, b) => b - a)) {
			source = source.slice(0, offset) + namespace + source.slice(offset)
		}
		if (source !== files[classification.path]) {
			nextFiles[classification.path] = source
			changedPaths.push(classification.path)
		}
		if (classification.needsManual) {
			needsManual.push({
				path: classification.path,
				message: classification.needsManual,
			})
		}
	}
	return {
		files: nextFiles,
		changed: changedPaths.length > 0,
		changedPaths,
		needsManual,
	}
}

/** Move direct `kody.mcp[server].tool()` calls under `$tools`. */
export const mcpToolsNamespaceCodemod = {
	id: mcpToolsNamespaceCodemodId,
	description:
		'Rewrite direct MCP server tool calls (kody.mcp.server.tool(), kody.mcp["server"].tool(), and local names bound to kody.mcp or a server) to kody.mcp[server].$tools.tool(); flag files that pass kody.mcp or a server around as a value for manual review.',
	detect,
	transform,
} satisfies PackageCodemod
