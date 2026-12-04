const benchmarkWriteCount = 20
export const benchmarkPackageExport = 'ec-hop-bench'

export const benchmarkPackageModule = `import { packageStorage } from 'kody:runtime'
export default async function benchmark({ write = false } = {}) {
	if (!write) return 42
	const storage = packageStorage()
	const calls = []
	for (let i = 0; i < ${benchmarkWriteCount}; i++) {
		const start = performance.now()
		await storage.set('ec-hop-bench', i)
		calls.push(performance.now() - start)
	}
	return { calls }
}
`

export type FixtureName =
	| 'noop'
	| 'serial-reads-50'
	| 'parallel-reads-6x10'
	| 'serial-writes-20'
	| 'package-export-fresh'
	| 'package-export-repeat'

export type Fixture = { name: FixtureName; code: string }

function readModule(body: string) {
	return `import { kody } from 'kody:runtime'
export default async function main() {
	const calls = []
	const read = async () => {
		const start = performance.now()
		await kody.metaGetCurrentUser({})
		calls.push(performance.now() - start)
	}
	${body}
	return { calls }
}`
}

export function fixtures(input: {
	packageName: string
	writes: boolean
	sourceTag: string
}): Array<Fixture> {
	if (!/^@[a-z0-9_-]+\/[a-z0-9_-]+$/.test(input.packageName)) {
		throw new Error('Expected a scoped benchmark package name.')
	}
	const imported = JSON.stringify(
		`kody:${input.packageName}/${benchmarkPackageExport}`,
	)
	const packageExport = `import run from ${imported}
export default async function main() {
	const start = performance.now()
	if (await run({}) !== 42) throw new Error("Wrong benchmark package export")
	return { calls: [performance.now() - start] }
}
// ${JSON.stringify(input.sourceTag)}`
	return [
		{
			name: 'noop',
			code: 'export default function main() { return { calls: [] } }',
		},
		{
			name: 'serial-reads-50',
			code: readModule('for (let i = 0; i < 50; i++) await read()'),
		},
		{
			name: 'parallel-reads-6x10',
			code: readModule(
				'for (let i = 0; i < 10; i++) await Promise.all(Array.from({ length: 6 }, read))',
			),
		},
		...(input.writes
			? [
					{
						name: 'serial-writes-20' as const,
						code: `import run from ${imported}
export default async function main() { return await run({ write: true }) }`,
					},
				]
			: []),
		{ name: 'package-export-fresh', code: packageExport },
		{ name: 'package-export-repeat', code: packageExport },
	]
}
