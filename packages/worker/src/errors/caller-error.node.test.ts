import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { expect, test } from 'vitest'
import {
	isMcpCallerError,
	isMcpCallerErrorName,
	McpCallerError,
	mcpCallerErrorNames,
	serializeMcpCallerError,
} from './caller-error.ts'

const workerSrcRoot = path.resolve(import.meta.dirname, '..')

function collectMcpCallerErrorSubclassNames(): Array<string> {
	const classes: Array<{
		cls: string
		base: string
		names: Array<string>
	}> = []

	function walk(dir: string) {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			const full = path.join(dir, entry.name)
			if (entry.isDirectory()) {
				walk(full)
				continue
			}
			if (!entry.name.endsWith('.ts') || entry.name.endsWith('.test.ts')) {
				continue
			}
			const text = readFileSync(full, 'utf8')
			if (!text.includes('extends ')) continue
			const sf = ts.createSourceFile(full, text, ts.ScriptTarget.Latest, true)
			function visit(node: ts.Node) {
				if (ts.isClassDeclaration(node) && node.name && node.heritageClauses) {
					const ext = node.heritageClauses.find(
						(clause) => clause.token === ts.SyntaxKind.ExtendsKeyword,
					)
					const base = ext?.types[0]?.expression
					if (base && ts.isIdentifier(base)) {
						const names = new Set<string>()
						for (const member of node.members) {
							if (
								ts.isPropertyDeclaration(member) &&
								ts.isIdentifier(member.name) &&
								member.name.text === 'name' &&
								member.initializer &&
								ts.isStringLiteral(member.initializer)
							) {
								names.add(member.initializer.text)
							}
							if (ts.isConstructorDeclaration(member) && member.body) {
								function visitBody(bodyNode: ts.Node) {
									if (
										ts.isBinaryExpression(bodyNode) &&
										bodyNode.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
										ts.isPropertyAccessExpression(bodyNode.left) &&
										bodyNode.left.expression.kind ===
											ts.SyntaxKind.ThisKeyword &&
										bodyNode.left.name.text === 'name' &&
										ts.isStringLiteral(bodyNode.right)
									) {
										names.add(bodyNode.right.text)
									}
									ts.forEachChild(bodyNode, visitBody)
								}
								visitBody(member.body)
							}
						}
						classes.push({
							cls: node.name.text,
							base: base.text,
							names: [...names],
						})
					}
				}
				ts.forEachChild(node, visit)
			}
			visit(sf)
		}
	}

	walk(workerSrcRoot)

	const callerClasses = new Set<string>(['McpCallerError'])
	let changed = true
	while (changed) {
		changed = false
		for (const entry of classes) {
			if (callerClasses.has(entry.base) && !callerClasses.has(entry.cls)) {
				callerClasses.add(entry.cls)
				changed = true
			}
		}
	}

	const names = new Set<string>(['McpCallerError'])
	for (const entry of classes) {
		if (!callerClasses.has(entry.cls)) continue
		for (const name of entry.names) {
			names.add(name)
		}
	}
	return [...names].sort()
}

test('isMcpCallerError and serializeMcpCallerError recognize RPC-rebuilt McpCallerError subclasses', () => {
	const rpcAuthError = Object.assign(
		new Error(
			'Profile "status-board-runtime" was not granted package:execute.',
		),
		{ name: 'AuthorizationError', code: 'profile_grant' },
	)
	const rpcGrantsMissing = Object.assign(
		new Error('This app version needs access its publisher does not have.'),
		{ name: 'PackageAppProfileGrantsMissingError' },
	)
	const wrapped = new Error(
		'Failed while checking and recording the source commit.',
		{
			cause: rpcAuthError,
		},
	)
	const plainError = new Error('unexpected internal failure')

	expect(isMcpCallerError(rpcAuthError)).toBe(true)
	expect(isMcpCallerError(rpcGrantsMissing)).toBe(true)
	expect(isMcpCallerError(wrapped)).toBe(true)
	expect(isMcpCallerError(plainError)).toBe(false)
	expect(isMcpCallerError(new McpCallerError('direct'))).toBe(true)

	expect(serializeMcpCallerError(rpcAuthError)).toEqual({
		name: 'AuthorizationError',
		message: rpcAuthError.message,
		code: 'profile_grant',
	})
	expect(serializeMcpCallerError(rpcGrantsMissing)).toEqual({
		name: 'PackageAppProfileGrantsMissingError',
		message: rpcGrantsMissing.message,
	})
	expect(serializeMcpCallerError(plainError)).toBeUndefined()
	expect(isMcpCallerErrorName('AuthorizationError')).toBe(true)
	expect(isMcpCallerErrorName('Error')).toBe(false)
})

test('mcpCallerErrorNames stays in sync with every custom-named McpCallerError subclass', () => {
	expect([...mcpCallerErrorNames].sort()).toEqual(
		collectMcpCallerErrorSubclassNames(),
	)
})
