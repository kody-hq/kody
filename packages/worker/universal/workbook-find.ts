import type { RE2JS } from 're2js'

function literalPattern(value: string) {
	return value.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&')
}

// Bound intermediate strings before applying the workbook's cell-size limit.
const replacementWorkLimit = 8 * 1024 * 1024

export function workbookFindPattern(
	query: string,
	{
		regex,
		matchCase,
		matchEntireCell,
		all,
	}: {
		regex: boolean
		matchCase: boolean
		matchEntireCell: boolean
		all: boolean
	},
	regexEngine?: typeof RE2JS | null,
) {
	if (!query) return undefined
	if (regex) {
		if (!regexEngine) return undefined
		try {
			const expression = matchEntireCell ? '\\A(?:' + query + ')\\z' : query
			const pattern = regexEngine.compile(
				expression,
				matchCase ? 0 : regexEngine.CASE_INSENSITIVE,
			)
			return {
				test: (value: string) => pattern.test(value),
				replace: (value: string, replacement: string) => {
					const text = replacement.replace(/\\([\\nt])/g, (token, code) =>
						code === 'n' ? '\n' : code === 't' ? '\t' : token,
					)
					const matcher = pattern.matcher(value)
					const references = text.split('$').length - 1
					let estimatedSize = value.length
					while (matcher.find()) {
						estimatedSize +=
							text.length + references * (matcher.end() - matcher.start())
						if (estimatedSize > replacementWorkLimit)
							throw new Error('Replacement is too long for a cell.')
						if (!all) break
					}
					return all
						? matcher.replaceAll(text, true)
						: matcher.replaceFirst(text, true)
				},
			}
		} catch {
			return undefined
		}
	}
	const literal = literalPattern(query)
	const pattern = matchEntireCell ? '^' + literal + '(?![\\s\\S])' : literal
	const regexp = new RegExp(
		pattern,
		'u' + (matchCase ? '' : 'i') + (all ? 'g' : ''),
	)
	return {
		test: (value: string) => regexp.test(value),
		replace: (value: string, replacement: string) => {
			let size = value.length
			return value.replace(regexp, (match: string) => {
				size += replacement.length - match.length
				if (size > replacementWorkLimit)
					throw new Error('Replacement is too long for a cell.')
				return replacement
			})
		},
	}
}
