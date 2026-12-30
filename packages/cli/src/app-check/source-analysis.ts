import { readFile, readdir } from 'node:fs/promises'
import { join, relative } from 'node:path'
import type ts from 'typescript'
import { suggest, type Suggestions } from './suggestions.js'

type Parser = typeof ts
const ignored = new Set([
	'node_modules',
	'dist',
	'build',
	'coverage',
	'vendor',
	'out',
	'generated',
	'test',
	'tests',
	'__tests__',
])
export async function scanSources(
	root: string,
	parser: Parser,
	report: Suggestions,
) {
	const budget = 200
	let remaining = budget
	let truncated = false
	async function scan(dir: string): Promise<void> {
		for (const file of await readdir(dir, { withFileTypes: true })) {
			if (truncated) return
			if (file.name.startsWith('.') || ignored.has(file.name)) continue
			const path = join(dir, file.name)
			if (file.isDirectory()) await scan(path)
			if (
				!file.isFile() ||
				!/\.[cm]?[jt]sx?$/.test(file.name) ||
				/\.(test|spec|generated|gen|d|min)\./.test(file.name)
			)
				continue
			if (!remaining) {
				truncated = true
				return
			}
			remaining--
			const source = await readFile(path, 'utf8')
			const name = relative(root, path)
			if (source.length > 500000) {
				report.coverage.notRun.push('Large source: ' + name)
				continue
			}
			analyzeSource(parser, name, source, report)
		}
	}
	await scan(root)
	if (truncated) report.coverage.notRun.push('Source files beyond ' + budget)
	report.coverage.checks.push('retry-key', 'browser-polling')
}

export function analyzeSource(
	t: Parser,
	name: string,
	source: string,
	report: Suggestions,
) {
	const file = t.createSourceFile(name, source, t.ScriptTarget.Latest, true)
	// Resolve local callbacks through the parser's scope binder. A single
	// source file is enough and keeps analysis independent of the app's build.
	let checker: ts.TypeChecker | undefined
	function localSymbol(identifier: ts.Identifier) {
		if (!checker) {
			const options = { noLib: true, noResolve: true, allowJs: true, types: [] }
			const host = t.createCompilerHost(options)
			host.getSourceFile = () => file
			checker = t.createProgram([name], options, host).getTypeChecker()
		}
		return checker.getSymbolAtLocation(identifier)
	}
	function helperBody(identifier: ts.Identifier) {
		const symbol = localSymbol(identifier)
		const declaration = symbol?.valueDeclaration
		if (!declaration) return
		if (t.isFunctionDeclaration(declaration)) {
			for (const candidate of symbol?.declarations ?? []) {
				if (t.isFunctionDeclaration(candidate) && candidate.body)
					return candidate.body
			}
			return
		}
		if (!t.isVariableDeclaration(declaration)) return
		const value = declaration.initializer
		if (value && (t.isArrowFunction(value) || t.isFunctionExpression(value)))
			return value.body
	}
	function visit(node: ts.Node, fn: (n: ts.Node) => void) {
		fn(node)
		t.forEachChild(node, (child) => {
			visit(child, fn)
		})
	}
	function propertyKey(name: ts.PropertyName) {
		if (t.isIdentifier(name) || t.isStringLiteralLike(name)) return name.text
		if (
			t.isComputedPropertyName(name) &&
			t.isStringLiteralLike(name.expression)
		)
			return name.expression.text
		return undefined
	}
	function isReadFetch(call: ts.CallExpression) {
		const [url, options] = call.arguments
		if (
			!url ||
			t.isSpreadElement(url) ||
			t.isNewExpression(url) ||
			/kody:ping|heartbeat/i.test(call.getText())
		)
			return false
		if (!options) return true
		if (!t.isObjectLiteralExpression(options)) return false
		return options.properties.every((field) => {
			if (!t.isPropertyAssignment(field)) return false
			const key = propertyKey(field.name)
			if (key === undefined) return false
			if (key !== 'method') return true
			return (
				t.isStringLiteralLike(field.initializer) &&
				field.initializer.text.toUpperCase() === 'GET'
			)
		})
	}
	function reads(node: ts.Node, depth = 0): boolean {
		if (depth > 3) return false
		if (t.isIdentifier(node)) {
			const body = helperBody(node)
			return !!body && reads(body, depth + 1)
		}
		if (t.isArrowFunction(node) || t.isFunctionExpression(node))
			return reads(node.body, depth)
		if (t.isCallExpression(node)) {
			const callee = node.expression.getText()
			if (t.isIdentifier(node.expression) && localSymbol(node.expression)) {
				if (reads(node.expression, depth)) return true
			} else if (/^(?:(?:window|globalThis)\.)?fetch$/.test(callee)) {
				return isReadFetch(node)
			} else if (
				/^(?:localStorage|sessionStorage)\.getItem$|^storage\.(?:get|list)$/.test(
					callee,
				)
			)
				return true
		}
		// Nested callbacks and declarations are inert until called.
		return !!t.forEachChild(node, (child) => {
			if (t.isIdentifier(child) || t.isFunctionLike(child)) return
			return reads(child, depth) || undefined
		})
	}
	function add(
		node: ts.Node,
		check: 'browser-polling' | 'retry-key',
		message: string,
	) {
		const line = file.getLineAndCharacterOfPosition(node.getStart()).line + 1
		suggest(report, {
			check,
			message,
			selector: name + ':' + line,
			variant: 'source',
		})
	}
	function repeated(node: ts.Node) {
		for (let parent = node.parent; parent; parent = parent.parent) {
			if (t.isFunctionLike(parent)) {
				const call = parent.parent
				return (
					t.isCallExpression(call) &&
					call.arguments[0] === parent &&
					/(?:^|\.)(retry|withRetry|pRetry)$/.test(call.expression.getText())
				)
			}
			if (
				t.isIterationStatement(parent, false) &&
				/\b(?:attempts?|retry|retries)\b/i.test(
					parent.getText().split('{')[0] ?? '',
				)
			)
				return true
		}
		return false
	}
	function recursive(timer: ts.CallExpression, callback: ts.Expression) {
		if (!t.isIdentifier(callback)) return false
		const body = helperBody(callback)
		if (!body) return false
		for (let parent: ts.Node = timer; parent; parent = parent.parent) {
			if (parent === body) return true
			if (t.isFunctionLike(parent)) return false
		}
		return false
	}
	visit(file, (node) => {
		if (t.isPropertyAssignment(node)) {
			const key = propertyKey(node.name)
			if (!key) return
			if (
				key === 'refetchInterval' &&
				t.isNumericLiteral(node.initializer) &&
				Number(node.initializer.text) > 0
			) {
				add(
					node,
					'browser-polling',
					'refetchInterval is ' +
						node.initializer.text +
						' ms. Consider events when available.',
				)
			}
			if (
				/^idempotency-?key$/i.test(key) &&
				t.isCallExpression(node.initializer) &&
				/(^|\.)(randomUUID|uuidv4|nanoid)$/.test(
					node.initializer.expression.getText(),
				)
			) {
				let operation: ts.Node = node.parent
				while (
					t.isObjectLiteralExpression(operation) ||
					t.isPropertyAssignment(operation)
				)
					operation = operation.parent
				if (t.isCallExpression(operation) && repeated(operation))
					add(
						node,
						'retry-key',
						key +
							' calls ' +
							node.initializer.expression.getText() +
							' inside a retry. Reuse one key per operation.',
					)
			}
		}
		if (!t.isCallExpression(node)) return
		const timer = /^(?:(?:window|globalThis)\.)?(setInterval|setTimeout)$/.exec(
			node.expression.getText(),
		)?.[1]
		if (
			!timer ||
			(t.isIdentifier(node.expression) && localSymbol(node.expression))
		)
			return
		const callback = node.arguments[0]
		if (
			!callback ||
			!(
				timer === 'setInterval' ||
				(timer === 'setTimeout' && recursive(node, callback))
			)
		)
			return
		if (
			!t.isIdentifier(callback) &&
			!t.isArrowFunction(callback) &&
			!t.isFunctionExpression(callback)
		)
			return
		if (!reads(callback)) return
		const delay = node.arguments[1]
		const interval =
			delay && t.isNumericLiteral(delay) ? ' every ' + delay.text + ' ms' : ''
		const body = t.isIdentifier(callback)
			? (helperBody(callback) ?? callback)
			: callback
		const guard = /visibilityState|document.hidden/.test(body.getText())
			? ' A visibility guard is present.'
			: ''
		add(
			node,
			'browser-polling',
			timer +
				' repeats a read' +
				interval +
				'. Consider push events.' +
				guard +
				(/clearInterval|clearTimeout/.test(body.getText())
					? ' The callback clears a timer.'
					: ''),
		)
	})
}
