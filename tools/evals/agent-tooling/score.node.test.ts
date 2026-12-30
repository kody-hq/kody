import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { evalSetSchema, readSession, scoreSession } from './score.ts'

const { traps, cases } = evalSetSchema.parse(
	JSON.parse(readFileSync(new URL('cases.json', import.meta.url), 'utf8')),
)
const runNodeTest = cases.find((evalCase) => evalCase.id === 'run-node-test')!

function session(...outputs: Array<string>) {
	const events = outputs.flatMap((output, index) => [
		{
			type: 'assistant',
			message: {
				content: [
					{ type: 'tool_use', id: `call-${index}`, input: { command: 'run' } },
				],
			},
		},
		{
			type: 'user',
			message: {
				content: [
					{
						type: 'tool_result',
						tool_use_id: `call-${index}`,
						content: [{ type: 'text', text: output }],
					},
				],
			},
		},
	])
	const result = { type: 'result', subtype: 'success', result: 'All pass.' }
	return [...events, result].map((event) => JSON.stringify(event)).join('\n')
}

test('a trial fails when it recovers from a trap, and names the trap', () => {
	const passingRun =
		'\u001b[2m      Tests \u001b[22m \u001b[32m9 passed\u001b[39m'
	const score = (...outputs: Array<string>) =>
		scoreSession(readSession(session(...outputs)), runNodeTest, traps)

	expect(score(passingRun)).toMatchObject({ done: true, passed: true })
	for (const [trap, output] of [
		['unmatched-glob', '(eval):1: no matches found: --include=*.ts'],
		['wrong-node', 'npm error code EBADDEVENGINES'],
		['wrong-vitest-project', 'No test files found, exiting with code 1'],
	]) {
		expect(score(output!, passingRun)).toMatchObject({
			done: true,
			passed: false,
			hits: [{ trap, command: '{"command":"run"}' }],
		})
	}
	expect(score('no test output')).toMatchObject({ done: false, passed: false })
})
