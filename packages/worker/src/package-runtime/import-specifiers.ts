import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Effect from 'effect/Effect'
import {
	describeModuleSourceParseError,
	loadModuleSourceParser,
	moduleSourceParserPlugins,
	parseModuleSource,
	type ModuleAstNode,
} from '#worker/module-source.ts'

export type LiteralImportNode = {
	start: number
	end: number
	specifier: string
	kind: 'dynamic' | 'static'
}

export type DynamicImportExpressionNode = {
	start: number
	end: number
	sourceStart: number
	sourceEnd: number
	literalSpecifier: string | null
}

export type CollectedModuleImportNodes = {
	literalImports: Array<LiteralImportNode>
	dynamicImportExpressions: Array<DynamicImportExpressionNode>
}

/**
 * Request-scoped cache of one AST pass per source string. Keys are the source
 * text (with an optional type-only prefix) so reachability and rewrite share
 * the same parse without denormalizing package data.
 */
export type ModuleImportNodesCache = Map<string, CollectedModuleImportNodes>

function readLiteralStringNode(
	node: unknown,
): { start: number; end: number; specifier: string } | null {
	if (node == null || typeof node !== 'object') return null
	if (!('type' in node)) return null
	const typedNode = node as {
		type?: string
		value?: unknown
		start?: number
		end?: number
		extra?: { rawValue?: unknown }
	}
	const literalValue =
		typeof typedNode.value === 'string'
			? typedNode.value
			: typeof typedNode.extra?.rawValue === 'string'
				? typedNode.extra.rawValue
				: null
	if (
		(typedNode.type === 'Literal' || typedNode.type === 'StringLiteral') &&
		typeof literalValue === 'string' &&
		typeof typedNode.start === 'number' &&
		typeof typedNode.end === 'number'
	) {
		return {
			start: typedNode.start,
			end: typedNode.end,
			specifier: literalValue,
		}
	}
	return null
}

function hasOnlyTypeSpecifiers(node: ModuleAstNode) {
	const specifiers = (node as { specifiers?: unknown }).specifiers
	if (!Array.isArray(specifiers) || specifiers.length === 0) {
		return false
	}
	return specifiers.every(
		(specifier) =>
			specifier &&
			typeof specifier === 'object' &&
			((specifier as { importKind?: unknown }).importKind === 'type' ||
				(specifier as { exportKind?: unknown }).exportKind === 'type'),
	)
}

function isTypeOnlyImportOrExport(node: ModuleAstNode) {
	if (
		(node as { importKind?: unknown }).importKind === 'type' ||
		(node as { exportKind?: unknown }).exportKind === 'type'
	) {
		return true
	}
	return hasOnlyTypeSpecifiers(node)
}

export type ModuleImportScanOptions = {
	includeTypeOnly?: boolean
	/** Module path; picks the parser by extension (`.ts` is not TSX). */
	filePath?: string | null
}

function moduleImportNodesCacheKey(
	source: string,
	options?: ModuleImportScanOptions,
) {
	const parser = moduleSourceParserPlugins(options?.filePath).join('+')
	const typeOnly = options?.includeTypeOnly === true ? 'type' : ''
	return `\0${typeOnly}\0${parser}\0${source}`
}

/**
 * One Babel parse + one AST walk for both literal import sites and dynamic
 * `import()` expressions. Callers that need both kinds of nodes should use
 * this (or {@link collectModuleImportNodesCached}).
 */
export const collectModuleImportNodes = Effect.fn(
	'import-specifiers.collectModuleImportNodes',
)(function* (source: string, options?: ModuleImportScanOptions) {
	const literalImports: Array<LiteralImportNode> = []
	const dynamicImportExpressions: Array<DynamicImportExpressionNode> = []

	function visit(node: unknown): void {
		if (node == null || typeof node !== 'object') return
		if (Array.isArray(node)) {
			for (const item of node) visit(item)
			return
		}
		if (!('type' in node)) return
		const typedNode = node as ModuleAstNode & {
			start?: number
			end?: number
			source?: {
				type?: string
				value?: unknown
				start?: number
				end?: number
			}
		}
		if (
			typedNode.type === 'ImportDeclaration' ||
			typedNode.type === 'ExportAllDeclaration' ||
			typedNode.type === 'ExportNamedDeclaration'
		) {
			if (
				isTypeOnlyImportOrExport(typedNode) &&
				options?.includeTypeOnly !== true
			) {
				return
			}
			const literalNode = readLiteralStringNode(typedNode.source)
			if (literalNode) {
				literalImports.push({ ...literalNode, kind: 'static' })
			}
		}
		if (typedNode.type === 'ImportExpression') {
			const sourceNode = typedNode.source
			// Match collectBundlerResolvedSpecifiers / require(): unwrap
			// parentheses and TS assertions so `import('x' as T)` and
			// `import(\`x\`)` stay literal for stamp + rewrite.
			const literalSpecifier = readStaticSpecifierNode(sourceNode)
			const literalNode = readLiteralStringNode(
				unwrapTypeOnlyExpression(sourceNode),
			)
			if (literalNode) {
				literalImports.push({ ...literalNode, kind: 'dynamic' })
			} else if (
				literalSpecifier != null &&
				typeof sourceNode?.start === 'number' &&
				typeof sourceNode.end === 'number'
			) {
				// Static template literal: no StringLiteral node, but still a
				// known specifier (same as readStaticSpecifierNode).
				literalImports.push({
					start: sourceNode.start,
					end: sourceNode.end,
					specifier: literalSpecifier,
					kind: 'dynamic',
				})
			}
			if (
				typeof typedNode.start === 'number' &&
				typeof typedNode.end === 'number' &&
				typeof sourceNode?.start === 'number' &&
				typeof sourceNode.end === 'number'
			) {
				dynamicImportExpressions.push({
					start: typedNode.start,
					end: typedNode.end,
					sourceStart: sourceNode.start,
					sourceEnd: sourceNode.end,
					literalSpecifier,
				})
			}
		}
		if (
			typedNode.type === 'TSImportType' &&
			options?.includeTypeOnly === true
		) {
			const literalNode = readLiteralStringNode(typedNode.source)
			if (literalNode) {
				literalImports.push({ ...literalNode, kind: 'static' })
			}
		}
		for (const value of Object.values(
			typedNode as unknown as Record<string, unknown>,
		)) {
			if (value == null) continue
			if (typeof value === 'object') {
				visit(value)
			}
		}
	}

	// A parser that fails to load is a broken build, not unparseable source.
	yield* legacy('loadModuleSourceParser', () => loadModuleSourceParser())
	const visited = yield* Effect.result(
		legacy('parseModuleSource', () =>
			parseModuleSource(source, { filePath: options?.filePath }),
		).pipe(
			Effect.flatMap((program) =>
				Effect.try({ try: () => visit(program), catch: (error) => error }),
			),
		),
	)
	if (visited._tag === 'Failure') {
		return { literalImports: [], dynamicImportExpressions: [] }
	}

	return {
		literalImports: literalImports.sort(
			(left, right) => left.start - right.start,
		),
		dynamicImportExpressions: dynamicImportExpressions.sort(
			(left, right) => left.start - right.start,
		),
	}
})

export const collectModuleImportNodesCached = Effect.fn(
	'import-specifiers.collectModuleImportNodesCached',
)(function* (
	cache: ModuleImportNodesCache | undefined,
	source: string,
	options?: ModuleImportScanOptions,
) {
	if (!cache) {
		return yield* collectModuleImportNodes(source, options)
	}
	const key = moduleImportNodesCacheKey(source, options)
	const hit = cache.get(key)
	if (hit) return hit
	const nodes = yield* collectModuleImportNodes(source, options)
	cache.set(key, nodes)
	return nodes
})

export const collectLiteralImportNodes = Effect.fn(
	'import-specifiers.collectLiteralImportNodes',
)(function* (source: string, options?: ModuleImportScanOptions) {
	return (yield* collectModuleImportNodes(source, options)).literalImports
})

const typeOnlyWrapperNodeTypes = new Set([
	'ParenthesizedExpression',
	'TSAsExpression',
	'TSSatisfiesExpression',
	'TSTypeAssertion',
	'TSNonNullExpression',
])

function unwrapTypeOnlyExpression(node: unknown): unknown {
	let current = node
	while (
		current != null &&
		typeof current === 'object' &&
		typeOnlyWrapperNodeTypes.has(String((current as { type?: unknown }).type))
	) {
		current = (current as { expression?: unknown }).expression
	}
	return current
}

function readStaticSpecifierNode(wrapped: unknown): string | null {
	// `require(('x' as string))` type-strips to `require('x')`, which the
	// bundler resolves, so parentheses and TS assertions must not hide it.
	const node = unwrapTypeOnlyExpression(wrapped)
	const literal = readLiteralStringNode(node)
	if (literal) return literal.specifier
	if (node == null || typeof node !== 'object') return null
	const template = node as {
		type?: string
		expressions?: Array<unknown>
		quasis?: Array<{ value?: { cooked?: unknown } }>
	}
	if (
		template.type === 'TemplateLiteral' &&
		template.expressions?.length === 0 &&
		template.quasis?.length === 1
	) {
		const cooked = template.quasis[0]?.value?.cooked
		return typeof cooked === 'string' ? cooked : null
	}
	return null
}

/**
 * Every statically known specifier the bundler resolves for a module:
 * `import` / `export … from`, `import()` and `require()` with a literal or
 * substitution-free template argument, and TypeScript `import x =
 * require()`. Type-only imports and exports are erased before bundling and
 * are skipped. Returns null when the source does not parse, so callers can
 * fail closed instead of treating unparseable code as import-free.
 */
export const collectBundlerResolvedSpecifiers = Effect.fn(
	'import-specifiers.collectBundlerResolvedSpecifiers',
)(function* (source: string, options?: { filePath?: string | null }) {
	const result = yield* parseBundlerResolvedSpecifiers(source, options)
	return result.ok ? result.specifiers : null
})

/**
 * {@link collectBundlerResolvedSpecifiers} with the parse error (line,
 * column, message) kept so callers can report why a module did not parse.
 */
export const parseBundlerResolvedSpecifiers = Effect.fn(
	'import-specifiers.parseBundlerResolvedSpecifiers',
)(function* (source: string, options?: { filePath?: string | null }) {
	yield* legacy('loadModuleSourceParser', () => loadModuleSourceParser())
	const program = yield* Effect.result(
		legacy('parseModuleSource', () =>
			parseModuleSource(source, { filePath: options?.filePath }),
		),
	)
	if (program._tag === 'Failure') {
		return {
			ok: false as const,
			error: describeModuleSourceParseError(program.failure),
		}
	}
	const specifiers: Array<string> = []
	const remember = (node: unknown) => {
		const specifier = readStaticSpecifierNode(node)
		if (specifier != null) specifiers.push(specifier)
	}
	function visit(node: unknown): void {
		if (node == null || typeof node !== 'object') return
		if (Array.isArray(node)) {
			for (const item of node) visit(item)
			return
		}
		if (!('type' in node)) return
		const typedNode = node as ModuleAstNode & {
			source?: unknown
			callee?: { type?: string; name?: unknown }
			arguments?: Array<unknown>
			expression?: unknown
		}
		switch (typedNode.type) {
			case 'ImportDeclaration':
			case 'ExportAllDeclaration':
			case 'ExportNamedDeclaration':
				if (!isTypeOnlyImportOrExport(typedNode)) remember(typedNode.source)
				break
			case 'TSImportEqualsDeclaration':
				if ((typedNode as { importKind?: unknown }).importKind === 'type') {
					return
				}
				break
			case 'ImportExpression':
				remember(typedNode.source)
				break
			case 'CallExpression':
				if (
					typedNode.callee?.type === 'Import' ||
					(typedNode.callee?.type === 'Identifier' &&
						typedNode.callee.name === 'require')
				) {
					remember(typedNode.arguments?.[0])
				}
				break
			case 'TSExternalModuleReference':
				remember(typedNode.expression)
				break
			default:
				break
		}
		for (const value of Object.values(
			typedNode as unknown as Record<string, unknown>,
		)) {
			if (value != null && typeof value === 'object') visit(value)
		}
	}
	visit(program.success)
	return { ok: true as const, specifiers }
})

export const collectLiteralImportSpecifiers = Effect.fn(
	'import-specifiers.collectLiteralImportSpecifiers',
)(function* (source: string, options?: ModuleImportScanOptions) {
	return (yield* collectLiteralImportNodes(source, options)).map(
		(node) => node.specifier,
	)
})

export const collectDynamicImportExpressionNodes = Effect.fn(
	'import-specifiers.collectDynamicImportExpressionNodes',
)(function* (source: string) {
	return (yield* collectModuleImportNodes(source)).dynamicImportExpressions
})

export function isBarePackageImportSpecifier(specifier: string) {
	if (
		specifier.startsWith('.') ||
		specifier.startsWith('/') ||
		specifier.startsWith('node:') ||
		specifier.startsWith('cloudflare:') ||
		specifier.startsWith('kody:')
	) {
		return false
	}
	return !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(specifier)
}

export function getBarePackageNameFromSpecifier(specifier: string) {
	if (!isBarePackageImportSpecifier(specifier)) {
		return null
	}
	if (specifier.startsWith('@')) {
		const [scope, name] = specifier.split('/', 3)
		if (!scope || !name) return specifier
		return `${scope}/${name}`
	}
	return specifier.split('/', 2)[0] ?? specifier
}

/**
 * `kody:runtime` and `kody:@owner/package` exist only in source. A build
 * rewrites every one to a module the loader supplies, so one left in a
 * bundle is an import the loader cannot provide.
 */
export function isKodyVirtualImportSpecifier(specifier: string) {
	return specifier.startsWith('kody:')
}
