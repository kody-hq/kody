import { z } from 'zod'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	requireMcpRequest,
	requireMcpUser,
} from '#mcp/capabilities/meta/require-user.ts'
import {
	AuthorizationError,
	authorize,
	packageResource,
} from '#worker/authorization/authorize.ts'
import {
	closePackageMergeRequest,
	getPackageMergeRequestForPackage,
	listPackageMergeRequestsForPackage,
	mergePackageMergeRequest,
	openPackageMergeRequest,
	packageBranchList,
	rejectPackageMergeRequest,
	updatePackageMergeRequest,
} from '#worker/package-capabilities/package-merge-requests.ts'
import { resolveSavedPackageRef } from '#worker/package-registry/repo.ts'
import type { PackageMergeRequestStatus } from '#worker/package-capabilities/merge-requests-repo.ts'

async function packageContext(input: {
	env: Env
	callerContext: Parameters<typeof requireMcpRequest>[0] &
		Parameters<typeof requireMcpUser>[0]
	packageId: string
	permission:
		| 'package:read'
		| 'package:write'
		| 'package:publish'
		| Array<'package:write' | 'package:publish'>
}) {
	const user = requireMcpUser(input.callerContext)
	const request = requireMcpRequest(input.callerContext)
	const savedPackage = await resolveSavedPackageRef(input.env.APP_DB, {
		userId: request.org.id,
		ref: input.packageId,
		match: 'scoped-name-or-global-id',
	})
	if (!savedPackage) throw new McpCallerError('Package not found.')
	const permissions = Array.isArray(input.permission)
		? input.permission
		: [input.permission]
	let allowed = false
	for (const permission of permissions) {
		try {
			await authorize(
				{ env: input.env, request },
				permission,
				packageResource(savedPackage),
			)
			allowed = true
			break
		} catch (error) {
			if (!(error instanceof AuthorizationError)) throw error
			// Try the next permitted package operation.
		}
	}
	if (!allowed) {
		throw new McpCallerError('Package not found.')
	}
	return { user, request, savedPackage }
}

async function requirePublishForOtherOpener(input: {
	env: Env
	callerContext: Parameters<typeof requireMcpRequest>[0] &
		Parameters<typeof requireMcpUser>[0]
	packageId: string
	ownerUserId: string
	actorUserId: string
	requestId: string
}) {
	const mergeRequest = await getPackageMergeRequestForPackage(input)
	if (mergeRequest.requestedByUserId !== input.actorUserId) {
		await packageContext({
			env: input.env,
			callerContext: input.callerContext,
			packageId: input.packageId,
			permission: 'package:publish',
		})
	}
}

const packageIdSchema = z
	.string()
	.trim()
	.min(1)
	.describe('Saved package ID or scoped name (`@owner/leaf`).')
const requestIdSchema = z.string().trim().min(1)

export const packageMergeRequestOpenCapability = defineDomainCapability(
	capabilityDomainNames.packages,
	{
		name: 'packageMergeRequestOpen',
		contextRuns: 'allow',
		orgPermission: 'package:write',
		description:
			'Open a merge request for an existing non-default package branch. Branch pushes do not open merge requests automatically. The branch must exist and must not use a Kody-reserved ref.',
		keywords: ['package', 'merge request', 'branch', 'review'],
		readOnly: false,
		idempotent: false,
		destructive: false,
		inputSchema: z.object({
			package_id: packageIdSchema,
			branch: z.string().trim().min(1),
			title: z.string().trim().min(1).max(200),
			description: z.string().max(20_000).optional(),
		}),
		async handler(args, ctx) {
			const { user, savedPackage } = await packageContext({
				env: ctx.env,
				callerContext: ctx.callerContext,
				packageId: args.package_id,
				permission: 'package:write',
			})
			return await openPackageMergeRequest({
				env: ctx.env,
				ownerUserId: savedPackage.userId,
				packageId: savedPackage.id,
				actorUserId: user.userId,
				branch: args.branch,
				title: args.title,
				description: args.description,
			})
		},
	},
)

export const packageMergeRequestListCapability = defineDomainCapability(
	capabilityDomainNames.packages,
	{
		name: 'packageMergeRequestList',
		contextRuns: 'allow',
		orgPermission: 'package:read',
		description:
			'List a package’s merge requests. Open requests refresh their branch head lazily; a request whose branch was deleted is closed.',
		keywords: ['package', 'merge request', 'list'],
		readOnly: true,
		idempotent: true,
		destructive: false,
		inputSchema: z.object({
			package_id: packageIdSchema,
			status: z.enum(['open', 'merged', 'rejected', 'closed']).optional(),
		}),
		async handler(args, ctx) {
			const { user, savedPackage } = await packageContext({
				env: ctx.env,
				callerContext: ctx.callerContext,
				packageId: args.package_id,
				permission: 'package:read',
			})
			return await listPackageMergeRequestsForPackage({
				env: ctx.env,
				ownerUserId: savedPackage.userId,
				packageId: savedPackage.id,
				actorUserId: user.userId,
				status: args.status as PackageMergeRequestStatus | undefined,
			})
		},
	},
)

export const packageMergeRequestGetCapability = defineDomainCapability(
	capabilityDomainNames.packages,
	{
		name: 'packageMergeRequestGet',
		contextRuns: 'allow',
		orgPermission: 'package:read',
		description:
			'Get one package merge request by ID. Open requests refresh their branch head lazily; a request whose branch was deleted is closed.',
		keywords: ['package', 'merge request', 'show'],
		readOnly: true,
		idempotent: true,
		destructive: false,
		inputSchema: z.object({
			package_id: packageIdSchema,
			request_id: requestIdSchema,
		}),
		async handler(args, ctx) {
			const { user, savedPackage } = await packageContext({
				env: ctx.env,
				callerContext: ctx.callerContext,
				packageId: args.package_id,
				permission: 'package:read',
			})
			return await getPackageMergeRequestForPackage({
				env: ctx.env,
				ownerUserId: savedPackage.userId,
				packageId: savedPackage.id,
				actorUserId: user.userId,
				requestId: args.request_id,
			})
		},
	},
)

export const packageMergeRequestUpdateCapability = defineDomainCapability(
	capabilityDomainNames.packages,
	{
		name: 'packageMergeRequestUpdate',
		contextRuns: 'allow',
		orgPermission: 'package:write',
		description:
			'Update the title and description of an open merge request. The opener or package owner may edit it.',
		keywords: ['package', 'merge request', 'edit'],
		readOnly: false,
		idempotent: false,
		destructive: false,
		inputSchema: z.object({
			package_id: packageIdSchema,
			request_id: requestIdSchema,
			title: z.string().trim().min(1).max(200),
			description: z.string().max(20_000),
		}),
		async handler(args, ctx) {
			const { user, savedPackage } = await packageContext({
				env: ctx.env,
				callerContext: ctx.callerContext,
				packageId: args.package_id,
				permission: 'package:write',
			})
			return await updatePackageMergeRequest({
				env: ctx.env,
				ownerUserId: savedPackage.userId,
				packageId: savedPackage.id,
				actorUserId: user.userId,
				requestId: args.request_id,
				title: args.title,
				description: args.description,
			})
		},
	},
)

export const packageMergeRequestMergeCapability = defineDomainCapability(
	capabilityDomainNames.packages,
	{
		name: 'packageMergeRequestMerge',
		contextRuns: 'allow',
		orgPermission: 'package:publish',
		description:
			'Merge an open package merge request if its branch and default-branch pins are current and publish checks pass. A locked package whose default-branch tip differs from its published commit returns main_not_published with both commit values. A locked package or credential-needs change requires its owner to merge in the website.',
		keywords: ['package', 'merge request', 'merge', 'publish'],
		readOnly: false,
		idempotent: false,
		destructive: false,
		inputSchema: z.object({
			package_id: packageIdSchema,
			request_id: requestIdSchema,
			expected_head_commit: z.string().trim().min(1),
			expected_base_commit: z.string().trim().min(1),
		}),
		async handler(args, ctx) {
			const { user, savedPackage } = await packageContext({
				env: ctx.env,
				callerContext: ctx.callerContext,
				packageId: args.package_id,
				permission: 'package:publish',
			})
			return await mergePackageMergeRequest({
				env: ctx.env,
				packageId: savedPackage.id,
				requestId: args.request_id,
				ownerUserId: savedPackage.userId,
				mergerUserId: user.userId,
				via: 'agent',
				expectedHeadCommit: args.expected_head_commit,
				expectedBaseCommit: args.expected_base_commit,
			})
		},
	},
)

export const packageMergeRequestRejectCapability = defineDomainCapability(
	capabilityDomainNames.packages,
	{
		name: 'packageMergeRequestReject',
		contextRuns: 'allow',
		orgPermission: ['package:write', 'package:publish'],
		description:
			'Reject an open package merge request. A package:publish holder may reject it; its opener may close their own request. Rejection deletes the branch but keeps the recorded head commit.',
		keywords: ['package', 'merge request', 'reject', 'close'],
		readOnly: false,
		idempotent: false,
		destructive: true,
		inputSchema: z.object({
			package_id: packageIdSchema,
			request_id: requestIdSchema,
			reason: z.string().max(200).optional(),
		}),
		async handler(args, ctx) {
			const { user, savedPackage } = await packageContext({
				env: ctx.env,
				callerContext: ctx.callerContext,
				packageId: args.package_id,
				permission: ['package:write', 'package:publish'],
			})
			await requirePublishForOtherOpener({
				env: ctx.env,
				callerContext: ctx.callerContext,
				packageId: savedPackage.id,
				ownerUserId: savedPackage.userId,
				actorUserId: user.userId,
				requestId: args.request_id,
			})
			return await rejectPackageMergeRequest({
				env: ctx.env,
				ownerUserId: savedPackage.userId,
				packageId: savedPackage.id,
				actorUserId: user.userId,
				requestId: args.request_id,
				reason: args.reason,
			})
		},
	},
)

export const packageMergeRequestCloseCapability = defineDomainCapability(
	capabilityDomainNames.packages,
	{
		name: 'packageMergeRequestClose',
		contextRuns: 'allow',
		orgPermission: ['package:write', 'package:publish'],
		description:
			'Close an open package merge request without merging it. The opener or package owner may close it; the request branch is deleted and its head commit is retained.',
		keywords: ['package', 'merge request', 'close'],
		readOnly: false,
		idempotent: false,
		destructive: true,
		inputSchema: z.object({
			package_id: packageIdSchema,
			request_id: requestIdSchema,
			reason: z.string().max(200).optional(),
		}),
		async handler(args, ctx) {
			const { user, savedPackage } = await packageContext({
				env: ctx.env,
				callerContext: ctx.callerContext,
				packageId: args.package_id,
				permission: ['package:write', 'package:publish'],
			})
			await requirePublishForOtherOpener({
				env: ctx.env,
				callerContext: ctx.callerContext,
				packageId: savedPackage.id,
				ownerUserId: savedPackage.userId,
				actorUserId: user.userId,
				requestId: args.request_id,
			})
			return await closePackageMergeRequest({
				env: ctx.env,
				ownerUserId: savedPackage.userId,
				packageId: savedPackage.id,
				actorUserId: user.userId,
				requestId: args.request_id,
				reason: args.reason,
			})
		},
	},
)

export const packageBranchListCapability = defineDomainCapability(
	capabilityDomainNames.packages,
	{
		name: 'packageBranchList',
		contextRuns: 'allow',
		orgPermission: 'package:read',
		description:
			'List the branch names and current commit IDs in a package repository. Each item indicates whether it is the default branch.',
		keywords: ['package', 'git', 'branch', 'list'],
		readOnly: true,
		idempotent: true,
		destructive: false,
		inputSchema: z.object({ package_id: packageIdSchema }),
		async handler(args, ctx) {
			const { user, savedPackage } = await packageContext({
				env: ctx.env,
				callerContext: ctx.callerContext,
				packageId: args.package_id,
				permission: 'package:read',
			})
			return await packageBranchList({
				env: ctx.env,
				ownerUserId: savedPackage.userId,
				packageId: savedPackage.id,
				actorUserId: user.userId,
			})
		},
	},
)
