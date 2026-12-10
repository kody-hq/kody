import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { clientReleaseIntents } from '../client-release-intent.ts'

export function desktopSquashReleaseIntent({
	base,
	head,
	number,
	title,
	messages,
	cwd,
}: {
	base: string
	head: string
	number: number
	title: string
	messages: Array<string>
	cwd?: string
}) {
	const single = messages.length === 1 ? messages[0]!.trimEnd() : undefined
	const [subject, ...body] = single?.split('\n') ?? [
		title,
		'',
		messages.map((message) => `* ${message.trimEnd()}`).join('\n\n'),
	]
	const message = [`${subject} (#${number})`, ...body].join('\n')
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
		{ cwd, input: message, encoding: 'utf8' },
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
		) as Array<Array<{ sha: string; commit: { message: string } }>>
	).flat()
	if (commits.length !== pr.commits || commits.at(-1)?.sha !== pr.head.sha)
		throw new Error('Could not verify the commits for the validated PR head.')
	return desktopSquashReleaseIntent({
		base,
		head: 'HEAD',
		number: pr.number,
		title: pr.title,
		messages: commits.map(({ commit }) => commit.message),
	})
}
