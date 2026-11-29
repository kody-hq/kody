import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, globSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import path, { matchesGlob } from 'node:path'
import * as ts from 'typescript'

const require = createRequire(import.meta.url)
const root = path.resolve(import.meta.dirname, '..')
const scopePath = path.join(root, 'tools/effect-scope.json')
const scope = JSON.parse(readFileSync(scopePath, 'utf8')) as {
	include: Array<string>
	exclude: Array<{ glob: string; reason: string }>
}
const args = process.argv.slice(2)
const patternsOnly = args.includes('--patterns-only')
const final = args.includes('--final')
const scopeIndex = args.indexOf('--scope')
const requestedScope = scopeIndex >= 0 ? args[scopeIndex + 1] : undefined

if (scopeIndex >= 0 && !requestedScope) {
	console.error('--scope requires a glob')
	process.exit(2)
}

const matches = (pattern: string) => globSync(pattern, { cwd: root })
const requestedFiles = requestedScope ? new Set(matches(requestedScope)) : null
const files = [...new Set(scope.include.flatMap(matches))]
	.filter((file) => /\.(?:[cm]?[jt]sx?)$/u.test(file))
	.filter((file) => !file.endsWith('.d.ts'))
	.filter((file) =>
		scope.exclude.every((entry) => !matchesGlob(file, entry.glob)),
	)
	.filter((file) => !requestedFiles || requestedFiles.has(file))
	.sort()

const edgeMarker = /^\/\/ effect-edge:\s+\S/u
const effectEdgeFile = 'packages/shared/src/effect/edge.ts'
const inEffectRuntime = (file: string) =>
	file.startsWith('packages/shared/src/effect/')
const findings: Array<{
	file: string
	line: number
	rule: string
	text: string
}> = []
const ruleCounts = new Map<string, number>()
let edgeFiles = 0
let legacyCalls = 0

const report = (
	file: string,
	sourceFile: ts.SourceFile,
	node: ts.Node,
	rule: string,
): void => {
	const { line } = sourceFile.getLineAndCharacterOfPosition(
		node.getStart(sourceFile),
	)
	const lines = sourceFile.text.split('\n')
	if (/\/\/ effect-check: allow \S/u.test(lines[line - 1] ?? '')) return
	ruleCounts.set(rule, (ruleCounts.get(rule) ?? 0) + 1)
	findings.push({
		file,
		line: line + 1,
		rule,
		text: lines[line]?.trim() ?? '',
	})
}

for (const file of files) {
	const absolutePath = path.join(root, file)
	const text = readFileSync(absolutePath, 'utf8')
	const scriptKind =
		file.endsWith('.tsx') || file.endsWith('.jsx')
			? ts.ScriptKind.TSX
			: file.endsWith('.js') || file.endsWith('.mjs') || file.endsWith('.cjs')
				? ts.ScriptKind.JS
				: ts.ScriptKind.TS
	const sourceFile = ts.createSourceFile(
		file,
		text,
		ts.ScriptTarget.Latest,
		true,
		scriptKind,
	)
	const isEdge = edgeMarker.test(text.split('\n', 1)[0] ?? '')
	if (isEdge) edgeFiles++

	const visit = (node: ts.Node): void => {
		if (
			ts.isCallExpression(node) &&
			ts.isIdentifier(node.expression) &&
			node.expression.text === 'legacy'
		) {
			legacyCalls++
		}

		if (
			!isEdge &&
			!ts.isSourceFile(node) &&
			(ts.isFunctionDeclaration(node) ||
				ts.isFunctionExpression(node) ||
				ts.isArrowFunction(node) ||
				ts.isMethodDeclaration(node)) &&
			node.modifiers?.some(
				(modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword,
			)
		) {
			report(file, sourceFile, node, 'async function')
		}
		if (!isEdge && ts.isAwaitExpression(node)) {
			report(file, sourceFile, node, 'await')
		}
		if (
			ts.isNewExpression(node) &&
			ts.isIdentifier(node.expression) &&
			node.expression.text === 'Promise'
		) {
			report(file, sourceFile, node, 'new Promise')
		}
		if (ts.isCallExpression(node)) {
			const expression = node.expression
			if (
				ts.isPropertyAccessExpression(expression) &&
				ts.isIdentifier(expression.expression) &&
				expression.expression.text === 'Promise' &&
				['all', 'allSettled', 'race', 'any'].includes(expression.name.text)
			) {
				report(file, sourceFile, node, 'Promise combinator')
			}
			if (
				ts.isPropertyAccessExpression(expression) &&
				['tryPromise', 'promise'].includes(expression.name.text) &&
				ts.isIdentifier(expression.expression) &&
				expression.expression.text === 'Effect' &&
				!inEffectRuntime(file)
			) {
				report(file, sourceFile, node, 'Effect.promise/tryPromise')
			}
			if (
				ts.isPropertyAccessExpression(expression) &&
				['setTimeout', 'setInterval'].includes(expression.name.text)
			) {
				report(file, sourceFile, node, 'timer')
			}
			if (
				ts.isIdentifier(expression) &&
				['setTimeout', 'setInterval'].includes(expression.text)
			) {
				report(file, sourceFile, node, 'timer')
			}
			if (
				ts.isPropertyAccessExpression(expression) &&
				expression.name.text === 'now' &&
				ts.isIdentifier(expression.expression) &&
				expression.expression.text === 'Date' &&
				node.arguments.length === 0
			) {
				report(file, sourceFile, node, 'wall-clock time')
			}
			if (
				ts.isPropertyAccessExpression(expression) &&
				expression.name.text.startsWith('runPromise') &&
				!(
					ts.isIdentifier(expression.expression) &&
					expression.expression.text === 'Effect'
				) &&
				file !== effectEdgeFile
			) {
				report(file, sourceFile, node, 'Effect runtime escape')
			}
		}
		if (
			ts.isNewExpression(node) &&
			ts.isIdentifier(node.expression) &&
			node.expression.text === 'Date' &&
			(node.arguments?.length ?? 0) === 0
		) {
			report(file, sourceFile, node, 'wall-clock time')
		}
		if (
			ts.isPropertyAccessExpression(node) &&
			ts.isIdentifier(node.expression) &&
			node.expression.text === 'Effect' &&
			node.name.text.startsWith('run') &&
			file !== effectEdgeFile
		) {
			report(file, sourceFile, node, 'Effect runtime escape')
		}
		if (
			ts.isIdentifier(node) &&
			node.text === 'ManagedRuntime' &&
			file !== effectEdgeFile
		) {
			report(file, sourceFile, node, 'Effect runtime escape')
		}
		if (ts.isTryStatement(node)) {
			report(file, sourceFile, node, 'try block')
		}
		if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
			const specifier = node.moduleSpecifier
			if (
				specifier &&
				ts.isStringLiteral(specifier) &&
				specifier.text === 'effect'
			) {
				report(file, sourceFile, node, 'bare effect barrel import')
			}
		}
		ts.forEachChild(node, visit)
	}

	visit(sourceFile)
}

const safetyFiles = (
	requestedFiles
		? [...requestedFiles]
		: [
				...new Set(
					[
						'packages/**/*.ts',
						'packages/**/*.tsx',
						'packages/**/*.mts',
						'packages/**/*.cts',
						'packages/**/*.js',
						'packages/**/*.jsx',
						'packages/**/*.mjs',
						'packages/**/*.cjs',
					].flatMap(matches),
				),
			]
)
	.filter((file) => /\.(?:[cm]?[jt]sx?)$/u.test(file))
	.filter(
		(file) => !file.includes('/node_modules/') && !file.includes('/dist/'),
	)
	.sort()
const safetyFindings: Array<{
	file: string
	line: number
	rule: string
	text: string
}> = []
const safetyCounts = new Map<string, number>()
const safetyFindingKeys = new Set<string>()
const reportSafety = (
	file: string,
	sourceFile: ts.SourceFile,
	node: ts.Node,
	rule: string,
) => {
	const start = node.getStart(sourceFile)
	const key = `${file}:${start}:${rule}`
	if (safetyFindingKeys.has(key)) return
	safetyFindingKeys.add(key)
	const { line } = sourceFile.getLineAndCharacterOfPosition(start)
	const text = sourceFile.text.split('\n')[line]?.trim() ?? ''
	safetyCounts.set(rule, (safetyCounts.get(rule) ?? 0) + 1)
	safetyFindings.push({ file, line: line + 1, rule, text })
}

const workerEffectConfig = path.join(
	root,
	'packages/worker/tsconfig-effect.json',
)
const safetyOptionsByConfig = new Map<string, ts.CompilerOptions | null>()
let safetyScanFailed = false
const safetyOptionsForPackage = (
	packageName: string,
): ts.CompilerOptions | null => {
	const candidates = [
		...(packageName === 'tools'
			? [path.join(root, 'tsconfig-tools-typecheck.json')]
			: []),
		path.join(root, 'packages', packageName, 'tsconfig-effect.json'),
		path.join(root, 'packages', packageName, 'tsconfig.json'),
		workerEffectConfig,
	]
	const config = candidates.find((candidate) => existsSync(candidate))
	if (!config) {
		safetyScanFailed = true
		console.error(`Safety scan config missing for packages/${packageName}`)
		return null
	}
	if (!safetyOptionsByConfig.has(config)) {
		const parsed = ts.getParsedCommandLineOfConfigFile(
			config,
			{},
			{
				...ts.sys,
				onUnRecoverableConfigFileDiagnostic(diagnostic) {
					console.error(
						`Safety scan config: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')}`,
					)
				},
			},
		)
		safetyOptionsByConfig.set(config, parsed?.options ?? null)
		if (!parsed) safetyScanFailed = true
	}
	const options = safetyOptionsByConfig.get(config)
	return options
		? {
				...options,
				allowJs: true,
				checkJs: false,
				composite: false,
				incremental: false,
				noEmit: true,
				skipLibCheck: true,
			}
		: null
}
const safetyFilesByPackage = new Map<string, Array<string>>()
for (const file of safetyFiles) {
	if (/\.d\.[cm]?ts$/u.test(file)) continue
	const [directory, name] = file.split(path.sep)
	const packageName = directory === 'packages' ? name : 'tools'
	if (!packageName) continue
	const packageFiles = safetyFilesByPackage.get(packageName) ?? []
	packageFiles.push(file)
	safetyFilesByPackage.set(packageName, packageFiles)
}

const scanSafetyGroup = (
	filesInGroup: Array<string>,
	options: ts.CompilerOptions,
) => {
	const safetyProgram = ts.createProgram({
		rootNames: filesInGroup.map((file) => path.join(root, file)),
		options,
	})
	const safetyChecker = safetyProgram.getTypeChecker()
	const isEffectType = (type: ts.Type, seen = new Set<ts.Type>()): boolean => {
		if (seen.has(type)) return false
		seen.add(type)
		if (type.isUnionOrIntersection()) {
			return type.types.some((member) => isEffectType(member, seen))
		}
		if (type.flags & ts.TypeFlags.TypeParameter) {
			const constraint = safetyChecker.getBaseConstraintOfType(type)
			return constraint ? isEffectType(constraint, seen) : false
		}
		const marker = safetyChecker.getPropertyOfType(type, '~effect/Effect')
		return (
			marker?.declarations?.some((declaration) =>
				declaration
					.getSourceFile()
					.fileName.replaceAll(path.sep, '/')
					.endsWith('/node_modules/effect/dist/Effect.d.ts'),
			) ?? false
		)
	}
	const isPromiseLikeType = (
		type: ts.Type,
		seen = new Set<ts.Type>(),
	): boolean => {
		if (seen.has(type)) return false
		seen.add(type)
		if (type.isUnionOrIntersection()) {
			return type.types.some((member) => isPromiseLikeType(member, seen))
		}
		return safetyChecker.getPropertyOfType(type, 'then') !== undefined
	}
	const isVoidType = (type: ts.Type, seen = new Set<ts.Type>()): boolean => {
		if (seen.has(type)) return false
		seen.add(type)
		if (type.isUnionOrIntersection()) {
			return type.types.some((member) => isVoidType(member, seen))
		}
		return Boolean(type.flags & (ts.TypeFlags.Void | ts.TypeFlags.Undefined))
	}
	const callbackReturnTypes = (type: ts.Type) =>
		safetyChecker
			.getSignaturesOfType(type, ts.SignatureKind.Call)
			.map((signature) => signature.getReturnType())
	const callbackExpectsPromiseOrVoid = (type: ts.Type) =>
		callbackReturnTypes(type).some(
			(returnType) =>
				!isEffectType(returnType) &&
				(isPromiseLikeType(returnType) || isVoidType(returnType)),
		)
	const checkCallbackBody = (
		file: string,
		sourceFile: ts.SourceFile,
		callback: ts.ArrowFunction | ts.FunctionExpression,
		expectedType: ts.Type,
	) => {
		if (!callbackExpectsPromiseOrVoid(expectedType)) return
		const inspectReturn = (node: ts.Node): void => {
			if (
				node !== callback.body &&
				(ts.isArrowFunction(node) || ts.isFunctionExpression(node))
			) {
				return
			}
			if (
				ts.isReturnStatement(node) &&
				node.expression &&
				isEffectType(safetyChecker.getTypeAtLocation(node.expression))
			) {
				reportSafety(
					file,
					sourceFile,
					node.expression,
					'Effect returned from Promise/void callback',
				)
				return
			}
			ts.forEachChild(node, inspectReturn)
		}
		if (!ts.isBlock(callback.body)) {
			if (isEffectType(safetyChecker.getTypeAtLocation(callback.body))) {
				reportSafety(
					file,
					sourceFile,
					callback.body,
					'Effect returned from Promise/void callback',
				)
			}
		} else {
			inspectReturn(callback.body)
		}
	}
	const iterableElementType = (type: ts.Type): ts.Type | undefined =>
		safetyChecker.getIndexTypeOfType(type, ts.IndexKind.Number) ??
		(type as ts.TypeReference).typeArguments?.[0]
	const isPromiseCombinator = (node: ts.CallExpression) =>
		ts.isPropertyAccessExpression(node.expression) &&
		ts.isIdentifier(node.expression.expression) &&
		node.expression.expression.text === 'Promise' &&
		['all', 'allSettled', 'race', 'any'].includes(node.expression.name.text)

	for (const file of filesInGroup) {
		const sourceFile = safetyProgram.getSourceFile(path.join(root, file))
		if (!sourceFile) continue
		const visitSafety = (node: ts.Node): void => {
			if (
				ts.isAwaitExpression(node) &&
				isEffectType(safetyChecker.getTypeAtLocation(node.expression))
			) {
				reportSafety(file, sourceFile, node.expression, 'awaited Effect')
			}
			if (
				ts.isExpressionStatement(node) &&
				isEffectType(safetyChecker.getTypeAtLocation(node.expression))
			) {
				reportSafety(
					file,
					sourceFile,
					node.expression,
					'discarded Effect expression',
				)
			}
			if (
				ts.isVoidExpression(node) &&
				isEffectType(safetyChecker.getTypeAtLocation(node.expression))
			) {
				reportSafety(file, sourceFile, node.expression, 'voided Effect')
			}
			if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
				const contextualType = safetyChecker.getContextualType(node)
				if (contextualType) {
					checkCallbackBody(file, sourceFile, node, contextualType)
				}
			}
			if (ts.isCallExpression(node)) {
				const signature = safetyChecker.getResolvedSignature(node)
				for (const [index, argument] of node.arguments.entries()) {
					const expression = ts.isSpreadElement(argument)
						? argument.expression
						: argument
					const argumentType = safetyChecker.getTypeAtLocation(expression)
					const parameter =
						signature?.getParameters()[
							Math.min(index, (signature?.getParameters().length ?? 1) - 1)
						]
					const expectedType = parameter
						? safetyChecker.getTypeOfSymbolAtLocation(parameter, node)
						: undefined
					if (
						isEffectType(argumentType) &&
						(expectedType
							? !isEffectType(expectedType) &&
								(isPromiseLikeType(expectedType) || isVoidType(expectedType))
							: false)
					) {
						reportSafety(
							file,
							sourceFile,
							expression,
							'Effect passed where Promise/void value is expected',
						)
					}
					if (
						isPromiseCombinator(node) &&
						isEffectType(iterableElementType(argumentType) ?? argumentType)
					) {
						reportSafety(
							file,
							sourceFile,
							expression,
							'Effect passed to Promise combinator',
						)
					}
					if (
						expectedType &&
						(ts.isArrowFunction(expression) ||
							ts.isFunctionExpression(expression))
					) {
						checkCallbackBody(file, sourceFile, expression, expectedType)
					}
					if (expectedType && callbackExpectsPromiseOrVoid(expectedType)) {
						const actualType = safetyChecker.getTypeAtLocation(expression)
						if (
							!ts.isArrowFunction(expression) &&
							!ts.isFunctionExpression(expression) &&
							callbackReturnTypes(actualType).some((type) => isEffectType(type))
						) {
							reportSafety(
								file,
								sourceFile,
								expression,
								'Effect-returning function passed as Promise/void callback',
							)
						}
					}
				}
			}
			ts.forEachChild(node, visitSafety)
		}
		visitSafety(sourceFile)
	}
}

let safetyGroupNumber = 0
for (const [packageName, packageFiles] of safetyFilesByPackage) {
	const options = safetyOptionsForPackage(packageName)
	if (!options) continue
	for (let index = 0; index < packageFiles.length; index += 500) {
		const filesInGroup = packageFiles.slice(index, index + 500)
		console.log(
			`Effect safety group ${++safetyGroupNumber}: packages/${packageName} (${filesInGroup.length} files)`,
		)
		scanSafetyGroup(filesInGroup, options)
	}
}

for (const finding of findings) {
	console.error(
		`${finding.file}:${finding.line}: ${finding.rule}: ${finding.text}`,
	)
}
console.log(`Effect pattern scope: ${files.length} files`)
console.log(`Effect edge files: ${edgeFiles}`)
console.log(`legacy() call sites: ${legacyCalls}`)
for (const [rule, count] of [...ruleCounts].sort(([a], [b]) =>
	a.localeCompare(b),
)) {
	console.log(`${rule}: ${count}`)
}
console.log(
	`Effect safety scan: ${safetyFiles.length} package source files (including tests and excluded scope)`,
)
console.log(`Effect safety violations: ${safetyFindings.length}`)
for (const [rule, count] of [...safetyCounts].sort(([a], [b]) =>
	a.localeCompare(b),
)) {
	console.log(`Safety ${rule}: ${count}`)
}
for (const finding of safetyFindings) {
	console.error(
		`${finding.file}:${finding.line}: ${finding.rule}: ${finding.text}`,
	)
}
if (findings.length > 0) {
	console.error(`Effect pattern violations: ${findings.length}`)
}
if (final && legacyCalls > 0) {
	console.error('--final requires zero legacy() call sites')
}

let failed =
	findings.length > 0 ||
	safetyScanFailed ||
	safetyFindings.length > 0 ||
	(final && legacyCalls > 0)
if (!patternsOnly) {
	const source = path.dirname(require.resolve('typescript/package.json'))
	const copy = path.join(root, 'node_modules/.cache/effect-tsc/typescript')
	const version = (directory: string) =>
		JSON.parse(readFileSync(path.join(directory, 'package.json'), 'utf8'))
			.version
	const run = (command: string, commandArgs: Array<string>) =>
		spawnSync(command, commandArgs, { cwd: root, stdio: 'inherit' }).status ?? 1

	if (!existsSync(copy) || version(copy) !== version(source)) {
		rmSync(copy, { recursive: true, force: true })
		cpSync(source, copy, { recursive: true })
		for (const module of ['tsc', 'typescript']) {
			const status = run(
				path.join(root, 'node_modules/.bin/effect-language-service'),
				['patch', '--dir', copy, '--module', module, '--force'],
			)
			if (status !== 0) process.exit(status)
		}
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
	const started = process.hrtime.bigint()
	let diagnostics = 0
	for (const project of projects) {
		const result = spawnSync(
			process.execPath,
			[
				path.join(copy, 'bin/tsc'),
				'-p',
				project,
				'--noEmit',
				'--pretty',
				'false',
			],
			{ cwd: root, encoding: 'utf8' },
		)
		const output = `${result.stdout}${result.stderr}`
		process.stdout.write(output)
		diagnostics += output.match(/\bTS\d+:/gu)?.length ?? 0
		if (result.status !== 0 || /\bTS\d+:/u.test(output)) failed = true
	}
	const seconds = Number(process.hrtime.bigint() - started) / 1_000_000_000
	console.log(
		`Effect Language Service: ${diagnostics} diagnostics in ${seconds.toFixed(2)}s`,
	)
}

process.exit(failed ? 1 : 0)
