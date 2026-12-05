import { expect, test } from 'vitest'
import { findFetchBodiesMissingSecretResolution } from './fetch-body-secret-resolution.ts'

function lines(source: string) {
	return findFetchBodiesMissingSecretResolution(source).map((hit) => hit.line)
}

test('warns when a fetch body forwards a value and headers do not opt out', () => {
	const source = `
export async function post(userReport: string) {
	await fetch('https://api.github.com/repos/acme/widgets/issues', {
		method: 'POST',
		headers: {
			Authorization: 'Bearer {{secret:github}}',
			'content-type': 'application/json',
		},
		body: JSON.stringify({ title: 'Widget broke', body: userReport }),
	})
}
`
	expect(lines(source)).toEqual([3])
})

test('uses the last body and headers properties when keys are duplicated', () => {
	expect(
		lines(`
			fetch(url, {
				body: userText,
				body: 'fixed',
			})
		`),
	).toEqual([])
	expect(
		lines(`
			fetch(url, {
				headers: {},
				headers: { 'x-kody-secret-resolution': 'headers-only' },
				body: userText,
			})
		`),
	).toEqual([])
	expect(
		lines(`
			fetch(url, {
				body: 'fixed',
				body: userText,
			})
		`),
	).toEqual([2])
})

test('skips author-written bodies and explicit resolution modes', () => {
	expect(
		lines(`
			fetch(url, {
				body: JSON.stringify({ tags: ['a', 'b'] }),
			})
		`),
	).toEqual([])
	expect(
		lines(`
			fetch(url, {
				body: new URLSearchParams([['a', 'b']]),
			})
		`),
	).toEqual([])
	expect(
		lines(`
			fetch(url, {
				body: JSON.stringify(['a'].concat(userText)),
			})
		`),
	).toEqual([2])
	expect(
		lines(`
			fetch('https://api.example.com/oauth/token', {
				method: 'POST',
				headers: { Authorization: 'Bearer {{secret:github}}' },
				body: JSON.stringify({ grant_type: 'client_credentials' }),
			})
		`),
	).toEqual([])
	expect(
		lines(`
			fetch('https://api.example.com/issues', {
				method: 'POST',
				headers: {
					Authorization: 'Bearer {{secret:github}}',
					'x-kody-secret-resolution': 'headers-only',
				},
				body: JSON.stringify({ body: userReport }),
			})
		`),
	).toEqual([])
	expect(
		lines(`
			fetch(url, {
				headers: { 'X-Kody-Secret-Resolution': "off" },
				body: message,
			})
		`),
	).toEqual([])
	expect(
		lines(`
			fetch(url, {
				headers: { 'x-kody-secret-resolution': mode },
				body: message,
			})
		`),
	).toEqual([])
	expect(
		lines(`
			fetch(url, {
				headers: { 'x-kody-secret-resolution': 'ON' },
				body: userText,
			})
		`),
	).toEqual([2])
	expect(
		lines(`
			fetch(url, {
				headers: { 'x-kody-secret-resolution': ' ON ' },
				body: userText,
			})
		`),
	).toEqual([2])
	expect(lines(`fetch(url, init)`)).toEqual([])
	expect(lines(`fetch(url)`)).toEqual([])
})

test('warns when headers come from a variable, helper, or spread', () => {
	expect(
		lines(`
			fetch(url, { headers, body: message })
		`),
	).toEqual([2])
	expect(
		lines(`
			fetch(url, { headers: buildHeaders(), body: message })
		`),
	).toEqual([2])
	expect(
		lines(`
			fetch(url, { headers: { ...headers }, body: message })
		`),
	).toEqual([2])
	expect(
		lines(`
			fetch(url, {
				headers: {
					Authorization: 'Bearer {{secret:github}}',
					...extra,
				},
				body: message,
			})
		`),
	).toEqual([2])
})

test.each([
	["...base, 'x-kody-secret-resolution': 'headers-only'", []],
	["'x-kody-secret-resolution': 'headers-only', ...base", [1]],
	["...base, 'x-kody-secret-resolution': mode", [1]],
	["...base, 'x-kody-secret-resolution': ''", [1]],
	["...base, 'x-kody-secret-resolution': '  '", [1]],
	["...base, 'x-kody-secret-resolution': ' ON '", [1]],
	["...base, 'x-kody-secret-resolution': '\\x6fn'", [1]],
	[
		"...base, 'x-kody-secret-resolution': 'on', 'x-kody-secret-resolution': 'off'",
		[],
	],
	[
		"...base, 'x-kody-secret-resolution': 'off', 'x-kody-secret-resolution': 'on'",
		[1],
	],
	["...base, 'x-kody-secret-resolution': 'headers-only', [key]: 'on'", [1]],
])(
	'checks the final explicit mode in spread headers: %s',
	(headers, expected) => {
		expect(lines(`fetch(url, { body, headers: { ${headers} } })`)).toEqual(
			expected,
		)
	},
)

test('follows a const with spread headers but warns if init may override it', () => {
	expect(
		lines(`
			const headers = { ...base.headers, 'x-kody-secret-resolution': 'headers-only' }
			fetch(url, { ...init, body, headers: headers })
		`),
	).toEqual([])
	expect(
		lines(`
			const headers = { ...base, 'x-kody-secret-resolution': 'headers-only' }
			fetch(url, { body, headers, ...init })
		`),
	).toEqual([3])
})

test.each([
	[' as const', []],
	[' as const && {}', [3]],
	[' as const\nas Record<string, string> && {}', [4]],
	[' as Record<string, string> && {}', [3]],
	[' satisfies Record<string, string> && {}', [3]],
])(
	'checks the complete const initializer with spread headers: %s',
	(suffix, expected) => {
		expect(
			lines(`
			const headers = { ...base, 'x-kody-secret-resolution': 'headers-only' }${suffix}
			fetch(url, { body, headers })
		`),
		).toEqual(expected)
		expect(
			lines(`
			const init = { body, headers: { ...base, 'x-kody-secret-resolution': 'headers-only' } }${suffix}
			fetch(url, init)
		`),
		).toEqual(expected)
	},
)

test.each([
	"headers['x-kody-secret-resolution'] = 'on'",
	'mutate(headers)',
	'const alias = headers; delete alias["x-kody-secret-resolution"]',
])('warns when a const with spread headers may be mutated: %s', (extraUse) => {
	expect(
		lines(`
			const headers = { ...base, 'x-kody-secret-resolution': 'headers-only' }
			${extraUse}
			fetch(url, { body, headers })
		`),
	).toEqual([4])
})

test('warns when a const init or exported const with spread headers may be mutated', () => {
	expect(
		lines(`
			const init = { body, headers: { ...base, 'x-kody-secret-resolution': 'headers-only' } }
			init.headers = {}
			fetch(url, init)
		`),
	).toEqual([4])
	expect(
		lines(`
			export const headers = { ...base, 'x-kody-secret-resolution': 'headers-only' }
			export const send = (body) => fetch(url, { body, headers })
		`),
	).toEqual([3])
})

test('ignores an async fetch method on a package app entry', () => {
	expect(
		lines(`
			export default {
				async fetch(request: Request) {
					return new Response('ok')
				},
			}
		`),
	).toEqual([])
})

test('ignores comments, strings, and function declarations', () => {
	expect(
		lines(`
			// fetch(url, { body: message })
			const sample = "fetch(url, { body: message })"
			function fetch(req: Request) {
				return req
			}
			export const ready = true
		`),
	).toEqual([])
})

test('warns for shorthand bodies, templates, and new Request', () => {
	expect(lines(`fetch(url, { body })`)).toEqual([1])
	expect(lines('fetch(url, { body: `note ${text}` })')).toEqual([1])
	expect(lines('fetch(url, { body: `plain` })')).toEqual([])
	expect(
		lines(`
			const request = new Request(url, { method: 'POST', body: issueBody })
			await fetch(request)
		`),
	).toEqual([2])
	expect(
		lines(`
			client.fetch(url, { body: payload })
		`),
	).toEqual([2])
})

test('follows a const headers or init object bound once in the module', () => {
	expect(
		lines(`
			const ROUTER_HEADERS = {
				Authorization: 'Bearer {{secret:router}}',
				'Content-Type': 'application/json',
				'x-kody-secret-resolution': 'headers-only',
			} as const
			export async function send(url: string, body: string) {
				await fetch(url, { method: 'POST', headers: ROUTER_HEADERS, body })
				await fetch(url, { method: 'PUT', headers: ROUTER_HEADERS, body })
			}
		`),
	).toEqual([])
	expect(
		lines(`
			const headers: Record<string, string> = {
				'x-kody-secret-resolution': 'headers-only',
			}
			fetch(url, { headers, body: message })
		`),
	).toEqual([])
	expect(
		lines(`
			const init = {
				method: 'POST',
				headers: { 'x-kody-secret-resolution': 'headers-only' },
				body: message,
			}
			fetch(url, init)
		`),
	).toEqual([])
})

test('still warns when a const headers or init object leaves resolution on', () => {
	expect(
		lines(`
			const headers = { Authorization: 'Bearer {{secret:router}}' }
			fetch(url, { headers, body: message })
		`),
	).toEqual([3])
	expect(
		lines(`
			const init = { method: 'POST', body: message }
			fetch(url, init)
		`),
	).toEqual([3])
	expect(
		lines(`
			function quiet() {
				const headers = { 'x-kody-secret-resolution': 'headers-only' }
				return headers
			}
			fetch(url, { headers, body: message })
		`),
	).toEqual([6])
	expect(
		lines(`
			const headers = { 'x-kody-secret-resolution': 'headers-only' }
			function send(headers: Record<string, string>) {
				const headers2 = headers
			}
			let init = { body: message }
			function post() {
				const headers = { Authorization: 'Bearer {{secret:router}}' }
				fetch(url, { headers, body: message })
			}
		`),
	).toEqual([9])
})

test('skips a fetch inside a browser script string after a regex literal', () => {
	expect(
		lines(`
			const escapeTicks = (text: string) => text.replace(/\`/g, '\\\\x60')
			const escapeQuotes = (text: string) => text.replace(/'/g, '&#39;')
			const SCRIPT = \`<script>
				await fetch(record.url, { method: 'POST', body: new URLSearchParams(record.fields) })
			</script>\`
		`),
	).toEqual([])
	expect(
		lines(`
			fetch(url, { body: message.replace(/[)'"]/g, '') })
			const ratio = total / count / 2
			fetch(url, { body: draft })
		`),
	).toEqual([2, 4])
})

test('a parameter or destructured name shadows a module const', () => {
	const quiet = `const headers = { 'x-kody-secret-resolution': 'headers-only' }`
	expect(
		lines(`${quiet}
			export function send(headers: Record<string, string>) {
				return fetch(url, { headers, body: message })
			}
		`),
	).toEqual([3])
	expect(
		lines(`${quiet}
			export const send = (headers) => fetch(url, { headers, body: message })
		`),
	).toEqual([2])
	expect(
		lines(`${quiet}
			export function send(options) {
				const { headers } = options
				return fetch(url, { headers, body: message })
			}
		`),
	).toEqual([4])
})

test('reads a const with a multiline type and fetches after JSX closing tags', () => {
	expect(
		lines(`
			const headers: {
				'x-kody-secret-resolution': string
			} = { 'x-kody-secret-resolution': 'headers-only' }
			fetch(url, { headers, body: message })
		`),
	).toEqual([])
	expect(
		lines(`
			const view = <p>Sent</p>; fetch(url, { body: message }); const b = <b>/</b>
			const ratio = total /* per item */ / count; fetch(url, { body: draft }) / 1
		`),
	).toEqual([2, 3])
})

test('a ternary fetch still resolves its const init', () => {
	expect(
		lines(`
			const init = { method: 'POST', body: message }
			export const send = ready ? fetch(url, init) : undefined
		`),
	).toEqual([3])
})

test('a glob in a comment before a regex does not hide later fetches', () => {
	expect(
		lines(`
			const tick = /* serves public/* */ /\`/
			fetch(url, { body: message })
		`),
	).toEqual([3])
})

test('deeply nested template calls scan in linear time', () => {
	let nested = 'x'
	for (let depth = 0; depth < 40; depth += 1) nested = `\`\${f(${nested})}\``
	const started = performance.now()
	expect(
		lines(`const page = ${nested}\nfetch(url, { body: message })`),
	).toEqual([2])
	expect(performance.now() - started).toBeLessThan(1_000)
})
