import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { test, type TestContext } from 'node:test'
import { offerLoginAgentSetup } from '../src/login-agent-setup.js'

async function setup(t: TestContext) {
	const cwd = await mkdtemp(join(tmpdir(), 'kody-agent-setup-'))
	t.after(() => rm(cwd, { recursive: true, force: true }))
	return {
		cwd,
		async choose(
			reply: string | undefined,
			install?: Parameters<typeof offerLoginAgentSetup>[0]['install'],
		) {
			let stdout = ''
			let stderr = ''
			await offerLoginAgentSetup({
				cwd,
				stdin: Readable.from(reply === undefined ? [] : [reply + '\n']),
				write: (text) => {
					stdout += text
				},
				writeErr: (text) => {
					stderr += text
				},
				install,
			})
			return { stdout, stderr }
		},
	}
}

test('choosing the hosted skill uses the existing installer', async (t) => {
	const { choose } = await setup(t)
	const { stdout, stderr } = await choose('1', async (options) => {
		assert.deepEqual(options, {})
		return [{ host: 'Agents', path: '/skills/kody/SKILL.md' }]
	})
	assert.match(
		stdout,
		/Install the hosted kody-cli skill \(kody skill install\)/,
	)
	assert.match(
		stdout,
		/Installed the Kody skill to:\n- Agents: \/skills\/kody\/SKILL.md/,
	)
	assert.equal(stderr, '')
})

test('a declined or closed prompt does not write files or install a skill', async (t) => {
	const { choose, cwd } = await setup(t)
	for (const reply of ['', undefined, 'invalid']) {
		const install = t.mock.fn(async () => [])
		const { stderr } = await choose(reply, install)
		assert.equal(install.mock.callCount(), 0)
		assert.equal(stderr, '')
	}
	for (const file of ['AGENTS.md', 'CLAUDE.md']) {
		await assert.rejects(readFile(join(cwd, file)), { code: 'ENOENT' })
	}
})

test('writes only the selected rule file and does not append a second copy', async (t) => {
	const { cwd, choose } = await setup(t)
	const agents = join(cwd, 'AGENTS.md')
	const claude = join(cwd, 'CLAUDE.md')
	const original = '# Existing guidance\r\n'
	await writeFile(agents, original)
	assert.match(
		(await choose('2')).stdout,
		/Added a Kody CLI rule to AGENTS\.md/,
	)
	const first = await readFile(agents, 'utf8')
	assert.ok(first.startsWith(original + '\r\n<!-- kody-cli -->\r\n'))
	assert.match(
		first,
		/prefer local `kody execute`.*cliCredentialBootstrap.*kody login/,
	)
	assert.doesNotMatch(first.replaceAll('\r\n', ''), /\n/)
	assert.match((await choose('2')).stdout, /already has a Kody CLI rule/)
	assert.equal(await readFile(agents, 'utf8'), first)
	await assert.rejects(readFile(claude), { code: 'ENOENT' })
	assert.match(
		(await choose('3')).stdout,
		/Added a Kody CLI rule to CLAUDE\.md/,
	)
	assert.match(await readFile(claude, 'utf8'), /^<!-- kody-cli -->\n/)
	assert.equal(await readFile(agents, 'utf8'), first)
})

test('optional setup failures are reported without throwing after login', async (t) => {
	const { cwd, choose } = await setup(t)
	await mkdir(join(cwd, 'AGENTS.md'))
	assert.match(
		(await choose('2')).stderr,
		/Signed in, but could not finish Kody CLI setup/,
	)
	const result = await choose('1', async () => {
		throw new Error('cannot write skill')
	})
	assert.match(
		result.stderr,
		/Signed in, but could not finish Kody CLI setup: cannot write skill/,
	)
})
