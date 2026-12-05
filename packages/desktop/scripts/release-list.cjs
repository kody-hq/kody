const { githubDelaysMs, runWithRetry } = require('./release-retry.cjs')

// GitHub's REST release list leaves out drafts, even for tokens that can
// write them, so a list built from it alone never resumes a leftover draft.
// GraphQL does list drafts; read each one by id for its REST shape.
const draftsQuery = `query($owner: String!, $name: String!, $endCursor: String) {
	repository(owner: $owner, name: $name) {
		releases(first: 100, after: $endCursor) {
			nodes { databaseId isDraft }
			pageInfo { hasNextPage endCursor }
		}
	}
}`

function listReleases(json, repo) {
	const [owner, name] = repo.split('/')
	const listed = json([
		'api',
		'--paginate',
		'--slurp',
		`repos/${repo}/releases`,
	]).flat()
	const known = new Set(listed.map((release) => release.id))
	const drafts = json([
		'api',
		'graphql',
		'--paginate',
		'--slurp',
		'-f',
		`owner=${owner}`,
		'-f',
		`name=${name}`,
		'-f',
		`query=${draftsQuery}`,
	])
		.flatMap((page) => page.data.repository.releases.nodes)
		.filter((node) => node.isDraft && !known.has(node.databaseId))
		.map((node) => json(['api', `repos/${repo}/releases/${node.databaseId}`]))
	return [...drafts, ...listed]
}

// `node release-list.cjs <owner/repo>` prints every release, drafts
// included, as one JSON array.
if (require.main === module) {
	const json = (args) =>
		JSON.parse(
			runWithRetry('gh', args, {
				delaysMs: githubDelaysMs,
				echo: false,
				label: `gh ${args.slice(0, 2).join(' ')}`,
			}).result.stdout,
		)
	try {
		process.stdout.write(JSON.stringify(listReleases(json, process.argv[2])))
	} catch (error) {
		process.stderr.write(`${error.output ?? ''}\n${error.message}\n`)
		process.exitCode = 1
	}
}

module.exports = { listReleases }
