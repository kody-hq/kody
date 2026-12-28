import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import {
	isPlainJavaScriptModule,
	loadModuleSourceParser,
	parseModuleSource,
	type ModuleAstNode,
} from '#worker/module-source.ts'
import {
	resolveRelativeModulePath,
	resolveWorkspaceSourceFilePath,
} from './module-graph-paths.ts'

/**
 * Best-effort static discovery of a module's runtime export names, used by
 * the metered static-import proxy to know which named exports to wrap.
 * Missing a name is safe: the proxy keeps `export * from` as a passthrough,
 * so an undiscovered export remains available — it is just not metered. Because of
 * that, this collector prefers precision over completeness: type-only
 * exports are skipped and anything unparseable is simply omitted.
 */

const identifierNamePattern = /^[A-Za-z$_][A-Za-z0-9$_]*$/

function getModuleExportName(node: unknown): string | null {
	if (!node || typeof node !== 'object') return null
	const candidate = node as { name?: unknown; value?: unknown }
	if (typeof candidate.name === 'string') return candidate.name
	if (typeof candidate.value === 'string') return candidate.value
	return null
}

function collectPatternBoundNames(node: unknown, names: Set<string>) {
	if (!node || typeof node !== 'object') return
	const typedNode = node as ModuleAstNode
	switch (typedNode.type) {
		case 'Identifier': {
			const name = getModuleExportName(typedNode)
			if (name) names.add(name)
			return
		}
		case 'ObjectPattern': {
			const properties = (typedNode as { properties?: unknown }).properties
			if (!Array.isArray(properties)) return
			for (const property of properties) {
				if (!property || typeof property !== 'object') continue
				const typedProperty = property as ModuleAstNode
				if (typedProperty.type === 'RestElement') {
					collectPatternBoundNames(
						(typedProperty as { argument?: unknown }).argument,
						names,
					)
					continue
				}
				collectPatternBoundNames(
					(typedProperty as { value?: unknown }).value,
					names,
				)
			}
			return
		}
		case 'ArrayPattern': {
			const elements = (typedNode as { elements?: unknown }).elements
			if (!Array.isArray(elements)) return
			for (const element of elements) {
				collectPatternBoundNames(element, names)
			}
			return
		}
		case 'AssignmentPattern': {
			collectPatternBoundNames((typedNode as { left?: unknown }).left, names)
			return
		}
		case 'RestElement': {
			collectPatternBoundNames(
				(typedNode as { argument?: unknown }).argument,
				names,
			)
			return
		}
		default:
			return
	}
}

function isRuntimeExportDeclaration(declaration: ModuleAstNode) {
	if ((declaration as { declare?: unknown }).declare === true) return false
	return (
		declaration.type !== 'TSInterfaceDeclaration' &&
		declaration.type !== 'TSTypeAliasDeclaration' &&
		declaration.type !== 'TSDeclareFunction'
	)
}

/**
 * Top-level names bound only as types (interfaces, type aliases, ambient
 * declarations, type imports). TypeScript erases local re-exports of them, so
 * `export { Shape as default }` of an interface is not a runtime export.
 */
function collectTypeOnlyLocalNames(body: Array<unknown>) {
	const typeNames = new Set<string>()
	const valueNames = new Set<string>()
	for (const statement of body) {
		if (!statement || typeof statement !== 'object') continue
		const node = statement as ModuleAstNode & {
			declaration?: ModuleAstNode | null
			specifiers?: Array<ModuleAstNode>
			importKind?: unknown
		}
		if (node.type === 'ImportDeclaration') {
			for (const specifier of node.specifiers ?? []) {
				const name = getModuleExportName(
					(specifier as { local?: unknown }).local,
				)
				if (!name) continue
				const isTypeImport =
					node.importKind === 'type' ||
					(specifier as { importKind?: unknown }).importKind === 'type'
				;(isTypeImport ? typeNames : valueNames).add(name)
			}
			continue
		}
		const declaration =
			node.type === 'ExportNamedDeclaration' ||
			node.type === 'ExportDefaultDeclaration'
				? node.declaration
				: node
		if (!declaration || typeof declaration !== 'object') continue
		const bindings = isRuntimeExportDeclaration(declaration)
			? valueNames
			: typeNames
		if (declaration.type === 'VariableDeclaration') {
			const declarators = (declaration as { declarations?: unknown })
				.declarations
			if (!Array.isArray(declarators)) continue
			for (const declarator of declarators) {
				collectPatternBoundNames((declarator as { id?: unknown })?.id, bindings)
			}
			continue
		}
		const declaredName = getModuleExportName(
			(declaration as { id?: unknown }).id,
		)
		if (declaredName) bindings.add(declaredName)
	}
	for (const name of valueNames) typeNames.delete(name)
	return typeNames
}

type JsToken = ReturnType<
	ReturnType<
		Awaited<ReturnType<typeof loadModuleSourceParser>>['tokenizeJavaScript']
	>['getToken']
> & { value?: unknown }

function tokenExportName(token: JsToken): string | null {
	if (token.type.label === 'name' || token.type.label === 'string') {
		return typeof token.value === 'string' ? token.value : null
	}
	if (token.type.keyword != null) return token.type.keyword
	return null
}

/**
 * Streaming export scanner for compiled JS modules (`.js`/`.mjs`/`.cjs`):
 * avoids allocating a full Babel AST for multi-megabyte linked dependency
 * artifacts while collecting every top-level runtime export name.
 */
async function collectPlainJavaScriptOwnExports(source: string): Promise<{
	names: Set<string>
	starSpecifiers: Array<string>
} | null> {
	const { tokenizeJavaScript } = await loadModuleSourceParser()
	const names = new Set<string>()
	const starSpecifiers: Array<string> = []
	const lexer = tokenizeJavaScript(source, {
		ecmaVersion: 'latest',
		sourceType: 'module',
		locations: false,
	}) as ReturnType<typeof tokenizeJavaScript> & { exprAllowed?: boolean }
	let forAwaitStage: 0 | 1 | 2 = 0
	let forAwaitParenDepth = 0
	const readRawToken = (): JsToken => {
		const tok = lexer.getToken() as JsToken
		const lbl = tok.type.label
		if (forAwaitParenDepth > 0) {
			if (lbl === '(') forAwaitParenDepth += 1
			else if (lbl === ')') {
				forAwaitParenDepth -= 1
				if (forAwaitParenDepth === 0) {
					lexer.exprAllowed = true
				}
			}
		} else if (lbl === 'for') {
			forAwaitStage = 1
		} else if (forAwaitStage === 1 && lbl === 'name' && tok.value === 'await') {
			forAwaitStage = 2
		} else if (forAwaitStage === 2 && lbl === '(') {
			forAwaitStage = 0
			forAwaitParenDepth = 1
		} else {
			forAwaitStage = 0
		}
		return tok
	}
	const pending: Array<JsToken> = []
	const next = (): JsToken => pending.shift() ?? readRawToken()
	const peek = (offset: number): JsToken => {
		while (pending.length <= offset) {
			pending.push(readRawToken())
		}
		return pending[offset]!
	}

	function consumePatternNames(first: JsToken) {
		if (first.type.label === 'name' && typeof first.value === 'string') {
			names.add(first.value)
			return
		}
		if (first.type.label === '{') {
			let tok = next()
			while (tok.type.label !== '}' && tok.type.label !== 'eof') {
				if (tok.type.label === '...') {
					consumePatternNames(next())
				} else if (tok.type.label === '[') {
					skipExpressionUntil(']')
					if (peek(0).type.label === ']') next()
					if (peek(0).type.label === ':') {
						next()
						consumePatternNames(next())
					}
					if (peek(0).type.label === '=') {
						next()
						skipExpressionUntil(',', '}')
					}
				} else {
					const afterKey = peek(0)
					if (afterKey.type.label === ':') {
						next()
						consumePatternNames(next())
					} else if (
						tok.type.label === 'name' &&
						typeof tok.value === 'string'
					) {
						names.add(tok.value)
					}
					if (peek(0).type.label === '=') {
						next()
						skipExpressionUntil(',', '}')
					}
				}
				tok = next()
				if (tok.type.label === ',') tok = next()
			}
			return
		}
		if (first.type.label === '[') {
			let tok = next()
			while (tok.type.label !== ']' && tok.type.label !== 'eof') {
				if (tok.type.label === ',') {
					tok = next()
					continue
				}
				if (tok.type.label === '...') {
					consumePatternNames(next())
				} else {
					consumePatternNames(tok)
					if (peek(0).type.label === '=') {
						next()
						skipExpressionUntil(',', ']')
					}
				}
				tok = next()
				if (tok.type.label === ',') tok = next()
			}
		}
	}

	function skipExpressionUntil(...stops: Array<string>) {
		let paren = 0
		let bracket = 0
		let brace = 0
		while (true) {
			const tok = peek(0)
			const lbl = tok.type.label
			if (lbl === 'eof') return
			if (
				paren === 0 &&
				bracket === 0 &&
				brace === 0 &&
				(stops.includes(lbl) || lbl === ';')
			) {
				return
			}
			next()
			if (lbl === '(') paren += 1
			else if (lbl === ')') paren -= 1
			else if (lbl === '[') bracket += 1
			else if (lbl === ']') bracket -= 1
			else if (lbl === '{' || lbl === '${') brace += 1
			else if (lbl === '}') brace -= 1
		}
	}

	try {
		let braceDepth = 0
		let previous: JsToken | undefined
		let token = next()
		while (token.type.label !== 'eof') {
			const lbl = token.type.label
			const isProperty =
				previous != null &&
				(previous.type.label === '.' || previous.type.label === '?.')
			if (braceDepth === 0 && !isProperty && lbl === 'export') {
				const first = peek(0)
				const firstLbl = first.type.label
				if (firstLbl === 'default') {
					next()
					names.add('default')
				} else if (firstLbl === '*') {
					next()
					if (peek(0).type.label === 'name' && peek(0).value === 'as') {
						next()
						const nsName = tokenExportName(next())
						if (nsName) names.add(nsName)
					} else if (
						peek(0).type.label === 'name' &&
						peek(0).value === 'from'
					) {
						next()
						const spec = next()
						if (
							spec.type.label === 'string' &&
							typeof spec.value === 'string'
						) {
							starSpecifiers.push(spec.value)
						}
					}
				} else if (firstLbl === '{') {
					next()
					let tok = next()
					while (tok.type.label !== '}' && tok.type.label !== 'eof') {
						const localName = tokenExportName(tok)
						tok = next()
						if (tok.type.label === 'name' && tok.value === 'as') {
							const exportedName = tokenExportName(next())
							if (exportedName) names.add(exportedName)
							tok = next()
						} else if (localName) {
							names.add(localName)
						}
						if (tok.type.label === ',') tok = next()
					}
				} else if (
					firstLbl === 'function' ||
					(firstLbl === 'name' &&
						first.value === 'async' &&
						peek(1).type.label === 'function')
				) {
					if (firstLbl === 'name') next()
					next() // consume 'function'
					if (peek(0).type.label === '*') next()
					const id = peek(0)
					if (id.type.label === 'name' && typeof id.value === 'string') {
						next()
						names.add(id.value)
					}
				} else if (firstLbl === 'class') {
					next()
					const id = peek(0)
					if (id.type.label === 'name' && typeof id.value === 'string') {
						next()
						names.add(id.value)
					}
				} else if (
					firstLbl === 'var' ||
					firstLbl === 'const' ||
					(firstLbl === 'name' && first.value === 'let')
				) {
					next()
					while (true) {
						const pat = next()
						if (pat.type.label === 'eof') break
						consumePatternNames(pat)
						if (peek(0).type.label === '=') {
							next()
							skipExpressionUntil(
								',',
								'export',
								'import',
								'function',
								'class',
								'var',
								'const',
							)
						}
						if (peek(0).type.label === ',') {
							next()
							continue
						}
						break
					}
				}
			} else if (lbl === '{' || lbl === '${') {
				braceDepth += 1
			} else if (lbl === '}' && braceDepth > 0) {
				braceDepth -= 1
			}
			previous = token
			token = next()
		}
		return { names, starSpecifiers }
	} catch (error) {
		reportHandledError('collect-own-exports-parse', error)
		return null
	}
}

async function collectOwnExports(
	source: string,
	modulePath?: string,
): Promise<{
	names: Set<string>
	starSpecifiers: Array<string>
} | null> {
	if (modulePath && isPlainJavaScriptModule(modulePath)) {
		return await collectPlainJavaScriptOwnExports(source)
	}
	let program: unknown
	try {
		program = await parseModuleSource(source, { filePath: modulePath })
	} catch (error) {
		reportHandledError('collect-own-exports-parse', error)
		return null
	}
	const names = new Set<string>()
	const starSpecifiers: Array<string> = []
	const programNode = (program as { program?: { body?: unknown } }).program
	const body = programNode?.body
	if (!Array.isArray(body)) return { names, starSpecifiers }
	const typeOnlyLocalNames = collectTypeOnlyLocalNames(body)
	for (const statement of body) {
		if (!statement || typeof statement !== 'object') continue
		const typedStatement = statement as ModuleAstNode & {
			declaration?: ModuleAstNode
			specifiers?: Array<ModuleAstNode>
			source?: { value?: unknown }
			exportKind?: unknown
		}
		if (typedStatement.type === 'ExportAllDeclaration') {
			if (typedStatement.exportKind === 'type') continue
			// `export * as ns from ...` re-exports a single namespace binding,
			// not the target's names (Babel usually models it as an
			// ExportNamespaceSpecifier, but guard the ExportAllDeclaration
			// shape too).
			const namespaceName = getModuleExportName(
				(typedStatement as { exported?: unknown }).exported,
			)
			if (namespaceName) {
				names.add(namespaceName)
				continue
			}
			const starSource = typedStatement.source?.value
			if (typeof starSource === 'string') starSpecifiers.push(starSource)
			continue
		}
		if (typedStatement.type === 'ExportDefaultDeclaration') {
			const declaration = typedStatement.declaration
			if (!declaration || isRuntimeExportDeclaration(declaration)) {
				names.add('default')
			}
			continue
		}
		if (typedStatement.type !== 'ExportNamedDeclaration') continue
		if (typedStatement.exportKind === 'type') continue
		const declaration = typedStatement.declaration
		if (declaration && isRuntimeExportDeclaration(declaration)) {
			if (declaration.type === 'VariableDeclaration') {
				const declarators = (declaration as { declarations?: unknown })
					.declarations
				if (Array.isArray(declarators)) {
					for (const declarator of declarators) {
						collectPatternBoundNames(
							(declarator as { id?: unknown })?.id,
							names,
						)
					}
				}
			} else {
				const declaredName = getModuleExportName(
					(declaration as { id?: unknown }).id,
				)
				if (declaredName) names.add(declaredName)
			}
		}
		if (Array.isArray(typedStatement.specifiers)) {
			for (const specifier of typedStatement.specifiers) {
				if (!specifier || typeof specifier !== 'object') continue
				if ((specifier as { exportKind?: unknown }).exportKind === 'type') {
					continue
				}
				const localName = getModuleExportName(
					(specifier as { local?: unknown }).local,
				)
				if (
					!typedStatement.source &&
					localName &&
					typeOnlyLocalNames.has(localName)
				) {
					continue
				}
				const exportedName = getModuleExportName(
					(specifier as { exported?: unknown }).exported,
				)
				if (exportedName) names.add(exportedName)
			}
		}
	}
	return { names, starSpecifiers }
}

/**
 * Whether `source` declares its own runtime `default` export (`export *`
 * never forwards one). Returns `null` when the source does not parse so
 * callers can leave the verdict to the bundler.
 */
export async function moduleSourceDeclaresDefaultExport(
	source: string,
): Promise<boolean | null> {
	const collected = await collectOwnExports(source)
	return collected ? collected.names.has('default') : null
}

/**
 * Collects the runtime export names of `modulePath` within `files`, following
 * relative `export * from` chains that resolve inside the same file map.
 * Star re-exports that leave the map (bare npm specifiers, unresolved paths)
 * are ignored — their names remain reachable through the proxy's own
 * `export * from` passthrough. Returns names excluding `default` and any
 * name that is not a plain ASCII identifier (those also fall back to the
 * unmetered passthrough).
 */
export async function collectModuleExportNames(input: {
	files: Record<string, string>
	modulePath: string
}): Promise<Array<string>> {
	const names = new Set<string>()
	const visited = new Set<string>()
	const queue: Array<string> = [input.modulePath]
	while (queue.length > 0) {
		const modulePath = queue.shift()
		if (!modulePath || visited.has(modulePath)) continue
		visited.add(modulePath)
		const source = input.files[modulePath]
		if (typeof source !== 'string') continue
		const collected = await collectOwnExports(source, modulePath)
		if (!collected) continue
		for (const name of collected.names) names.add(name)
		for (const starSpecifier of collected.starSpecifiers) {
			const resolvedPath = resolveRelativeModulePath(modulePath, starSpecifier)
			if (!resolvedPath) continue
			const resolvedFilePath = resolveWorkspaceSourceFilePath({
				files: input.files,
				path: resolvedPath,
			})
			if (resolvedFilePath) queue.push(resolvedFilePath)
		}
	}
	names.delete('default')
	// Codepoint sort keeps generated proxy content (and therefore bundle
	// cache digests) deterministic across ICU locale data.
	return [...names].filter((name) => identifierNamePattern.test(name)).sort()
}
