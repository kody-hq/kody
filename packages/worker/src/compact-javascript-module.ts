import { parse } from 'acorn'

type Node = {
	type: string
	start: number
	end: number
	[key: string]: unknown
}

const parenthesized = { parenthesized: true }
let previous: WeakRef<Node> | undefined
const sources = new WeakMap<Node, string>()

function isNode(value: unknown): value is Node {
	return value != null && typeof value === 'object' && 'type' in value
}

function normalize(node: Node): Node {
	if (node.type === 'ChainExpression') return normalize(node.expression as Node)
	if (node.type === 'ParenthesizedExpression') {
		const inner = normalize(node.expression as Node)
		inner.extra = parenthesized
		return inner
	}
	switch (node.type) {
		case 'Literal':
			if (typeof node.value === 'string') node.type = 'StringLiteral'
			else if (typeof node.value === 'number') node.type = 'NumericLiteral'
			else if (typeof node.value === 'boolean') node.type = 'BooleanLiteral'
			else if (typeof node.value === 'bigint') node.type = 'BigIntLiteral'
			else if (node.regex) {
				node.type = 'RegExpLiteral'
				node.value = undefined
			} else if (node.value === null) node.type = 'NullLiteral'
			break
		case 'Property':
		case 'MethodDefinition': {
			const key = node.key as Node
			if (
				node.method ||
				node.kind === 'get' ||
				node.kind === 'set' ||
				node.type === 'MethodDefinition'
			) {
				const method = node.value as Node
				node.type =
					node.type === 'Property'
						? 'ObjectMethod'
						: key.type === 'PrivateIdentifier'
							? 'ClassPrivateMethod'
							: 'ClassMethod'
				node.params = method.params
				node.body = method.body
				node.generator = method.generator
				node.async = method.async
				node.value = undefined
			} else node.type = 'ObjectProperty'
			break
		}
		case 'PropertyDefinition':
			node.type =
				(node.key as Node).type === 'PrivateIdentifier'
					? 'ClassPrivateProperty'
					: 'ClassProperty'
			break
		case 'PrivateIdentifier':
			node.type = 'PrivateName'
			node.id = {
				type: 'Identifier',
				name: node.name,
				start: node.start + 1,
				end: node.end,
			}
			node.name = undefined
			break
		case 'ExportAllDeclaration':
			if (isNode(node.exported)) {
				node.type = 'ExportNamedDeclaration'
				node.specifiers = [
					{
						type: 'ExportNamespaceSpecifier',
						start: node.start + 'export '.length,
						end: node.exported.end,
						exported: node.exported,
					},
				]
				node.exported = undefined
			}
			break
		case 'ExpressionStatement':
			if (typeof node.directive === 'string' && isNode(node.expression)) {
				node.type = 'Directive'
				node.expression.type = 'DirectiveLiteral'
				node.expression.value = node.directive
				node.value = node.expression
				node.expression = undefined
			}
			break
	}
	for (const key in node) {
		const child = node[key]
		if (Array.isArray(child)) {
			for (let index = 0; index < child.length; index++) {
				if (isNode(child[index])) child[index] = normalize(child[index])
			}
		} else if (isNode(child)) {
			node[key] = normalize(child)
		}
	}
	if (node.type === 'CallExpression' || node.type === 'MemberExpression') {
		const inner = node.type === 'CallExpression' ? node.callee : node.object
		if (
			node.optional ||
			(isNode(inner) &&
				inner.extra !== parenthesized &&
				(inner.type === 'OptionalCallExpression' ||
					inner.type === 'OptionalMemberExpression'))
		) {
			node.type = `Optional${node.type}`
		}
	}
	return node
}

function parseWithNormalizedDiagnostics(source: string) {
	try {
		return parse(source, {
			ecmaVersion: 'latest',
			sourceType: 'module',
			locations: false,
			preserveParens: true,
		})
	} catch (error) {
		if (!(error instanceof SyntaxError)) throw error
		const diagnostic = error as SyntaxError & {
			loc: { line: number; column: number }
		}
		const suffix = ` (${diagnostic.loc.line}:${diagnostic.loc.column})`
		const message = error.message.slice(0, -suffix.length)
		if (
			/^(?:Identifier '.+' has already been declared|Export '.+' is not defined|Unexpected character '.+'|Argument name clash|Unterminated (?:string constant|comment|regular expression)|'return' outside of function)$/.test(
				message,
			)
		) {
			error.message = `${message}.${suffix}`
		}
		throw error
	}
}

/** Normalize in place; the shared scanner walk then counts Babel cardinality. */
export function parseCompactJavaScriptModule(source: string): Node {
	const cached = previous?.deref()
	if (cached && sources.get(cached) === source) return cached
	const program = normalize(
		parseWithNormalizedDiagnostics(source) as unknown as Node,
	)
	if (source.startsWith('#!')) {
		const end = source.search(/[\r\n\u2028\u2029]/)
		program.interpreter = {
			type: 'InterpreterDirective',
			start: 0,
			end: end === -1 ? source.length : end,
		}
	}
	const result = { type: 'File', start: 0, end: source.length, program }
	sources.set(result, source)
	previous = new WeakRef(result)
	return result
}
