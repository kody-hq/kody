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
				/^runPromise/u.test(expression.name.text) &&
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
if (findings.length > 0) {
	console.error(`Effect pattern violations: ${findings.length}`)
}
if (final && legacyCalls > 0) {
	console.error('--final requires zero legacy() call sites')
}

let failed = findings.length > 0 || (final && legacyCalls > 0)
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
