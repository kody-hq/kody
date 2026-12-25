import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { parse } from 'yaml'

const read = (file: string) =>
	readFileSync(new URL(`../../.github/${file}`, import.meta.url), 'utf8')

test('main warms the browser caches whenever a file in their keys changes', () => {
	const workflow = parse(read('workflows/warm-browser-caches.yml')) as {
		on: { push: { branches: Array<string>; paths: Array<string> } }
	}
	const { steps } = (
		parse(read('actions/e2e-d1-state/action.yml')) as {
			runs: { steps: Array<{ id?: string; with?: { key?: string } }> }
		}
	).runs
	const key = steps.find((step) => step.id === 'restore')?.with?.key ?? ''
	const hashed = [...key.matchAll(/'([^']+)'/g)].map((match) => match[1])

	expect(hashed.length).toBeGreaterThan(5)
	expect(workflow.on.push.branches).toEqual(['main'])
	expect(workflow.on.push.paths).toEqual(expect.arrayContaining(hashed))
})
