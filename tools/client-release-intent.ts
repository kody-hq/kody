import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'

const clients = ['cli', 'dev-runtime', 'desktop'] as const
export type ReleaseClient = (typeof clients)[number]
export type ReleaseBump = 'patch' | 'minor' | 'major'

function scopesInclude(scopes: string, client: ReleaseClient) {
	return scopes.split(',').some((scope) => scope.trim() === client)
}

function hasSquashReleaseTrailer(body: string, client: ReleaseClient) {
	const blocks = body.trimEnd().split(/\n(?:[ \t]*\n)+/)
	const attribution = blocks.at(-1)
	const trailers = blocks.at(blocks.at(-2) === '---------' ? -3 : -2)
	if (
		!attribution ||
		!trailers ||
		!attribution
			.split('\n')
			.every((line) => /^Co-authored-by: [^<>]+ <[^<>\s]+>$/i.test(line))
	) {
		return false
	}
	const entries = trailers
		.split('\n')
		.map((line) => /^([a-z0-9-]+):[ \t]*(\S.*)$/i.exec(line))
	return (
		entries.every((entry) => entry !== null) &&
		entries.some(
			(entry) =>
				entry?.[1]?.toLowerCase() === 'client-release' &&
				scopesInclude(entry[2]!, client),
		)
	)
}

export function featureReleaseIntent(
	client: ReleaseClient,
	{
		subject,
		body,
	}: {
		subject: string
		body: string
	},
): Exclude<ReleaseBump, 'patch'> | undefined {
	let feature = false
	for (const line of [subject, ...body.split('\n')]) {
		const match = /^(?:[-*]\s+)?feat\(([^)]+)\)(!)?:\s+\S/.exec(line.trim())
		if (!match?.[1] || !scopesInclude(match[1], client)) continue
		if (match[2] || /^BREAKING CHANGE: /m.test(body)) return 'major'
		feature = true
	}
	if (feature) return 'minor'
}

export function isClientShipPath(client: ReleaseClient, path: string) {
	const prefix = `packages/${client}/`
	if (!path.startsWith(prefix)) return false
	const file = path.slice(prefix.length)
	if (
		/(^|\/)(?:docs|test|tests|__tests__|fixtures|generated)(?:\/|$)/.test(file)
	)
		return false
	if (file.endsWith('.md') || /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(file))
		return false
	if (file === 'package.json') return true
	switch (client) {
		case 'cli':
			return (
				file.startsWith('src/') || file.startsWith('publish-builder-fallback/')
			)
		case 'dev-runtime':
			return file.startsWith('src/')
		case 'desktop':
			return (
				/^(?!electron-builder)[^/]+\.cjs$/.test(file) ||
				file === 'state-machines.mts' ||
				/^(?:assets|build)\//.test(file)
			)
	}
}

export function clientReleaseIntents(
	client: ReleaseClient,
	base: string | undefined,
	head: string,
	cwd?: string,
): Array<{ sha: string; bump: ReleaseBump }> {
	function git(args: Array<string>) {
		return execFileSync('git', args, {
			cwd,
			encoding: 'utf8',
			maxBuffer: 64 * 1024 * 1024,
		})
	}
	const commits = git([
		'log',
		'--format=%H%x1f%s%x1f%b%x1f%(trailers:key=Client-Release,valueonly,unfold,separator=%x1d)%x1e',
		base ? `${base}..${head}` : head,
		'--',
	])
	return commits
		.trim()
		.split('\x1e')
		.flatMap<{ sha: string; bump: ReleaseBump }>((line) => {
			const [sha, subject, body, trailers = ''] = line.trim().split('\x1f')
			if (!sha || subject === undefined || body === undefined) return []
			const feature = featureReleaseIntent(client, { subject, body })
			if (feature) {
				const paths = git([
					'diff-tree',
					'--no-commit-id',
					'--name-only',
					'-z',
					'-r',
					'--root',
					'--diff-merges=first-parent',
					sha,
					'--',
				]).split('\0')
				if (paths.some((path) => isClientShipPath(client, path)))
					return [{ sha, bump: feature }]
			}
			if (
				trailers.split('\x1d').some((value) => scopesInclude(value, client)) ||
				hasSquashReleaseTrailer(body, client)
			) {
				return [{ sha, bump: 'patch' }]
			}
			return []
		})
}

if (import.meta.main) {
	const [client, base, head] = process.argv.slice(2)
	const scope = clients.find((value) => value === client)
	if (!scope || !head || !process.env.GITHUB_OUTPUT)
		throw new Error('Expected a client, source range, and GITHUB_OUTPUT.')
	const intents = clientReleaseIntents(scope, base || undefined, head)
	appendFileSync(process.env.GITHUB_OUTPUT, `release=${intents.length > 0}\n`)
	console.log(
		intents.length > 0
			? `Release intent for ${scope}: ${intents.map(({ sha }) => sha).join(', ')}.`
			: `Skip ${scope}: no client release intent in the source range.`,
	)
}
