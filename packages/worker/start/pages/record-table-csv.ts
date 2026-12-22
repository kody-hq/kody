/**
 * CSV text for a RecordTable export: a header line, then one line per row.
 * Fields with a comma, quote, or line break are quoted. A field that starts
 * with a formula character gets a leading apostrophe so a spreadsheet shows
 * it as text instead of running it.
 */
export function recordTableCsvText(
	header: ReadonlyArray<string>,
	rows: ReadonlyArray<ReadonlyArray<unknown>>,
) {
	return [header, ...rows]
		.map((line) => line.map(csvField).join(','))
		.join('\r\n')
}

function csvField(value: unknown) {
	const text = value == null ? '' : String(value)
	// A real number is never a formula, so negatives stay numeric.
	const safe =
		typeof value !== 'number' && /^[=+\-@\t\r]/.test(text) ? `'${text}` : text
	return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe
}
