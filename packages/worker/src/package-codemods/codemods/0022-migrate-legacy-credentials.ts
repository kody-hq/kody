import {
	scanPackageCredentials,
	isVaultCredentialUsePlacement,
} from '#worker/credentials/credential-inventory-scan.ts'
import {
	bodyPlacementSchema,
	isCanonicalEndpoint,
} from '#worker/credentials/body-placement.ts'
import { formPlacementSchema } from '#worker/credentials/form-placement.ts'
import { pathPlacementSchema } from '#worker/credentials/path-placement.ts'
import {
	type AstNode,
	findPlaceholderMatches,
	forEachScannableModule,
	getNodeName,
	resolveStringExpression,
	shadowedConstantNames,
	walkAst,
} from '#worker/credentials/module-placeholder-scan.ts'
import { packageCredentialSlotNamePattern } from '#worker/package-registry/types.ts'
import type { PackageCodemod, PackageCodemodFinding } from '../types.ts'
import {
	scanMintedCalls,
	scanModuleCredentialReferences,
} from './0010-detect-legacy-credential-patterns.ts'
import {
	mintedBinding,
	inferCredentialNames,
	summarizeModuleNames,
} from './0013-infer-credential-names.ts'

type Edit = { start: number; end: number; text: string }
type NeedKind = 'secret' | 'oauth' | 'url'
type Mapping = { key: string; kind: NeedKind }
type RequestMigration = {
	mappings: Array<Mapping>
	arguments: string
	approval: Record<string, unknown>
}

function property(node: AstNode) {
	return node.type === 'ObjectProperty' && !node.computed
		? getNodeName(node.key)
		: null
}

function properties(node: AstNode | undefined) {
	if (node?.type !== 'ObjectExpression') return null
	const fields = node.properties ?? []
	const keys = fields.map(property)
	return keys.includes(null) || new Set(keys).size !== keys.length
		? null
		: fields
}

function literal(node?: AstNode) {
	return node?.type === 'StringLiteral' ? getNodeName(node) : null
}

function wholeKey(text: string | null) {
	if (!text || text.includes('|ref=')) return null
	const match = findPlaceholderMatches(text)[0]
	return match?.kind === 'secret' &&
		!match.scope &&
		match.start === 0 &&
		match.end === text.length
		? match.names[0]!
		: null
}

function member(
	node: AstNode | undefined,
	object: string | undefined,
	name: string,
) {
	return (
		object !== undefined &&
		node?.type === 'MemberExpression' &&
		!node.computed &&
		node.object?.type === 'Identifier' &&
		getNodeName(node.object) === object &&
		getNodeName(node.property) === name
	)
}

function bearerHandleMigration(input: {
	ast: AstNode
	source: string
	calls: ReadonlyMap<AstNode, ReadonlyArray<AstNode>>
	identifiers: ReadonlyMap<string, number>
	kody: string | undefined
	oauth: string | undefined
}) {
	const proposals: Array<{
		edits: Array<Edit>
		approval: Record<string, unknown>
		offset: number
	}> = []
	const { ast, source, calls, identifiers, kody, oauth } = input
	const edit = (node: AstNode, text: string): Edit => ({
		start: node.start as number,
		end: node.end as number,
		text,
	})
	walkAst(ast, (node, ancestors) => {
		if (
			node.type !== 'VariableDeclarator' ||
			!node.id ||
			node.init?.type !== 'AwaitExpression'
		)
			return
		const block = ancestors.at(-2)
		if (block?.type !== 'BlockStatement' || ancestors.at(-1)?.kind !== 'const')
			return

		const producer = node.init.argument
		if (producer?.type !== 'CallExpression' || producer.arguments?.length !== 1)
			return
		const jwt = member(producer.callee, kody, 'secretJwtSign')
		const structured =
			oauth !== undefined &&
			producer.callee?.type === 'Identifier' &&
			getNodeName(producer.callee) === oauth
		if (!jwt && !structured) return
		const binding = mintedBinding(node.id, jwt)
		const localName = binding?.name
		if (
			!localName ||
			identifiers.get(localName) !== (binding.field === localName ? 3 : 2)
		)
			return
		const arg = producer.arguments[0]!
		const options = properties(arg)
		if (!options || options.some((entry) => property(entry) === 'placement'))
			return
		const format = options.find((entry) => property(entry) === 'tokenFormat')
		const mode = literal(format?.value as AstNode | undefined)
		if (format && mode !== 'legacy' && mode !== 'structured') return
		const field = jwt ? 'jwt' : 'access_token'
		const reference = (key: string) =>
			binding.field
				? binding.field === key
					? localName
					: null
				: localName + '.' + key
		const text = (item: AstNode) =>
			source.slice(item.start as number, item.end as number)
		for (const [request, requestAncestors] of calls) {
			if (!requestAncestors.includes(block)) continue
			if (
				request.callee?.type !== 'Identifier' ||
				getNodeName(request.callee) !== 'fetch' ||
				request.arguments?.length !== 2
			)
				continue
			const endpoint = literal(request.arguments[0])
			const init = properties(request.arguments[1])
			const headers = properties(
				init?.find((entry) => property(entry) === 'headers')?.value as
					| AstNode
					| undefined,
			)
			if (
				!endpoint ||
				!isCanonicalEndpoint(endpoint) ||
				!headers ||
				new Set(headers.map((entry) => property(entry)?.toLowerCase())).size !==
					headers.length ||
				headers.length !== 1
			)
				continue
			const auth = headers[0]!
			const key = property(auth)?.toLowerCase()
			const value = auth.value as AstNode
			if (
				(value.start as number) < (producer.end as number) ||
				findPlaceholderMatches(text(request), true).length
			)
				continue
			if (key === 'authorization') {
				const ref = reference(field)
				if (
					!ref ||
					mode === 'structured' ||
					text(value) !== '`Bearer ${' + ref + '}`'
				)
					continue
			} else if (key === 'x-kody-credential-client') {
				if (!jwt && mode !== 'structured') continue
				if (
					value.type !== 'CallExpression' ||
					!member(value.callee, 'JSON', 'stringify') ||
					value.arguments?.length !== 1
				)
					continue
				const envelope = properties(value.arguments[0])
				const handle = envelope?.find((entry) => property(entry) === 'handle')
					?.value as AstNode | undefined
				const placement = properties(
					envelope?.find((entry) => property(entry) === 'placement')?.value as
						| AstNode
						| undefined,
				)
				if (
					envelope?.length !== 2 ||
					!handle ||
					text(handle) !== reference(jwt ? 'jwt_handle' : field) ||
					placement?.length !== 1 ||
					property(placement[0]!) !== 'kind' ||
					literal(placement[0]!.value as AstNode) !== 'bearer'
				)
					continue
			} else continue
			const edits = [
				edit(node.id, localName),
				edit(request.callee, localName + '.fetch'),
				edit(
					init!.find((entry) => property(entry) === 'headers')!
						.value as AstNode,
					'{}',
				),
				format
					? edit(format, "tokenFormat: 'client'")
					: edit(arg, "{ tokenFormat: 'client', " + text(arg).slice(1)),
			]
			proposals.push({
				edits,
				offset: request.start as number,
				approval: {
					kind: jwt ? 'jwt-handle' : 'structured-token-response',
					endpoint,
					placement: { kind: 'bearer' },
					reviewDestination: true,
				},
			})
		}
	})
	return proposals
}

function literalRequest(
	node: AstNode,
	source: string,
	mounts: Record<string, unknown>,
	packageSecrets: string | undefined,
	unshadowed: (name: string) => boolean,
	constants: ReadonlyMap<string, string>,
	reportUnresolved: (reason: string) => void,
): RequestMigration | null {
	const [urlNode, initNode] = node.arguments ?? []
	const urlText = resolveStringExpression(urlNode, constants)
	if (!urlText || (node.arguments?.length ?? 0) > 2) return null
	const wholeUrl = wholeKey(urlText)
	let url: URL
	try {
		url = new URL(wholeUrl ? 'https://migration.invalid' : urlText)
	} catch {
		return null
	}
	if (url.protocol !== 'https:' || url.username || url.password || url.hash)
		return null
	const slice = (value: AstNode) =>
		source.slice(value.start as number, value.end as number)
	const init = initNode ? properties(initNode) : []
	if (!init) return null
	const headers = init.find((field) => property(field) === 'headers')
	const headerFields = headers ? properties(headers.value as AstNode) : []
	if (!headerFields) return null
	const bodyNode = init.find((field) => property(field) === 'body')?.value as
		| AstNode
		| undefined
	const staticStrings = new Map<number, Edit>()
	const collectString = (value: AstNode | undefined) => {
		const text = resolveStringExpression(value, constants)
		if (!value || text === null) return false
		staticStrings.set(value.start as number, {
			start: value.start as number,
			end: value.end as number,
			text: JSON.stringify(text),
		})
		return true
	}
	collectString(urlNode)
	let hasNestedBinding = false
	const collectStrings = (root: AstNode) => {
		const resolved = new Set<AstNode>()
		walkAst(root, (value, parents) => {
			if (
				value.type === 'VariableDeclaration' ||
				shadowedConstantNames(parents, value).size > 0
			)
				hasNestedBinding = true
			const parent = parents.at(-1)
			if (
				value.type === 'Identifier' &&
				parent?.computed !== true &&
				(parent?.key === value ||
					((parent?.type === 'MemberExpression' ||
						parent?.type === 'OptionalMemberExpression') &&
						parent.property === value))
			)
				return
			if (
				!parents.some((parent) => resolved.has(parent)) &&
				collectString(value)
			)
				resolved.add(value)
		})
	}
	for (const field of headerFields) collectStrings(field.value as AstNode)
	if (bodyNode) collectStrings(bodyNode)
	const callStart = node.start as number
	let matchSource = slice(node)
	for (const { start, end, text } of [...staticStrings.values()].sort(
		(left, right) => right.start - left.start,
	)) {
		matchSource =
			matchSource.slice(0, start - callStart) +
			text +
			matchSource.slice(end - callStart)
	}
	const allMatches = findPlaceholderMatches(matchSource)
	const mountedReads = headerFields.filter((field) => {
		const value = field.value as AstNode
		return (
			value?.type === 'CallExpression' &&
			member(value.callee, packageSecrets, 'get')
		)
	})
	if (hasNestedBinding && (allMatches.length || mountedReads.length)) {
		reportUnresolved('nested binding in request headers or body')
		return null
	}
	if (allMatches.length + mountedReads.length !== 1) return null
	const asArguments = (
		nextUrl: string,
		removeHeader?: AstNode,
		nextBody?: string,
	) => {
		const rest = init.flatMap((field) => {
			if (property(field) === 'body' && nextBody !== undefined)
				return [`body: ${nextBody}`]
			if (field !== headers || !removeHeader) return [slice(field)]
			const retained = headerFields.filter((entry) => entry !== removeHeader)
			return retained.length
				? [`headers: { ${retained.map(slice).join(', ')} }`]
				: []
		})
		return [
			JSON.stringify(nextUrl),
			...(rest.length ? [`{ ${rest.join(', ')} }`] : []),
		].join(', ')
	}
	if (
		new Set(headerFields.map((field) => property(field)?.toLowerCase()))
			.size !== headerFields.length
	)
		return null
	if (
		headerFields.some(
			(field) => property(field)?.toLowerCase() === 'x-kody-secret-resolution',
		)
	)
		return null
	const host = url.hostname
	if (wholeUrl)
		return {
			mappings: [{ key: wholeUrl, kind: 'url' }],
			arguments: asArguments('/'),
			approval: { kind: 'url', requireReviewedDestination: true },
		}
	const methodField = init.find((field) => property(field) === 'method')
	const method = methodField
		? literal(methodField.value as AstNode)?.toUpperCase()
		: 'GET'
	if (!url.search) {
		const segments = urlText
			.slice(urlText.indexOf('/', url.origin.length) + 1)
			.split('/')
		const keys = segments.map(wholeKey)
		const key = keys.find((name) => name !== null)
		if (key && urlText.startsWith(url.origin + '/')) {
			const { success } = pathPlacementSchema.safeParse({
				kind: 'path',
				packageId: 'review',
				origin: url.origin,
				method,
				segments: segments.map((segment, index) =>
					keys[index] ? { credential: true } : segment,
				),
			})
			if (success)
				return {
					mappings: [{ key, kind: 'secret' }],
					arguments: asArguments(
						url.origin +
							'/' +
							segments.filter((_, index) => !keys[index]).join('/'),
					),
					approval: {
						kind: 'path',
						origin: url.origin,
						method,
						segments: segments.map((segment, index) =>
							keys[index] ? { credential: true } : segment,
						),
					},
				}
		}
	}
	const contentTypeField = headerFields.find(
		(field) => property(field)?.toLowerCase() === 'content-type',
	)
	const contentType = literal(contentTypeField?.value as AstNode | undefined)
	if (
		bodyNode &&
		isCanonicalEndpoint(urlText) &&
		!headerFields.some(
			(field) => property(field)?.toLowerCase() === 'content-encoding',
		)
	) {
		const bodyCall =
			bodyNode.type === 'CallExpression' &&
			member(bodyNode.callee, 'JSON', 'stringify') &&
			unshadowed('JSON') &&
			contentType === 'application/json'
				? 'json'
				: bodyNode.type === 'NewExpression' &&
					  bodyNode.callee?.type === 'Identifier' &&
					  getNodeName(bodyNode.callee) === 'URLSearchParams' &&
					  unshadowed('URLSearchParams') &&
					  (!contentTypeField ||
							contentType === 'application/x-www-form-urlencoded')
					? 'form'
					: null
		const fields =
			bodyCall && bodyNode.arguments?.length === 1
				? properties(bodyNode.arguments[0])
				: null
		if (
			bodyCall === 'json' &&
			fields?.some((field) => property(field) === 'toJSON')
		)
			return null
		for (const field of fields ?? []) {
			const key = wholeKey(literal(field.value as AstNode))
			if (!key) continue
			const name = property(field)!
			const placement = {
				kind: 'body',
				endpoint: urlText,
				method,
				mediaType:
					bodyCall === 'json'
						? 'application/json'
						: 'application/x-www-form-urlencoded',
				fields: bodyCall === 'json' ? [[name]] : [name],
			}
			const schema =
				bodyCall === 'json' ? bodyPlacementSchema : formPlacementSchema
			if (!schema.safeParse({ ...placement, packageId: 'review' }).success)
				return null
			const object = `{ ${fields!
				.filter((entry) => entry !== field)
				.map(slice)
				.join(', ')} }`
			return {
				mappings: [{ key, kind: 'secret' }],
				arguments: asArguments(
					urlText,
					undefined,
					`${bodyCall === 'json' ? 'JSON.stringify' : 'new URLSearchParams'}(${object})`,
				),
				approval: placement,
			}
		}
		const multipart = literal(bodyNode)
		const boundary =
			/^multipart\/form-data;\s*boundary=([a-zA-Z0-9'+_.-]{1,70})$/i.exec(
				contentType ?? '',
			)?.[1]
		if (multipart && boundary) {
			const marker = `--${boundary}`
			const parts = multipart.split(marker)
			if (parts[0] === '' && parts.at(-1) === '--\r\n') {
				const fields = parts
					.slice(1, -1)
					.map((part) =>
						/^\r\nContent-Disposition: form-data; name="([^"\r\n]+)"\r\n\r\n([^\r\n]*)\r\n$/i.exec(
							part,
						),
					)
				if (
					fields.every((field) => field !== null) &&
					new Set(fields.map((field) => field[1])).size === fields.length
				) {
					const index = fields.findIndex((field) => wholeKey(field[2]!))
					if (index !== -1) {
						const [, name, value] = fields[index]!
						const placement = {
							kind: 'body',
							endpoint: urlText,
							method,
							mediaType: 'multipart/form-data',
							fields: [name],
						}
						if (
							formPlacementSchema.safeParse({
								...placement,
								packageId: 'review',
							}).success
						) {
							parts.splice(index + 1, 1)
							return {
								mappings: [{ key: wholeKey(value!)!, kind: 'secret' }],
								arguments: asArguments(
									urlText,
									undefined,
									JSON.stringify(parts.join(marker)),
								),
								approval: placement,
							}
						}
					}
				}
			}
		}
	}
	for (const field of headerFields) {
		const name = property(field)!
		const value = field.value as AstNode
		const text = resolveStringExpression(value, constants)
		const match = text == null ? undefined : findPlaceholderMatches(text)[0]
		let key: string | null = null
		if (mountedReads.includes(field)) {
			const alias = literal(value.arguments?.[0])
			const mount = alias && Object.hasOwn(mounts, alias) ? mounts[alias] : null
			if (value.arguments?.length !== 1 || !mount || typeof mount !== 'object')
				return null
			const { name: mountedName, scope } = mount as {
				name?: unknown
				scope?: unknown
			}
			if (typeof mountedName !== 'string' || scope === 'session') return null
			key = mountedName
		} else if (
			match?.kind === 'secret' &&
			!match.scope &&
			!text?.includes('|ref=')
		) {
			key = match.names[0] ?? null
		}
		const args = asArguments(urlText, field)
		if (key) {
			const format =
				match && text !== null
					? text.slice(0, match.start) + '{value}' + text.slice(match.end)
					: '{value}'
			if (/\{value\}.*\{value\}|[^\x20-\x7e]/.test(format)) return null
			return {
				mappings: [{ key, kind: 'secret' }],
				arguments: args,
				approval: { host, inject: { kind: 'header', name, format } },
			}
		}
		if (
			match?.kind === 'integration-token' &&
			name.toLowerCase() === 'authorization' &&
			text !== null &&
			text === `Bearer ${text.slice(match.start, match.end)}`
		) {
			return {
				mappings: [{ key: match.names[0]!, kind: 'oauth' }],
				arguments: args,
				approval: { host },
			}
		}
		if (
			match?.kind === 'secret-basic' &&
			!match.scope &&
			name.toLowerCase() === 'authorization' &&
			text !== null &&
			text === text.slice(match.start, match.end)
		) {
			const method = init.find((entry) => property(entry) === 'method')
			const verb = method ? literal(method.value as AstNode) : 'GET'
			if (
				!verb ||
				!/^(GET|HEAD|POST|PUT|PATCH|DELETE)$/i.test(verb) ||
				!isCanonicalEndpoint(url.href) ||
				headerFields.some(
					(header) =>
						header !== field && property(header)?.toLowerCase() !== 'accept',
				) ||
				init.some((entry) => property(entry) === 'body')
			)
				return null
			const [usernameKey, passwordKey] = match.names as [string, string]
			return {
				mappings: [
					{ key: usernameKey, kind: 'secret' },
					{ key: passwordKey, kind: 'secret' },
				],
				arguments: args,
				approval: {
					endpoint: url.href,
					method: verb.toUpperCase(),
					composition: { kind: 'basic', usernameKey, passwordKey },
				},
			}
		}
	}
	for (const [param, value] of url.searchParams) {
		const match = findPlaceholderMatches(value)[0]
		if (
			match?.kind !== 'secret' ||
			match.scope ||
			value.includes('|ref=') ||
			match.start !== 0 ||
			match.end !== value.length ||
			url.searchParams.getAll(param).length !== 1
		)
			continue
		const remaining = urlText.slice(0, urlText.indexOf('?'))
		const parts = urlText.slice(urlText.indexOf('?') + 1).split('&')
		const publicParts = parts.filter(
			(part) => !findPlaceholderMatches(part).length,
		)
		return {
			mappings: [{ key: match.names[0]!, kind: 'secret' }],
			arguments: asArguments(
				remaining + (publicParts.length ? `?${publicParts.join('&')}` : ''),
			),
			approval: { host, inject: { kind: 'query', param } },
		}
	}
	return null
}

async function transform(
	files: Record<string, string>,
	context: Parameters<PackageCodemod['transform']>[1],
) {
	const manifestPath = context.manifestPath || 'package.json'
	const root = context.sourceRoot?.replace(/^\/+|\/+$/g, '')
	const prefix = root ? `${root}/` : ''
	const owned = Object.fromEntries(
		Object.entries(files)
			.filter(([path]) => path.startsWith(prefix))
			.map(([path, text]) => [path.slice(prefix.length), text]),
	)
	const needsManual: Array<PackageCodemodFinding> = []
	let manifest: {
		kody?: {
			credentials?: Record<
				string,
				{
					kind?: string
					multiple?: boolean
					provider?: string
					supplier?: string
				}
			>
			secretMounts?: Record<string, unknown>
			app?: unknown
		}
	}
	try {
		manifest = JSON.parse(files[manifestPath] ?? '')
		if (!manifest?.kody)
			return { files, changed: false, changedPaths: [], needsManual }
	} catch {
		return { files, changed: false, changedPaths: [], needsManual }
	}
	const slots = manifest.kody.credentials ?? {}
	const additions = new Map<string, NeedKind>()
	const changes: Record<string, string> = {}
	const reviews: Array<Record<string, unknown>> = []
	const summaries = new Map<string, ReturnType<typeof summarizeModuleNames>>()
	const modules = new Map<string, AstNode>()
	await forEachScannableModule(owned, (path, ast, constants) => {
		if (!ast) {
			for (const match of owned[path]!.matchAll(
				/oauthClientCredentials|secretJwtSign|jwt_handle|access_token/g,
			))
				needsManual.push({
					path: prefix + path,
					message:
						'Line ' +
						owned[path]!.slice(0, match.index).split('\n').length +
						': unparsed token use.',
				})
			return
		}
		modules.set(path, ast)
		summaries.set(path, summarizeModuleNames(ast, constants))
	})
	const findings = new Map<string, Map<number | null, string>>()
	// Field names alone are advisory. They cannot establish an unresolved credential.
	const tokenFields: Array<{ path: string; offset: number; name: string }> = []
	const retainedLocations = new Map<string, Map<number, number>>()
	const unresolved = (path: string, line: number | null, reason?: string) => {
		const lines = findings.get(path) ?? new Map()
		if (reason || !lines.has(line)) lines.set(line, reason ?? '')
		findings.set(path, lines)
	}
	const lineAt = (source: string, offset: number) =>
		source.slice(0, offset).split('\n').length
	for (const [path, ast] of modules) {
		const source = owned[path]!
		const edits: Array<Edit> = []
		const moduleStrings = new Map<string, string>()
		for (const statement of ast.program?.body ??
			(Array.isArray(ast.body) ? ast.body : [])) {
			if (
				statement.type !== 'VariableDeclaration' ||
				statement.kind !== 'const'
			)
				continue
			for (const declaration of statement.declarations ?? []) {
				const name = getNodeName(declaration.id)
				const value = resolveStringExpression(declaration.init, moduleStrings)
				if (declaration.id?.type === 'Identifier' && name && value !== null)
					moduleStrings.set(name, value)
			}
		}
		const identifiers = new Map<string, number>()
		const imports = new Map<string, string>()
		const importUses = new Map<string, number>()
		walkAst(ast, (node) => {
			if (node.type === 'Identifier') {
				const name = getNodeName(node)!
				identifiers.set(name, (identifiers.get(name) ?? 0) + 1)
			}
			if (
				node.type === 'ImportDeclaration' &&
				literal(node.source) === 'kody:runtime'
			) {
				for (const specifier of node.specifiers ?? []) {
					if (
						specifier.type === 'ImportSpecifier' &&
						node['importKind'] !== 'type' &&
						specifier['importKind'] !== 'type'
					) {
						const imported = getNodeName(specifier.imported)
						const local = getNodeName(specifier.local)
						if (imported && local) {
							imports.set(imported, local)
							importUses.set(local, imported === local ? 2 : 1)
						}
					}
				}
			}
		})
		let binding = 'migrationCredential'
		while (identifiers.has(binding)) binding += '_'
		const authenticated = imports.get('createAuthenticatedFetch')
		const mounted = imports.get('packageSecrets')
		const helperCalls = new Map<AstNode, ReadonlyArray<AstNode>>()
		const bodyBuiltins = new Map<string, number>()
		walkAst(ast, (node, ancestors) => {
			if (node.type === 'CallExpression') helperCalls.set(node, [...ancestors])
			if (
				node.type === 'CallExpression' &&
				member(node.callee, 'JSON', 'stringify')
			)
				bodyBuiltins.set('JSON', (bodyBuiltins.get('JSON') ?? 0) + 1)
			if (
				node.type === 'NewExpression' &&
				node.callee?.type === 'Identifier' &&
				getNodeName(node.callee) === 'URLSearchParams'
			)
				bodyBuiltins.set(
					'URLSearchParams',
					(bodyBuiltins.get('URLSearchParams') ?? 0) + 1,
				)
		})
		// Require the runtime binding to account for every use of its local name.
		const directUses = (local: string | undefined, name: string) =>
			[...helperCalls.keys()].filter((call) =>
				name === 'call'
					? call.callee?.type === 'Identifier' &&
						getNodeName(call.callee) === local
					: member(call.callee, local, name),
			).length
		const unshadowedHelper = (local: string | undefined, name: string) =>
			local !== undefined &&
			identifiers.get(local) ===
				directUses(local, name) + (importUses.get(local) ?? 0)
		const fetchCalls = [...helperCalls.keys()].filter(
			(node) =>
				node.callee?.type === 'Identifier' &&
				getNodeName(node.callee) === 'fetch',
		)
		const plainFetch =
			![...imports.values()].includes('fetch') &&
			identifiers.get('fetch') === fetchCalls.length
		const kody = imports.get('kody')
		const oauth = imports.get('oauthClientCredentials')
		if (
			plainFetch &&
			!manifest.kody.app &&
			(identifiers.get('JSON') ?? 0) === (bodyBuiltins.get('JSON') ?? 0)
		) {
			for (const proposal of bearerHandleMigration({
				ast,
				source,
				calls: helperCalls,
				identifiers,
				kody: unshadowedHelper(kody, 'secretJwtSign') ? kody : undefined,
				oauth: unshadowedHelper(oauth, 'call') ? oauth : undefined,
			})) {
				edits.push(...proposal.edits)
				reviews.push({
					path: prefix + path,
					line: lineAt(source, proposal.offset),
					approval: proposal.approval,
				})
			}
		}
		scanMintedCalls(ast, (call) => {
			if (
				!edits.some(
					(edit) =>
						edit.start >= (call.start as number) &&
						edit.end <= (call.end as number),
				)
			)
				unresolved(path, call.start as number, 'minted token use')
		})
		// Raw grants can cross functions or be saved. Flag consumers outside a proven rewrite.
		walkAst(ast, (node, parents) => {
			if (node.type !== 'Identifier' && node.type !== 'StringLiteral') return
			const name = getNodeName(node)
			if (
				!name ||
				![
					'access_token',
					'refresh_token',
					'jwt_handle',
					'sealed_token',
					'id_token',
				].includes(name)
			)
				return
			const parent = parents.at(-1)
			if (parent?.property !== node && parent?.key !== node) return
			const offset = node.start as number
			if (!edits.some((edit) => edit.start <= offset && edit.end > offset))
				tokenFields.push({ path, offset, name })
		})
		const inferred =
			summaries
				.get(path)
				?.sites.filter(
					(site) => site.kind === 'integration' && !site.refresh,
				) ?? []
		const inferredKeys = inferred.map((site) =>
			inferCredentialNames(site.value, path, summaries),
		)
		for (const [call, ancestors] of helperCalls) {
			const { start, end } = call
			if (
				typeof start !== 'number' ||
				typeof end !== 'number' ||
				edits.some((edit) => edit.start <= start && edit.end >= end)
			)
				continue
			const line = lineAt(source, start)
			const functionIndex = ancestors.findLastIndex((entry) =>
				/Function|Method/.test(entry.type),
			)
			const enclosing = ancestors[functionIndex]
			const permitAwait =
				!ancestors
					.slice(functionIndex + 1)
					.some((entry) =>
						/^(ClassProperty|ClassPrivateProperty|ClassAccessorProperty|StaticBlock)$/.test(
							entry.type,
						),
					) &&
				(!enclosing ||
					(enclosing['async'] === true &&
						enclosing.body === (ancestors[functionIndex + 1] ?? call)))
			let request: RequestMigration | null = null
			if (
				authenticated &&
				call.callee?.type === 'Identifier' &&
				getNodeName(call.callee) === authenticated
			) {
				unresolved(path, start, 'authenticated fetch wrapper')
				const exact = literal(call.arguments?.[0])
				const known = exact
					? [exact]
					: [...new Set(inferredKeys.flatMap((site) => [...site.exact]))]
				if (known.length)
					reviews.push({ path: prefix + path, line, possibleNeeds: known })
			} else if (plainFetch && fetchCalls.includes(call)) {
				const constants = new Map<string, string>()
				if (
					moduleStrings.size &&
					!ancestors.some(
						({ type }) => type === 'SwitchCase' || type === 'TSModuleBlock',
					)
				) {
					const shadowed = shadowedConstantNames(ancestors, call)
					for (const [name, value] of moduleStrings) {
						if (!shadowed.has(name)) constants.set(name, value)
					}
				}
				request = literalRequest(
					call,
					source,
					manifest.kody.secretMounts ?? {},
					unshadowedHelper(mounted, 'get') ? mounted : undefined,
					(name) => identifiers.get(name) === bodyBuiltins.get(name),
					constants,
					(reason) => unresolved(path, start, reason),
				)
				if (
					!request &&
					findPlaceholderMatches(source.slice(start, end)).length > 0 &&
					resolveStringExpression(call.arguments?.[0], constants) === null
				)
					unresolved(path, start, 'dynamic request URL')
			}
			if (!request) continue
			if (edits.some((edit) => edit.start < end && start < edit.end)) {
				unresolved(path, start)
				continue
			}
			if (!permitAwait || manifest.kody.app) {
				unresolved(path, start)
				continue
			}
			if (
				request.mappings.some(({ key, kind }) => {
					const slot = Object.hasOwn(slots, key) ? slots[key] : undefined
					return (
						!packageCredentialSlotNamePattern.test(key) ||
						slot?.multiple ||
						(slot?.kind !== undefined && slot.kind !== kind) ||
						(additions.has(key) && additions.get(key) !== kind)
					)
				})
			) {
				unresolved(path, start)
				continue
			}
			const placement =
				(await context.checkLegacyCredentialPlacement?.({
					mappings: request.mappings.map((mapping) => ({
						...mapping,
						provider: slots[mapping.key]?.provider,
						supplier: slots[mapping.key]?.supplier,
					})),
					approval: request.approval,
				})) ?? 'unverifiable'
			if (placement !== 'match') {
				unresolved(path, start, placement)
				continue
			}
			for (const { key, kind } of request.mappings) {
				if (!Object.hasOwn(slots, key)) additions.set(key, kind)
			}
			const client = `(await ${binding}(${JSON.stringify(request.mappings[0]!.key)})).fetch`
			edits.push({
				start,
				end,
				text: `${client}(${request.arguments})`,
			})
			reviews.push({
				path: prefix + path,
				line,
				mappings: request.mappings,
				approval: request.approval,
			})
		}
		for (const call of helperCalls.keys()) {
			const { start, end } = call
			if (
				!member(call.callee, mounted, 'get') ||
				typeof start !== 'number' ||
				typeof end !== 'number'
			)
				continue
			if (!edits.some((edit) => edit.start <= start && edit.end >= end))
				unresolved(path, start)
		}
		if (!edits.length) continue
		const insertion = source.startsWith('#!') ? source.indexOf('\n') + 1 : 0
		if (edits.some((edit) => edit.text.startsWith(`(await ${binding}(`)))
			edits.push({
				start: insertion,
				end: insertion,
				text: `import { credential as ${binding} } from 'kody:runtime'\n`,
			})
		let next = source
		for (const edit of edits.sort((left, right) => right.start - left.start)) {
			next = next.slice(0, edit.start) + edit.text + next.slice(edit.end)
		}
		const locations = new Map<number, number>()
		const offsets = new Set(findings.get(path)?.keys())
		for (const field of tokenFields) {
			if (field.path === path) offsets.add(field.offset)
		}
		for (const offset of offsets) {
			if (offset === null) continue
			const shifted = edits.reduce(
				(position, edit) =>
					edit.end <= offset
						? position + edit.text.length - (edit.end - edit.start)
						: position,
				offset,
			)
			locations.set(offset, lineAt(next, shifted))
		}
		retainedLocations.set(path, locations)
		changes[path] = next
	}
	const after = { ...owned, ...changes }
	const scanInventory = (sourceFiles: Record<string, string>) =>
		scanPackageCredentials({
			files: sourceFiles,
			slots: undefined,
			sites: true,
			classifyPlaceholderUse: true,
		})
	const inventory = await scanInventory(after)
	const scanRemainingCalls = (sourceFiles: Record<string, string>) =>
		scanModuleCredentialReferences(sourceFiles, (path, parsed) => ({
			add() {},
			named(_name, _kind, via) {
				if (via !== 'placeholder' && via !== 'packageSecretHas')
					unresolved(path, null)
			},
			computed(_kind, via) {
				if (via !== 'placeholder' || !parsed) unresolved(path, null)
			},
			unnamed(via) {
				if (via !== 'placeholder' || !parsed) unresolved(path, null)
			},
		}))
	await scanRemainingCalls(after)
	const rollback =
		additions.size > 0 &&
		!Object.keys(slots).length &&
		(Boolean(inventory.placeholderUse?.executable) ||
			inventory.unparsedModules > 0 ||
			findings.size > 0)
	for (const { path, offset, name } of tokenFields) {
		unresolved(path, offset, 'review token field ' + name)
	}
	const returnedInventory = rollback ? await scanInventory(owned) : inventory
	for (const [path, offsets] of findings) {
		const locations = rollback ? undefined : retainedLocations.get(path)
		findings.set(path, new Map())
		for (const [offset, reason] of offsets) {
			const line =
				offset === null
					? null
					: (locations?.get(offset) ?? lineAt(owned[path]!, offset))
			unresolved(path, line, reason)
		}
	}
	for (const reference of returnedInventory.references) {
		if (reference.site && isVaultCredentialUsePlacement(reference.placement))
			unresolved(reference.site.path, reference.site.line)
	}
	if (rollback) await scanRemainingCalls(owned)
	for (const [path, lines] of findings) {
		for (const [line, reason] of lines)
			needsManual.push({
				path: prefix + path,
				message: `${line === null ? '' : `Line ${line}: `}Legacy credential use requires manual review${reason ? `: ${reason}` : ''}.`,
			})
	}
	if (rollback) {
		needsManual.push({
			path: manifestPath,
			message:
				'Resolve remaining legacy uses before declaring the first credential needs.',
		})
		return {
			files,
			changed: false,
			changedPaths: [],
			needsManual,
			ownerDetail: { review: reviews },
		}
	}
	const changed = Object.fromEntries(
		Object.entries(changes).map(([path, text]) => [prefix + path, text]),
	)
	if (additions.size) {
		manifest.kody.credentials = {
			...slots,
			...Object.fromEntries(
				[...additions].map(([key, kind]) => [
					key,
					{ kind, description: 'Credential used by the package request.' },
				]),
			),
		}
		changed[manifestPath] = `${JSON.stringify(manifest, null, '\t')}\n`
	}
	return {
		files: { ...files, ...changed },
		changed: Object.keys(changed).length > 0,
		changedPaths: Object.keys(changed),
		needsManual,
		...(reviews.length ? { ownerDetail: { review: reviews } } : {}),
	}
}

export const migrateLegacyCredentialsCodemod: PackageCodemod = {
	id: '0022-migrate-legacy-credentials',
	hostFacts: ['legacy-credential-placement'],
	description:
		'Migrate direct legacy credential requests. Dry-run first and review required mappings and placements before applying.',
	async detect(files, context) {
		const result = await transform(files, context)
		return [
			...result.needsManual,
			...result.changedPaths.map((path) => ({
				path,
				message: 'Legacy credential migration proposed.',
			})),
		]
	},
	transform,
}
