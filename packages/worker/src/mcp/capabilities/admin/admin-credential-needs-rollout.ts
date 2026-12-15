import { z } from 'zod'
import { runtimeWorkerHealthPath } from '@kody-internal/shared/runtime-worker.ts'
import { withDeadline } from '@kody-internal/shared/with-deadline.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import {
	adminCapabilityAccess,
	adminMutationCapabilityAccess,
	auditAdminCapabilityInvocation,
	resolveActingAdminPerson,
} from './admin-shared.ts'

const readerHead = 'ec07d802f57d14c8a7bbdbcff9aa0747920869a0'
const frontHealthUrl = new URL(
	runtimeWorkerHealthPath,
	'https://gratitext--kentcdodds.kody.run',
).href
const runtimeHealthUrl = new URL(
	runtimeWorkerHealthPath,
	'https://kody-runtime.kody-a99.workers.dev',
).href
const repoApi = 'https://api.github.com/repos/kody-hq/kody'
const sha = z.string().regex(/^[a-f0-9]{40}$/)
const rolloutSchema = z.object({
	epoch: z.number().int().nonnegative(),
	enabled: z.union([z.literal(0), z.literal(1)]),
})
const healthSchema = z.object({ status: z.literal('ok'), commitSha: sha })
const prSchema = z.object({
	merged: z.literal(true),
	merge_commit_sha: sha,
	head: z.object({ sha: z.literal(readerHead) }),
	base: z.object({ ref: z.literal('main') }),
})
const comparisonSchema = z.object({
	merge_base_commit: z.object({ sha }),
})

async function readRollout(db: D1Database) {
	return rolloutSchema.parse(
		await db
			.prepare(
				'SELECT epoch, enabled FROM package_app_credential_needs_rollout WHERE id = 1',
			)
			.first(),
	)
}

async function readJson(response: Response) {
	if (!response.ok) {
		await response.body?.cancel()
		throw new Error(`Rollout evidence returned HTTP ${response.status}.`)
	}
	return await response.json<unknown>()
}

async function github(path: string) {
	return withDeadline(
		{ label: 'credential-needs-github-evidence', timeoutMs: 5_000 },
		async (signal) =>
			readJson(
				await fetch(repoApi + path, {
					headers: {
						Accept: 'application/vnd.github+json',
						'User-Agent': 'kody',
					},
					redirect: 'manual',
					signal,
				}),
			),
	)
}

async function deploymentStatus() {
	const readHealth = (url: string, worker: 'front' | 'runtime') =>
		withDeadline(
			{ label: 'credential-needs-deployed-health', timeoutMs: 5_000 },
			async (signal) => {
				const response = await fetch(
					new Request(url, {
						headers: {
							Accept: 'application/json',
							'Cache-Control': 'no-cache',
						},
						redirect: 'manual',
						signal,
					}),
				)
				if (response.headers.get('X-Kody-Serving-Worker') !== worker) {
					await response.body?.cancel()
					throw new Error('Rollout evidence came from an unexpected Worker.')
				}
				return healthSchema.parse(await readJson(response)).commitSha
			},
		)
	const [front, runtime, pr] = await Promise.allSettled([
		readHealth(frontHealthUrl, 'front'),
		readHealth(runtimeHealthUrl, 'runtime'),
		github('/pulls/6379').then((value) => prSchema.parse(value)),
	])
	const frontSha = front.status === 'fulfilled' ? front.value : null
	const runtimeSha = runtime.status === 'fulfilled' ? runtime.value : null
	const readerMergeSha =
		pr.status === 'fulfilled' ? pr.value.merge_commit_sha : null
	async function includesReader(deployed: string | null) {
		if (!readerMergeSha || !deployed) return false
		if (deployed === readerMergeSha) return true
		try {
			const result = comparisonSchema.parse(
				await github(`/compare/${readerMergeSha}...${deployed}?per_page=1`),
			)
			return result.merge_base_commit.sha === readerMergeSha
		} catch (error) {
			reportHandledError('credential-needs-reader-ancestry', error)
			return false
		}
	}
	const [frontReady, runtimeReady] = await Promise.all([
		includesReader(frontSha),
		frontSha !== null && frontSha === runtimeSha
			? Promise.resolve(true)
			: includesReader(runtimeSha),
	])
	return {
		frontSha,
		runtimeSha,
		readerMergeSha,
		canActivate: frontReady && runtimeReady,
	}
}

const statusSchema = rolloutSchema.extend({
	frontSha: sha.nullable(),
	runtimeSha: sha.nullable(),
	readerMergeSha: sha.nullable(),
	canActivate: z.boolean(),
})

const auditReason = (actor: string, state: z.infer<typeof rolloutSchema>) =>
	`actor=${actor};epoch=${state.epoch};enabled=${state.enabled}`

export const adminCredentialNeedsRolloutStatusCapability =
	defineDomainCapability(capabilityDomainNames.admin, {
		...adminCapabilityAccess,
		contextRuns: 'deny',
		name: 'adminCredentialNeedsRolloutStatus',
		description:
			'Read the credential-needs rollout epoch and verify the live production front and runtime include the reviewed reader deployment.',
		inputSchema: z.object({}).strict(),
		outputSchema: statusSchema,
		async handler(_args, ctx) {
			const name = 'adminCredentialNeedsRolloutStatus'
			let actor = ''
			return auditAdminCapabilityInvocation(
				ctx,
				name,
				async () => {
					actor = (await resolveActingAdminPerson(ctx)).stableUserId
					const [state, deploy] = await Promise.all([
						readRollout(ctx.env.APP_DB),
						deploymentStatus(),
					])
					return { ...state, ...deploy }
				},
				{ successReason: (state) => auditReason(actor, state) },
			)
		},
	})

export const adminCredentialNeedsRolloutActivateCapability =
	defineDomainCapability(capabilityDomainNames.admin, {
		...adminMutationCapabilityAccess,
		idempotent: true,
		contextRuns: 'deny',
		name: 'adminCredentialNeedsRolloutActivate',
		description:
			'Enable the credential-needs rollout with one new epoch, only when both deployed Workers include the reviewed reader. Repeated calls while enabled keep the epoch.',
		inputSchema: z.object({}).strict(),
		outputSchema: rolloutSchema,
		async handler(_args, ctx) {
			const name = 'adminCredentialNeedsRolloutActivate'
			let actor = ''
			return auditAdminCapabilityInvocation(
				ctx,
				name,
				async () => {
					actor = (await resolveActingAdminPerson(ctx)).stableUserId
					const db = ctx.env.APP_DB
					const deploy = await deploymentStatus()
					if (!deploy.canActivate) {
						const { epoch } = await readRollout(db)
						throw new McpCallerError(
							`The deployed front and runtime have not both verified the reviewed credential-needs reader (actor=${actor};epoch=${epoch}).`,
						)
					}
					const activated = await db
						.prepare(
							`UPDATE package_app_credential_needs_rollout
SET enabled = 1, epoch = epoch + 1
WHERE id = 1 AND enabled = 0
RETURNING epoch;`,
						)
						.first<{ epoch: number }>()
					return activated
						? rolloutSchema.parse({ ...activated, enabled: 1 })
						: readRollout(db)
				},
				{ successReason: (state) => auditReason(actor, state) },
			)
		},
	})

export const adminCredentialNeedsRolloutDisableCapability =
	defineDomainCapability(capabilityDomainNames.admin, {
		...adminMutationCapabilityAccess,
		idempotent: true,
		contextRuns: 'deny',
		name: 'adminCredentialNeedsRolloutDisable',
		description:
			'Disable the credential-needs rollout without changing the epoch. Does not depend on deployment or health evidence.',
		inputSchema: z.object({}).strict(),
		outputSchema: rolloutSchema,
		async handler(_args, ctx) {
			const name = 'adminCredentialNeedsRolloutDisable'
			let actor = 'unresolved'
			return auditAdminCapabilityInvocation(
				ctx,
				name,
				async () => {
					const state = rolloutSchema.parse(
						await ctx.env.APP_DB.prepare(
							`UPDATE package_app_credential_needs_rollout
SET enabled = 0
WHERE id = 1
RETURNING epoch, enabled;`,
						).first(),
					)
					actor = await resolveActingAdminPerson(ctx).then(
						(person) => person.stableUserId,
						(error: unknown) => {
							reportHandledError('credential-needs-disable-audit-actor', error)
							return actor
						},
					)
					return state
				},
				{ successReason: (state) => auditReason(actor, state) },
			)
		},
	})
