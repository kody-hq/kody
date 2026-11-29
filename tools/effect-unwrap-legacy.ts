import { globSync, readFileSync, writeFileSync } from 'node:fs'
import path, { matchesGlob } from 'node:path'
import * as ts from 'typescript'

const root = path.resolve(import.meta.dirname, '..')
const scope = JSON.parse(
	readFileSync(path.join(root, 'tools/effect-scope.json'), 'utf8'),
) as {
	include: Array<string>
	exclude: Array<{ glob: string; reason: string }>
}
const projects = [
	'packages/shared/tsconfig-effect.json',
	'packages/worker/tsconfig-effect.json',
	'packages/worker/tsconfig-start-server-effect.json',
	'packages/jobs-worker/tsconfig-effect.json',
	'packages/push-queue-worker/tsconfig-effect.json',
	'packages/api-worker/tsconfig-effect.json',
	'packages/api-docs-worker/tsconfig-effect.json',
	'packages/highlight-worker/tsconfig-effect.json',
	'packages/status/tsconfig-effect.json',
	'packages/nx-cache/tsconfig-effect.json',
	'packages/backup-control-plane/tsconfig-effect.json',
	'packages/dev-runtime/tsconfig-effect.json',
]

const scopedFiles = new Set(
	scope.include
		.flatMap((glob) => globSync(glob, { cwd: root }))
		.filter((file) => /\.(?:[cm]?[jt]sx?)$/u.test(file))
		.filter((file) => !file.endsWith('.d.ts'))
		.filter((file) =>
			scope.exclude.every((entry) => !matchesGlob(file, entry.glob)),
		),
)
const isInScope = (file: string) => {
	const relative = path.relative(root, file).split(path.sep).join('/')
	return scopedFiles.has(relative)
}
const unwrapProtocolHandlerEdges = process.argv.includes(
	'--unwrap-protocol-handler-edges',
)

type Edit = { start: number; end: number; replacement: string }

const edits = new Map<string, Map<string, Edit>>()
const packageFiles = new Set<string>()
const outOfScope = new Map<string, string>()
const unresolvedInScope = new Map<string, string>()
const unknownTargets = new Map<string, string>()

const isEffectType = (
	checker: ts.TypeChecker,
	type: ts.Type,
	seen = new Set<ts.Type>(),
): boolean => {
	if (seen.has(type)) return false
	seen.add(type)
	if (type.isUnionOrIntersection()) {
		return type.types.some((member) => isEffectType(checker, member, seen))
	}
	if (type.flags & ts.TypeFlags.TypeParameter) {
		const constraint = checker.getBaseConstraintOfType(type)
		return constraint ? isEffectType(checker, constraint, seen) : false
	}
	const marker = checker.getPropertyOfType(type, '~effect/Effect')
	return (
		marker?.declarations?.some((declaration) =>
			declaration
				.getSourceFile()
				.fileName.replaceAll(path.sep, '/')
				.endsWith('/node_modules/effect/dist/Effect.d.ts'),
		) ?? false
	)
}

const returnedExpression = (
	thunk: ts.Expression | undefined,
): ts.Expression | undefined => {
	if (
		!thunk ||
		!ts.isArrowFunction(thunk) ||
		thunk.parameters.length > 0 ||
		thunk.modifiers?.some(
			(modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword,
		)
	) {
		return undefined
	}
	if (!ts.isBlock(thunk.body)) return thunk.body
	if (thunk.body.statements.length !== 1) return undefined
	const statement = thunk.body.statements[0]
	return statement && ts.isReturnStatement(statement)
		? statement.expression
		: undefined
}

const targetFile = (
	checker: ts.TypeChecker,
	expression: ts.Expression,
): string | undefined => {
	let target = expression
	while (
		ts.isParenthesizedExpression(target) ||
		ts.isAsExpression(target) ||
		ts.isSatisfiesExpression(target) ||
		ts.isNonNullExpression(target)
	) {
		target = target.expression
	}
	if (ts.isCallExpression(target)) target = target.expression
	const location = ts.isPropertyAccessExpression(target)
		? target.name
		: ts.isElementAccessExpression(target)
			? target.argumentExpression
			: target
	const symbol = checker.getSymbolAtLocation(location)
	if (!symbol) return undefined
	const resolved =
		symbol.flags & ts.SymbolFlags.Alias
			? checker.getAliasedSymbol(symbol)
			: symbol
	const declaration = resolved.declarations?.find(
		(value) => !value.getSourceFile().isDeclarationFile,
	)
	return declaration?.getSourceFile().fileName
}

for (const project of projects) {
	const configPath = path.join(root, project)
	const parsed = ts.getParsedCommandLineOfConfigFile(
		configPath,
		{},
		{
			...ts.sys,
			onUnRecoverableConfigFileDiagnostic(diagnostic) {
				console.error(
					`${project}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')}`,
				)
			},
		},
	)
	if (!parsed) {
		console.error(`Could not load ${project}`)
		process.exitCode = 1
		continue
	}
	const program = ts.createProgram(parsed.fileNames, parsed.options)
	const checker = program.getTypeChecker()
	for (const sourceFile of program.getSourceFiles()) {
		if (!sourceFile.fileName.startsWith(root + path.sep)) continue
		const relativeFile = path
			.relative(root, sourceFile.fileName)
			.split(path.sep)
			.join('/')
		if (!relativeFile.startsWith('packages/')) continue
		packageFiles.add(relativeFile)
		const visit = (node: ts.Node): void => {
			if (
				unwrapProtocolHandlerEdges &&
				relativeFile === 'packages/worker/start/server/protocol-handlers.ts' &&
				ts.isCallExpression(node) &&
				ts.isIdentifier(node.expression) &&
				node.expression.text === 'runEdge' &&
				node.arguments.length === 1
			) {
				const wrapped = node.arguments[0]
				if (
					wrapped &&
					ts.isCallExpression(wrapped) &&
					ts.isIdentifier(wrapped.expression) &&
					wrapped.expression.text === 'legacy' &&
					wrapped.arguments.length === 2
				) {
					const expression = returnedExpression(wrapped.arguments[1])
					if (expression) {
						let fileEdits = edits.get(relativeFile)
						if (!fileEdits) {
							fileEdits = new Map()
							edits.set(relativeFile, fileEdits)
						}
						fileEdits.set(`${relativeFile}:${node.getStart(sourceFile)}`, {
							start: node.getStart(sourceFile),
							end: node.getEnd(),
							replacement: sourceFile.text.slice(
								expression.getStart(sourceFile),
								expression.getEnd(),
							),
						})
						return
					}
				}
			}
			if (
				!ts.isCallExpression(node) ||
				!ts.isIdentifier(node.expression) ||
				node.expression.text !== 'legacy' ||
				node.arguments.length !== 2
			) {
				ts.forEachChild(node, visit)
				return
			}
			const expression = returnedExpression(node.arguments[1])
			if (!expression) {
				ts.forEachChild(node, visit)
				return
			}
			const key = `${relativeFile}:${node.getStart(sourceFile)}`
			const type = checker.getTypeAtLocation(expression)
			if (isEffectType(checker, type)) {
				let fileEdits = edits.get(relativeFile)
				if (!fileEdits) {
					fileEdits = new Map()
					edits.set(relativeFile, fileEdits)
				}
				fileEdits.set(key, {
					start: node.getStart(sourceFile),
					end: node.getEnd(),
					replacement: sourceFile.text.slice(
						expression.getStart(sourceFile),
						expression.getEnd(),
					),
				})
				outOfScope.delete(key)
				unresolvedInScope.delete(key)
				unknownTargets.delete(key)
				return
			} else {
				const target = targetFile(checker, expression)
				const location = `${relativeFile}:${sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1}`
				const description = `${location} (${sourceFile.text.slice(node.getStart(sourceFile), node.getEnd()).replace(/\s+/gu, ' ')})`
				if (target && isInScope(target)) {
					unresolvedInScope.set(
						key,
						`${description} -> ${path.relative(root, target)}`,
					)
				} else if (target) {
					outOfScope.set(
						key,
						`${description} -> ${path.relative(root, target)}`,
					)
				} else {
					unknownTargets.set(key, description)
				}
			}
			ts.forEachChild(node, visit)
		}
		visit(sourceFile)
	}
}

let unwrapped = 0
for (const [file, fileEdits] of edits) {
	const absolutePath = path.join(root, file)
	let source = readFileSync(absolutePath, 'utf8')
	const orderedEdits = [...fileEdits.values()].sort(
		(left, right) => right.start - left.start,
	)
	for (const edit of orderedEdits) {
		source =
			source.slice(0, edit.start) + edit.replacement + source.slice(edit.end)
	}
	writeFileSync(absolutePath, source)
	unwrapped += orderedEdits.length
}

let unusedLegacyImportsRemoved = 0
for (const file of packageFiles) {
	const absolutePath = path.join(root, file)
	const originalSource = readFileSync(absolutePath, 'utf8')
	const sourceFile = ts.createSourceFile(
		absolutePath,
		originalSource,
		ts.ScriptTarget.Latest,
		true,
	)
	let source = originalSource
	for (const statement of sourceFile.statements) {
		if (
			!ts.isImportDeclaration(statement) ||
			!ts.isStringLiteral(statement.moduleSpecifier) ||
			statement.moduleSpecifier.text !==
				'@kody-internal/shared/effect/legacy.ts' ||
			!statement.importClause?.namedBindings ||
			!ts.isNamedImports(statement.importClause.namedBindings) ||
			statement.importClause.namedBindings.elements.length !== 1 ||
			statement.importClause.namedBindings.elements[0]?.name.text !== 'legacy'
		) {
			continue
		}
		let referenced = false
		const visit = (node: ts.Node): void => {
			if (node === statement) return
			if (ts.isIdentifier(node) && node.text === 'legacy') referenced = true
			ts.forEachChild(node, visit)
		}
		visit(sourceFile)
		if (referenced) continue
		let end = statement.getEnd()
		if (source[end] === '\r' && source[end + 1] === '\n') end += 2
		else if (source[end] === '\n') end += 1
		source = source.slice(0, statement.getStart(sourceFile)) + source.slice(end)
		unusedLegacyImportsRemoved += 1
		break
	}
	if (source !== originalSource) writeFileSync(absolutePath, source)
}

console.log(`Unwrapped ${unwrapped} legacy() calls in ${edits.size} files`)
console.log(`Removed ${unusedLegacyImportsRemoved} unused legacy imports`)
console.log(`Out-of-scope Promise targets: ${outOfScope.size}`)
for (const value of outOfScope.values()) console.log(`out of scope: ${value}`)
console.log(
	`In-scope Promise targets requiring conversion: ${unresolvedInScope.size}`,
)
for (const value of unresolvedInScope.values()) {
	console.error(`in scope: ${value}`)
}
console.log(
	`Unresolved Promise targets requiring inspection: ${unknownTargets.size}`,
)
for (const value of unknownTargets.values()) console.error(`unknown: ${value}`)

if (unresolvedInScope.size > 0 || unknownTargets.size > 0) {
	process.exitCode = 1
}
