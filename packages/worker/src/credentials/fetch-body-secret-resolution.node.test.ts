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

test('reports the lines of requests that may resolve secrets in user input', () => {
	for (const [source, expected] of [
		// uses the last body and headers properties when keys are duplicated
		[
			`
			fetch(url, {
				body: userText,
				body: 'fixed',
			})
		`,
			[],
		],
		[
			`
			fetch(url, {
				headers: {},
				headers: { 'x-kody-secret-resolution': 'headers-only' },
				body: userText,
			})
		`,
			[],
		],
		[
			`
			fetch(url, {
				body: 'fixed',
				body: userText,
			})
		`,
			[2],
		],
		// skips author-written bodies and explicit resolution modes
		[
			`
			fetch(url, {
				body: JSON.stringify({ tags: ['a', 'b'] }),
			})
		`,
			[],
		],
		[
			`
			fetch(url, {
				body: new URLSearchParams([['a', 'b']]),
			})
		`,
			[],
		],
		[
			`
			fetch(url, {
				body: JSON.stringify(['a'].concat(userText)),
			})
		`,
			[2],
		],
		[
			`
			fetch('https://api.example.com/oauth/token', {
				method: 'POST',
				headers: { Authorization: 'Bearer {{secret:github}}' },
				body: JSON.stringify({ grant_type: 'client_credentials' }),
			})
		`,
			[],
		],
		[
			`
			fetch('https://api.example.com/issues', {
				method: 'POST',
				headers: {
					Authorization: 'Bearer {{secret:github}}',
					'x-kody-secret-resolution': 'headers-only',
				},
				body: JSON.stringify({ body: userReport }),
			})
		`,
			[],
		],
		[
			`
			fetch(url, {
				headers: { 'X-Kody-Secret-Resolution': "off" },
				body: message,
			})
		`,
			[],
		],
		[
			`
			fetch(url, {
				headers: { 'x-kody-secret-resolution': mode },
				body: message,
			})
		`,
			[],
		],
		[
			`
			fetch(url, {
				headers: { 'x-kody-secret-resolution': 'ON' },
				body: userText,
			})
		`,
			[2],
		],
		[
			`
			fetch(url, {
				headers: { 'x-kody-secret-resolution': ' ON ' },
				body: userText,
			})
		`,
			[2],
		],
		[`fetch(url, init)`, []],
		[`fetch(url)`, []],
		// warns when headers come from a variable, helper, or spread
		[
			`
			fetch(url, { headers, body: message })
		`,
			[2],
		],
		[
			`
			fetch(url, { headers: buildHeaders(), body: message })
		`,
			[2],
		],
		[
			`
			fetch(url, { headers: { ...headers }, body: message })
		`,
			[2],
		],
		[
			`
			fetch(url, {
				headers: {
					Authorization: 'Bearer {{secret:github}}',
					...extra,
				},
				body: message,
			})
		`,
			[2],
		],
		// follows a const with spread headers but warns if init may override it
		[
			`
			const headers = { ...base.headers, 'x-kody-secret-resolution': 'headers-only' }
			fetch(url, { ...init, body, headers: headers })
		`,
			[],
		],
		[
			`
			const headers = { ...base, 'x-kody-secret-resolution': 'headers-only' }
			fetch(url, { body, headers, ...init })
		`,
			[3],
		],
		// warns when a const init or exported const with spread headers may be mutated
		[
			`
			const init = { body, headers: { ...base, 'x-kody-secret-resolution': 'headers-only' } }
			init.headers = {}
			fetch(url, init)
		`,
			[4],
		],
		[
			`
			export const headers = { ...base, 'x-kody-secret-resolution': 'headers-only' }
			export const send = (body) => fetch(url, { body, headers })
		`,
			[3],
		],
		[
			`
			export default {
				async fetch(request: Request) {
					return new Response('ok')
				},
			}
		`,
			[],
		],
		[
			`
			// fetch(url, { body: message })
			const sample = "fetch(url, { body: message })"
			function fetch(req: Request) {
				return req
			}
			export const ready = true
		`,
			[],
		],
		// warns for shorthand bodies, templates, and new Request
		[`fetch(url, { body })`, [1]],
		['fetch(url, { body: `note ${text}` })', [1]],
		['fetch(url, { body: `plain` })', []],
		[
			`
			const request = new Request(url, { method: 'POST', body: issueBody })
			await fetch(request)
		`,
			[2],
		],
		[
			`
			client.fetch(url, { body: payload })
		`,
			[2],
		],
		// follows a const headers or init object bound once in the module
		[
			`
			const ROUTER_HEADERS = {
				Authorization: 'Bearer {{secret:router}}',
				'Content-Type': 'application/json',
				'x-kody-secret-resolution': 'headers-only',
			} as const
			export async function send(url: string, body: string) {
				await fetch(url, { method: 'POST', headers: ROUTER_HEADERS, body })
				await fetch(url, { method: 'PUT', headers: ROUTER_HEADERS, body })
			}
		`,
			[],
		],
		[
			`
			const headers: Record<string, string> = {
				'x-kody-secret-resolution': 'headers-only',
			}
			fetch(url, { headers, body: message })
		`,
			[],
		],
		[
			`
			const init = {
				method: 'POST',
				headers: { 'x-kody-secret-resolution': 'headers-only' },
				body: message,
			}
			fetch(url, init)
		`,
			[],
		],
		// still warns when a const headers or init object leaves resolution on
		[
			`
			const headers = { Authorization: 'Bearer {{secret:router}}' }
			fetch(url, { headers, body: message })
		`,
			[3],
		],
		[
			`
			const init = { method: 'POST', body: message }
			fetch(url, init)
		`,
			[3],
		],
		[
			`
			function quiet() {
				const headers = { 'x-kody-secret-resolution': 'headers-only' }
				return headers
			}
			fetch(url, { headers, body: message })
		`,
			[6],
		],
		[
			`
			const headers = { 'x-kody-secret-resolution': 'headers-only' }
			function send(headers: Record<string, string>) {
				const headers2 = headers
			}
			let init = { body: message }
			function post() {
				const headers = { Authorization: 'Bearer {{secret:router}}' }
				fetch(url, { headers, body: message })
			}
		`,
			[9],
		],
		// skips a fetch inside a browser script string after a regex literal
		[
			`
			const escapeTicks = (text: string) => text.replace(/\`/g, '\\\\x60')
			const escapeQuotes = (text: string) => text.replace(/'/g, '&#39;')
			const SCRIPT = \`<script>
				await fetch(record.url, { method: 'POST', body: new URLSearchParams(record.fields) })
			</script>\`
		`,
			[],
		],
		[
			`
			fetch(url, { body: message.replace(/[)'"]/g, '') })
			const ratio = total / count / 2
			fetch(url, { body: draft })
		`,
			[2, 4],
		],
		// reads a const with a multiline type and fetches after JSX closing tags
		[
			`
			const headers: {
				'x-kody-secret-resolution': string
			} = { 'x-kody-secret-resolution': 'headers-only' }
			fetch(url, { headers, body: message })
		`,
			[],
		],
		[
			`
			const view = <p>Sent</p>; fetch(url, { body: message }); const b = <b>/</b>
			const ratio = total /* per item */ / count; fetch(url, { body: draft }) / 1
		`,
			[2, 3],
		],
		[
			`
			const init = { method: 'POST', body: message }
			export const send = ready ? fetch(url, init) : undefined
		`,
			[3],
		],
		[
			`
			const tick = /* serves public/* */ /\`/
			fetch(url, { body: message })
		`,
			[3],
		],
	] as const) {
		expect.soft(lines(source), source).toEqual(expected)
	}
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

test('deeply nested template calls scan in linear time', () => {
	let nested = 'x'
	for (let depth = 0; depth < 40; depth += 1) nested = `\`\${f(${nested})}\``
	const started = performance.now()
	expect(
		lines(`const page = ${nested}\nfetch(url, { body: message })`),
	).toEqual([2])
	expect(performance.now() - started).toBeLessThan(1_000)
})
