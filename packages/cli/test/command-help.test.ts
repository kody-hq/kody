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

test('dev check help lists --build local, and the limit advice says it needs no experiment', async () => {
	const help = await capture(['dev', 'check', '--help'])
	assert.equal(help.code, 0)
	assert.match(help.stdout, /kody dev check .*--build local/)
	const { publishOutsideCloudAdvice } =
		await import('../src/publish-limit-advice.ts')
	assert.match(
		publishOutsideCloudAdvice,
		/Both of those publish commands need the Execution contexts experiment/,
	)
	assert.match(
		publishOutsideCloudAdvice,
		/`kody dev check --build local` [^.]* works without the experiment\./,
	)
})
