import type { Command } from '../commands/model.ts'
import { loadScopedCollection } from './collection-context.ts'

type ResourceKind = 'job' | 'workflow' | 'credential' | 'repository'
type Scope = Awaited<ReturnType<typeof loadScopedCollection>>

/** Page through the bound workspace without loading run logs or refreshing statuses. */
export async function* commandResourcePages(
	orgSlug: string,
	kind: ResourceKind,
): AsyncGenerator<Array<Command>> {
	const base = `/@${orgSlug}/-/`
	const section = {
		job: 'jobs',
		workflow: 'workflows',
		credential: 'credentials',
		repository: 'repositories',
	} as const
	const scope = await loadScopedCollection({
		orgSlug,
		section: section[kind],
		returnTo: base + section[kind],
	})
	const { bindings: env, user, binding } = scope
	if (kind === 'job') {
		yield* jobPages(scope, orgSlug)
	} else if (kind === 'workflow') {
		const { authorizeOrgWide } =
			await import('#worker/authorization/authorize.ts')
		await authorizeOrgWide({ env, request: user.request }, 'job:read')
		const { listWorkflowRunPageForUser } =
			await import('#worker/package-runtime/package-workflows.ts')
		let cursor: string | null = null
		do {
			const page = await listWorkflowRunPageForUser({
				env,
				userId: user.request.org.id,
				limit: 100,
				cursor,
				refreshStatus: false,
			})
			yield page.workflows.map((item) => ({
				id: `workflow:${orgSlug}:${item.id}`,
				title: item.workflowName,
				subtitle: item.status ?? 'Pending',
				href: `${base}workflows/${encodeURIComponent(item.id)}`,
				kind: 'workflow',
				icon: 'trending-up',
			}))
			cursor = page.nextCursor
		} while (cursor)
	} else if (kind === 'credential') {
		const { listCredentialsForViewer } =
			await import('#worker/credentials/credential-list.ts')
		const credentials = await listCredentialsForViewer({
			env,
			request: user.request,
			actorPersonalOrgId: user.mcpUser.personalOrgId,
		})
		for (let i = 0; i < credentials.length; i += 100) {
			yield credentials.slice(i, i + 100).map((item) => ({
				id: `credential:${orgSlug}:${item.id}`,
				title: item.name,
				subtitle: `${item.kind} · ${item.provider ?? item.status}`,
				href: `${base}credentials/${encodeURIComponent(item.id)}`,
				kind: 'credential',
				icon: 'key',
			}))
		}
	} else {
		const { loadOrgRepositoriesData } =
			await import('#app/org-repositories-data.ts')
		const result = await loadOrgRepositoriesData({
			env,
			user,
			binding,
			query: '',
			includeSignifierCounts: false,
			unordered: true,
		})
		for (let i = 0; i < result.packages.length; i += 100) {
			yield result.packages
				.slice(i, i + 100)
				.filter((item) => item.canOpenDetail !== false)
				.map((item) => ({
					id: `repository:${orgSlug}:${item.kodyId}`,
					title: item.name,
					subtitle: item.description,
					keywords: item.tags.join(' '),
					href: `/@${result.profile.username}/${item.kodyId}`,
					kind: 'repository',
					icon: 'box',
				}))
		}
	}
}

async function* jobPages(
	{ bindings: env, user }: Scope,
	orgSlug: string,
): AsyncGenerator<Array<Command>> {
	const [
		{ loadResourceListScope, listScopeIncludes },
		{ jobsData },
		{ loadJobPackageLabels },
		{ formatScheduleSummary, isJobExpired },
		{ requirePackageIdFromJobId },
	] = await Promise.all([
		import('#worker/authorization/authorize.ts'),
		import('#worker/jobs/jobs-data.ts'),
		import('#app/account-jobs-data.ts'),
		import('#worker/jobs/schedule.ts'),
		import('#worker/jobs/package-job-id.ts'),
	])
	const userId = user.request.org.id
	const scope = await loadResourceListScope(
		{ env, request: user.request },
		'job:read',
		'job',
	)
	if (scope.kind === 'granted' && !scope.ids.size) return
	const store = jobsData(env)
	let afterId: string | null = null
	const now = new Date()
	do {
		const page = await store.listJobSearchPage({ userId, afterId })
		afterId = page.nextId
		const jobs = page.jobs.filter((job) => listScopeIncludes(scope, job.id))
		if (!jobs.length) continue
		const labels = await loadJobPackageLabels(env, userId, jobs)
		const commands: Array<Command> = []
		for (const item of jobs) {
			const packageId = requirePackageIdFromJobId(item.id)
			const packageLabel = labels.get(packageId)?.name ?? packageId
			commands.push({
				id: `job:${orgSlug}:${item.id}`,
				title: item.name,
				subtitle: `${packageLabel} · ${formatScheduleSummary(item)}`,
				href: `/@${orgSlug}/-/jobs/${encodeURIComponent(item.id)}`,
				kind: 'job',
				icon: 'briefcase',
			})
			if (!isJobExpired(item, now))
				commands.push({
					id: `run-job:${orgSlug}:${item.id}`,
					title: `Run ${item.name} now`,
					subtitle: packageLabel,
					kind: 'action',
					icon: 'play',
					confirm: `Run ${item.name} now? This executes the job with its saved parameters.`,
					jobAction: { id: item.id, orgSlug, operation: 'run' },
				})
			const operation = item.killSwitchEnabled ? 'resume' : 'pause'
			const label = item.killSwitchEnabled ? 'Resume' : 'Pause'
			commands.push({
				id: `toggle-job:${orgSlug}:${item.id}`,
				title: `${label} ${item.name}`,
				subtitle: packageLabel,
				kind: 'action',
				icon: 'pause',
				confirm: `${label} scheduled runs for ${item.name}?`,
				jobAction: { id: item.id, orgSlug, operation },
			})
		}
		yield commands
	} while (afterId)
}
