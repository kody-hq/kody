import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runCli } from '../src/cli.ts'

async function capture(argv: Array<string>) {
	let stdout = ''
	let stderr = ''
	const code = await runCli(argv, {
		stdout: (text) => {
			stdout += text
		},
		stderr: (text) => {
			stderr += text
		},
	})
	return { code, stdout, stderr }
}

test('help resolves nested commands without executing them', async () => {
	for (const argv of [
		['daemon', 'stop', 'extra', '--help'],
		['daemon', 'stop', '-h'],
		['help', 'daemon', 'stop'],
	]) {
		const { code, stdout, stderr } = await capture(argv)
		assert.equal(code, 0, stderr)
		assert.match(stdout, /kody daemon stop/)
	}
})

test('dev check help lists --build local, and the limit advice recommends it', async () => {
	const help = await capture(['dev', 'check', '--help'])
	assert.equal(help.code, 0)
	assert.match(help.stdout, /kody dev check .*--build local/)
	assert.match(
		help.stdout.replace(/\s+/g, ' '),
		/--offline +Skip the server publish checks\. With --build local, .*npm registry/,
	)
	const { publishOutsideCloudAdvice } =
		await import('../src/publish-limit-advice.ts')
	assert.doesNotMatch(publishOutsideCloudAdvice, /experiment/)
	assert.match(
		publishOutsideCloudAdvice,
		/`kody dev check --build local` [^.]* before you publish\./,
	)
})
