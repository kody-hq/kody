import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import ts from 'typescript'
import { isExecutedDirectly } from './node-runtime.ts'

/**
 * ADR 0062: `authorize` is the one organization access check. Comparing an
 * org role to a literal (`membership?.role === 'owner'`, `binding.role !==
 * 'admin'`) skips org grants and connection-profile narrowing, so it is only
 * allowed where roles are defined: `src/authorization/` and `src/orgs/`.
 */

/** Grandfather set of `file` or `file:line` entries (must only shrink). */
export const rawRoleComparisonAllowlist = new Set<string>()

export const rawRoleComparisonOptOutMarker = 'raw-role-comparison: opt-out'

const scanRoots = [
	'packages/worker/src',
	'packages/worker/start',
	'packages/worker/universal',
	'packages/worker/client',
] as const

const roleHomes = [
	'packages/worker/src/authorization/',
	'packages/worker/src/orgs/',
] as const

/** Client-safe labels and link hints; grants no access. */
const roleVocabularyFile = 'packages/worker/universal/org-roles.ts'

function isRoleName(name: string) {
	return name === 'role' || name.endsWith('Role')
}

const orgRoleLiterals = new Set(['owner', 'admin', 'member', 'billing'])

const comparisonOperators = new Set([
	ts.SyntaxKind.EqualsEqualsEqualsToken,
	ts.SyntaxKind.ExclamationEqualsEqualsToken,
	ts.SyntaxKind.EqualsEqualsToken,
	ts.SyntaxKind.ExclamationEqualsToken,
])

function isTestFile(file: string) {
	return (
		file.includes('.test.') ||
		file.endsWith('/test-schema.ts') ||
		file.endsWith('-test-schema.ts') ||
		file.includes('/test-support/')
	)
}

async function listTypeScriptFiles(directory: string): Promise<Array<string>> {
	const entries = await readdir(directory, { withFileTypes: true })
	const files: Array<string> = []
	for (const entry of entries) {
		const absolute = path.join(directory, entry.name)
		if (entry.isDirectory()) {
			files.push(...(await listTypeScriptFiles(absolute)))
		} else if (
			entry.isFile() &&
			(entry.name.endsWith('.ts') || entry.name.endsWith('.tsx'))
		) {
			files.push(absolute)
		}
	}
	return files
}

export type RawRoleComparisonViolation = {
	file: string
	line: number
	message: string
}

function isAllowlisted(violation: RawRoleComparisonViolation): boolean {
	return (
		rawRoleComparisonAllowlist.has(`${violation.file}:${violation.line}`) ||
		rawRoleComparisonAllowlist.has(violation.file)
	)
}

function unwrap(node: ts.Expression): ts.Expression {
	let current = node
	while (
		ts.isParenthesizedExpression(current) ||
		ts.isNonNullExpression(current) ||
		ts.isAsExpression(current)
	) {
		current = current.expression
	}
	return current
}

/** A `role` or `somethingRole`, bare or as `x.role`, `x?.role`, `x['role']`. */
function roleOperandName(node: ts.Expression): string | null {
	const operand = unwrap(node)
	if (
		ts.isBinaryExpression(operand) &&
		(operand.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ||
			operand.operatorToken.kind === ts.SyntaxKind.BarBarToken)
	) {
		return roleOperandName(operand.left) ?? roleOperandName(operand.right)
	}
	if (ts.isPropertyAccessExpression(operand)) {
		return isRoleName(operand.name.text) ? operand.getText() : null
	}
	if (
		ts.isElementAccessExpression(operand) &&
		ts.isStringLiteralLike(operand.argumentExpression)
	) {
		return isRoleName(operand.argumentExpression.text)
			? operand.getText()
			: null
	}
	if (ts.isIdentifier(operand)) {
		return isRoleName(operand.text) ? operand.text : null
	}
	return null
}

function orgRoleLiteral(node: ts.Expression): string | null {
	const operand = unwrap(node)
	return ts.isStringLiteralLike(operand) && orgRoleLiterals.has(operand.text)
		? operand.text
		: null
}

function isRoleLiteralList(node: ts.Expression): boolean {
	const list = unwrap(node)
	return (
		ts.isArrayLiteralExpression(list) &&
		list.elements.some((element) => orgRoleLiteral(element) != null)
	)
}

function hasOptOutComment(
	node: ts.Node,
	source: ts.SourceFile,
	text: string,
): boolean {
	let enclosingStatement: ts.Node = node
	while (
		enclosingStatement.parent &&
		!ts.isStatement(enclosingStatement) &&
		!ts.isSourceFile(enclosingStatement.parent)
	) {
		enclosingStatement = enclosingStatement.parent
	}
	const statementStart = enclosingStatement.getStart(source)
	const nodeStartLine = source.getLineAndCharacterOfPosition(
		node.getStart(source),
	).line
	const nodeEndLine = source.getLineAndCharacterOfPosition(node.getEnd()).line
	const hasMarker = (ranges: ReadonlyArray<ts.CommentRange> | undefined) =>
		ranges?.some((range) =>
			text.slice(range.pos, range.end).includes(rawRoleComparisonOptOutMarker),
		) ?? false

	let current: ts.Node | undefined = node
	while (current && !ts.isSourceFile(current)) {
		const isEnclosingStatement = current === enclosingStatement
		const currentStartLine = source.getLineAndCharacterOfPosition(
			current.getStart(source),
		).line
		if (isEnclosingStatement || currentStartLine === nodeStartLine) {
			if (hasMarker(ts.getLeadingCommentRanges(text, current.getFullStart()))) {
				return true
			}
			if (current.getFullStart() >= statementStart) {
				const inlineBefore = ts.getTrailingCommentRanges(
					text,
					current.getFullStart(),
				)
				if (
					inlineBefore?.some(
						(range) =>
							range.kind === ts.SyntaxKind.MultiLineCommentTrivia &&
							source.getLineAndCharacterOfPosition(range.pos).line ===
								nodeStartLine &&
							text
								.slice(range.pos, range.end)
								.includes(rawRoleComparisonOptOutMarker),
					)
				) {
					return true
				}
			}
		}
		const end = current.getEnd()
		if (/^[)\]},;\s]*$/.test(text.slice(node.getEnd(), end))) {
			const trailingPos = text[end] === ',' ? end + 1 : end
			const trailing = ts.getTrailingCommentRanges(text, trailingPos)
			if (
				trailing?.some((range) => {
					const trailingLine = source.getLineAndCharacterOfPosition(
						range.pos,
					).line
					return (
						trailingLine >= nodeStartLine &&
						trailingLine <= nodeEndLine &&
						text
							.slice(range.pos, range.end)
							.includes(rawRoleComparisonOptOutMarker)
					)
				})
			) {
				return true
			}
		}
		if (isEnclosingStatement) break
		current = current.parent
	}
	return false
}

export async function scanRawRoleComparisons(
	root: string = process.cwd(),
): Promise<Array<RawRoleComparisonViolation>> {
	const violations: Array<RawRoleComparisonViolation> = []
	for (const scanRoot of scanRoots) {
		let files: Array<string>
		try {
			files = await listTypeScriptFiles(path.join(root, scanRoot))
		} catch (error) {
			// Only a root that does not exist is skipped; an unreadable one fails.
			if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
			continue
		}
		for (const absolute of files.sort()) {
			const file = path.relative(root, absolute).replaceAll(path.sep, '/')
			if (isTestFile(file)) continue
			if (roleHomes.some((home) => file.startsWith(home))) continue
			if (file === roleVocabularyFile) continue
			const text = await readFile(absolute, 'utf8')
			if (!text.includes('role') && !text.includes('Role')) continue
			const source = ts.createSourceFile(
				file,
				text,
				ts.ScriptTarget.Latest,
				true,
				file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
			)
			const report = (node: ts.Node, operand: string, literal: string) => {
				if (hasOptOutComment(node, source, text)) return
				const line =
					source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
				violations.push({
					file,
					line,
					message: `raw org role comparison (${operand} against ${literal}); use authorize() with an OrgPermission, or a helper in src/orgs/ or src/authorization/`,
				})
			}
			const visit = (node: ts.Node) => {
				if (
					ts.isBinaryExpression(node) &&
					comparisonOperators.has(node.operatorToken.kind)
				) {
					const operand =
						roleOperandName(node.left) ?? roleOperandName(node.right)
					const literal =
						orgRoleLiteral(node.left) ?? orgRoleLiteral(node.right)
					if (operand && literal) report(node, operand, `'${literal}'`)
				} else if (
					ts.isCallExpression(node) &&
					ts.isPropertyAccessExpression(node.expression) &&
					node.expression.name.text === 'includes' &&
					node.arguments.length >= 1 &&
					isRoleLiteralList(node.expression.expression)
				) {
					const operand = roleOperandName(node.arguments[0]!)
					if (operand) report(node, operand, 'a role list')
				} else if (ts.isSwitchStatement(node)) {
					const operand = roleOperandName(node.expression)
					const literal = node.caseBlock.clauses
						.map((clause) =>
							ts.isCaseClause(clause)
								? orgRoleLiteral(clause.expression)
								: null,
						)
						.find((value) => value != null)
					if (operand && literal) report(node, operand, `case '${literal}'`)
				}
				ts.forEachChild(node, visit)
			}
			visit(source)
		}
	}
	return violations
}

export async function main(cwd: string = process.cwd()): Promise<void> {
	const violations = await scanRawRoleComparisons(cwd)
	const actionable = violations.filter((violation) => !isAllowlisted(violation))
	if (actionable.length === 0) {
		console.log('Raw role comparison check passed.')
		return
	}
	console.error(
		[
			`Raw role comparison check failed (${String(actionable.length)} issue(s)).`,
			'Org access goes through authorize() with an explicit OrgPermission (ADR 0062).',
			'Role rules live in packages/worker/src/orgs/ and packages/worker/src/authorization/.',
			`A comparison that is not about an org role may opt out with a "${rawRoleComparisonOptOutMarker}" leading comment on the expression/statement or trailing comment on the same line.`,
			'',
			...actionable.map(
				(violation) =>
					`${violation.file}:${String(violation.line)}: ${violation.message}`,
			),
		].join('\n'),
	)
	process.exitCode = 1
}

if (isExecutedDirectly(import.meta.url)) {
	await main()
}
