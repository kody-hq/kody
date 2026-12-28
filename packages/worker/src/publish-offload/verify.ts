import { buildTargetKey as targetKey } from '@kody-internal/shared/build-contract.ts'
import {
	bundledWasmModulePath,
	packageWasmModuleMaxBytes,
	packageWasmPackageMaxBytes,
} from '@kody-internal/shared/wasm-bundle-plugin.ts'
import {
	readWasmBinaryInfo,
	type WasmBinaryInfo,
	WasmBinaryError,
} from '@kody-internal/shared/wasm-binary.ts'
import type { PublishedPackageArtifactBuildTarget } from '#worker/package-runtime/package-artifact-targets.ts'
import { isKodyVirtualImportSpecifier } from '#worker/package-runtime/import-specifiers.ts'
import {
	publicRuntimeModulePath,
	resolveRelativeModulePath,
} from '#worker/package-runtime/module-graph-paths.ts'
import {
	buildPackageRuntimeModulePath,
	isKodyRuntimeModulePath,
} from '#worker/package-runtime/runtime-source-modules.ts'
import type { WorkerLoaderModules } from '#worker/worker-loader-types.ts'
import { loadModuleSourceParser } from '#worker/module-source.ts'
import { snapshotStringToBytes } from '#universal/package-file-media.ts'
import { sha256Hex, workerLoaderModuleBytes } from './module-hashes.ts'
import { publishOffloadLimits } from './policy.ts'
import {
	publishBuilderVersion,
	type PublishBuildDocument,
	type PublishBuildFileEntry,
	type PublishBuildTargetEntry,
} from './types.ts'

/**
 * Server-side checks for a bundle built outside the worker. Nothing the
 * builder reports is trusted except the module bytes themselves: the tree,
 * the target set, and every package a bundle acts as are checked against
 * what the server derives from the pushed commit.
 */

export class PublishBuildVerificationError extends Error {
	override name = 'PublishBuildVerificationError'
}

function fail(message: string): never {
	throw new PublishBuildVerificationError(message)
}

export function assertSupportedBuilderVersion(document: PublishBuildDocument) {
	if (document.builderVersion !== publishBuilderVersion) {
		fail(
			`the build came from builder version ${String(document.builderVersion)}, but this server accepts version ${publishBuilderVersion}. Update the Kody CLI (or the execution context daemon) and build again.`,
		)
	}
}

/**
 * The builder's per-file sha256 manifest must equal the server's own view of
 * the pushed commit exactly: same paths, sizes, and hashes, nothing extra
 * and nothing missing. Files are hashed one at a time.
 */
export async function verifySourceManifest(input: {
	serverFiles: Record<string, string>
	claimed: ReadonlyArray<PublishBuildFileEntry>
}) {
	const claimedByPath = new Map<string, PublishBuildFileEntry>()
	let totalBytes = 0
	for (const entry of input.claimed) {
		if (claimedByPath.has(entry.path)) {
			fail(`the build manifest lists "${entry.path}" twice.`)
		}
		claimedByPath.set(entry.path, entry)
	}
	for (const [path, content] of Object.entries(input.serverFiles)) {
		const claimed = claimedByPath.get(path)
		if (!claimed) {
			fail(
				`"${path}" is in the pushed commit but not in the build manifest, so the build did not use the pushed tree.`,
			)
		}
		// Bytes the snapshot string stands for (latin1 for binaries), which
		// is what the builder hashes too.
		const bytes = snapshotStringToBytes(content, path)
		totalBytes += bytes.byteLength
		if (totalBytes > publishOffloadLimits.maxSourceBytes) {
			fail(
				`the package source is over the ${publishOffloadLimits.maxSourceBytes / 1024 / 1024} MiB source limit.`,
			)
		}
		if (claimed.size !== bytes.byteLength) {
			fail(
				`"${path}" is ${bytes.byteLength} bytes in the pushed commit but ${claimed.size} bytes in the build manifest (uncommitted edits?).`,
			)
		}
		if ((await sha256Hex(bytes)) !== claimed.sha256) {
			fail(
				`"${path}" differs from the pushed commit (its sha256 does not match; uncommitted edits?).`,
			)
		}
		claimedByPath.delete(path)
	}
	const extra = [...claimedByPath.keys()]
	if (extra.length > 0) {
		fail(
			`the build manifest lists files that are not in the pushed commit: ${extra
				.slice(0, 5)
				.map((path) => `"${path}"`)
				.join(
					', ',
				)}${extra.length > 5 ? ` and ${extra.length - 5} more` : ''}.`,
		)
	}
}

/** Exactly the targets the server derives from the manifest, no more. */
/**
 * The uploaded entries for one batch of `expected` targets. The whole set
 * was matched once by {@link matchUploadedTargets}; a batch only needs its
 * own entries, and a missing one still fails.
 */
export function selectUploadedTargets(input: {
	expected: ReadonlyArray<PublishedPackageArtifactBuildTarget>
	uploaded: ReadonlyArray<PublishBuildTargetEntry>
}) {
	const wanted = new Set(
		input.expected.map((target) =>
			targetKey({
				kind: target.kind,
				bundleKind: target.bundleKind,
				artifactName: target.artifactName ?? null,
				entryPoint: target.entryPoint,
			}),
		),
	)
	return matchUploadedTargets({
		expected: input.expected,
		uploaded: input.uploaded.filter((target) => wanted.has(targetKey(target))),
	})
}

export function matchUploadedTargets(input: {
	expected: ReadonlyArray<PublishedPackageArtifactBuildTarget>
	uploaded: ReadonlyArray<PublishBuildTargetEntry>
}) {
	const uploadedByKey = new Map<string, PublishBuildTargetEntry>()
	for (const target of input.uploaded) {
		const key = targetKey(target)
		if (uploadedByKey.has(key)) {
			fail(`the build uploaded target ${target.entryPoint} twice.`)
		}
		uploadedByKey.set(key, target)
	}
	const matched: Array<{
		target: PublishedPackageArtifactBuildTarget
		uploaded: PublishBuildTargetEntry
	}> = []
	for (const target of input.expected) {
		const key = targetKey({
			kind: target.kind,
			bundleKind: target.bundleKind,
			artifactName: target.artifactName ?? null,
			entryPoint: target.entryPoint,
		})
		const uploaded = uploadedByKey.get(key)
		if (!uploaded) {
			fail(
				`the build is missing the ${target.bundleKind} target for "${target.entryPoint}" that this commit's package.json declares.`,
			)
		}
		matched.push({ target, uploaded })
		uploadedByKey.delete(key)
	}
	if (uploadedByKey.size > 0) {
		const extra = [...uploadedByKey.values()][0]!
		fail(
			`the build uploaded a target this commit does not declare ("${extra.entryPoint}", ${extra.bundleKind}).`,
		)
	}
	return matched
}

const platformVirtualPathPattern = /(^|\/)\.__kody_virtual__\//
const linkedPathPattern = /(^|\/)\.__kody_linked__\//
const kodyModuleMarkerPattern = /__kody_(?:virtual|linked)__/i
const platformModuleMarkerPattern = /__kody_virtual__/i
const boundCreatorPrefix = '__kodyCreatePackageBound'

const preBindingRepairNames = [
	'__kodyPreBindingBoundFetch',
	'__kodyPreBindingBoundKody',
	'__kodyMeterStaticPackageExport',
]

type JsToken = ReturnType<
	ReturnType<
		Awaited<ReturnType<typeof loadModuleSourceParser>>['tokenizeJavaScript']
	>['getToken']
> & { value?: unknown }

function isBoundCreatorName(name: unknown): name is string {
	return typeof name === 'string' && name.startsWith(boundCreatorPrefix)
}

function isNameToken(token: JsToken, name?: string) {
	return (
		token.type.label === 'name' && (name === undefined || token.value === name)
	)
}

function isIdentifierLikeToken(token: JsToken) {
	return token.type.label === 'name' || token.type.keyword != null
}

/**
 * A string or substitution-free template written without escapes, so the
 * specifier the loader resolves is the text the checks read.
 */
function readPlainTokenLiteral(
	token: JsToken,
	next: () => JsToken,
	peek: (offset: number) => JsToken,
	source: string,
) {
	if (token.type.label === 'string' && typeof token.value === 'string') {
		const raw = source.slice(token.start + 1, token.end - 1)
		return { value: token.value, escaped: raw !== token.value }
	}
	if (token.type.label === '`') {
		const quasi = peek(0)
		const close = peek(1)
		if (
			quasi.type.label === 'template' &&
			typeof quasi.value === 'string' &&
			close.type.label === '`'
		) {
			next()
			next()
			const raw = source.slice(quasi.start, quasi.end)
			return { value: quasi.value, escaped: raw !== quasi.value }
		}
	}
	return null
}

/**
 * `readOnlyPackageStorage` is the storage creator with `{ readOnly: true }`
 * (minifiers write `!0`). Only that exact literal may follow the id.
 */
function consumeReadOnlyStorageOptions(
	next: () => JsToken,
	peek: (offset: number) => JsToken,
) {
	if (peek(0).type.label !== '{') return false
	const key = peek(1)
	const isReadOnlyKey =
		(key.type.label === 'name' && key.value === 'readOnly') ||
		(key.type.label === 'string' && key.value === 'readOnly')
	if (!isReadOnlyKey || peek(2).type.label !== ':') return false
	let afterValue = 4
	const value = peek(3)
	if (value.type.label === 'true') {
		// `{ readOnly: true }`
	} else if (
		value.type.label === '!/~' &&
		value.value === '!' &&
		peek(4).type.label === 'num' &&
		peek(4).value === 0
	) {
		afterValue = 5
	} else {
		return false
	}
	if (peek(afterValue).type.label === ',') afterValue += 1
	if (
		peek(afterValue).type.label !== '}' ||
		peek(afterValue + 1).type.label !== ')'
	) {
		return false
	}
	for (let i = 0; i <= afterValue + 1; i += 1) next()
	return true
}

function matchesMarker(pattern: RegExp, specifier: string) {
	if (pattern.test(specifier)) return true
	const decoded = decodeSpecifier(specifier)
	// An undecodable specifier could hide a marker, so it counts as one.
	return decoded.kind === 'malformed_uri' || pattern.test(decoded.value)
}

function decodeSpecifier(
	specifier: string,
): { kind: 'ok'; value: string } | { kind: 'malformed_uri' } {
	try {
		return { kind: 'ok', value: decodeURIComponent(specifier) }
	} catch {
		return { kind: 'malformed_uri' }
	}
}

function namesKodyModule(specifier: string) {
	return matchesMarker(kodyModuleMarkerPattern, specifier)
}

function namesPlatformModule(specifier: string) {
	return matchesMarker(platformModuleMarkerPattern, specifier)
}

/**
 * Scans an uploaded JS module with Acorn's streaming tokenizer (constant heap,
 * no full AST) and checks how it reaches Kody modules and the package-bound
 * runtime creators. The identity check reads `creator("<id>")` calls, so a
 * creator may only be imported by its plain name from a Kody module (kept, or
 * aliased to another creator name) and then called directly with a string
 * literal. Platform modules may only be imported with plain named or default
 * imports: no namespace imports, re-exports, string import names, `import()`
 * or `require()`. Specifiers may not use escapes, and computed `import()` /
 * `require()` are refused. Returns every static specifier and every creator
 * call's package id.
 */
async function inspectUploadedModule(input: { source: string; label: string }) {
	const { source, label } = input
	const { tokenizeJavaScript } = await loadModuleSourceParser()
	const specifiers: Array<string> = []
	const boundIds: Array<string | null> = []

	function readSpecifier(
		literal: { value: string; escaped: boolean } | null,
		what: string,
	) {
		if (literal === null) {
			fail(
				`${label} ${what} a computed module path, which a build made outside Kody cloud may not do.`,
			)
		}
		if (literal.escaped) {
			fail(`${label} writes a module path with escape sequences.`)
		}
		const specifier = literal.value
		if (
			namesKodyModule(specifier) &&
			!specifier.startsWith('./') &&
			!specifier.startsWith('../')
		) {
			fail(
				`${label} imports "${specifier}", which is not part of this package.`,
			)
		}
		specifiers.push(specifier)
		return specifier
	}

	const lexer = tokenizeJavaScript(source, {
		ecmaVersion: 'latest',
		sourceType: 'module',
		locations: false,
	}) as ReturnType<typeof tokenizeJavaScript> & { exprAllowed?: boolean }
	let forAwaitStage: 0 | 1 | 2 = 0
	let forAwaitParenDepth = 0
	let braceDepth = 0
	let parenDepth = 0
	let bracketDepth = 0
	const readRawToken = (): JsToken => {
		const tok = lexer.getToken() as JsToken
		const lbl = tok.type.label
		if (lbl === '{' || lbl === '${') braceDepth += 1
		else if (lbl === '}') {
			braceDepth -= 1
			if (braceDepth < 0) fail(`${label} does not parse as a module.`)
		} else if (lbl === '(') parenDepth += 1
		else if (lbl === ')') {
			parenDepth -= 1
			if (parenDepth < 0) fail(`${label} does not parse as a module.`)
		} else if (lbl === '[') bracketDepth += 1
		else if (lbl === ']') {
			bracketDepth -= 1
			if (bracketDepth < 0) fail(`${label} does not parse as a module.`)
		} else if (
			lbl === 'eof' &&
			(braceDepth !== 0 || parenDepth !== 0 || bracketDepth !== 0)
		) {
			fail(`${label} does not parse as a module.`)
		}
		if (forAwaitParenDepth > 0) {
			if (lbl === '(') forAwaitParenDepth += 1
			else if (lbl === ')') {
				forAwaitParenDepth -= 1
				if (forAwaitParenDepth === 0) {
					// Acorn's standalone tokenizer does not mark `for await (...)`
					// as a statement header, leaving `exprAllowed = false` so a
					// regex literal starting the unbraced body lexes as division.
					lexer.exprAllowed = true
				}
			}
		} else if (lbl === 'for') {
			forAwaitStage = 1
		} else if (forAwaitStage === 1 && lbl === 'name' && tok.value === 'await') {
			forAwaitStage = 2
		} else if (forAwaitStage === 2 && lbl === '(') {
			forAwaitStage = 0
			forAwaitParenDepth = 1
		} else {
			forAwaitStage = 0
		}
		return tok
	}
	const pending: Array<JsToken> = []
	const next = (): JsToken => pending.shift() ?? readRawToken()
	const peek = (offset: number): JsToken => {
		while (pending.length <= offset) {
			pending.push(readRawToken())
		}
		return pending[offset]!
	}

	function isMethodHeader(previous: JsToken | undefined) {
		if (!previous) return false
		const prevLbl = previous.type.label
		const validPrev =
			prevLbl === '{' ||
			prevLbl === ',' ||
			prevLbl === ';' ||
			prevLbl === '}' ||
			prevLbl === ']' ||
			prevLbl === '*' ||
			(prevLbl === 'name' &&
				(previous.value === 'static' ||
					previous.value === 'async' ||
					previous.value === 'get' ||
					previous.value === 'set'))
		if (!validPrev) return false
		const firstArg = peek(1)
		if (firstArg.type.label === 'string' || firstArg.type.label === '`') {
			return false
		}
		let depth = 1
		let offset = 1
		let closeParen: JsToken | undefined
		while (depth > 0) {
			const tok = peek(offset)
			const lbl = tok.type.label
			if (lbl === 'eof') return false
			if (lbl === '(') depth += 1
			else if (lbl === ')') {
				depth -= 1
				if (depth === 0) closeParen = tok
			}
			offset += 1
		}
		const openBrace = peek(offset)
		if (openBrace.type.label !== '{' || !closeParen) return false
		// Disallow a line terminator between `)` and `{` so ASI cannot turn a
		// dynamic `import(spec)\n{ ... }` or `require(spec)\n{ ... }` followed
		// by a block statement into a skipped method header.
		if (
			/[\r\n\u2028\u2029]/.test(source.slice(closeParen.end, openBrace.start))
		) {
			return false
		}
		return true
	}

	function isFunctionHeader(
		previous: JsToken | undefined,
		prevPrev: JsToken | undefined,
	) {
		if (!previous) return false
		if (previous.type.label === 'function') return true
		return previous.type.label === '*' && prevPrev?.type.label === 'function'
	}

	function checkImportDeclaration() {
		if (peek(0).type.label === 'string') {
			const specToken = next()
			readSpecifier(
				readPlainTokenLiteral(specToken, next, peek, source),
				'imports',
			)
			return
		}
		let defaultLocal: string | null = null
		let hasNamespace = false
		const named: Array<{
			importedIsString: boolean
			importedName: string
			localName: string
		}> = []
		let current = next()
		if (current.type.label === 'name' && typeof current.value === 'string') {
			defaultLocal = current.value
			current = next()
			if (current.type.label === ',') current = next()
		}
		if (current.type.label === '*') {
			hasNamespace = true
			current = next()
			if (!isNameToken(current, 'as')) {
				fail(`${label} does not parse as a module.`)
			}
			const nsToken = next()
			if (nsToken.type.label !== 'name' || typeof nsToken.value !== 'string') {
				fail(`${label} does not parse as a module.`)
			}
			if (isBoundCreatorName(nsToken.value)) {
				fail(`${label} renames an import to ${nsToken.value}.`)
			}
			current = next()
		} else if (current.type.label === '{') {
			current = next()
			while (current.type.label !== '}' && current.type.label !== 'eof') {
				const importedIsString = current.type.label === 'string'
				const importedName = importedIsString
					? String(current.value)
					: isIdentifierLikeToken(current)
						? String(current.value ?? current.type.label)
						: null
				if (importedName === null) {
					fail(`${label} does not parse as a module.`)
				}
				let localName = importedName
				current = next()
				if (isNameToken(current, 'as')) {
					const localToken = next()
					if (
						localToken.type.label !== 'name' ||
						typeof localToken.value !== 'string'
					) {
						fail(`${label} does not parse as a module.`)
					}
					localName = localToken.value
					current = next()
				} else if (importedIsString) {
					fail(`${label} does not parse as a module.`)
				}
				named.push({ importedIsString, importedName, localName })
				if (current.type.label === ',') current = next()
			}
			if (current.type.label !== '}') {
				fail(`${label} does not parse as a module.`)
			}
			current = next()
		}
		if (!isNameToken(current, 'from')) {
			fail(`${label} does not parse as a module.`)
		}
		const specToken = next()
		const specifier = readSpecifier(
			readPlainTokenLiteral(specToken, next, peek, source),
			'imports',
		)
		const platform = namesPlatformModule(specifier)
		if (hasNamespace && platform) {
			fail(`${label} imports a Kody platform module as a namespace.`)
		}
		if (defaultLocal !== null && isBoundCreatorName(defaultLocal)) {
			fail(`${label} renames a default import to ${defaultLocal}.`)
		}
		for (const entry of named) {
			if (entry.importedIsString) {
				if (platform) {
					fail(`${label} imports a Kody platform export by a string name.`)
				}
				if (isBoundCreatorName(entry.localName)) {
					fail(`${label} renames an import to ${entry.localName}.`)
				}
			} else if (
				isBoundCreatorName(entry.importedName) !==
				isBoundCreatorName(entry.localName)
			) {
				fail(`${label} renames the runtime helper ${entry.importedName}.`)
			}
		}
	}

	function checkExportDeclaration() {
		const first = peek(0)
		if (first.type.label === '*') {
			next()
			if (isNameToken(peek(0), 'as')) {
				next()
				const exported = next()
				if (
					exported.type.label === 'name' &&
					isBoundCreatorName(exported.value)
				) {
					fail(
						`${label} refers to the runtime helper ${exported.value} outside a direct call.`,
					)
				}
			}
			if (!isNameToken(peek(0), 'from')) {
				fail(`${label} does not parse as a module.`)
			}
			next()
			const specToken = next()
			const specifier = readSpecifier(
				readPlainTokenLiteral(specToken, next, peek, source),
				'exports',
			)
			if (namesPlatformModule(specifier)) {
				fail(`${label} re-exports a Kody platform module.`)
			}
			return
		}
		if (first.type.label === '{') {
			next()
			let tok = next()
			while (tok.type.label !== '}' && tok.type.label !== 'eof') {
				if (tok.type.label === 'name' && isBoundCreatorName(tok.value)) {
					fail(
						`${label} refers to the runtime helper ${tok.value} outside a direct call.`,
					)
				}
				tok = next()
			}
			if (isNameToken(peek(0), 'from')) {
				next()
				const specToken = next()
				const specifier = readSpecifier(
					readPlainTokenLiteral(specToken, next, peek, source),
					'exports',
				)
				if (namesPlatformModule(specifier)) {
					fail(`${label} re-exports a Kody platform module.`)
				}
			}
		}
	}

	function checkDynamicImportOrRequire(what: 'imports' | 'requires') {
		next() // consume '('
		const first = next()
		const literal = readPlainTokenLiteral(first, next, peek, source)
		const after = peek(0)
		const isSingleArgLiteral =
			literal !== null && (after.type.label === ')' || after.type.label === ',')
		const specifier = readSpecifier(isSingleArgLiteral ? literal : null, what)
		if (namesPlatformModule(specifier)) {
			fail(`${label} imports a Kody platform module dynamically.`)
		}
	}

	function checkCreatorCall(
		creatorName: string,
		isProperty: boolean,
		previous: JsToken | undefined,
		prevPrev: JsToken | undefined,
	) {
		if (
			isProperty ||
			isFunctionHeader(previous, prevPrev) ||
			previous?.type.label === 'new' ||
			previous?.type.label === 'class' ||
			peek(0).type.label !== '('
		) {
			fail(
				`${label} refers to the runtime helper ${creatorName} outside a direct call.`,
			)
		}
		next() // consume '('
		const arg0 = next()
		const literal = readPlainTokenLiteral(arg0, next, peek, source)
		if (literal !== null && !literal.escaped) {
			const sep = peek(0).type.label
			if (sep === ')') {
				next()
				boundIds.push(literal.value)
				return
			}
			if (sep === ',') {
				next()
				if (consumeReadOnlyStorageOptions(next, peek)) {
					boundIds.push(literal.value)
					return
				}
			}
		}
		boundIds.push(null)
	}

	try {
		let prevPrev: JsToken | undefined
		let previous: JsToken | undefined
		let token = next()
		while (token.type.label !== 'eof') {
			const lbl = token.type.label
			const isProperty =
				previous != null &&
				(previous.type.label === '.' || previous.type.label === '?.')
			if (!isProperty && lbl === 'import') {
				const afterLabel = peek(0).type.label
				if (afterLabel === '(') {
					if (!isMethodHeader(previous)) {
						checkDynamicImportOrRequire('imports')
					}
				} else if (
					afterLabel !== '.' &&
					afterLabel !== ':' &&
					afterLabel !== ',' &&
					afterLabel !== '}' &&
					afterLabel !== ';' &&
					afterLabel !== ')' &&
					afterLabel !== '='
				) {
					checkImportDeclaration()
				}
			} else if (!isProperty && lbl === 'export') {
				const afterLabel = peek(0).type.label
				if (afterLabel === '*' || afterLabel === '{') {
					checkExportDeclaration()
				}
			} else if (
				!isProperty &&
				lbl === 'name' &&
				token.value === 'require' &&
				peek(0).type.label === '(' &&
				!isFunctionHeader(previous, prevPrev) &&
				!isMethodHeader(previous)
			) {
				checkDynamicImportOrRequire('requires')
			} else if (lbl === 'name' && isBoundCreatorName(token.value)) {
				checkCreatorCall(token.value, isProperty, previous, prevPrev)
			}
			prevPrev = previous
			previous = token
			token = next()
		}
	} catch (error) {
		if (error instanceof PublishBuildVerificationError) throw error
		throw new PublishBuildVerificationError(
			`${label} does not parse as a module.`,
			{ cause: error },
		)
	}

	return { specifiers, boundIds }
}

function assertSafeModulePath(path: string) {
	if (
		path.length === 0 ||
		path.length > 1024 ||
		path.startsWith('/') ||
		path.includes('\\') ||
		path.includes('\0') ||
		path.split('/').some((segment) => segment === '..' || segment === '')
	) {
		fail(`the build uploaded a module with an unsafe path "${path}".`)
	}
	if (platformVirtualPathPattern.test(path)) {
		fail(
			`the build uploaded "${path}", but platform modules under .__kody_virtual__/ are supplied by Kody at load time and cannot come from a build.`,
		)
	}
	if (linkedPathPattern.test(path)) {
		fail(
			`the build uploaded "${path}", but other Kody packages under .__kody_linked__/ are linked by Kody and cannot come from a build.`,
		)
	}
}

/**
 * 6C: every relative import an uploaded module makes stays inside the
 * upload, is the shared runtime or this package's own runtime facade, or is
 * a linked placeholder for a Kody package the source imports. Anything else
 * (another package's facade, a linked artifact's internals) is refused, and
 * so is a `kody:` import the build left unrewritten.
 * Returns the placeholders the module imports.
 */
function assertImportsStayInPackage(input: {
	path: string
	specifiers: ReadonlyArray<string>
	label: string
	ownPackageId: string
	linkedImports: ReadonlyMap<string, string>
	referenced: Set<string>
}) {
	for (const specifier of input.specifiers) {
		if (isKodyVirtualImportSpecifier(specifier)) {
			fail(
				`${input.label} still imports "${specifier}". A build rewrites kody: imports to modules Kody supplies at load time, and this one did not, so the bundle would fail to load. Update the Kody CLI (or the execution context daemon) and build again, or publish with --context cloud.`,
			)
		}
		if (!specifier.startsWith('./') && !specifier.startsWith('../')) continue
		const resolved = resolveRelativeModulePath(input.path, specifier)
		if (resolved && linkedPathPattern.test(resolved)) {
			if (!input.linkedImports.has(resolved)) {
				fail(
					`${input.label} imports "${resolved}", which is not a Kody package this source imports.`,
				)
			}
			input.referenced.add(resolved)
			continue
		}
		if (
			!resolved ||
			(platformVirtualPathPattern.test(resolved) &&
				!isKodyRuntimeModulePath(resolved) &&
				resolved !== publicRuntimeModulePath &&
				resolved !== buildPackageRuntimeModulePath(input.ownPackageId))
		) {
			fail(
				`${input.label} imports "${specifier}", which is not part of this package.`,
			)
		}
	}
}

/**
 * The checks the server Wasm bundle plugin runs, again on uploaded bytes: a
 * build made outside Kody cloud is not trusted to have run them. The path
 * must be the content address the plugin emits for these bytes.
 */
async function assertUploadedWasmModule(input: {
	path: string
	bytes: Uint8Array
	label: string
}) {
	const { bytes, label } = input
	if (bytes.byteLength > packageWasmModuleMaxBytes) {
		fail(
			`${label} is ${bytes.byteLength} bytes, over the ${packageWasmModuleMaxBytes} byte limit per WebAssembly module.`,
		)
	}
	const sha256 = await sha256Hex(bytes as Uint8Array<ArrayBuffer>)
	if (
		input.path !== bundledWasmModulePath(sha256) &&
		!input.path.endsWith(`/${bundledWasmModulePath(sha256)}`)
	) {
		fail(`${label} is WebAssembly at a path that is not its content address.`)
	}
	let info: WasmBinaryInfo
	try {
		info = readWasmBinaryInfo(bytes)
	} catch (error) {
		if (error instanceof WasmBinaryError) fail(`${label}: ${error.message}`)
		throw error
	}
	if (info.sharedMemory) {
		fail(`${label} declares shared memory (threads), which Workers cannot run.`)
	}
	return bytes.byteLength
}

/**
 * Verify one staged target's sealed hashes and sizes, module limits, allowed
 * imports, and package-bound runtime calls. Return the linked placeholders
 * Kody needs to resolve against published artifacts.
 */
export async function verifyUploadedTargetModules(input: {
	uploaded: PublishBuildTargetEntry
	modules: WorkerLoaderModules
	ownPackageId: string
	/** Server-derived: placeholder path → the `kody:@…` import it stands for. */
	linkedImports: ReadonlyMap<string, string>
}) {
	const { uploaded } = input
	const referencedLinkedImports = new Set<string>()
	if (!Object.hasOwn(input.modules, uploaded.mainModule)) {
		fail(
			`target "${uploaded.entryPoint}" names main module "${uploaded.mainModule}", which it did not upload.`,
		)
	}
	const declared = Object.keys(uploaded.modules).sort()
	const received = Object.keys(input.modules).sort()
	if (JSON.stringify(declared) !== JSON.stringify(received)) {
		fail(
			`target "${uploaded.entryPoint}" uploaded a different module list than it sealed.`,
		)
	}
	let totalBytes = 0
	let wasmBytes = 0
	for (const path of received) {
		assertSafeModulePath(path)
		const bytes = workerLoaderModuleBytes(input.modules[path]!)
		const entry = uploaded.modules[path]!
		totalBytes += bytes.byteLength
		if (bytes.byteLength !== entry.size) {
			fail(
				`module "${path}" of "${uploaded.entryPoint}" is not the size it sealed.`,
			)
		}
		if ((await sha256Hex(bytes)) !== entry.sha256) {
			fail(
				`module "${path}" of "${uploaded.entryPoint}" does not match its sealed sha256.`,
			)
		}
		const module = input.modules[path]!
		const label = `module "${path}" of "${uploaded.entryPoint}"`
		if (typeof module !== 'string' && module.cjs !== undefined) {
			fail(`${label} is a CommonJS module, which a build never produces.`)
		}
		if (typeof module !== 'string' && module.wasm instanceof ArrayBuffer) {
			wasmBytes += await assertUploadedWasmModule({
				path,
				bytes: new Uint8Array(module.wasm),
				label,
			})
			continue
		}
		const source = typeof module === 'string' ? module : (module.js ?? null)
		if (source === null) continue
		for (const name of preBindingRepairNames) {
			if (source.includes(name)) {
				fail(`${label} uses the reserved runtime name ${name}.`)
			}
		}
		const { specifiers, boundIds } = await inspectUploadedModule({
			source,
			label,
		})
		for (const id of boundIds) {
			if (id !== input.ownPackageId) {
				fail(
					`${label} binds runtime calls to ${id === null ? 'a computed package id' : `package "${id}"`}, not this package. A build made outside Kody cloud may not contain another Kody package; Kody links those itself.`,
				)
			}
		}
		assertImportsStayInPackage({
			path,
			specifiers,
			label,
			ownPackageId: input.ownPackageId,
			linkedImports: input.linkedImports,
			referenced: referencedLinkedImports,
		})
	}
	if (wasmBytes > packageWasmPackageMaxBytes) {
		fail(
			`target "${uploaded.entryPoint}" has ${wasmBytes} bytes of WebAssembly, over the ${packageWasmPackageMaxBytes} byte limit per package.`,
		)
	}
	if (totalBytes > publishOffloadLimits.maxTargetBytes) {
		fail(
			`target "${uploaded.entryPoint}" is ${(totalBytes / 1024 / 1024).toFixed(1)} MiB, over the ${publishOffloadLimits.maxTargetBytes / 1024 / 1024} MiB per-target storage limit. Split the entrypoint or drop heavy dependencies.`,
		)
	}
	return { totalBytes, referencedLinkedImports }
}

function moduleHashesKey(entry: PublishBuildTargetEntry) {
	return JSON.stringify(
		Object.entries(entry.modules)
			.map(([path, module]) => [path, module.sha256] as const)
			.sort(([a], [b]) => a.localeCompare(b)),
	)
}

/**
 * Targets that build the same bundle (an export and the jobs on its entry
 * file) all serve the upload Kody keeps for that build, so every other upload
 * for it must carry the same bytes. Otherwise a target could pass its checks
 * on an upload Kody never serves.
 */
export function assertSameBuildUploadMatches(input: {
	kept: PublishBuildTargetEntry
	uploaded: PublishBuildTargetEntry
}) {
	if (
		input.kept.mainModule !== input.uploaded.mainModule ||
		moduleHashesKey(input.kept) !== moduleHashesKey(input.uploaded)
	) {
		fail(
			`two targets upload different bytes for the same ${input.uploaded.bundleKind} build of "${input.uploaded.entryPoint}", so the upload is not one build of this tree.`,
		)
	}
}
