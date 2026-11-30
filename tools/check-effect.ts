import { spawn } from 'node:child_process'
import {
	cpSync,
	existsSync,
	globSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	renameSync,
	rmSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { availableParallelism } from 'node:os'
import path, { matchesGlob } from 'node:path'
import * as ts from 'typescript'
import { envWithNodeHeapFloor } from './node-runtime.ts'

const require = createRequire(import.meta.url)
const root = path.resolve(import.meta.dirname, '..')
type Finding = { file: string; line: number; rule: string; text: string }
type SafetyProject = { config: string; files: Array<string> }
const elapsed = (started: number) =>
	((performance.now() - started) / 1000).toFixed(2)

function runChild(command: string, args: Array<string>, input?: string) {
	return new Promise<{
		status: number | null
		signal: NodeJS.Signals | null
		error: Error | undefined
		stdout: string
		stderr: string
	}>((resolve) => {
		const child = spawn(command, args, {
			cwd: root,
			env: envWithNodeHeapFloor(),
			stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
		})
		let stdout = ''
		let stderr = ''
		let error: Error | undefined
		child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
			stdout += chunk
		})
		child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
			stderr += chunk
		})
		child.on('error', (cause) => {
			error = cause
		})
		child.stdin?.on('error', (cause) => {
			error ??= cause
		})
		child.stdin?.end(input)
		child.on('close', (status, signal) =>
			resolve({ status, signal, error, stdout, stderr }),
		)
	})
}

function projectPool() {
	const limit = Math.min(availableParallelism(), 4)
	const queue: Array<() => void> = []
	let active = 0
	return function enqueue<T>(run: () => Promise<T>): Promise<T> {
		return new Promise((resolve, reject) => {
			const start = () => {
				active++
				void Promise.resolve()
					.then(run)
					.then(resolve, reject)
					.finally(() => {
						active--
						queue.shift()?.()
					})
			}
			if (active < limit) start()
			else queue.push(start)
		})
	}
}

function parseProject(config: string) {
	return ts.getParsedCommandLineOfConfigFile(
		config,
		{},
		{
			...ts.sys,
			onUnRecoverableConfigFileDiagnostic(diagnostic) {
				console.error(
					ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'),
				)
			},
		},
	)
}

function scanPatterns(files: Array<string>) {
	const edgeMarker = /^\/\/ effect-edge:\s+\S/u
	const effectEdgeFile = 'packages/shared/src/effect/edge.ts'
	const inEffectRuntime = (file: string) =>
		file.startsWith('packages/shared/src/effect/')
	const findings: Array<Finding> = []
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
	return { findings, ruleCounts, edgeFiles, legacyCalls }
}

const matches = (pattern: string) => globSync(pattern, { cwd: root })
function collectSafetyFiles(requestedFiles: Set<string> | null) {
	const safetyFiles = (
		requestedFiles
			? [...requestedFiles]
			: [
					...new Set(
						[
							'*.ts',
							'*.tsx',
							'*.mts',
							'*.cts',
							'tools/**/*.ts',
							'tools/**/*.tsx',
							'tools/**/*.mts',
							'tools/**/*.cts',
							'e2e/**/*.ts',
							'e2e/**/*.tsx',
							'.agents/**/*.ts',
							'.agents/**/*.tsx',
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
	return safetyFiles
}

function groupSafetyProjects(safetyFiles: Array<string>) {
	let failed = false
	const groups = new Map<string, SafetyProject>()
	for (const file of safetyFiles) {
		if (/\.d\.[cm]?ts$/u.test(file)) continue
		const [directory, name] = file.split(path.sep)
		const packageName = directory === 'packages' ? name : 'tools'
		const workerConfig =
			file === 'packages/worker/start/server.ts' ||
			file.startsWith('packages/worker/start/server/')
				? 'packages/worker/tsconfig-start-server-effect.json'
				: file.startsWith('packages/worker/start/')
					? 'packages/worker/tsconfig-start.json'
					: file.startsWith('packages/worker/client/') ||
						  file.startsWith('packages/worker/universal/')
						? 'packages/worker/tsconfig-client.json'
						: undefined
		if (!packageName) continue
		const config = [
			...(workerConfig ? [workerConfig] : []),
			...(packageName === 'tools' ? ['tsconfig-tools-typecheck.json'] : []),
			`packages/${packageName}/tsconfig-effect.json`,
			`packages/${packageName}/tsconfig.json`,
			'packages/worker/tsconfig-effect.json',
		].find((candidate) => existsSync(path.join(root, candidate)))
		if (!config) {
			failed = true
			console.error(`Safety scan config missing for packages/${packageName}`)
			continue
		}
		const group = groups.get(config) ?? { config, files: [] }
		group.files.push(file)
		groups.set(config, group)
	}
	return {
		failed,
		projects: [...groups.values()].sort(
			(a, b) => b.files.length - a.files.length,
		),
	}
}

function scanSafetyProject({ config, files }: SafetyProject) {
	const parsed = parseProject(path.join(root, config))
	if (!parsed) throw new Error(`Safety scan could not read ${config}`)
	const safetyFindings: Array<Finding> = []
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
		const lines = sourceFile.getLineStarts()
		const text = sourceFile.text.slice(lines[line], lines[line + 1]).trim()
		if (
			/\/\/ effect-check: allow \S/u.test(
				line === 0 ? '' : sourceFile.text.slice(lines[line - 1], lines[line]),
			)
		)
			return
		safetyFindings.push({ file, line: line + 1, rule, text })
	}

	const safetyProgram = ts.createProgram({
		rootNames: files.map((file) => path.join(root, file)),
		options: {
			...parsed.options,
			allowJs: true,
			checkJs: false,
			composite: false,
			incremental: false,
			noEmit: true,
			skipLibCheck: true,
		},
	})
	const safetyChecker = safetyProgram.getTypeChecker()
	const fromEffectModule = (declaration: ts.Declaration) =>
		declaration
			.getSourceFile()
			.fileName.replaceAll(path.sep, '/')
			.endsWith('/node_modules/effect/dist/Effect.d.ts')
	const effectMarker = (type: ts.Type) => {
		const marker = safetyChecker.getPropertyOfType(type, '~effect/Effect')
		return marker?.declarations?.some(fromEffectModule) ? marker : undefined
	}
	const effectTypes = new Map<ts.Type, boolean>()
	const isEffectType = (type: ts.Type): boolean => {
		const previous = effectTypes.get(type)
		if (previous !== undefined) return previous
		effectTypes.set(type, false)
		const effect = type.isUnionOrIntersection()
			? type.types.some(isEffectType)
			: type.flags & ts.TypeFlags.TypeParameter
				? Boolean(
						safetyChecker.getBaseConstraintOfType(type) &&
						isEffectType(safetyChecker.getBaseConstraintOfType(type)!),
					)
				: effectMarker(type) !== undefined
		effectTypes.set(type, effect)
		return effect
	}
	const isExit = (type: ts.Type) =>
		safetyChecker
			.getPropertyOfType(type, '~effect/Exit')
			?.declarations?.some((declaration) =>
				declaration
					.getSourceFile()
					.fileName.replaceAll(path.sep, '/')
					.endsWith('/node_modules/effect/dist/Exit.d.ts'),
			) ?? false
	const isPendingEffect = (type: ts.Type): boolean =>
		type.isUnion()
			? type.types.some(isPendingEffect)
			: isEffectType(type) && !isExit(type)
	const isNestedEffect = (
		type: ts.Type,
		seen = new Set<ts.Type>(),
	): boolean => {
		if (!isEffectType(type) || seen.has(type)) return false
		seen.add(type)
		if (type.isUnionOrIntersection()) {
			return type.types.some((member) => isNestedEffect(member, seen))
		}
		if (type.flags & ts.TypeFlags.TypeParameter) {
			const constraint = safetyChecker.getBaseConstraintOfType(type)
			return constraint ? isNestedEffect(constraint, seen) : false
		}
		const marker = effectMarker(type)
		if (!marker) return false
		const variance = safetyChecker.getTypeOfSymbol(marker)
		const success = safetyChecker.getPropertyOfType(variance, '_A')
		return (
			success !== undefined &&
			safetyChecker
				.getSignaturesOfType(
					safetyChecker.getTypeOfSymbol(success),
					ts.SignatureKind.Call,
				)
				.some((signature) => isPendingEffect(signature.getReturnType()))
		)
	}
	const effectApiName = (expression: ts.Expression): string | undefined => {
		let symbol = safetyChecker.getSymbolAtLocation(expression)
		if (symbol && symbol.flags & ts.SymbolFlags.Alias)
			symbol = safetyChecker.getAliasedSymbol(symbol)
		return symbol?.declarations?.some(fromEffectModule)
			? symbol.getName()
			: undefined
	}
	const isEffectGenerator = (node: ts.ReturnStatement) => {
		const fn = ts.findAncestor(node.parent, ts.isFunctionLike)
		if (
			!fn ||
			!('asteriskToken' in fn) ||
			!fn.asteriskToken ||
			!ts.isCallExpression(fn.parent)
		)
			return false
		const callee = fn.parent.expression
		const api = effectApiName(
			ts.isCallExpression(callee) ? callee.expression : callee,
		)
		return (
			api === 'gen' ||
			api === 'fn' ||
			api === 'fnUntraced' ||
			api === 'fnUntracedEager'
		)
	}
	const truthyOperand = (node: ts.Node): ts.Expression | undefined => {
		if (ts.isConditionalExpression(node)) return node.condition
		if (ts.isForStatement(node)) return node.condition
		if (
			ts.isIfStatement(node) ||
			ts.isWhileStatement(node) ||
			ts.isDoStatement(node)
		) {
			return node.expression
		}
		if (
			ts.isPrefixUnaryExpression(node) &&
			node.operator === ts.SyntaxKind.ExclamationToken
		)
			return node.operand
		if (
			ts.isBinaryExpression(node) &&
			(node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
				node.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
				node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
		) {
			return node.left
		}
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

	for (const file of files) {
		const sourceFile = safetyProgram.getSourceFile(path.join(root, file))
		if (!sourceFile) continue
		const visitSafety = (node: ts.Node): void => {
			const operand = truthyOperand(node)
			if (
				operand &&
				isPendingEffect(safetyChecker.getTypeAtLocation(operand))
			) {
				reportSafety(file, sourceFile, operand, 'Effect used as a boolean')
			}
			const returned = ts.isReturnStatement(node)
				? node.expression
				: ts.isArrowFunction(node) && !ts.isBlock(node.body)
					? node.body
					: undefined
			if (returned) {
				const returnedType = safetyChecker.getTypeAtLocation(returned)
				if (
					isNestedEffect(returnedType) ||
					(ts.isReturnStatement(node) &&
						isPendingEffect(returnedType) &&
						isEffectGenerator(node))
				) {
					reportSafety(file, sourceFile, returned, 'nested Effect returned')
				}
			}
			if (
				ts.isAwaitExpression(node) &&
				isEffectType(safetyChecker.getTypeAtLocation(node.expression))
			) {
				reportSafety(file, sourceFile, node.expression, 'awaited Effect')
			}
			if (
				ts.isExpressionStatement(node) &&
				!(
					ts.isBinaryExpression(node.expression) &&
					node.expression.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
					node.expression.operatorToken.kind <= ts.SyntaxKind.LastAssignment
				) &&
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
				const failure = node.arguments[0]
				if (
					failure &&
					(!ts.isPropertyAccessExpression(node.expression) ||
						node.expression.name.text === 'fail') &&
					(ts.isIdentifier(node.expression) ||
						ts.isPropertyAccessExpression(node.expression) ||
						ts.isElementAccessExpression(node.expression)) &&
					effectApiName(node.expression) === 'fail' &&
					isEffectType(safetyChecker.getTypeAtLocation(failure))
				) {
					reportSafety(
						file,
						sourceFile,
						failure,
						'Effect passed to Effect.fail',
					)
				}
				if (node.arguments.length === 0) {
					ts.forEachChild(node, visitSafety)
					return
				}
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
					if (
						expectedType &&
						!ts.isArrowFunction(expression) &&
						!ts.isFunctionExpression(expression) &&
						callbackReturnTypes(argumentType).some(isEffectType) &&
						callbackExpectsPromiseOrVoid(expectedType)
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
			ts.forEachChild(node, visitSafety)
		}
		visitSafety(sourceFile)
	}
	return safetyFindings
}

async function main(args: Array<string>) {
	const patternsOnly = args.includes('--patterns-only')
	const final = args.includes('--final')
	const scopeIndex = args.indexOf('--scope')
	const requestedScope = scopeIndex >= 0 ? args[scopeIndex + 1] : undefined
	if (scopeIndex >= 0 && !requestedScope) {
		console.error('--scope requires a glob')
		return 2
	}
	const patternStarted = performance.now()
	const scope = JSON.parse(
		readFileSync(path.join(root, 'tools/effect-scope.json'), 'utf8'),
	) as {
		include: Array<string>
		exclude: Array<{ glob: string; reason: string }>
	}
	const requestedFiles = requestedScope
		? new Set(matches(requestedScope))
		: null
	const files = [...new Set(scope.include.flatMap(matches))]
		.filter((file) => /\.(?:[cm]?[jt]sx?)$/u.test(file))
		.filter((file) => !file.endsWith('.d.ts'))
		.filter((file) =>
			scope.exclude.every((entry) => !matchesGlob(file, entry.glob)),
		)
		.filter((file) => !requestedFiles || requestedFiles.has(file))
		.sort()
	const { findings, ruleCounts, edgeFiles, legacyCalls } = scanPatterns(files)
	console.log(`Effect patterns: ${elapsed(patternStarted)}s`)
	const safetyStarted = performance.now()
	const safetyFiles = collectSafetyFiles(requestedFiles)
	const safety = groupSafetyProjects(safetyFiles)
	const enqueue = projectPool()
	const checkSafetyProject = (project: SafetyProject, index: number) =>
		enqueue(async () => {
			console.log(
				`Effect safety group ${index + 1}: ${path.dirname(project.config)} (${project.files.length} files)`,
			)
			const result = await runChild(
				process.execPath,
				['--stack-size=8000', import.meta.filename, '--safety-project'],
				JSON.stringify(project),
			)
			if (result.stderr) process.stderr.write(result.stderr)
			if (result.status !== 0 || result.error) {
				safety.failed = true
				console.error(
					`Effect safety project ${project.config}: status=${result.status} signal=${result.signal}`,
					result.error ?? '',
				)
				return []
			}
			return JSON.parse(result.stdout) as Array<Finding>
		})
	const [largest, ...otherProjects] = safety.projects
	const largestSafety = largest ? checkSafetyProject(largest, 0) : []
	const languageService = patternsOnly ? null : checkLanguageService(enqueue)
	const safetyResults = Promise.all([
		largestSafety,
		...otherProjects.map((project, index) =>
			checkSafetyProject(project, index + 1),
		),
	]).then((results) => {
		console.log(`Effect safety scan time: ${elapsed(safetyStarted)}s`)
		return results.flat()
	})
	const [safetyFindings, reportLanguageService] = await Promise.all([
		safetyResults,
		languageService,
	])
	const safetyCounts = new Map<string, number>()
	for (const { rule } of safetyFindings)
		safetyCounts.set(rule, (safetyCounts.get(rule) ?? 0) + 1)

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
		`Effect safety scan: ${safetyFiles.length} repository source files (including tests and excluded scope)`,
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
		safety.failed ||
		safetyFindings.length > 0 ||
		(final && legacyCalls > 0)
	if (reportLanguageService) failed = reportLanguageService() || failed
	return failed ? 1 : 0
}

async function checkLanguageService(enqueue: ReturnType<typeof projectPool>) {
	const source = path.dirname(require.resolve('typescript/package.json'))
	const plugin = require.resolve('@effect/language-service/package.json')
	const pluginVersion = (
		JSON.parse(readFileSync(plugin, 'utf8')) as { version: string }
	).version
	const cache = path.join(
		root,
		'node_modules/.cache/effect-tsc',
		`${ts.version}-${pluginVersion}`,
	)
	const copy = path.join(cache, 'typescript')
	const tsc = path.join(copy, 'bin/tsc')
	const started = performance.now()
	if (!existsSync(tsc)) {
		mkdirSync(cache, { recursive: true })
		const staging = mkdtempSync(path.join(cache, 'patch-'))
		const stagedCopy = path.join(staging, 'typescript')
		try {
			cpSync(source, stagedCopy, { recursive: true })
			const patch = await runChild(process.execPath, [
				path.join(path.dirname(plugin), 'cli.js'),
				'patch',
				'--dir',
				stagedCopy,
				'--module',
				'tsc',
				'--force',
			])
			process.stdout.write(patch.stdout)
			process.stderr.write(patch.stderr)
			if (patch.status !== 0 || patch.error) {
				console.error(
					`Effect Language Service patch: status=${patch.status} signal=${patch.signal}`,
					patch.error ?? '',
				)
				return () => true
			}
			try {
				renameSync(stagedCopy, copy)
			} catch (error) {
				if (!existsSync(tsc)) throw error
			}
		} finally {
			rmSync(staging, { recursive: true, force: true })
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
		.map((project) => ({
			project,
			size: parseProject(path.join(root, project))?.fileNames.length ?? 0,
		}))
		.sort((a, b) => b.size - a.size)
	const results = await Promise.all(
		projects.map(({ project }) =>
			enqueue(() =>
				runChild(process.execPath, [
					'--stack-size=8000',
					tsc,
					'-p',
					project,
					'--noEmit',
					'--pretty',
					'false',
				]),
			),
		),
	)
	const seconds = elapsed(started)
	return () => reportLanguageServiceResults(projects, results, seconds)
}

function reportLanguageServiceResults(
	projects: Array<{ project: string }>,
	results: Array<Awaited<ReturnType<typeof runChild>>>,
	seconds: string,
) {
	let diagnostics = 0
	let failed = false
	const counts = new Map<string, number>()
	for (const [index, result] of results.entries()) {
		process.stdout.write(result.stdout)
		process.stderr.write(result.stderr)
		console.log(
			`Effect Language Service project ${projects[index]?.project}: status=${result.status} signal=${result.signal}`,
		)
		if (result.error) console.error(result.error)
		if (result.status !== 0 || result.error || result.stderr) failed = true
		for (const match of `${result.stdout}\n${result.stderr}`.matchAll(
			/^(?:[^\n]*?\(\d+,\d+\): )?(error|warning|message) TS(\d+): ([\s\S]*?)(?=^(?:[^\n]*?\(\d+,\d+\): )?(?:error|warning|message) TS\d+: |$(?![\s\S]))/gmu,
		)) {
			diagnostics++
			const rule =
				/effect\(([\w]+)\)\s*$/u.exec(match[3] ?? '')?.[1] ?? `TS${match[2]}`
			counts.set(rule, (counts.get(rule) ?? 0) + 1)
			if (match[1] === 'error') failed = true
		}
	}
	console.log(
		`Effect Language Service: ${diagnostics} diagnostics in ${seconds}s`,
	)
	for (const [rule, count] of [...counts].sort(([a], [b]) =>
		a.localeCompare(b),
	)) {
		console.log(`Language Service ${rule}: ${count}`)
	}
	return failed
}

if (process.argv[2] === '--safety-project') {
	const project = JSON.parse(readFileSync(0, 'utf8')) as SafetyProject
	process.stdout.write(JSON.stringify(scanSafetyProject(project)))
} else {
	process.exitCode = await main(process.argv.slice(2))
}
