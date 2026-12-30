import { execFileSync } from 'node:child_process'

// These affect checks or builds outside the static module graph.
const sharedInputs = [
	/^(?:\.github\/|\.husky\/|patches\/|packages\/shared\/|packages\/worker\/src\/test-support\/)/,
	/^tools\/(?:ci\/|build-|deploy|git-hook-|test-|targeted-tests|vitest-|run-|check-migrations)/,
	/(?:^|\/)(?:package\.json|pnpm-(?:lock|workspace)\.yaml|\.npmrc|\.nvmrc|\.gitattributes|\.oxlintrc\.json|nx\.json|project\.json|tsconfig[^/]*\.json)$/,
	/(?:^|\/)(?:vite|vitest|playwright|wrangler|oxlint|oxfmt|knip)[^/]*\.(?:[cm]?[jt]s|jsonc?|toml)$/,
	/\.node\.ts$/,
]
const migration = /(?:^|\/)(?:audit-migrations|migrations|migration-ledger)\//
const source = /\.[cm]?[jt]sx?$/

function git(cwd: string, ...args: Array<string>) {
	return execFileSync('git', ['--no-replace-objects', ...args], {
		cwd,
		encoding: 'utf8',
		maxBuffer: 16 * 1024 * 1024,
		stdio: ['ignore', 'pipe', 'pipe'],
	})
}

export function projectedTree(cwd: string, base: string, head: string) {
	const tree = git(cwd, 'merge-tree', '--write-tree', base, head).trim()
	if (!/^[a-f0-9]{40}$/.test(tree))
		throw new Error('Could not project a clean merge.')
	return tree
}

// Read the projected sources as data. A checkout at the PR head can lack
// imports added by main. Never execute the merged tree's code or install it.
function* sources(cwd: string, tree: string): Generator<[string, string]> {
	const blobs: Array<{ path: string; oid: string; size: number }> = []
	for (const entry of git(cwd, 'ls-tree', '-rlz', tree).split('\0')) {
		if (!source.test(entry)) continue
		const [, oid, size, path] =
			/^100(?:644|755) blob ([a-f0-9]{40}) +(\d+)\t(.+)$/s.exec(entry) ?? []
		if (!oid || !size || !path)
			throw new Error('Could not read a projected source file.')
		blobs.push({ path, oid, size: Number(size) })
	}
	// Bound memory even on large repositories.
	for (let i = 0; i < blobs.length; i += 512) {
		const group = blobs.slice(i, i + 512)
		const batch = execFileSync(
			'git',
			['--no-replace-objects', 'cat-file', '--batch', '--buffer'],
			{
				cwd,
				input: group.map(({ oid }) => oid + '\n').join(''),
				maxBuffer: group.reduce((bytes, blob) => bytes + blob.size + 80, 0),
			},
		)
		let offset = 0
		for (const { path, oid, size } of group) {
			const header = oid + ' blob ' + size + '\n'
			const start = offset + header.length
			const end = start + size
			if (batch.toString('utf8', offset, start) !== header || batch[end] !== 10)
				throw new Error('Incomplete projected source for ' + path)
			yield [path, batch.toString('utf8', start, end)]
			offset = end + 1
		}
	}
}

export async function recheckReason(
	cwd: string,
	tested: { base: string; tree: string },
	current: { base: string; tree: string },
) {
	if (git(cwd, 'merge-base', tested.base, current.base).trim() !== tested.base)
		return 'Main history changed.'
	// Compare paths, old and new blob IDs, and modes. Even a clean merge
	// can change the patch, for example edits at opposite ends of one file.
	const delta = ({ base, tree }: typeof tested) =>
		git(
			cwd,
			'diff',
			'--raw',
			'--no-ext-diff',
			'--no-abbrev',
			'--no-renames',
			'-z',
			base,
			tree,
			'--',
		)
	const patch = delta(tested)
	if (!patch || patch !== delta(current)) return 'The PR changes overlap main.'
	const advance = delta({ base: tested.base, tree: current.base })
	if (
		(patch + advance).includes('\uFFFD') ||
		/(?:^|\0):(?:120000|160000) |(?:^|\0):\d+ (?:120000|160000) /.test(
			patch + advance,
		)
	)
		return 'The change includes an unsupported path, link or submodule.'
	const paths = (raw: string) =>
		raw.split('\0').filter((_, index) => index % 2 === 1)
	const main = paths(advance)
	if (!main.length) return null
	const pr = paths(patch)
	// A new rule in the PR can reject data that passed the old rule on main.
	for (const [side, files] of [
		['Main', main],
		['The PR', pr],
	] as const) {
		const input = files.find((file) =>
			sharedInputs.some((pattern) => pattern.test(file)),
		)
		if (input) return side + ' changed a shared input, ' + input + '.'
	}
	if (
		pr.some((file) => migration.test(file)) &&
		main.some((file) => migration.test(file))
	)
		return 'Both changes include migrations.'
	if (![...main, ...pr].some((file) => source.test(file))) return null

	const { importGraph } = await import('../test-imports.ts')
	const affected = importGraph(sources(cwd, current.tree))
	const fromMain = affected(main)
	const fromPr = affected(pr)
	const dependency =
		pr.find((file) => fromMain.has(file)) ??
		main.find((file) => fromPr.has(file))
	return dependency
		? 'The changes depend on each other through ' + dependency + '.'
		: null
}
