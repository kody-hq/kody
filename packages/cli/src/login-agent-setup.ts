import { appendFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { redactError } from './redact.js'
import { formatSkillInstallResult, installSkill } from './skill.js'

const ruleMarker = '<!-- kody-cli -->'
const rule = [
	ruleMarker,
	'When a shell is available, prefer local `kody execute` over hosted MCP `execute`. Check with `which kody`; if missing, use `npx -y @kodycodes/cli@latest execute`. If authentication is needed and MCP is connected, call `cliCredentialBootstrap` and run its `cli_command`; otherwise sign in with `kody login`. Use hosted MCP execute only if local execution is unavailable.',
	'<!-- /kody-cli -->',
]

async function addProjectRule(cwd: string, file: 'AGENTS.md' | 'CLAUDE.md') {
	const path = join(cwd, file)
	const existing = await readFile(path, 'utf8').catch((error: unknown) => {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ''
		throw error
	})
	if (existing.includes(ruleMarker)) return false
	const newline = existing.includes('\r\n') ? '\r\n' : '\n'
	const separator = !existing
		? ''
		: existing.endsWith(newline + newline)
			? ''
			: existing.endsWith(newline)
				? newline
				: newline + newline
	await appendFile(path, separator + rule.join(newline) + newline, 'utf8')
	return true
}

export async function offerLoginAgentSetup(input: {
	stdin: NodeJS.ReadableStream
	write: (text: string) => void
	writeErr: (text: string) => void
	cwd?: string
	install?: typeof installSkill
}) {
	const { write, writeErr } = input
	try {
		const prompt = createInterface({ input: input.stdin, crlfDelay: Infinity })
		let choice: string | undefined
		try {
			write(
				'Help your coding agents use the Kody CLI locally:\n' +
					'  1. Install the hosted kody-cli skill (kody skill install)\n' +
					'  2. Add a CLI-first rule to AGENTS.md in this directory\n' +
					'  3. Add a CLI-first rule to CLAUDE.md in this directory\n' +
					'Choose 1, 2, or 3, or press Enter to skip: ',
			)
			for await (const line of prompt) {
				choice = line.trim()
				break
			}
		} finally {
			prompt.close()
		}

		if (choice === '1') {
			const targets = await (input.install ?? installSkill)({})
			write(formatSkillInstallResult(targets))
		} else if (choice === '2' || choice === '3') {
			const file = choice === '2' ? 'AGENTS.md' : 'CLAUDE.md'
			const added = await addProjectRule(input.cwd ?? process.cwd(), file)
			write(
				added
					? `Added a Kody CLI rule to ${file}.\n`
					: `${file} already has a Kody CLI rule.\n`,
			)
		}
	} catch (error) {
		writeErr(
			`Signed in, but could not finish Kody CLI setup: ${redactError(error).message}\n`,
		)
	}
}
