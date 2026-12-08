/**
 * Non-blocking warning when a package fetch sends a body the gateway
 * might still scan for `{{secret:name}}`. Keep this in sync with
 * `packages/worker/src/credentials/fetch-body-secret-resolution.ts`.
 * Publish and `kody dev check` both call this; neither fails.
 *
 * Clear cases only. The init and headers values are read as object literals,
 * written inline or held in a `const` the module binds once and the call can
 * see. A call is skipped when the init value is neither, or when the headers
 * object sets `x-kody-secret-resolution` to anything other than `on` (trim +
 * lowercase, matching the gateway). A body that is a literal, or
 * `JSON.stringify` / `new URLSearchParams` of literal data, is author-written
 * and is not warned. A spread in the headers needs an explicit mode after
 * the last spread. Headers built by a helper and names bound more than once
 * still warn. Comments, strings, regex literals, and template text are not
 * code, so a fetch written inside them (a browser script string) is skipped.
 */

const fetchBodySecretResolutionWarningLead =
	'WARNING: Kody could not verify that x-kody-secret-resolution opts this fetch out of body resolution. By default, the gateway fills {{secret:name}} anywhere in the body, so text this package did not write can fail with Secret "name" was not found, or a saved secret can be sent to a host the credential allows. Set x-kody-secret-resolution: headers-only where the check can read it, such as after the last spread in a headers object literal (headers still resolve). This does not block publish.'

const secretResolutionHeaderName = 'x-kody-secret-resolution'
const maxWarningSites = 8

export type FetchBodySecretResolutionHit = {
	line: number
}

export function findFetchBodiesMissingSecretResolution(
	source: string,
): Array<FetchBodySecretResolutionHit> {
	const scan = scanModule(source)
	const hits: Array<FetchBodySecretResolutionHit> = []
	for (const call of scan.calls) {
		if (callSendsUnresolvedDynamicBody(call, scan)) {
			hits.push({ line: lineAt(source, call.index) })
		}
	}
	return hits
}

export function formatFetchBodySecretResolutionWarning(
	hits: ReadonlyArray<{ path: string; line: number }>,
): string | null {
	if (hits.length === 0) return null
	const ordered = [...hits].sort((left, right) => {
		const byPath = left.path.localeCompare(right.path)
		return byPath === 0 ? left.line - right.line : byPath
	})
	const shown = ordered.slice(0, maxWarningSites)
	const extra = ordered.length - shown.length
	return [
		fetchBodySecretResolutionWarningLead,
		...shown.map((hit) => `- ${hit.path}:${hit.line}`),
		...(extra > 0 ? [`- ${extra} more`] : []),
	].join('\n')
}

type FetchLikeCall = {
	index: number
	args: Array<string>
}

/** A `const NAME = { ... }` binding, visible inside its enclosing braces. */
type ConstObjectBinding = {
	name: string
	text: string
	completeInitializer: boolean
	exported: boolean
	scopeStart: number
	scopeEnd: number
}

type ModuleScan = {
	calls: Array<FetchLikeCall>
	constObjects: Array<ConstObjectBinding>
	/** How many `const` / `let` / `var` / `function` / `class` bind each name. */
	declarationCounts: Map<string, number>
	identifierCounts: Map<string, number>
	hasUnknownReferences: boolean
	openBraces: Array<number>
}

const declarationKeywords = new Set([
	'const',
	'let',
	'var',
	'function',
	'class',
])

function emptyModuleScan(): ModuleScan {
	return {
		calls: [],
		constObjects: [],
		declarationCounts: new Map(),
		identifierCounts: new Map(),
		hasUnknownReferences: false,
		openBraces: [],
	}
}

function scanModule(source: string): ModuleScan {
	const scan = emptyModuleScan()
	scanCode(source, 0, 'eof', scan)
	return scan
}

/**
 * Scan code, recording `fetch(` and `new Request(` calls and `const` object
 * bindings. Template expressions are scanned too. Returns the index to resume
 * after a closing `}` when `stop` is `brace`.
 */
function scanCode(
	source: string,
	start: number,
	stop: 'eof' | 'brace',
	scan: ModuleScan,
): number {
	let index = start
	let lastWord = ''
	let exportedConst = false
	let braceDepth = 0
	let ternaryDepth = 0
	const openParens: Array<number> = []
	while (index < source.length) {
		const char = source[index]!
		if (isWhitespace(char)) {
			index += 1
			continue
		}
		if (char === '/' && source[index + 1] === '/') {
			index = skipLineComment(source, index)
			continue
		}
		if (char === '/' && source[index + 1] === '*') {
			index = skipBlockComment(source, index)
			continue
		}
		if (char === '/' && regexCanStartAt(source, index)) {
			index = skipRegex(source, index)
			lastWord = ''
			continue
		}
		if (char === "'" || char === '"') {
			index = skipQuotedString(source, index)
			lastWord = ''
			continue
		}
		if (char === '`') {
			index = skipTemplate(source, index, scan)
			lastWord = ''
			continue
		}
		if (isIdentStart(char)) {
			const wordStart = index
			index += 1
			while (index < source.length && isIdentPart(source[index]!)) index += 1
			const word = source.slice(wordStart, index)
			if (declarationKeywords.has(lastWord)) {
				recordDeclaration(source, index, word, lastWord, exportedConst, scan)
			}
			const openParen = skipWhitespaceAndComments(source, index)
			const propertyName =
				lastWord === '.' ||
				((lastWord === '{' || lastWord === ',') && source[openParen] === ':')
			if (!propertyName) {
				scan.identifierCounts.set(
					word,
					(scan.identifierCounts.get(word) ?? 0) + 1,
				)
				if (word === 'eval') scan.hasUnknownReferences = true
			}
			if (word === 'const') exportedConst = lastWord === 'export'
			if (source.startsWith('=>', openParen)) countBinding(scan, word)
			const isFetch =
				word === 'fetch' && lastWord !== 'function' && lastWord !== 'async'
			const isRequest = word === 'Request' && lastWord === 'new'
			if ((isFetch || isRequest) && source[openParen] === '(') {
				const call = readCallArguments(source, openParen)
				if (call) scan.calls.push({ index: wordStart, args: call.args })
			}
			lastWord = word
			continue
		}
		if ((char === '{' || char === '[') && declarationKeywords.has(lastWord)) {
			countPatternBindings(source, index, scan)
		}
		if (char === '(') openParens.push(index)
		if (char === ')') {
			const open = openParens.pop()
			const next = skipWhitespaceAndComments(source, index + 1)
			const follows = source[next]
			const opensBody =
				follows === '{' ||
				source.startsWith('=>', next) ||
				(follows === ':' && ternaryDepth === 0)
			if (open != null && opensBody) {
				countNames(source.slice(open, index), scan)
			}
		}
		if (char === '?' && !'?.:'.includes(source[index + 1] ?? '')) {
			if (source[index - 1] !== '?') ternaryDepth += 1
		}
		if (char === ':' && ternaryDepth > 0) ternaryDepth -= 1
		if (char === '{') {
			braceDepth += 1
			scan.openBraces.push(index)
			lastWord = char
			index += 1
			continue
		}
		if (char === '}') {
			if (stop === 'brace' && braceDepth === 0) return index + 1
			braceDepth -= 1
			closeBrace(scan, index)
			lastWord = char
			index += 1
			continue
		}
		if (char === '\\') scan.hasUnknownReferences = true
		if (source.startsWith('...', index)) {
			lastWord = '...'
			index += 3
			continue
		}
		lastWord = char
		index += 1
	}
	return index
}

function countBinding(scan: ModuleScan, name: string) {
	scan.declarationCounts.set(name, (scan.declarationCounts.get(name) ?? 0) + 1)
}

/**
 * Count every name in a parameter list or destructuring pattern. `scanCode`
 * also passes `if (...) {` and similar conditions, which only make resolution
 * more cautious.
 */
function countNames(text: string, scan: ModuleScan) {
	for (const name of text.match(/[A-Za-z_$][A-Za-z0-9_$]*/g) ?? []) {
		countBinding(scan, name)
	}
}

function countPatternBindings(source: string, open: number, scan: ModuleScan) {
	const close = source[open] === '{' ? '}' : ']'
	const group = readBalanced(source, open, source[open]!, close)
	if (group != null) countNames(group.text, scan)
}

function recordDeclaration(
	source: string,
	afterName: number,
	name: string,
	keyword: string,
	exported: boolean,
	scan: ModuleScan,
) {
	countBinding(scan, name)
	if (keyword !== 'const') return
	const initializer = readConstObjectInitializer(source, afterName)
	if (initializer == null) return
	scan.constObjects.push({
		name,
		...initializer,
		exported,
		scopeStart: scan.openBraces.at(-1) ?? -1,
		scopeEnd: source.length,
	})
}

function closeBrace(scan: ModuleScan, index: number) {
	const open = scan.openBraces.pop()
	if (open == null) return
	for (const binding of scan.constObjects) {
		if (binding.scopeStart === open) binding.scopeEnd = index
	}
}

/**
 * The object literal after `NAME` in `const NAME = { ... }` (an optional type
 * annotation, `as` or `satisfies` allowed), or null for any other initializer.
 */
function readConstObjectInitializer(
	source: string,
	afterName: number,
): Pick<ConstObjectBinding, 'text' | 'completeInitializer'> | null {
	let index = skipWhitespaceAndComments(source, afterName)
	if (source[index] === ':') {
		const assign = findTypeAnnotationEnd(source, index + 1)
		if (assign == null) return null
		index = assign
	}
	if (source[index] !== '=' || source[index + 1] === '=') return null
	index = skipWhitespaceAndComments(source, index + 1)
	if (source[index] !== '{') return null
	const object = readBalanced(source, index, '{', '}')
	if (object == null) return null
	const next = skipWhitespaceAndComments(source, object.end)
	const text = object.text
	if (/^(?:as|satisfies)[^A-Za-z0-9_$]/.test(source.slice(next, next + 10))) {
		const typeAt = skipWhitespaceAndComments(source, next + 2)
		const completeInitializer =
			source.startsWith('as', next) &&
			/^const\b/.test(source.slice(typeAt, typeAt + 6)) &&
			endsConstInitializer(source, typeAt + 5)
		return { text, completeInitializer }
	}
	return endsConstInitializer(source, object.end)
		? { text, completeInitializer: true }
		: null
}

function endsConstInitializer(source: string, end: number): boolean {
	const next = skipWhitespaceAndComments(source, end)
	if (next === source.length) return true
	const char = source[next]!
	if (char === ';' || char === ',' || char === '}') return true
	return (
		source.slice(end, next).includes('\n') &&
		!/[.[(?+\-*/%&|^<>=!`]/.test(char) &&
		!/^(?:as|satisfies|in|instanceof)\b/.test(source.slice(next, next + 11))
	)
}

/** Index of the `=` that ends a `: Type` annotation. */
function findTypeAnnotationEnd(source: string, start: number): number | null {
	let depth = 0
	let index = start
	while (index < source.length) {
		const char = source[index]!
		if (char === "'" || char === '"') {
			index = skipQuotedString(source, index)
			continue
		}
		if ((char === '\n' || char === ';') && depth === 0) return null
		if (char === '=' && source[index + 1] === '>') {
			index += 2
			continue
		}
		if (char === '=' && depth === 0) return index
		if (char === '<' || char === '(' || char === '{' || char === '[') {
			depth += 1
		} else if (char === '>' || char === ')' || char === '}' || char === ']') {
			depth -= 1
		}
		index += 1
	}
	return null
}

/**
 * The object literal an init or headers value holds: the value itself when it
 * is inline, or the `const` it names when the module binds that name once and
 * the call sits inside the binding's braces.
 */
function resolveObjectLiteral(
	expression: string,
	scan: ModuleScan,
	at: number,
): string | null {
	const text = expression.trim()
	if (text.startsWith('{')) return text
	if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(text)) return null
	if (scan.declarationCounts.get(text) !== 1) return null
	const binding = scan.constObjects.find((entry) => entry.name === text)
	if (binding == null) return null
	if (at < binding.scopeStart || at > binding.scopeEnd) return null
	return binding.text
}

function isInlineOrSingleReadConst(
	expression: string,
	scan: ModuleScan,
): boolean {
	const text = expression.trim()
	if (text.startsWith('{')) return true
	if (scan.hasUnknownReferences || scan.identifierCounts.get(text) !== 2) {
		return false
	}
	return scan.constObjects.some(
		(binding) =>
			binding.name === text && binding.completeInitializer && !binding.exported,
	)
}

function callSendsUnresolvedDynamicBody(
	call: FetchLikeCall,
	scan: ModuleScan,
): boolean {
	const initArg = call.args[1]
	if (initArg == null) return false
	const init = resolveObjectLiteral(initArg, scan, call.index)
	if (init == null) return false
	const properties = readObjectProperties(init)
	if (properties == null) return false
	// Last same-key wins, matching object-literal evaluation.
	const body = lastProperty(properties, 'body')
	if (body == null || body.spread || body.method) return false
	if (isStaticExpression(body.value)) return false
	const headers = lastProperty(properties, 'headers')
	if (headers == null) return true
	if (headers.spread || headers.method) return true
	const headersObject = resolveObjectLiteral(headers.value, scan, call.index)
	if (headersObject == null) return true
	return headersLeaveBodyResolutionOn(
		headersObject,
		() =>
			isInlineOrSingleReadConst(initArg, scan) &&
			isInlineOrSingleReadConst(headers.value, scan) &&
			isWholeObjectLiteral(init) &&
			lastProperty(properties, 'headers', { stopAtUnknown: true }) === headers,
	)
}

function isWholeObjectLiteral(source: string): boolean {
	const object = readBalanced(source, 0, '{', '}')
	return (
		object != null &&
		skipWhitespaceAndComments(source, object.end) === source.length
	)
}

function headersLeaveBodyResolutionOn(
	headersObject: string,
	headersAreNotOverridden: () => boolean,
): boolean {
	const properties = readObjectProperties(headersObject)
	if (properties == null) return true
	const hasSpread = properties.some((property) => property.spread)
	const resolution = lastProperty(properties, secretResolutionHeaderName, {
		caseInsensitive: true,
		stopAtUnknown: hasSpread,
	})
	if (resolution == null || resolution.method) return true
	if (hasSpread) {
		const value = resolution.value.trim()
		const literal = /^('[^'\\]*'|"[^"\\]*"|`[^`\\]*`)/.exec(value)?.[0]
		if (
			literal == null ||
			skipWhitespaceAndComments(value, literal.length) !== value.length
		) {
			return true
		}
		const mode = staticStringValue(literal)?.trim().toLowerCase()
		return (
			!mode ||
			mode === 'on' ||
			!isWholeObjectLiteral(headersObject) ||
			!headersAreNotOverridden()
		)
	}
	return staticStringValue(resolution.value)?.trim().toLowerCase() === 'on'
}

function lastProperty(
	properties: ReadonlyArray<ObjectProperty>,
	key: string,
	options?: { caseInsensitive?: boolean; stopAtUnknown?: boolean },
): ObjectProperty | undefined {
	const needle = options?.caseInsensitive ? key.toLowerCase() : key
	for (let index = properties.length - 1; index >= 0; index -= 1) {
		const property = properties[index]!
		const name = property.key
		if (options?.stopAtUnknown && (name == null || property.escapedKey)) {
			return undefined
		}
		if (name == null) continue
		const match = options?.caseInsensitive ? name.toLowerCase() : name
		if (match === needle) return property
	}
	return undefined
}

type ObjectProperty = {
	key: string | null
	value: string
	spread: boolean
	method: boolean
	escapedKey?: boolean
}

function readObjectProperties(source: string): Array<ObjectProperty> | null {
	const text = source.trim()
	if (!text.startsWith('{')) return null
	const properties: Array<ObjectProperty> = []
	let index = 1
	while (index < text.length) {
		index = skipWhitespaceAndComments(text, index)
		if (index >= text.length) return null
		if (text[index] === '}') return properties
		if (text[index] === ',') {
			index += 1
			continue
		}
		if (text.startsWith('...', index)) {
			const spread = readExpression(text, index + 3)
			if (spread == null) return null
			properties.push({
				key: null,
				value: spread.text,
				spread: true,
				method: false,
			})
			index = spread.end
			continue
		}
		const key = readPropertyKey(text, index)
		if (key == null) return null
		index = skipWhitespaceAndComments(text, key.end)
		if (text[index] === '(' || text.startsWith('async ', key.start)) {
			const method = skipMethod(text, index)
			if (method == null) return null
			properties.push({
				key: key.name,
				value: '',
				spread: false,
				method: true,
				escapedKey: key.raw.includes('\\'),
			})
			index = method
			continue
		}
		if (text[index] !== ':') {
			properties.push({
				key: key.name,
				value: key.raw,
				spread: false,
				method: false,
				escapedKey: key.raw.includes('\\'),
			})
			continue
		}
		const value = readExpression(text, index + 1)
		if (value == null) return null
		properties.push({
			key: key.name,
			value: value.text,
			spread: false,
			method: false,
			escapedKey: key.raw.includes('\\'),
		})
		index = value.end
	}
	return null
}

function readPropertyKey(
	source: string,
	start: number,
): { name: string | null; raw: string; start: number; end: number } | null {
	const index = skipWhitespaceAndComments(source, start)
	const char = source[index]
	if (char === "'" || char === '"') {
		const end = skipQuotedString(source, index)
		const raw = source.slice(index, end)
		return { name: staticStringValue(raw), raw, start: index, end }
	}
	if (char === '[') {
		const computed = readBalanced(source, index, '[', ']')
		if (computed == null) return null
		return { name: null, raw: computed.text, start: index, end: computed.end }
	}
	if (char != null && isIdentStart(char)) {
		let end = index + 1
		while (end < source.length && isIdentPart(source[end]!)) end += 1
		const raw = source.slice(index, end)
		return { name: raw, raw, start: index, end }
	}
	return null
}

function readExpression(
	source: string,
	start: number,
): { text: string; end: number } | null {
	const index = skipWhitespaceAndComments(source, start)
	const balanced = readUntilSeparator(source, index)
	if (balanced == null) return null
	return { text: source.slice(index, balanced), end: balanced }
}

/** End index of an expression, stopping before a top-level comma or `}`. */
function readUntilSeparator(source: string, start: number): number | null {
	let index = start
	let paren = 0
	let brace = 0
	let bracket = 0
	while (index < source.length) {
		const char = source[index]!
		if (char === '/' && source[index + 1] === '/') {
			index = skipLineComment(source, index)
			continue
		}
		if (char === '/' && source[index + 1] === '*') {
			index = skipBlockComment(source, index)
			continue
		}
		if (char === '/' && regexCanStartAt(source, index)) {
			index = skipRegex(source, index)
			continue
		}
		if (char === "'" || char === '"') {
			index = skipQuotedString(source, index)
			continue
		}
		if (char === '`') {
			index = skipTemplate(source, index, emptyModuleScan())
			continue
		}
		if (char === '(') paren += 1
		else if (char === ')') {
			if (paren === 0) return index
			paren -= 1
		} else if (char === '{') brace += 1
		else if (char === '}') {
			if (brace === 0 && paren === 0 && bracket === 0) return index
			brace -= 1
		} else if (char === '[') bracket += 1
		else if (char === ']') {
			// End of an array element list (same as `}` for objects).
			if (bracket === 0) return index
			bracket -= 1
		} else if (char === ',' && paren === 0 && brace === 0 && bracket === 0) {
			return index
		}
		index += 1
	}
	return null
}

function skipMethod(source: string, openParen: number): number | null {
	const params = readBalanced(source, openParen, '(', ')')
	if (params == null) return null
	const bodyAt = skipWhitespaceAndComments(source, params.end)
	if (source[bodyAt] !== '{') return null
	const body = readBalanced(source, bodyAt, '{', '}')
	return body?.end ?? null
}

function readCallArguments(
	source: string,
	openParen: number,
): { args: Array<string> } | null {
	const args: Array<string> = []
	let index = openParen + 1
	let argStart = index
	let paren = 1
	let brace = 0
	let bracket = 0
	while (index < source.length) {
		const char = source[index]!
		if (char === '/' && source[index + 1] === '/') {
			index = skipLineComment(source, index)
			continue
		}
		if (char === '/' && source[index + 1] === '*') {
			index = skipBlockComment(source, index)
			continue
		}
		if (char === '/' && regexCanStartAt(source, index)) {
			index = skipRegex(source, index)
			continue
		}
		if (char === "'" || char === '"') {
			index = skipQuotedString(source, index)
			continue
		}
		if (char === '`') {
			index = skipTemplate(source, index, emptyModuleScan())
			continue
		}
		if (char === '(') paren += 1
		else if (char === ')') {
			paren -= 1
			if (paren === 0) {
				args.push(source.slice(argStart, index))
				return { args }
			}
		} else if (char === '{') brace += 1
		else if (char === '}') brace -= 1
		else if (char === '[') bracket += 1
		else if (char === ']') bracket -= 1
		else if (char === ',' && paren === 1 && brace === 0 && bracket === 0) {
			args.push(source.slice(argStart, index))
			argStart = index + 1
		}
		index += 1
	}
	return null
}

function readBalanced(
	source: string,
	openIndex: number,
	open: string,
	close: string,
): { text: string; end: number } | null {
	let depth = 0
	let index = openIndex
	while (index < source.length) {
		const char = source[index]!
		if (char === '/' && source[index + 1] === '/') {
			index = skipLineComment(source, index)
			continue
		}
		if (char === '/' && source[index + 1] === '*') {
			index = skipBlockComment(source, index)
			continue
		}
		if (char === '/' && regexCanStartAt(source, index)) {
			index = skipRegex(source, index)
			continue
		}
		if (char === "'" || char === '"') {
			index = skipQuotedString(source, index)
			continue
		}
		if (char === '`') {
			index = skipTemplate(source, index, emptyModuleScan())
			continue
		}
		if (char === open) depth += 1
		else if (char === close) {
			depth -= 1
			if (depth === 0) {
				return { text: source.slice(openIndex, index + 1), end: index + 1 }
			}
		}
		index += 1
	}
	return null
}

function isStaticExpression(expression: string): boolean {
	const text = expression.trim()
	if (isLiteral(text)) return true
	const stringify = matchCallee(text, 'JSON.stringify')
	if (stringify != null) {
		const data = stringify.args[0]
		return (
			data != null &&
			stringify.args.slice(1).every((arg) => isLiteral(arg.trim())) &&
			isStaticData(data)
		)
	}
	const params = matchNewCallee(text, 'URLSearchParams')
	if (params != null) {
		if (params.args.length === 0) return true
		const data = params.args[0]
		return data != null && params.args.length === 1 && isStaticData(data)
	}
	return false
}

function isStaticData(expression: string): boolean {
	const text = expression.trim()
	if (isLiteral(text)) return true
	if (text.startsWith('{')) {
		const closed = readBalanced(text, 0, '{', '}')
		if (closed == null || closed.end !== text.length) return false
		const properties = readObjectProperties(text)
		if (properties == null) return false
		return properties.every(
			(property) =>
				!property.spread &&
				!property.method &&
				property.key != null &&
				isStaticData(property.value),
		)
	}
	if (text.startsWith('[')) {
		const closed = readBalanced(text, 0, '[', ']')
		if (closed == null || closed.end !== text.length) return false
		const elements = readArrayElements(text)
		if (elements == null) return false
		return elements.every((element) => isStaticData(element))
	}
	return false
}

function readArrayElements(source: string): Array<string> | null {
	const text = source.trim()
	if (!text.startsWith('[')) return null
	const elements: Array<string> = []
	let index = 1
	while (index < text.length) {
		index = skipWhitespaceAndComments(text, index)
		if (text[index] === ']') return elements
		if (text[index] === ',') {
			index += 1
			continue
		}
		if (text.startsWith('...', index)) return null
		const value = readExpression(text, index)
		if (value == null) return null
		elements.push(value.text)
		index = value.end
	}
	return null
}

function isLiteral(expression: string): boolean {
	const text = expression.trim()
	if (/^(?:null|undefined|true|false|-?\d+(?:\.\d+)?)$/.test(text)) return true
	if (isPlainTemplate(text)) return true
	return (
		staticStringValue(text) != null &&
		(text.startsWith("'") || text.startsWith('"'))
	)
}

function staticStringValue(expression: string): string | null {
	const text = expression.trim()
	if (isPlainTemplate(text)) return text.slice(1, -1)
	if (
		(text.startsWith("'") && text.endsWith("'")) ||
		(text.startsWith('"') && text.endsWith('"'))
	) {
		if (text.length < 2) return null
		const body = text.slice(1, -1)
		if (body.includes(text[0]!) || body.includes('\n')) return null
		return body.replace(/\\(.)/g, '$1')
	}
	return null
}

function isPlainTemplate(expression: string): boolean {
	const text = expression.trim()
	return (
		text.startsWith('`') &&
		text.endsWith('`') &&
		!text.slice(1, -1).includes('${')
	)
}

function matchCallee(
	expression: string,
	callee: string,
): { args: Array<string> } | null {
	const text = expression.trim()
	if (!text.startsWith(callee)) return null
	const open = skipWhitespaceAndComments(text, callee.length)
	if (text[open] !== '(') return null
	const call = readCallArguments(text, open)
	if (call == null) return null
	const end = skipWhitespaceAndComments(text, endOfCall(text, open))
	if (end !== text.length) return null
	return call
}

function matchNewCallee(
	expression: string,
	name: string,
): { args: Array<string> } | null {
	const text = expression.trim()
	if (!text.startsWith('new')) return null
	const nameAt = skipWhitespaceAndComments(text, 'new'.length)
	if (!text.startsWith(name, nameAt)) return null
	return matchCallee(text.slice(nameAt), name)
}

function endOfCall(source: string, openParen: number): number {
	const args = readCallArguments(source, openParen)
	if (args == null) return openParen
	let index = openParen
	let paren = 0
	while (index < source.length) {
		const char = source[index]!
		if (char === '/' && regexCanStartAt(source, index)) {
			index = skipRegex(source, index)
			continue
		}
		if (char === "'" || char === '"') {
			index = skipQuotedString(source, index)
			continue
		}
		if (char === '`') {
			index = skipTemplate(source, index, emptyModuleScan())
			continue
		}
		if (char === '(') paren += 1
		else if (char === ')') {
			paren -= 1
			if (paren === 0) return index + 1
		}
		index += 1
	}
	return source.length
}

function skipTemplate(source: string, start: number, scan: ModuleScan): number {
	let index = start + 1
	while (index < source.length) {
		const char = source[index]!
		if (char === '\\') {
			index += 2
			continue
		}
		if (char === '`') return index + 1
		if (char === '$' && source[index + 1] === '{') {
			index = scanCode(source, index + 2, 'brace', scan)
			continue
		}
		index += 1
	}
	return index
}

const regexPrefixKeywords = new Set([
	'return',
	'typeof',
	'instanceof',
	'in',
	'of',
	'new',
	'delete',
	'void',
	'throw',
	'case',
	'do',
	'else',
	'yield',
	'await',
])

/**
 * True when a `/` at `index` starts a regex literal rather than dividing: it
 * follows an operator, punctuation, a keyword, or the start of the source
 * (comments between are skipped).
 */
function regexCanStartAt(source: string, index: number): boolean {
	let cursor = index - 1
	while (cursor >= 0) {
		if (isWhitespace(source[cursor]!)) {
			cursor -= 1
		} else if (source[cursor] === '/' && source[cursor - 1] === '*') {
			// The first `/*` after the previous `*/`, so a glob like `public/*`
			// inside the comment is not taken for its start.
			const previousEnd = source.lastIndexOf('*/', cursor - 2)
			const commentStart = source.indexOf(
				'/*',
				previousEnd === -1 ? 0 : previousEnd + 2,
			)
			if (commentStart === -1 || commentStart >= cursor - 1) break
			cursor = commentStart - 1
		} else {
			break
		}
	}
	if (cursor < 0) return true
	const char = source[cursor]!
	if (isIdentPart(char)) {
		let wordStart = cursor
		while (wordStart > 0 && isIdentPart(source[wordStart - 1]!)) wordStart -= 1
		return regexPrefixKeywords.has(source.slice(wordStart, cursor + 1))
	}
	// `</` closes a JSX tag; `a < /re/` is not worth reading as a regex.
	return !')]}<\'"`'.includes(char)
}

/** End of the regex literal at `start`, or `start + 1` when it is not one. */
function skipRegex(source: string, start: number): number {
	let index = start + 1
	let inClass = false
	while (index < source.length) {
		const char = source[index]!
		if (char === '\n') return start + 1
		if (char === '\\') {
			index += 2
			continue
		}
		if (inClass) {
			if (char === ']') inClass = false
		} else if (char === '[') {
			inClass = true
		} else if (char === '/') {
			index += 1
			while (index < source.length && isIdentPart(source[index]!)) index += 1
			return index
		}
		index += 1
	}
	return start + 1
}

function skipQuotedString(source: string, start: number): number {
	const quote = source[start]!
	let index = start + 1
	while (index < source.length) {
		const char = source[index]!
		if (char === '\\') {
			index += 2
			continue
		}
		if (char === quote) return index + 1
		if (char === '\n') return index
		index += 1
	}
	return index
}

function skipLineComment(source: string, start: number): number {
	const newline = source.indexOf('\n', start)
	return newline === -1 ? source.length : newline + 1
}

function skipBlockComment(source: string, start: number): number {
	const end = source.indexOf('*/', start + 2)
	return end === -1 ? source.length : end + 2
}

function skipWhitespaceAndComments(source: string, start: number): number {
	let index = start
	while (index < source.length) {
		const char = source[index]!
		if (isWhitespace(char)) {
			index += 1
			continue
		}
		if (char === '/' && source[index + 1] === '/') {
			index = skipLineComment(source, index)
			continue
		}
		if (char === '/' && source[index + 1] === '*') {
			index = skipBlockComment(source, index)
			continue
		}
		break
	}
	return index
}

function lineAt(source: string, index: number): number {
	let line = 1
	for (let cursor = 0; cursor < index && cursor < source.length; cursor += 1) {
		if (source[cursor] === '\n') line += 1
	}
	return line
}

function isWhitespace(char: string): boolean {
	return char === ' ' || char === '\t' || char === '\n' || char === '\r'
}

function isIdentStart(char: string): boolean {
	return /[A-Za-z_$]/.test(char)
}

function isIdentPart(char: string): boolean {
	return /[A-Za-z0-9_$]/.test(char)
}
