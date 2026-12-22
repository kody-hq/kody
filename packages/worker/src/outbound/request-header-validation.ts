import { McpCallerError } from '#worker/errors/caller-error.ts'

const invalidHttpTokenCharacter = /[^!#$%&'*+.^_`|~0-9A-Za-z-]/
const httpWhitespace = /[\t\n\r ]/

function displayHeaderName(name: string) {
	const limit = 80
	const preview = JSON.stringify(name.slice(0, limit)).replace(
		/[^ -~]/g,
		(character) =>
			'\\u' + character.charCodeAt(0).toString(16).padStart(4, '0'),
	)
	return preview + (name.length > limit ? ' (truncated)' : '')
}

export function assertValidRequestHeader(name: string, value: string) {
	if (!name || invalidHttpTokenCharacter.test(name)) {
		throw new McpCallerError(
			`Invalid request header name ${displayHeaderName(name)}. Use an HTTP token such as "X-Request-Id", with no spaces or colons.`,
			{ code: 'invalid_request' },
		)
	}

	let start = 0
	let end = value.length
	while (start < end && httpWhitespace.test(value.charAt(start))) start++
	while (start < end && httpWhitespace.test(value.charAt(end - 1))) end--
	if (value.includes('\0') || /[\r\n]/.test(value.slice(start, end))) {
		throw new McpCallerError(
			`Invalid value for request header ${displayHeaderName(name)}. Remove line breaks and NUL characters from the value.`,
			{ code: 'invalid_request' },
		)
	}
}
