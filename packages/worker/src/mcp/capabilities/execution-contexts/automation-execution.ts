import { ecpMaxChainContexts } from '@kody-internal/shared/execution-context-protocol/index.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { z } from 'zod'
import {
	authorize,
	authorizePackageRead,
	authorizePackageWrite,
	orgResource,
} from '#worker/authorization/authorize.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import type { CapabilityContext } from '#mcp/capabilities/types.ts'
import {
	getAutomationExecutionSchema,
	automationQueueDefaultMinutes,
	automationQueueMaxMinutes,
	parseAutomationExecution,
} from '#worker/execution-contexts/automation-execution-schema.ts'
import {
	automationExecutionKinds,
	automationTargetId,
	getAutomationExecutionOverride,
	setAutomationExecutionOverride,
} from '#worker/execution-contexts/automation-settings.ts'
import { ExecutionContextError } from '#worker/execution-contexts/errors.ts'
import {
	describeUserExecutionChain,
	requireExecutionContextsCaller,
} from '#worker/execution-contexts/service.ts'
import { jobsData } from '#worker/jobs/jobs-data.ts'
import { loadDeclaredAutomation } from '#worker/package-invocations/automation-routing.ts'
import { resolveSavedPackageRef } from '#worker/package-registry/repo.ts'

const domain = capabilityDomainNames.executionContexts

const targetSchema = z.object({
	kind: z
		.enum(automationExecutionKinds)
		.describe('Which automation: a job, a package webhook, or a subscription.'),
	jobId: z.string().min(1).optional().describe('Job id, for kind "job".'),
	packageId: z
		.string()
		.min(1)
		.optional()
		.describe('Package id or kody id, for kind "webhook" or "subscription".'),
	name: z
		.string()
		.min(1)
		.optional()
		.describe('Webhook name or subscription topic.'),
})
type Target = z.infer<typeof targetSchema>
type TargetAccess = 'read' | 'write'

function notFound(message: string): never {
	throw new ExecutionContextError({ status: 404, code: 'not_found', message })
}

/**
 * The automation in the caller's org, as declared in its package, once the
 * caller holds `access` on that job (`job:*`) or on the package declaring the
 * webhook or subscription (`package:*`).
 */
async function loadTarget(
	ctx: CapabilityContext,
	target: Target,
	access: TargetAccess,
) {
	const caller = await requireExecutionContextsCaller(ctx)
	const orgId = caller.orgId
	const auth = { env: caller.env, request: caller.request }
	if (target.kind === 'job') {
		if (!target.jobId) notFound('Pass jobId for kind "job".')
		const row = await jobsData(caller.env).getJobById({
			userId: ownerIdFromStored(orgId),
			jobId: target.jobId,
		})
		if (!row) notFound(`Job "${target.jobId}" was not found in this org.`)
		await authorize(
			auth,
			access === 'write' ? 'job:write' : 'job:read',
			orgResource(caller.request, 'job', row.record.id, row.record.name),
		)
		const declared = await loadDeclaredAutomation({
			env: caller.env,
			orgId,
			sourceId: row.record.sourceId,
			target: {
				kind: 'job',
				name: row.record.name,
				jobId: row.record.id,
			},
		})
		return {
			caller,
			targetId: automationTargetId({ kind: 'job', jobId: row.record.id }),
			declared,
		}
	}
	if (!target.packageId || !target.name) {
		notFound(`Pass packageId and name for kind "${target.kind}".`)
	}
	const savedPackage = await resolveSavedPackageRef(caller.env.APP_DB, {
		userId: orgId,
		ref: target.packageId,
	})
	if (!savedPackage) {
		notFound(`Package "${target.packageId}" was not found in this org.`)
	}
	const pkg = {
		id: savedPackage.id,
		userId: savedPackage.userId,
		label: savedPackage.name,
	}
	if (access === 'write') await authorizePackageWrite(auth, pkg)
	else await authorizePackageRead(auth, pkg)
	const declared = await loadDeclaredAutomation({
		env: caller.env,
		orgId,
		sourceId: savedPackage.sourceId,
		target: { kind: target.kind, name: target.name },
	})
	if (!declared.found) {
		notFound(
			`Package "${savedPackage.kodyId}" does not declare ${target.kind} "${target.name}".`,
		)
	}
	return {
		caller,
		targetId: automationTargetId({
			kind: target.kind,
			packageId: savedPackage.id,
			name: target.name,
		}),
		declared,
	}
}

async function describe(
	ctx: CapabilityContext,
	target: Target,
	access: TargetAccess,
	notices?: Array<string>,
) {
	const loaded = await loadTarget(ctx, target, access)
	const [override, chainSummary] = await Promise.all([
		getAutomationExecutionOverride(loaded.caller.env.APP_DB, {
			orgId: loaded.caller.orgId,
			kind: target.kind,
			targetId: loaded.targetId,
		}),
		describeUserExecutionChain(loaded.caller.env.APP_DB, {
			orgId: loaded.caller.orgId,
			userId: loaded.caller.userId,
		}),
	])
	const declared = parseAutomationExecution(loaded.declared.declared)
	const effective = override?.execution ?? declared
	const effectivePlacement =
		effective === null
			? chainSummary.names.length > 0
				? `Follows your chain (${chainSummary.summary})`
				: 'Follows your chain'
			: null
	return {
		kind: target.kind,
		targetId: loaded.targetId,
		declared,
		override: override?.execution ?? null,
		overrideUpdatedAt: override?.updatedAt ?? null,
		effective,
		...(effectivePlacement ? { effectivePlacement } : {}),
		chainNames: chainSummary.names,
		contextRunnable: true,
		queueDefaults: {
			defaultMinutes: automationQueueDefaultMinutes,
			maxMinutes: automationQueueMaxMinutes,
		},
		...(notices?.length ? { notices } : {}),
	}
}

export const automationExecutionGetCapability = defineDomainCapability(domain, {
	name: 'automationExecutionGet',
	contextRuns: 'allow',
	orgPermission: 'job:read',
	description:
		"Where a job, package webhook, or subscription runs: the `execution` its package declares, any override set here, and the effective setting (override wins). effective null follows the acting person's execution chain (contexts in order, then Kody cloud).",
	keywords: [
		'execution context',
		'automation',
		'job',
		'webhook',
		'subscription',
	],
	readOnly: true,
	idempotent: true,
	destructive: false,
	inputSchema: targetSchema,
	async handler(args, ctx) {
		return await describe(ctx, args, 'read')
	},
})

export const automationExecutionSetCapability = defineDomainCapability(domain, {
	name: 'automationExecutionSet',
	contextRuns: 'deny',
	orgPermission: 'job:write',
	description: `Choose where a job, package webhook, or subscription runs, overriding its manifest \`execution\`. Same rules as execute: \`context\` names one context (no fallback unless \`fallback: "chain"\`), or \`chain\` lists up to ${ecpMaxChainContexts} contexts with "cloud" only last; \`requires\` skips entries without "fs"/"lan". Runs use the access of the person the automation runs as. \`whenOffline\`: "fail" (default) fails the run when nothing qualifies; "queue" waits for the context to reconnect for \`queueMinutes\` (default ${automationQueueDefaultMinutes}, max ${automationQueueMaxMinutes}). Pass execution null to clear the override.`,
	keywords: [
		'execution context',
		'automation',
		'job',
		'webhook',
		'subscription',
		'queue',
		'offline',
	],
	readOnly: false,
	idempotent: true,
	destructive: false,
	inputSchema: targetSchema.extend({
		execution: getAutomationExecutionSchema().nullable(),
	}),
	async handler(args, ctx) {
		const { execution, ...target } = args
		const loaded = await loadTarget(ctx, target, 'write')
		await setAutomationExecutionOverride(loaded.caller.env.APP_DB, {
			orgId: loaded.caller.orgId,
			kind: target.kind,
			targetId: loaded.targetId,
			execution,
			userId: loaded.caller.userId,
		})
		const notices: Array<string> = []
		if (execution?.context === 'cloud' && !execution.requires?.length) {
			const chainSummary = await describeUserExecutionChain(
				loaded.caller.env.APP_DB,
				{
					orgId: loaded.caller.orgId,
					userId: loaded.caller.userId,
				},
			)
			if (chainSummary.cloudPinNotice) {
				notices.push(chainSummary.cloudPinNotice)
			}
		}
		return await describe(ctx, target, 'write', notices)
	},
})
