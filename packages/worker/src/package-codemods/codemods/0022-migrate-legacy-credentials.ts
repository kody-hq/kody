import {
	scanPackageCredentials,
	isVaultCredentialUsePlacement,
} from '#worker/credentials/credential-inventory-scan.ts'
import { isCanonicalEndpoint } from '#worker/credentials/body-placement.ts'
import {
	type AstNode,
	constantsWithoutShadows,
	findPlaceholderMatches,
	forEachScannableModule,
	getNodeName,
	resolveStringExpression,
	walkAst,
} from '#worker/credentials/module-placeholder-scan.ts'
import { packageCredentialSlotNamePattern } from '#worker/package-registry/types.ts'
import type { PackageCodemod, PackageCodemodFinding } from '../types.ts'
import { scanModuleCredentialReferences } from './0010-detect-legacy-credential-patterns.ts'
import {
	inferCredentialNames,
	summarizeModuleNames,
} from './0013-infer-credential-names.ts'

type Edit = { start: number; end: number; text: string }
type NeedKind = 'secret' | 'oauth'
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

function literalRequest(
	node: AstNode,
	source: string,
	mounts: Record<string, unknown>,
	packageSecrets: string | undefined,
): RequestMigration | null {
	const [urlNode, initNode] = node.arguments ?? []
	const urlText = literal(urlNode)
	if (!urlText || (node.arguments?.length ?? 0) > 2) return null
	let url: URL
	try {
		url = new URL(urlText)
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
	const allMatches = findPlaceholderMatches(slice(node))
	const mountedReads = headerFields.filter((field) => {
		const value = field.value as AstNode
		return (
			value?.type === 'CallExpression' &&
			member(value.callee, packageSecrets, 'get')
		)
	})
	if (allMatches.length + mountedReads.length !== 1) return null
	const asArguments = (nextUrl: string, removeHeader?: AstNode) => {
		const rest = init.flatMap((field) => {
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
	for (const field of headerFields) {
		const name = property(field)!
		const value = field.value as AstNode
		const text = literal(value)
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
				{ kind?: string; multiple?: boolean; supplier?: string }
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
	const moduleConstants = new Map<string, ReadonlyMap<string, string>>()
	await forEachScannableModule(owned, (path, ast, constants) => {
		if (!ast) return
		modules.set(path, ast)
		moduleConstants.set(path, constants)
		summaries.set(path, summarizeModuleNames(ast, constants))
	})
	const findings = new Map<string, Set<number | null>>()
	const retainedLocations = new Map<string, Map<number, number>>()
	const unresolved = (path: string, line: number | null) => {
		const lines = findings.get(path) ?? new Set()
		lines.add(line)
		findings.set(path, lines)
	}
	const lineAt = (source: string, offset: number) =>
		source.slice(0, offset).split('\n').length
	for (const [path, ast] of modules) {
		const source = owned[path]!
		const edits: Array<Edit> = []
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
		walkAst(ast, (node, ancestors) => {
			if (node.type === 'CallExpression') helperCalls.set(node, [...ancestors])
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
			const parent = ancestors.at(-1)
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
			let old = call
			let asFunction = false
			if (
				authenticated &&
				call.callee?.type === 'Identifier' &&
				getNodeName(call.callee) === authenticated
			) {
				const arg = call.arguments?.[0]
				const exact =
					literal(arg) ??
					(arg?.type === 'Identifier'
						? resolveStringExpression(
								arg,
								constantsWithoutShadows(moduleConstants.get(path)!, ancestors),
							)
						: null)
				if (
					exact &&
					parent?.type === 'AwaitExpression' &&
					call.arguments?.length === 1 &&
					enclosing &&
					unshadowedHelper(authenticated, 'call')
				) {
					old = parent
					asFunction = true
					request = {
						mappings: [{ key: exact, kind: 'oauth' }],
						arguments: '',
						approval: { kind: 'existing OAuth placement' },
					}
				} else {
					unresolved(path, line)
					const known = [
						...new Set(inferredKeys.flatMap((site) => [...site.exact])),
					]
					if (known.length)
						reviews.push({ path: prefix + path, line, possibleNeeds: known })
				}
			} else if (plainFetch && fetchCalls.includes(call)) {
				request = literalRequest(
					call,
					source,
					manifest.kody.secretMounts ?? {},
					unshadowedHelper(mounted, 'get') ? mounted : undefined,
				)
			}
			if (!request) continue
			if (
				!permitAwait ||
				manifest.kody.app ||
				typeof old.start !== 'number' ||
				typeof old.end !== 'number'
			) {
				unresolved(path, line)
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
				unresolved(path, line)
				continue
			}
			for (const { key, kind } of request.mappings) {
				if (!Object.hasOwn(slots, key)) additions.set(key, kind)
			}
			const client = `(await ${binding}(${JSON.stringify(request.mappings[0]!.key)})).fetch`
			edits.push({
				start: old.start,
				end: old.end,
				text: asFunction ? client : `${client}(${request.arguments})`,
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
				unresolved(path, lineAt(source, start))
		}
		if (!edits.length) continue
		const insertion = source.startsWith('#!') ? source.indexOf('\n') + 1 : 0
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
		for (const line of findings.get(path) ?? []) {
			if (line === null) continue
			const offset =
				source
					.split('\n')
					.slice(0, line - 1)
					.join('\n').length + (line > 1 ? 1 : 0)
			const shifted = edits.reduce(
				(position, edit) =>
					edit.end <= offset
						? position + edit.text.length - (edit.end - edit.start)
						: position,
				offset,
			)
			locations.set(line, lineAt(next, shifted))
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
	const returnedInventory = rollback ? await scanInventory(owned) : inventory
	if (!rollback) {
		for (const [path, locations] of retainedLocations) {
			const lines = findings.get(path)
			if (lines)
				findings.set(
					path,
					new Set(
						[...lines].map((line) =>
							line === null ? null : (locations.get(line) ?? line),
						),
					),
				)
		}
	}
	for (const reference of returnedInventory.references) {
		if (reference.site && isVaultCredentialUsePlacement(reference.placement))
			unresolved(reference.site.path, reference.site.line)
	}
	if (rollback) await scanRemainingCalls(owned)
	for (const [path, lines] of findings) {
		for (const line of lines)
			needsManual.push({
				path: prefix + path,
				message: `${line === null ? '' : `Line ${line}: `}Legacy credential use requires manual review.`,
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
