import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { expect, test } from 'vitest'

const worker = join(import.meta.dirname, '../..')

/**
 * POST server functions reviewed as read-only: no writes, rate-limit rows, or
 * side effects off the primary. Add one only after the same review.
 */
const replicaReadServerFunctions = ['checkPackagePublishCommit']

/** Boundaries that opt whole request classes in. */
const replicaReadBoundaries = [
	'src/d1-replica-reads.ts',
	'src/mcp-auth.ts',
	'start/http-entry.ts',
	'start/server/route-method-policy.ts',
]

function sourceFiles(dir: string): Array<string> {
	return readdirSync(dir, { recursive: true, encoding: 'utf8' })
		.filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
		.map((file) => join(dir, file))
}

function optedIn() {
	const files: Array<string> = []
	const serverFunctions: Array<string> = []
	for (const file of [
		...sourceFiles(join(worker, 'src')),
		...sourceFiles(join(worker, 'start')),
	]) {
		const source = readFileSync(file, 'utf8')
		if (!source.includes('allowReplicaReads(')) continue
		const path = relative(worker, file)
		if (replicaReadBoundaries.includes(path)) continue
		files.push(path)
		const declarations = source.split(/\nexport const (?=\w+ = createServerFn)/)
		for (const declaration of declarations.slice(1)) {
			if (!declaration.includes('allowReplicaReads(')) continue
			serverFunctions.push(/^\w+/.exec(declaration)?.[0] ?? '')
		}
	}
	return { files, serverFunctions }
}

test('only reviewed read-only server functions opt into replica reads', () => {
	const { files, serverFunctions } = optedIn()
	expect(serverFunctions.sort()).toEqual([...replicaReadServerFunctions].sort())
	// A call outside a server function declaration would dodge the list.
	expect(files.sort()).toEqual(['start/server/package-mutations.ts'])
})
