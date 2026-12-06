import {
	allowsTargetlessOwner,
	checkPermission,
	computeEffectivePermissions,
	listScopeIncludes,
	resourceListScope,
} from '#worker/authorization/authorize.ts'
import { ownerIdFromCaller } from '#worker/request-context/owner-id.ts'
import { z } from 'zod'
import { workflowRunRetry } from '#worker/package-runtime/workflow-statuses.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	requireMcpRequest,
	requireMcpUser,
} from '#mcp/capabilities/meta/require-user.ts'

const workflowRunStatusSchema = z.enum([
	'queued',
	'running',
	'paused',
	'waiting',
	'waitingForPause',
	'unknown',
	'complete',
	'errored',
	'terminated',
	'cancelled',
])

const workflowRunSchema = z.object({
	id: z.string(),
	source_type: z
		.enum(['package', 'inline'])
		.describe(
			'How the run executes: package runs a saved package export; inline runs module code passed at create time (including durable handoffs such as packagePublishExternalPush).',
		),
	package_id: z
		.string()
		.nullable()
		.describe(
			'Saved package the run belongs to: the exported package for package runs, or the package an inline run was launched for (for example a durable publish). Null for inline runs with no package.',
		),
	kody_id: z.string().nullable(),
	source_id: z
		.string()
		.nullable()
		.describe(
			'Package source the run belongs to, alongside package_id. Null when package_id is null.',
		),
	workflow_name: z.string(),
	export_name: z.string().nullable(),
	idempotency_key: z
		.string()
		.describe(
			'Opaque dedupe key. Its format is internal, varies by operation and version, and is replaced when a failed run releases it; do not parse it. Use package_id, source_id and enqueued_commit for provenance.',
		),
	run_at: z.string(),
	plan_date: z.string().nullable(),
	status: workflowRunStatusSchema.nullable(),
	created_at: z.string(),
	updated_at: z.string(),
	completed_at: z.string().nullable(),
	last_error: z
		.string()
		.nullable()
		.describe(
			'Why the run did not succeed. Always set when status is errored, terminated, or cancelled, except for runs that ended before Kody recorded reasons.',
		),
	retryable: z
		.boolean()
		.describe(
			'True when the run failed in a way that starting it again fixes (a Kody infrastructure failure); retry_hint says how.',
		),
	retry_hint: z
		.string()
		.nullable()
		.describe('How to retry when retryable is true; null otherwise.'),
	enqueued_commit: z
		.string()
		.nullable()
		.describe(
			'Package workflows: the published commit resolved when the workflow was queued. Each attempt records the commit it actually ran as published_commit on its run (runList / runGet). Package-launched inline runs (such as packagePublishExternalPush): the commit the operation targets. Null when unknown.',
		),
	source_revision: z
		.enum(['latest', 'pinned'])
		.nullable()
		.describe(
			'Package workflows: latest runs the published revision at each attempt start; pinned refuses to run if the package moved since enqueue. Null for inline workflows and package workflows queued before this was recorded.',
		),
	progress: z
		.object({
			phase: z.string(),
			message: z.string(),
			done: z.number().optional(),
			total: z.number().optional(),
		})
		.nullable()
		.describe(
			'Where a running packageCheck run is: its current phase, a one-line message, and done/total when the phase is chunked (artifact builds). Null for runs that report no progress.',
		),
})

const workflowRunListInputKeys = [
	'workflow_id',
	'status',
	'package_id',
	'since',
	'limit',
	'cursor',
] as const

const workflowRunListInputKeySet = new Set<string>(workflowRunListInputKeys)

function camelToSnakeCaseKey(key: string) {
	return key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`)
}

function unknownWorkflowRunListKeyMessage(key: string) {
	const snake = camelToSnakeCaseKey(key)
	if (snake !== key && workflowRunListInputKeySet.has(snake)) {
		return `${key} is not a parameter; did you mean ${snake}?`
	}
	return `${key} is not a parameter`
}

/** Exported for schema-level tests; keep snake_case keys strict for callers. */
export const workflowRunListInputSchema = z
	.object(
		{
			workflow_id: z
				.string()
				.min(1)
				.optional()
				.describe(
					'Optional exact workflow run id (dynwf-… or pkgwf-…) from workflows.create or a dispatched durable handoff. Returns that run alone when present.',
				),
			status: workflowRunStatusSchema
				.optional()
				.describe(
					'Optional workflow-level status filter such as queued, running, complete, or errored.',
				),
			package_id: z
				.string()
				.min(1)
				.optional()
				.describe(
					'Optional saved package id: lists runs of its exports and inline runs launched for it (such as packagePublishExternalPush).',
				),
			since: z
				.string()
				.min(1)
				.optional()
				.describe(
					'Optional ISO 8601 lower bound on created_at (inclusive), for example 2026-07-01T00:00:00.000Z.',
				),
			limit: z
				.number()
				.int()
				.min(1)
				.max(100)
				.optional()
				.describe(
					'Maximum number of recent workflow runs to return per page. Defaults to 25.',
				),
			cursor: z
				.string()
				.min(1)
				.optional()
				.describe(
					'Opaque pagination cursor from a previous next_cursor value. Keep the same filters across pages.',
				),
		},
		{
			error: (issue) => {
				if (issue.code !== 'unrecognized_keys') return undefined
				return {
					message: issue.keys.map(unknownWorkflowRunListKeyMessage).join(' '),
				}
			},
		},
	)
	.strict()

/** Exported for schema-level tests. */
export const workflowRunListOutputSchema = z.object({
	workflows: z.array(workflowRunSchema),
	next_cursor: z
		.string()
		.nullable()
		.describe(
			'Opaque cursor for the next page, or null when this is the last page.',
		),
})

export const workflowListCapability = defineDomainCapability(
	capabilityDomainNames.jobs,
	{
		name: 'workflowRunList',
		contextRuns: 'allow',
		orgPermission: 'none',
		description:
			'List recent Cloudflare Workflow runs created through kody:runtime workflows.create for durable work that may outlive execute timeouts, including source, status, and completion/error metadata. Newest first; filter with workflow_id (exact id), status, package_id, and/or since, and pass next_cursor back as cursor for older pages. Unknown input fields are rejected.',
		keywords: [
			'workflow',
			'workflows',
			'list',
			'inspect',
			'debug',
			'status',
			'background',
			'timeout',
			'migration',
			'poll',
			'dispatched',
		],
		readOnly: true,
		idempotent: true,
		destructive: false,
		inputSchema: workflowRunListInputSchema,
		outputSchema: workflowRunListOutputSchema,
		async handler(args, ctx) {
			requireMcpUser(ctx.callerContext)
			const request = requireMcpRequest(ctx.callerContext)
			const auth = { env: ctx.env, request }
			const effective = await computeEffectivePermissions(auth)
			if (
				request.credential.kind === 'api-token' &&
				effective.credentialScopes &&
				!effective.credentialScopes.has('job:read')
			) {
				const decision = checkPermission(effective, 'job:read')
				if (!decision.allowed) throw decision.error
			}
			const jobScope = resourceListScope(effective, 'job:read', 'job')
			const packageScope = resourceListScope(
				effective,
				'package:read',
				'package',
			)
			const ownerInlineAllowed = allowsTargetlessOwner(effective, 'job:read')
			const allRuns =
				jobScope.kind === 'all' &&
				!effective.roleOnlyJobPermissions?.has('job:read')
			if (
				!ownerInlineAllowed &&
				jobScope.kind === 'granted' &&
				jobScope.ids.size === 0 &&
				packageScope.kind === 'granted' &&
				packageScope.ids.size === 0
			) {
				return { workflows: [], next_cursor: null }
			}
			const { listWorkflowRunPageForUser } =
				await import('#worker/package-runtime/package-workflows.ts')
			const canRead = (workflow: {
				packageId: string | null
				sourceId: string | null
			}) =>
				(workflow.packageId !== null &&
					listScopeIncludes(packageScope, workflow.packageId)) ||
				(workflow.sourceId !== null &&
					listScopeIncludes(jobScope, workflow.sourceId)) ||
				(!workflow.packageId && !workflow.sourceId && ownerInlineAllowed)
			const page = await listWorkflowRunPageForUser({
				env: ctx.env,
				userId: ownerIdFromCaller(ctx.callerContext),
				limit: args.limit,
				cursor: args.cursor ?? null,
				...(allRuns ? {} : { canRead }),
				filter: {
					workflowId: args.workflow_id ?? null,
					status: args.status ?? null,
					packageId: args.package_id ?? null,
					since: args.since ?? null,
				},
			})
			return {
				next_cursor: page.nextCursor,
				workflows: page.workflows.map((workflow) => ({
					id: workflow.id,
					source_type: workflow.sourceType,
					package_id: workflow.packageId,
					kody_id: workflow.kodyId,
					source_id: workflow.sourceId,
					workflow_name: workflow.workflowName,
					export_name: workflow.exportName,
					idempotency_key: workflow.idempotencyKey,
					run_at: workflow.runAt,
					plan_date: workflow.planDate,
					status: workflow.status,
					created_at: workflow.createdAt,
					updated_at: workflow.updatedAt,
					completed_at: workflow.completedAt,
					last_error: workflow.lastError,
					...workflowRunRetry(workflow),
					enqueued_commit: workflow.enqueuedCommit,
					source_revision: workflow.sourceRevision,
					progress: workflow.progress ?? null,
				})),
			}
		},
	},
)
