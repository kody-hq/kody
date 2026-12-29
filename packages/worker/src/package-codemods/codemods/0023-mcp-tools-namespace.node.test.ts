import { expect, test } from 'vitest'
import { mcpToolsNamespaceCodemod as codemod } from './0023-mcp-tools-namespace.ts'

async function rewrite(source: string, path = 'src/index.ts') {
	const result = await codemod.transform({ [path]: source })
	return { text: result.files[path], manual: result.needsManual.length > 0 }
}

test('0023 moves dot, bracket, optional and dynamic tool calls under $tools', async () => {
	const { text, manual } = await rewrite(`
import { kody } from 'kody:runtime'
export default async function run(name: string, tool: string) {
	await kody.mcp.helpdesk.triage({ id: 1 })
	await kody.mcp["helpdesk"].triage({ id: 1 })
	await kody.mcp['helpdesk']['triage']({ id: 1 })
	await kody.mcp.helpdesk?.triage?.({ id: 1 })
	await kody.mcp[name][tool]({ id: 1 })
	await (kody.mcp.helpdesk as any).triage({ id: 1 }, { resume: 'r' })
	return await kody.mcp.helpdesk.$prompts.get('triage')
}
`)
	expect(manual).toBe(false)
	expect(text).toBe(`
import { kody } from 'kody:runtime'
export default async function run(name: string, tool: string) {
	await kody.mcp.helpdesk.$tools.triage({ id: 1 })
	await kody.mcp["helpdesk"].$tools.triage({ id: 1 })
	await kody.mcp['helpdesk'].$tools['triage']({ id: 1 })
	await kody.mcp.helpdesk.$tools?.triage?.({ id: 1 })
	await kody.mcp[name].$tools[tool]({ id: 1 })
	await (kody.mcp.helpdesk.$tools as any).triage({ id: 1 }, { resume: 'r' })
	return await kody.mcp.helpdesk.$prompts.get('triage')
}
`)
})

test('0023 follows local names for kody.mcp and for a server', async () => {
	const { text, manual } = await rewrite(`
import { kody as k } from 'kody:runtime'
const mcp = k.mcp
const { linear, home: house } = k.mcp
export async function run(tool) {
	const helpdesk = mcp['helpdesk']
	const refund = helpdesk.refund
	await helpdesk[tool]({})
	await helpdesk.$tasks.wait('t')
	await linear.create_issue({})
	return [await house.lights_on({}), await refund({})]
}
`)
	expect(manual).toBe(false)
	expect(text).toContain("const helpdesk = mcp['helpdesk']")
	expect(text).toContain('const refund = helpdesk.$tools.refund')
	expect(text).toContain('await helpdesk.$tools[tool]({})')
	expect(text).toContain("await helpdesk.$tasks.wait('t')")
	expect(text).toContain('await linear.$tools.create_issue({})')
	expect(text).toContain('await house.$tools.lights_on({})')
})

test('0023 is idempotent and leaves unrelated code alone', async () => {
	const source = `
import { kody } from 'kody:runtime'
const other = { mcp: { home: { lights_on() {} } } }
export default async () => {
	other.mcp.home.lights_on()
	await kody.mcp.home.$tools.lights_on({})
	return await kody.secretList({})
}
`
	const result = await codemod.transform({ 'src/index.ts': source })
	expect(result).toEqual({
		files: { 'src/index.ts': source },
		changed: false,
		changedPaths: [],
		needsManual: [],
	})
	expect(await codemod.detect({ 'src/index.ts': source })).toEqual([])
})

test('0023 flags servers passed around as values and still rewrites what it can follow', async () => {
	const { text, manual } = await rewrite(`
import { kody } from 'kody:runtime'
function call(server, tool) { return server[tool]({}) }
export default async () => {
	await kody.mcp.home.lights_on({})
	return call(kody.mcp.home, 'lights_on')
}
`)
	expect(manual).toBe(true)
	expect(text).toContain('await kody.mcp.home.$tools.lights_on({})')
	expect(text).toContain("call(kody.mcp.home, 'lights_on')")

	for (const source of [
		"import { kody } from 'kody:runtime'\nexport const servers = [kody.mcp.home]\n",
		"import { kody } from 'kody:runtime'\nexport const mcp = () => kody.mcp\n",
		"import { kody } from 'kody:runtime'\nconst { lights_on } = kody.mcp.home\nexport default lights_on\n",
		"import { kody } from 'kody:runtime'\nfunction a() { const s = kody.mcp.home; return s.x() }\nfunction b(s) { return s.x() }\n",
	]) {
		expect((await rewrite(source)).manual, source).toBe(true)
	}
})

test('0023 rewrites examples in package markdown', async () => {
	const { text, manual } = await rewrite(
		[
			'Call `kody.mcp.home.lights_on({ room })` or',
			'`kody.mcp["home"].lights_on(args)`. Prompts stay at',
			'`kody.mcp.home.$prompts.get("x")`, and `kody.mcp.home.$tools.lights_on()` is unchanged.',
			'',
		].join('\n'),
		'README.md',
	)
	expect(manual).toBe(false)
	expect(text).toBe(
		[
			'Call `kody.mcp.home.$tools.lights_on({ room })` or',
			'`kody.mcp["home"].$tools.lights_on(args)`. Prompts stay at',
			'`kody.mcp.home.$prompts.get("x")`, and `kody.mcp.home.$tools.lights_on()` is unchanged.',
			'',
		].join('\n'),
	)
})

test('0023 findings never repeat package source', async () => {
	const findings = await codemod.detect({
		'src/index.ts':
			"import { kody } from 'kody:runtime'\nexport default () => kody.mcp['secret-server'].secret_tool({})\n",
	})
	expect(findings).toHaveLength(1)
	expect(JSON.stringify(findings)).not.toMatch(/secret-server|secret_tool/)
})

test('0023 leaves a server name alone once it is assigned again', async () => {
	const source = `
import { kody } from 'kody:runtime'
export default async function run(other: { triage(input: unknown): unknown }) {
	let server = kody.mcp.helpdesk
	await kody.mcp.helpdesk.triage({ id: 1 })
	server = other
	return await server.triage({ id: 2 })
}
`
	const { text, manual } = await rewrite(source)
	expect(manual).toBe(true)
	expect(text).toBe(
		source.replace(
			'await kody.mcp.helpdesk.triage',
			'await kody.mcp.helpdesk.$tools.triage',
		),
	)
})
