import { createHash, randomUUID } from 'node:crypto'
import {
	constants,
	copyFileSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	utimesSync,
	writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { listMigrationNames } from './check-stale-local-migrations.ts'
import { e2eD1File } from './local-d1-persist.ts'

/**
 * Freshly migrated local D1 files, shared by every checkout on this machine.
 * Replaying hundreds of migrations into an empty state directory takes
 * minutes, and every new worktree and e2e port starts with one.
 *
 * A snapshot is saved only from a directory that had no D1 files before the
 * migrations ran, so it never holds seeded or personal rows. It is reused only
 * when its migrations (names and contents) are the first ones of the current
 * list; Wrangler then applies the newer ones.
 */

export type MigrationTarget = { binding: string; migrationsDir: string }

type SnapshotManifest = {
	/** Miniflare owns the file layout, so another version starts over. */
	miniflare: string
	bindings: Record<string, Array<string>>
}

const keptSnapshots = 5

function migrationSnapshotRoot(env: NodeJS.ProcessEnv = process.env) {
	const cacheHome = env.XDG_CACHE_HOME?.trim() || path.join(homedir(), '.cache')
	return path.join(cacheHome, 'kody', 'local-d1-migrations')
}

export function currentManifest(
	targets: ReadonlyArray<MigrationTarget>,
): SnapshotManifest {
	const { version } = createRequire(import.meta.url)(
		'miniflare/package.json',
	) as { version: string }
	return {
		miniflare: version,
		bindings: Object.fromEntries(
			targets.map(({ binding, migrationsDir }) => [
				binding,
				listMigrationNames(migrationsDir)
					.sort()
					.map((name) => {
						const sql = readFileSync(path.join(migrationsDir, name))
						return `${name} ${createHash('sha256').update(sql).digest('hex')}`
					}),
			]),
		),
	}
}

function snapshotName(manifest: SnapshotManifest) {
	return createHash('sha256').update(JSON.stringify(manifest)).digest('hex')
}

/** Migrations the snapshot saves, or null when it does not fit `current`. */
function reusableMigrationCount(
	snapshot: SnapshotManifest,
	current: SnapshotManifest,
) {
	if (snapshot.miniflare !== current.miniflare) return null
	let count = 0
	for (const [binding, wanted] of Object.entries(current.bindings)) {
		const applied = snapshot.bindings[binding]
		if (!applied || applied.some((entry, i) => entry !== wanted[i])) return null
		count += applied.length
	}
	return count
}

function d1Directory(persistTo: string) {
	return path.dirname(e2eD1File(persistTo, 'APP_DB'))
}

export function hasLocalD1State(persistTo: string) {
	return existsSync(d1Directory(persistTo))
}

/**
 * Fills an empty state directory from the best snapshot. Returns how many
 * migrations it holds, or 0 when none fits.
 */
export function restoreMigrationSnapshot(input: {
	persistTo: string
	targets: ReadonlyArray<MigrationTarget>
	root?: string
}) {
	const root = input.root ?? migrationSnapshotRoot()
	if (hasLocalD1State(input.persistTo) || !existsSync(root)) return 0
	const current = currentManifest(input.targets)
	let best: { directory: string; count: number } | null = null
	for (const name of readdirSync(root)) {
		if (!/^[0-9a-f]{64}$/.test(name)) continue
		const directory = path.join(root, name)
		try {
			const manifest = JSON.parse(
				readFileSync(path.join(directory, 'manifest.json'), 'utf8'),
			) as SnapshotManifest
			const count = reusableMigrationCount(manifest, current)
			if (count && count > (best?.count ?? 0)) best = { directory, count }
		} catch {
			// Another checkout pruned it between the listing and the read.
		}
	}
	if (!best) return 0
	const destination = d1Directory(input.persistTo)
	const staging = `${destination}.${randomUUID()}`
	try {
		mkdirSync(staging, { recursive: true })
		for (const { binding } of input.targets) {
			copyFileSync(
				path.join(best.directory, `${binding}.sqlite`),
				path.join(staging, path.basename(e2eD1File('', binding))),
				constants.COPYFILE_FICLONE,
			)
		}
		renameSync(staging, destination)
	} catch {
		rmSync(staging, { recursive: true, force: true })
		return 0
	}
	try {
		const now = new Date()
		utimesSync(path.join(best.directory, 'manifest.json'), now, now)
	} catch {
		// Another checkout pruned it after the copy. The copy is complete.
	}
	return best.count
}

/**
 * Call only for a directory that was empty before its migrations ran.
 * `manifest` is `currentManifest` from before that run: when a migration file
 * changed since, the snapshot is not saved, because either version may have run.
 */
export function saveMigrationSnapshot(input: {
	persistTo: string
	targets: ReadonlyArray<MigrationTarget>
	manifest: SnapshotManifest
	root?: string
}) {
	const root = input.root ?? migrationSnapshotRoot()
	const manifest = currentManifest(input.targets)
	if (snapshotName(manifest) !== snapshotName(input.manifest)) return
	const destination = path.join(root, snapshotName(manifest))
	if (existsSync(destination)) return
	const staging = path.join(root, `staging-${randomUUID()}`)
	mkdirSync(staging, { recursive: true })
	try {
		for (const { binding } of input.targets) {
			// VACUUM INTO folds the WAL into one consistent file.
			using db = new DatabaseSync(e2eD1File(input.persistTo, binding))
			db.prepare('VACUUM INTO ?').run(path.join(staging, `${binding}.sqlite`))
		}
		writeFileSync(path.join(staging, 'manifest.json'), JSON.stringify(manifest))
		renameSync(staging, destination)
	} finally {
		rmSync(staging, { recursive: true, force: true })
	}
	pruneSnapshots(root)
}

function pruneSnapshots(root: string) {
	const byAge = readdirSync(root)
		.filter((name) => /^[0-9a-f]{64}$/.test(name))
		.map((name) => ({
			name,
			usedAt: readUsedAt(path.join(root, name, 'manifest.json')),
		}))
		.sort((a, b) => b.usedAt - a.usedAt)
	for (const { name } of byAge.slice(keptSnapshots)) {
		rmSync(path.join(root, name), { recursive: true, force: true })
	}
}

function readUsedAt(file: string) {
	return statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0
}
