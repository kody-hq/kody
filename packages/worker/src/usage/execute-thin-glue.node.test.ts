import { expect, test } from 'vitest'
import { classifyExecuteThinGlue } from './execute-thin-glue.ts'

test('classifies passthrough, multi-import and standalone execute modules', async () => {
	for (const [source, expected] of [
		// classifies a single kody:@ passthrough default export
		[
			`import list from 'kody:@acme/github/listRepos'
export default list`,
			'thin_single_export',
		],
		[
			`import { listRepos } from 'kody:@acme/github/listRepos'
export default listRepos`,
			'thin_single_export',
		],
		[
			`import list from 'kody:@acme/github/listRepos'
export default async function main(input) {
	return await list(input)
}`,
			'thin_single_export',
		],
		[
			`import list from 'kody:@acme/github/listRepos'
export default async function main(...args) {
	return await list(...args)
}`,
			'thin_single_export',
		],
		[
			`import list from 'kody:@acme/github/listRepos'
export default (input) => list(input)`,
			'thin_single_export',
		],
		[
			`export { default } from 'kody:@acme/github/listRepos'`,
			'thin_single_export',
		],
		[
			`export { listRepos as default } from 'kody:@acme/github/listRepos'`,
			'thin_single_export',
		],
		// classifies a few kody:@ imports that are not a single passthrough
		[
			`import list from 'kody:@acme/github/listRepos'
export default async function main(input) {
	const repos = await list(input)
	return repos.slice(0, 5)
}`,
			'thin_few_exports',
		],
		[
			`import list from 'kody:@acme/github/listRepos'
import get from 'kody:@acme/github/getRepo'
export default async function main(input) {
	const repos = await list(input)
	return await get({ name: repos[0].name })
}`,
			'thin_few_exports',
		],
		[
			`import a from 'kody:@acme/one'
import b from 'kody:@acme/two'
import c from 'kody:@acme/three'
export default async function main() {
	return { a: await a(), b: await b(), c: await c() }
}`,
			'thin_few_exports',
		],
		// classifies parseable non-thin modules as glue
		[
			`import { kody } from 'kody:runtime'
export default async function main() {
	return await kody.emailList({})
}`,
			'glue',
		],
		[
			`import a from 'kody:@acme/one'
import b from 'kody:@acme/two'
import c from 'kody:@acme/three'
import d from 'kody:@acme/four'
export default async function main() {
	return [await a(), await b(), await c(), await d()]
}`,
			'glue',
		],
		[
			`export default async function main() {
	return { ok: true }
}`,
			'glue',
		],
		// omits a class when the source cannot be parsed
		['export default function (', null],
		['const =', null],
		// rejects extra top-level statements before thin_single_export
		[
			`import list from 'kody:@acme/github/listRepos'
const note = 'orchestrate'
export default list`,
			'glue',
		],
		[
			`import list from 'kody:@acme/github/listRepos'
console.log('wrap')
export default async function main(input) {
	return await list(input)
}`,
			'glue',
		],
		[
			`import { kody } from 'kody:runtime'
import list from 'kody:@acme/github/listRepos'
export default list`,
			'glue',
		],
	] as const) {
		expect.soft(await classifyExecuteThinGlue(source), source).toBe(expected)
	}
})
