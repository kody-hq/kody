const cellReference =
	"(?:'(?:[^']|'')+'!|[\\p{L}_][\\p{L}\\p{N}_.]*!)?\\$?[A-Z]{1,3}\\$?[1-9]\\d*"
const protectedText = /"(?:[^"]|"")*"|'(?:[^']|'')*'|\[[^\]]*\]/.source
const spillReference = new RegExp(
	'(?<![\\p{L}\\p{N}_.\\]!:])(' + cellReference + ')#|' + protectedText,
	'giu',
)
const anchorFunction = new RegExp(
	'(?<![\\p{L}\\p{N}_.])ANCHORARRAY\\(\\s*(' +
		cellReference +
		'|#REF!)\\s*\\)|' +
		protectedText,
	'giu',
)

export function encodeWorkbookSpillReferences(formula: string) {
	return formula.replace(
		spillReference,
		(token, reference: string | undefined) =>
			reference ? 'ANCHORARRAY(' + reference + ')' : token,
	)
}

export function decodeWorkbookSpillReferences(formula: string) {
	return formula.replace(
		anchorFunction,
		(token, reference: string | undefined) =>
			reference
				? reference.toUpperCase() === '#REF!'
					? '#REF!'
					: reference + '#'
				: token,
	)
}
