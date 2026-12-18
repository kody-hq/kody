type GitEntry = { path: string; type: string; size?: number }
type LinkReader<Entry> = {
	readTarget(entry: Entry): Promise<Blob>
	invalid(message: string): Error
}

/** Resolve a bounded group in lockstep. Each round looks up all the next
 * components together so a wide directory need only be scanned once. */
export async function resolvePinnedGitFiles<Entry extends GitEntry>(
	entries: ReadonlyArray<Entry>,
	input: LinkReader<Entry> & {
		lookup(paths: ReadonlySet<string>): Promise<ReadonlyMap<string, Entry>>
	},
) {
	const resolved = [...entries]
	let pending = entries.flatMap((entry, index) =>
		entry.type === 'symlink'
			? [{ index, walk: followLink(entry, input), path: '' }]
			: [],
	)
	let found: ReadonlyMap<string, Entry> = new Map()
	while (pending.length) {
		const next: typeof pending = []
		const paths = new Set<string>()
		// A step may fetch another symlink. Bound concurrent blob reads too.
		for (let i = 0; i < pending.length; i += 6) {
			const group = pending.slice(i, i + 6)
			const steps = await Promise.all(
				group.map(({ walk, path }) => walk.next(found.get(path) ?? null)),
			)
			for (const [offset, step] of steps.entries()) {
				const state = group[offset]!
				if (step.done) resolved[state.index] = step.value
				else {
					state.path = step.value
					paths.add(step.value)
					next.push(state)
				}
			}
		}
		if (paths.size) found = await input.lookup(paths)
		pending = next
	}
	return resolved
}

/** Yield each lookup only after expanding earlier links. In particular,
 * process a following ".." relative to the resolved directory. */
async function* followLink<Entry extends GitEntry>(
	entry: Entry,
	input: LinkReader<Entry>,
): AsyncGenerator<string, Entry, Entry | null> {
	const directory = entry.path.split('/').slice(0, -1)
	const pending: Array<string> = []
	let links = 0
	let target: string | undefined
	function fail(reason: string): never {
		const destination =
			target === undefined ? 'has a target' : `points to "${target}",`
		throw input.invalid(
			`Tracked symlink "${entry.path}" ${destination} which is ${reason}. Commit the file it points to or list the symlink in .kodyignore.`,
		)
	}
	async function expand(link: Entry) {
		// Match the Linux checkout limit, including cycles with a growing tail.
		if (++links > 40 || (link.size ?? 0) > 4096)
			fail('a circular or excessively long link')
		const blob = await input.readTarget(link)
		if (blob.size > 4096) fail('an excessively long link')
		const bytes = await blob.arrayBuffer()
		let next: string
		try {
			next = new TextDecoder('utf-8', {
				fatal: true,
				ignoreBOM: true,
			}).decode(bytes)
		} catch {
			fail('not valid UTF-8')
		}
		if (links === 1) target = next
		if (!next || next.includes('\0')) fail('an invalid target')
		if (next.startsWith('/')) fail('outside the repo')
		pending.push(...next.split('/').reverse())
	}
	await expand(entry)
	while (pending.length) {
		const part = pending.pop()!
		if (!part || part === '.') continue
		if (part === '..') {
			if (!directory.pop()) fail('outside the repo')
			continue
		}
		if (part === '.git') fail('outside the repo')
		const current = yield [...directory, part].join('/')
		if (!current) fail('missing from the commit')
		if (current.type === 'symlink') {
			await expand(current)
		} else if (current.type === 'tree') {
			directory.push(part)
		} else {
			if (current.type === 'gitlink') fail('a submodule')
			if (pending.length) fail('not a directory')
			return current
		}
	}
	return fail('a directory')
}
