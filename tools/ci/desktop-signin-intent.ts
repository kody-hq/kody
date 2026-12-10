import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { clientReleaseIntents } from '../client-release-intent.ts'

export function desktopSquashMessage({
	number,
	title,
	messages,
	coAuthors,
}: {
	number: number
	title: string
	messages: Array<string>
	coAuthors: Array<string>
}) {
	const single = messages.length === 1 ? messages[0]!.trimEnd() : undefined
	const [subject, ...body] = single?.split('\n') ?? [
		title,
		'',
		messages.map((message) => `* ${message.trimEnd()}`).join('\n\n'),
	]
	return [
		`${subject} (#${number})`,
		...body,
		...(single === undefined && coAuthors.length
			? [
					'',
					'---------',
					'',
					...coAuthors.map((author) => `Co-authored-by: ${author}`),
				]
			: []),
	].join('\n')
}

export function desktopSquashReleaseIntent({
	base,
	head,
	cwd,
	...squashMessage
}: Parameters<typeof desktopSquashMessage>[0] & {
	base: string
	head: string
	cwd?: string
}) {
	const squash = execFileSync(
		'git',
		[
			'-c',
			'user.name=GitHub Actions',
			'-c',
			'user.email=41898282+github-actions[bot]@users.noreply.github.com',
			'commit-tree',
			`${head}^{tree}`,
			'-p',
			base,
			'-F',
			'-',
		],
		{ cwd, input: desktopSquashMessage(squashMessage), encoding: 'utf8' },
	).trim()
	return clientReleaseIntents('desktop', base, squash, cwd).length > 0
}

export function desktopPullRequestReleaseIntent(base: string) {
	const { pull_request: pr, repository } = JSON.parse(
		readFileSync(process.env.GITHUB_EVENT_PATH!, 'utf8'),
	) as {
		pull_request: {
			number: number
			title: string
			commits: number
			head: { sha: string }
		}
		repository: { full_name: string }
	}
	const repo = `repos/${repository.full_name}`
	const api = (...args: Array<string>) =>
		JSON.parse(
			execFileSync('gh', ['api', ...args], {
				encoding: 'utf8',
				env: {
					...process.env,
					GH_TOKEN: process.env.DESKTOP_SIGNIN_GITHUB_TOKEN,
				},
				timeout: 30_000,
				maxBuffer: 16 * 1024 * 1024,
			}),
		)
	const settings = api(repo)
	if (
		settings.squash_merge_commit_title !== 'COMMIT_OR_PR_TITLE' ||
		settings.squash_merge_commit_message !== 'COMMIT_MESSAGES'
	)
		throw new Error('Unsupported GitHub squash merge message settings.')
	const commits = (
		api(
			`${repo}/pulls/${pr.number}/commits?per_page=100`,
			'--paginate',
			'--slurp',
		) as Array<
			Array<{
				sha: string
				commit: {
					message: string
					author: { name: string; email: string } | null
				}
			}>
		>
	).flat()
	if (commits.length !== pr.commits || commits.at(-1)?.sha !== pr.head.sha)
		throw new Error('Could not verify the commits for the validated PR head.')
	const coAuthors = new Set<string>()
	for (const { commit } of commits) {
		if (commit.author) {
			const { name, email } = commit.author
			const author = `${name} <${email}>`
			if (/^[^<>\r\n]+ <[^<>\s]+>$/.test(author)) coAuthors.add(author)
		}
		for (const match of commit.message.matchAll(
			/^Co-authored-by: ([^<>\r\n]+ <[^<>\s]+>)$/gim,
		))
			coAuthors.add(match[1]!)
	}
	return desktopSquashReleaseIntent({
		base,
		head: 'HEAD',
		number: pr.number,
		title: pr.title,
		messages: commits.map(({ commit }) => commit.message),
		coAuthors: [...coAuthors],
	})
}
