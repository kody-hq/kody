export function parseCsvPreview(
	content: string,
	delimiter: 'comma' | 'tab' | 'semicolon' = 'comma',
): Array<Array<string>> | null {
	return parseDelimitedPreview(
		content,
		{ comma: ',', tab: '\t', semicolon: ';' }[delimiter],
	)
}

export function parseDelimitedPreview(
	content: string,
	separatorChar: string,
): Array<Array<string>> | null {
	const characters = [...separatorChar]
	if (characters.length !== 1 || /["\r\n]/.test(separatorChar)) return null
	const escapedSeparator =
		'\\u{' + separatorChar.codePointAt(0)!.toString(16) + '}'
	const rows: Array<Array<string>> = []
	let row: Array<string> = []
	// A quoted field can contain commas, line breaks, and doubled quotes.
	const source = content.replace(/^\uFEFF/, '')
	const field = new RegExp(
		`("(?:[^"]|"")*"|[^${escapedSeparator}\r\n"]*)(${escapedSeparator}|\r\n|\n|\r|$)`,
		'guy',
	)
	let offset = 0
	while (offset < source.length) {
		const match = field.exec(source)
		if (!match || field.lastIndex === offset) return null
		offset = field.lastIndex
		const [, value = '', separator] = match
		row.push(
			value.startsWith('"') ? value.slice(1, -1).replaceAll('""', '"') : value,
		)
		if (separator !== separatorChar) {
			rows.push(row)
			row = []
		}
	}
	if (row.length) rows.push([...row, ''])
	return rows
}

export function detectWorkbookSeparator(values: ReadonlyArray<string>) {
	const candidates = [',', ';', '\t', '|'].map((separator) => ({
		separator,
		matches: countSeparatedValues(values, separator),
	}))
	const best = Math.max(...candidates.map(({ matches }) => matches))
	if (best === 0) return countSeparatedValues(values, ' ') > 0 ? ' ' : undefined
	const winners = candidates.filter(({ matches }) => matches === best)
	return winners.length === 1 ? winners[0]?.separator : undefined
}

function countSeparatedValues(
	values: ReadonlyArray<string>,
	separator: string,
) {
	let matches = 0
	for (const value of values) {
		if (!value.includes(separator)) continue
		const rows = parseDelimitedPreview(value, separator)
		if (!rows || rows.length !== 1) return 0
		if (rows[0]!.length > 1) matches++
	}
	return matches
}
