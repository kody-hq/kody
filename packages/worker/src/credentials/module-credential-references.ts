import {
	type AstNode,
	constantsWithoutShadows,
	findPlaceholders,
	forEachScannableModule,
	getCalleeName,
	getCalleeObjectName,
	getNodeName,
	type NameKind,
	resolveStringExpression,
	templateElementText,
	unwrapExpression,
	walkAst,
} from '#worker/credentials/module-placeholder-scan.ts'
/**
 * Where a credential reference comes from: a placeholder in a string, or the
 * `kody:runtime` helper named here.
 */
export type CredentialReferenceVia =
	| 'placeholder'
	| 'createAuthenticatedFetch'
	| 'packageSecrets'
	| 'basic'
	| 'oauthClientCredentials'
	| 'secretJwtSign'
	| 'packageSecretGet'
	| 'packageSecretHas'
	| 'integrationTokenRefresh'

/** What a module scan reports, one call per reference. */
export type CredentialReferenceHandlers = {
	/** A credential named by a known string. */
	named: (name: string, kind: NameKind, via: CredentialReferenceVia) => void
	/** A credential whose name is only known at run time. */
	computed: (kind: NameKind, via: CredentialReferenceVia) => void
	/** A literal reference that names no slot: a vault ref or unreadable text. */
	unnamed: (via: CredentialReferenceVia) => void
}

type Scan = CredentialReferenceHandlers & {
	/** Module-level string constants, declared or relatively imported. */
	constants: ReadonlyMap<string, string>
}

const textNameArgumentCalls: Array<{
	pattern: RegExp
	kind: NameKind
	via: CredentialReferenceVia
}> = [
	{
		pattern: /\bcreateAuthenticatedFetch\s*\(\s*(['"`])?/g,
		kind: 'integration',
		via: 'createAuthenticatedFetch',
	},
	{
		pattern: /\bpackageSecrets\s*(?:\?\.|\.)\s*(?:get|has)\s*\(\s*(['"`])?/g,
		kind: 'secret',
		via: 'packageSecrets',
	},
]

/**
 * Helper calls whose first argument (or named fields) name a credential. Read
 * with {@link ownEntry}: a callee named after an Object.prototype method
 * (`toString`, `hasOwnProperty`) must not match.
 */
const nameArgumentCallees: Record<string, NameKind> = {
	createAuthenticatedFetch: 'integration',
}
const nameFieldCallees: Record<
	string,
	{
		kind: NameKind
		via: CredentialReferenceVia
		fields: Array<string>
	}
> = {
	basic: {
		kind: 'secret',
		via: 'basic',
		fields: ['usernameSecret', 'passwordSecret'],
	},
	oauthClientCredentials: {
		kind: 'secret',
		via: 'oauthClientCredentials',
		fields: ['clientIdSecret', 'clientSecretSecret'],
	},
	secretJwtSign: {
		kind: 'secret',
		via: 'secretJwtSign',
		fields: ['private_key_secret_name'],
	},
	packageSecretGet: {
		kind: 'secret',
		via: 'packageSecretGet',
		fields: ['alias'],
	},
	packageSecretHas: {
		kind: 'secret',
		via: 'packageSecretHas',
		fields: ['alias'],
	},
	integrationTokenRefresh: {
		kind: 'integration',
		via: 'integrationTokenRefresh',
		fields: ['name'],
	},
}
const packageSecretsMethods = new Set(['get', 'has'])

function ownEntry<Value>(record: Record<string, Value>, key: string) {
	return Object.hasOwn(record, key) ? record[key] : undefined
}

function classifyStringPiece(text: string, scan: Scan) {
	for (const placeholder of findPlaceholders(text)) {
		switch (placeholder.kind) {
			case 'secret':
			case 'integration':
				for (const name of placeholder.names) {
					scan.named(name, placeholder.kind, 'placeholder')
				}
				break
			case 'vault':
				scan.unnamed('placeholder')
				break
			case 'computed':
				scan.computed(placeholder.nameKind, 'placeholder')
				break
			default: {
				const exhaustive: never = placeholder
				throw new Error(`Unhandled placeholder: ${String(exhaustive)}`)
			}
		}
	}
}

function classifyNameExpression(
	node: AstNode | undefined,
	kind: NameKind,
	via: CredentialReferenceVia,
	scan: Scan,
	ancestors: ReadonlyArray<AstNode> = [],
) {
	const name = resolveStringExpression(
		node,
		constantsWithoutShadows(scan.constants, ancestors),
	)
	if (name == null) scan.computed(kind, via)
	else scan.named(name, kind, via)
}

function classifyNamedFields(
	argument: AstNode | undefined,
	spec: (typeof nameFieldCallees)[string],
	scan: Scan,
	ancestors: ReadonlyArray<AstNode>,
) {
	if (argument?.type !== 'ObjectExpression') {
		if (argument) scan.computed(spec.kind, spec.via)
		return
	}
	for (const property of argument.properties ?? []) {
		if (property.type !== 'ObjectProperty' || property.computed === true) {
			scan.computed(spec.kind, spec.via)
			continue
		}
		const key = getNodeName(property.key)
		if (key == null) continue
		if (spec.fields.includes(key)) {
			classifyNameExpression(
				property.value as AstNode,
				spec.kind,
				spec.via,
				scan,
				ancestors,
			)
		}
	}
}

function isCompositeString(node: AstNode) {
	if (node.type === 'TemplateLiteral') {
		return (node.expressions ?? []).length > 0
	}
	return node.type === 'BinaryExpression' && node.operator === '+'
}

function isConcatenatedIdentifier(
	node: AstNode,
	ancestors: ReadonlyArray<AstNode>,
) {
	for (let index = ancestors.length - 1; index >= 0; index -= 1) {
		const parent = ancestors[index]!
		if (unwrapExpression(parent) === node) continue
		return (
			parent.type === 'BinaryExpression' &&
			parent.operator === '+' &&
			(unwrapExpression(parent.left) === node ||
				unwrapExpression(parent.right) === node)
		)
	}
	return false
}

function detectInParsedModule(parsed: AstNode, scan: Scan) {
	const oauthAliases = new Map<string, string>()
	for (const declaration of parsed.program?.body ?? []) {
		if (
			declaration.type !== 'ImportDeclaration' ||
			getNodeName(declaration.source) !== 'kody:runtime'
		)
			continue
		for (const specifier of declaration.specifiers ?? []) {
			if (
				specifier.type !== 'ImportSpecifier' ||
				getNodeName(specifier.imported) !== 'createAuthenticatedFetch'
			)
				continue
			const local = getNodeName(specifier.local)
			if (local) oauthAliases.set(local, 'integration')
		}
	}
	const resolvedPieces = new WeakSet<AstNode>()
	walkAst(parsed, (node, ancestors) => {
		if (resolvedPieces.has(node)) return
		if (isCompositeString(node)) {
			const resolved = resolveStringExpression(
				node,
				constantsWithoutShadows(scan.constants, ancestors),
			)
			if (resolved != null) {
				walkAst(node, (piece) => resolvedPieces.add(piece))
				classifyStringPiece(resolved, scan)
				return
			}
		}
		switch (node.type) {
			case 'Identifier': {
				if (!isConcatenatedIdentifier(node, ancestors)) return
				const value = resolveStringExpression(
					node,
					constantsWithoutShadows(scan.constants, ancestors),
				)
				if (value != null) classifyStringPiece(value, scan)
				return
			}
			case 'StringLiteral': {
				const value = getNodeName(node)
				if (value == null) return
				classifyStringPiece(value, scan)
				return
			}
			case 'TemplateElement': {
				classifyStringPiece(templateElementText(node), scan)
				return
			}
			case 'CallExpression':
			case 'OptionalCallExpression': {
				const calleeName = getCalleeName(node.callee)
				if (calleeName == null) return
				const firstArgument = node.arguments?.[0]
				const isOAuthAlias =
					unwrapExpression(node.callee)?.type === 'Identifier' &&
					oauthAliases.has(calleeName) &&
					constantsWithoutShadows(oauthAliases, ancestors).has(calleeName)
				const nameKind = isOAuthAlias
					? 'integration'
					: ownEntry(nameArgumentCallees, calleeName)
				if (nameKind) {
					if (firstArgument) {
						classifyNameExpression(
							firstArgument,
							nameKind,
							'createAuthenticatedFetch',
							scan,
							ancestors,
						)
					}
					return
				}
				const objectName = getCalleeObjectName(node.callee)
				if (
					objectName === 'packageSecrets' &&
					packageSecretsMethods.has(calleeName)
				) {
					if (firstArgument) {
						classifyNameExpression(
							firstArgument,
							'secret',
							'packageSecrets',
							scan,
							ancestors,
						)
					}
					return
				}
				if (calleeName === 'basic' && objectName !== 'secretHeaders') return
				const fieldSpec = ownEntry(nameFieldCallees, calleeName)
				if (fieldSpec) {
					classifyNamedFields(firstArgument, fieldSpec, scan, ancestors)
				}
				return
			}
			default:
				return
		}
	})
}

/** Unparseable modules fall back to text: weaker, but never silent. */
function detectInUnparsedModule(source: string, scan: Scan) {
	/** The quoted name opened at `match`, or a computed finding. */
	const classifyQuoted = (
		match: RegExpMatchArray,
		kind: NameKind,
		via: CredentialReferenceVia,
	) => {
		const quote = match[1]
		if (!quote) {
			scan.computed(kind, via)
			return
		}
		const start = match.index! + match[0].length
		const end = source.indexOf(quote, start)
		if (end === -1) scan.unnamed(via)
		else scan.named(source.slice(start, end), kind, via)
	}
	classifyStringPiece(source, scan)
	for (const { pattern, kind, via } of textNameArgumentCalls) {
		for (const match of source.matchAll(pattern)) {
			classifyQuoted(match, kind, via)
		}
	}
	for (const [callee, spec] of Object.entries(nameFieldCallees)) {
		const call =
			callee === 'basic'
				? /\bsecretHeaders\s*(?:\?\.|\.)\s*basic\s*\(/
				: new RegExp(`\\b${callee}\\s*\\(`)
		if (!call.test(source)) continue
		let namedField = false
		for (const field of spec.fields) {
			for (const match of source.matchAll(
				new RegExp(`\\b${field}\\s*:\\s*(['"\`])?`, 'g'),
			)) {
				namedField = true
				classifyQuoted(match, spec.kind, spec.via)
			}
		}
		if (!namedField) scan.computed(spec.kind, spec.via)
	}
}

export async function scanModuleCredentialReferences(
	files: Record<string, string>,
	handlersFor: (path: string, parsed: boolean) => CredentialReferenceHandlers,
) {
	await forEachScannableModule(files, (path, parsed, constants) => {
		const handlers = handlersFor(path, parsed != null)
		if (parsed) {
			detectInParsedModule(parsed, { ...handlers, constants })
		} else {
			detectInUnparsedModule(files[path]!, {
				...handlers,
				constants: new Map(),
			})
		}
	})
}
