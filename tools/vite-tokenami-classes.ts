import { css, type TokenamiProperties } from '@tokenami/css'
import type { ESTree, Plugin } from 'vite'

function importsTokenamiCss(node: ESTree.Statement | ESTree.ModuleDeclaration) {
	return (
		node.type === 'ImportDeclaration' &&
		node.source.value === '@tokenami/css' &&
		node.specifiers.some(
			(spec) =>
				spec.type === 'ImportSpecifier' &&
				spec.imported.type === 'Identifier' &&
				spec.imported.name === 'css' &&
				spec.local.name === 'css',
		)
	)
}

// Match only const [name] = css.compose({ '--property': literal })().
// Keep includes, variants, style metadata and overrides in the runtime.
function staticClass(item: ESTree.VariableDeclarator, source: string) {
	const { id, init } = item
	if (
		id.type !== 'ArrayPattern' ||
		id.elements.length !== 1 ||
		id.elements[0]?.type !== 'Identifier' ||
		init?.type !== 'CallExpression' ||
		init.arguments.length ||
		init.callee.type !== 'CallExpression' ||
		init.callee.arguments.length !== 1 ||
		source.slice(init.callee.callee.start, init.callee.callee.end) !==
			'css.compose'
	)
		return

	const [input] = init.callee.arguments
	if (input?.type !== 'ObjectExpression') return
	const values: Record<string, string | number> = {}
	for (const property of input.properties) {
		if (
			property.type !== 'Property' ||
			property.computed ||
			property.key.type !== 'Literal' ||
			typeof property.key.value !== 'string' ||
			!property.key.value.startsWith('--') ||
			property.value.type !== 'Literal' ||
			(typeof property.value.value !== 'string' &&
				typeof property.value.value !== 'number')
		)
			return
		values[property.key.value] = property.value.value
	}
	const [name] = css.compose(values as TokenamiProperties)()
	if (name) return `${id.elements[0].name} = ${JSON.stringify(name)}`
}

// Tokenami still scans the original files. Resolve static classes with the
// library itself so the Worker and client don't ship a second copy of the CSS.
export function tokenamiClasses(): Plugin {
	return {
		name: 'tokenami-classes',
		apply: 'build',
		enforce: 'post',
		transform: {
			filter: {
				id: /\/packages\/worker\/(?:start|client|universal)\/.*\.tsx?$/,
				code: /css\.compose\(/,
			},
			handler(source, _id, { ast, magicString }) {
				if (!ast?.body.some(importsTokenamiCss) || !magicString) return
				for (const statement of ast.body) {
					const vars =
						statement.type === 'ExportNamedDeclaration'
							? statement.declaration
							: statement
					if (vars?.type !== 'VariableDeclaration' || vars.kind !== 'const')
						continue
					for (const item of vars.declarations) {
						const replacement = staticClass(item, source)
						if (replacement)
							magicString.overwrite(item.start, item.end, replacement)
					}
				}
				if (magicString.hasChanged()) return { code: magicString }
			},
		},
	}
}
