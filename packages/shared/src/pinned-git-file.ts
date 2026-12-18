/** Resolve a tracked file link using the pinned tree only. Expand each link
 * before processing the following ".." (as a checkout does). */
export async function resolvePinnedGitFile<
	Entry extends { path: string; type: string; size?: number },
>(
	entry: Entry,
	input: {
		readTarget(entry: Entry): Promise<Blob>
		lookup(path: string): Promise<Entry | null>
		invalid(message: string): Error
	},
): Promise<Entry> {
	if (entry.type !== 'symlink') return entry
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
		const current = await input.lookup([...directory, part].join('/'))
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
