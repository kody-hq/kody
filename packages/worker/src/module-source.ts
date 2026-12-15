import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { isolateMemo } from '#worker/isolate-memo.ts'
/**
 * `@babel/parser` loads from the deferred
 * `node_modules/.kody-generated/module-source-parser.mjs` additional module so
 * it stays off the platform and runtime startup entries. The specifier must
 * stay relative to `packages/worker/src` (see `codemode-normalize-load.ts`).
 * Type the payload with `import(...)` type queries only; esbuild walks a
 * top-level `import type` edge.
 */
type BabelParse = typeof import('@babel/parser').parse
type ParserPlugin = import('@babel/parser').ParserPlugin

/**
 * The one async boundary for parsing: loads `@babel/parser` once and returns
 * sync parse functions. Code that parses many files in a sync walk awaits
 * this once and passes the parser down.
 */
export const loadModuleSourceParser: () => Promise<ModuleSourceParser> =
	isolateMemo(() =>
		import('./node_modules/.kody-generated/module-source-parser.mjs').then(
			(module) =>
				createModuleSourceParser(
					module.parse,
					module.parseCompactJavaScriptModule,
					module.tokenizeJavaScript,
				),
		),
	)

export type ModuleAstNode = {
	type: string
	[key: string]: unknown
}

const typeScriptPlugins: Array<ParserPlugin> = ['typescript']
const typeScriptJsxPlugins: Array<ParserPlugin> = ['typescript', 'jsx']
const jsxPlugins: Array<ParserPlugin> = ['jsx']
const plainJavaScriptPlugins: Array<ParserPlugin> = []

/**
 * Babel plugins for a module path, matching the bundler's loader per
 * extension: `.ts` / `.mts` / `.cts` are TypeScript without JSX (so
 * `<T>(x: T) => x` is a generic arrow), `.tsx` is TSX, `.jsx` is JSX, and
 * `.js` / `.mjs` / `.cjs` are plain JavaScript. Unknown or missing paths keep
 * the lenient TSX default.
 */
export function moduleSourceParserPlugins(filePath?: string | null) {
	const extension = /\.([cm]?[jt]sx?)$/i
		.exec(filePath ?? '')?.[1]
		?.toLowerCase()
	switch (extension) {
		case 'ts':
		case 'mts':
		case 'cts':
			return typeScriptPlugins
		case 'tsx':
			return typeScriptJsxPlugins
		case 'jsx':
			return jsxPlugins
		case 'js':
		case 'mjs':
		case 'cjs':
			return plainJavaScriptPlugins
		default:
			return typeScriptJsxPlugins
	}
}

export async function parseModuleSource(
	source: string,
	options?: { filePath?: string | null },
) {
	return (await loadModuleSourceParser()).parseModuleSource(source, options)
}

export function isPlainJavaScriptModule(filePath?: string | null) {
	return moduleSourceParserPlugins(filePath) === plainJavaScriptPlugins
}

export const plainJavaScriptTypeSyntaxAdvice =
	'For TypeScript syntax, rename the file to .ts or .tsx, or remove the TypeScript syntax.'

export async function parseModuleSourceForImports(
	source: string,
	options?: { filePath?: string | null; normalizeJavaScript?: boolean },
) {
	const parser = await loadModuleSourceParser()
	return isPlainJavaScriptModule(options?.filePath)
		? parser.parseCompactJavaScriptModule(source, {
				normalize: options?.normalizeJavaScript,
			})
		: parser.parseModuleSource(source, options)
}

export type ModuleSourceParseError = {
	/** 1-based line. */
	line: number | null
	/** 1-based column. */
	column: number | null
	message: string
}

/** Line, column, and message (without Babel's `(line:col)` suffix). */
export function describeModuleSourceParseError(
	error: unknown,
): ModuleSourceParseError {
	const raw = error instanceof Error ? error.message : String(error)
	const loc = (error as { loc?: { line?: unknown; column?: unknown } } | null)
		?.loc
	const line = typeof loc?.line === 'number' ? loc.line : null
	const column = typeof loc?.column === 'number' ? loc.column + 1 : null
	return {
		line,
		column,
		message: raw.replace(/\s*\(\d+:\d+\)\s*$/, ''),
	}
}

const fallbackParserPlugins: Array<Array<ParserPlugin>> = [
	['typescript', 'decorators-legacy'],
	['typescript', 'jsx', 'decorators-legacy'],
]

/**
 * Scan plain JavaScript with the compact parser. For other extensions, retry
 * with Babel grammars that support JSX, angle-bracket type assertions, or
 * decorators.
 */
export async function parseModuleSourceAllowingTypeAssertions(
	source: string,
	filePath?: string,
) {
	const parser = await loadModuleSourceParser()
	// Typed source keeps Babel's grammar; replacing it requires a TS grammar parity matrix.
	return isPlainJavaScriptModule(filePath)
		? parser.parseCompactJavaScriptModule(source)
		: parser.parseModuleSourceAllowingTypeAssertions(source)
}

export type ModuleSourceParser = ReturnType<typeof createModuleSourceParser>

function createModuleSourceParser(
	parse: BabelParse,
	parseCompactJavaScriptModule: typeof import('./compact-javascript-module.ts').parseCompactJavaScriptModule,
	tokenizeJavaScript: typeof import('acorn').tokenizer,
) {
	function parseModuleSource(
		source: string,
		options?: { filePath?: string | null },
	) {
		return parse(source, {
			sourceType: 'module',
			plugins: moduleSourceParserPlugins(options?.filePath),
			createImportExpressions: true,
		})
	}
	function parseModuleSourceAllowingTypeAssertions(source: string) {
		try {
			return parseModuleSource(source)
		} catch (error) {
			for (const plugins of fallbackParserPlugins) {
				try {
					return parse(source, {
						sourceType: 'module',
						plugins,
						createImportExpressions: true,
					})
				} catch {
					// Try the next plugin set; rethrow the original error if none parse.
				}
			}
			throw error
		}
	}
	return {
		parseModuleSource,
		parseModuleSourceAllowingTypeAssertions,
		parseCompactJavaScriptModule,
		tokenizeJavaScript,
	}
}

function getProgramBody(parsed: ModuleAstNode) {
	const program = parsed.program as { body?: Array<ModuleAstNode> } | undefined
	const body =
		program?.body ?? (parsed.body as Array<ModuleAstNode> | undefined)
	return Array.isArray(body) ? body : []
}

function getNodeName(node: unknown) {
	if (!node || typeof node !== 'object') return null
	const candidate = node as { name?: unknown; value?: unknown }
	if (typeof candidate.name === 'string') return candidate.name
	if (typeof candidate.value === 'string') return candidate.value
	return null
}

export async function hasTopLevelDefaultExport(source: string) {
	if (!source) return false
	try {
		const body = getProgramBody(
			(await parseModuleSource(source)) as unknown as ModuleAstNode,
		)
		return body.some((statement) => {
			if (statement.type === 'ExportDefaultDeclaration') return true
			if (statement.type !== 'ExportNamedDeclaration') return false
			const specifiers = statement.specifiers
			if (!Array.isArray(specifiers)) return false
			return specifiers.some(
				(specifier) =>
					getNodeName((specifier as ModuleAstNode).exported) === 'default',
			)
		})
	} catch (error) {
		reportHandledError('has-top-level-default-export-parse', error)
		return false
	}
}
