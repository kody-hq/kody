import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'

const orgSlug = z.string().min(1)
const packageId = z.string().trim().min(1)
const priority = z.number().int().min(0).max(7)

async function ownerContext() {
	const [admin, { McpCallerError }, { orgAuditWriterFromRequest }] =
		await Promise.all([
			import('#worker/publish-offload/build-provider-admin.ts'),
			import('#worker/errors/caller-error.ts'),
			import('#worker/orgs/org-audit.ts'),
		])
	return { admin, McpCallerError, orgAuditWriterFromRequest }
}

/** A refusal the owner can act on comes back as `{ error }`; anything else throws. */
async function callerErrors<T>(
	McpCallerError: new (...args: Array<never>) => Error,
	run: () => Promise<T>,
): Promise<T | { error: string }> {
	try {
		return await run()
	} catch (error) {
		if (error instanceof McpCallerError) return { error: error.message }
		throw error
	}
}

/**
 * Null when the viewer is not an owner or build-providers is off, so the
 * settings panel stays hidden instead of showing an error.
 */
export const readBuildProviders = createServerFn({ method: 'GET' })
	.validator(z.object({ orgSlug }))
	.handler(async ({ data }) => {
		const [{ withWebsiteRead }, { admin, McpCallerError }, repo] =
			await Promise.all([
				import('./mutation-context.ts'),
				ownerContext(),
				import('#worker/package-registry/repo.ts'),
			])
		return withWebsiteRead({ scope: data }, async ({ env, user }) => {
			let orgId: string
			try {
				;({ orgId } = await admin.requireBuildProviderOwner({
					env,
					request: user.request,
				}))
			} catch (error) {
				if (error instanceof McpCallerError) return null
				throw error
			}
			const [bindings, packages] = await Promise.all([
				admin.listBuildProviderBindings(env.APP_DB, orgId),
				repo.listSavedPackagesByUserId(env.APP_DB, { userId: orgId }),
			])
			return {
				bindings,
				packages: packages.map((row) => ({
					id: row.id,
					name: row.name,
					hasApp: row.hasApp,
				})),
			}
		})
	})

export const reviewBuildProviderPackage = createServerFn({ method: 'POST' })
	.validator(z.object({ orgSlug, providerPackageId: packageId }))
	.handler(async ({ data }) => {
		const [{ withWebsiteRead }, { admin, McpCallerError }] = await Promise.all([
			import('./mutation-context.ts'),
			ownerContext(),
		])
		return withWebsiteRead({ scope: data }, ({ env, request, user }) =>
			callerErrors(McpCallerError, async () => {
				const { orgId } = await admin.requireBuildProviderOwner({
					env,
					request: user.request,
				})
				return admin.reviewBuildProvider({
					env,
					baseUrl: new URL(request.url).origin,
					orgId,
					providerPackageId: data.providerPackageId,
				})
			}),
		)
	})

export const bindBuildProviderPackage = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			orgSlug,
			providerPackageId: packageId,
			providerCommit: z.string().trim().min(1),
			targetPackageId: z.string().trim(),
			priority,
			approveExecutableBuilds: z.literal(true),
			expectedApprovalId: z
				.string()
				.regex(/^[a-f0-9]{32}$/)
				.nullable(),
		}),
	)
	.handler(async ({ data }) => {
		const [
			{ withWebsiteMutation },
			{ admin, McpCallerError, orgAuditWriterFromRequest },
		] = await Promise.all([import('./mutation-context.ts'), ownerContext()])
		return withWebsiteMutation({ scope: data }, ({ env, request, user }) =>
			callerErrors(McpCallerError, async () => {
				const owner = await admin.requireBuildProviderOwner({
					env,
					request: user.request,
				})
				return admin.bindBuildProvider({
					env,
					baseUrl: new URL(request.url).origin,
					audit: orgAuditWriterFromRequest(env, owner.request),
					orgId: owner.orgId,
					personId: owner.personId,
					providerPackageId: data.providerPackageId,
					providerCommit: data.providerCommit,
					targetPackageId: data.targetPackageId,
					priority: data.priority,
					approveExecutableBuilds: data.approveExecutableBuilds,
					expectedApprovalId: data.expectedApprovalId,
				})
			}),
		)
	})

export const unbindBuildProviderPackage = createServerFn({ method: 'POST' })
	.validator(
		// One row needs the approval the owner clicked; clearing a list has none.
		// MCP keeps its priority-only contract.
		z.union([
			z.object({
				orgSlug,
				targetPackageId: z.string().trim(),
				priority,
				approvalId: z.string().regex(/^[a-f0-9]{32}$/),
			}),
			z.object({
				orgSlug,
				targetPackageId: z.string().trim(),
				priority: z.null(),
				approvalId: z.null(),
			}),
		]),
	)
	.handler(async ({ data }) => {
		const [
			{ withWebsiteMutation },
			{ admin, McpCallerError, orgAuditWriterFromRequest },
		] = await Promise.all([import('./mutation-context.ts'), ownerContext()])
		return withWebsiteMutation({ scope: data }, ({ env, user }) =>
			callerErrors(McpCallerError, async () => {
				const owner = await admin.requireBuildProviderOwner({
					env,
					request: user.request,
				})
				return admin.unbindBuildProvider({
					db: env.APP_DB,
					audit: orgAuditWriterFromRequest(env, owner.request),
					orgId: owner.orgId,
					targetPackageId: data.targetPackageId,
					priority: data.priority,
					approvalId: data.approvalId,
				})
			}),
		)
	})
