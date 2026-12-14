import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'

export const lockPackage = createServerFn({ method: 'POST' })
	.validator(z.object({ packageId: z.string().trim().min(1) }))
	.handler(async ({ data }) => {
		const [
			{ withWebsiteMutation },
			{ lockAccountPackage },
			{ setResponseStatus },
		] = await Promise.all([
			import('./mutation-context.ts'),
			import('../../src/app/account-package-publish-lock.ts'),
			import('@tanstack/react-start/server'),
		])
		return withWebsiteMutation({}, async (context) => {
			const result = await lockAccountPackage({ ...context, ...data })
			setResponseStatus(result.status)
			return result.data
		})
	})

export const unlockPackage = createServerFn({ method: 'POST' })
	.validator(z.object({ packageId: z.string().trim().min(1) }))
	.handler(async ({ data }) => {
		const [
			{ withWebsiteMutation },
			{ unlockAccountPackage },
			{ setResponseStatus },
		] = await Promise.all([
			import('./mutation-context.ts'),
			import('../../src/app/account-package-publish-lock.ts'),
			import('@tanstack/react-start/server'),
		])
		return withWebsiteMutation({}, async (context) => {
			const result = await unlockAccountPackage({ ...context, ...data })
			setResponseStatus(result.status)
			return result.data
		})
	})

export const approvePackagePublish = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			packageId: z.string().trim().min(1),
			commit: z.string(),
			target: z.enum(['head', 'pinned']),
		}),
	)
	.handler(async ({ data }) => {
		const [
			{ withWebsiteMutation },
			{ approveAccountPackagePublish },
			{ setResponseStatus },
		] = await Promise.all([
			import('./mutation-context.ts'),
			import('../../src/app/account-package-publish-lock.ts'),
			import('@tanstack/react-start/server'),
		])
		return withWebsiteMutation({}, async (context) => {
			const result = await approveAccountPackagePublish({
				...context,
				...data,
			})
			setResponseStatus(result.status)
			return result.data
		})
	})

/**
 * Read-only: authoring publish checks for the commit the approve-publish page
 * would promote. The page calls this before it enables Promote.
 */
export const checkPackagePublishCommit = createServerFn({ method: 'POST' })
	.validator(
		z.object({ packageId: z.string().trim().min(1), commit: z.string() }),
	)
	.handler(async ({ data }) => {
		const [
			{ withWebsiteRead },
			{ checkAccountPackagePublishCommit },
			{ setResponseStatus },
			{ allowReplicaReads },
		] = await Promise.all([
			import('./mutation-context.ts'),
			import('../../src/app/account-package-publish-lock.ts'),
			import('@tanstack/react-start/server'),
			import('../../src/d1-replica-reads.ts'),
		])
		// Only reads, and the page decides nothing from it without a later
		// mutation that rereads the primary.
		allowReplicaReads()
		return withWebsiteRead({}, async (context) => {
			const result = await checkAccountPackagePublishCommit({
				...context,
				...data,
			})
			setResponseStatus(result.status)
			return result.data
		})
	})

export const setPackageVisibility = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			packageId: z.string().trim().min(1),
			visibility: z.enum(['public', 'private']),
			confirmName: z.string(),
		}),
	)
	.handler(async ({ data }) => {
		const [
			{ withWebsiteMutation },
			{ setAccountPackageVisibility },
			{ setResponseStatus },
		] = await Promise.all([
			import('./mutation-context.ts'),
			import('../../src/app/account-package-visibility.ts'),
			import('@tanstack/react-start/server'),
		])
		return withWebsiteMutation(
			{
				guestCapability: {
					name: 'packageUpdate',
					args: { changes: { visibility: data.visibility } },
				},
			},
			async (context) => {
				const result = await setAccountPackageVisibility({
					...context,
					...data,
				})
				setResponseStatus(result.status)
				return result.data
			},
		)
	})

export const setPackageCodemodsOptOut = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			packageId: z.string().trim().min(1),
			optedOut: z.boolean(),
		}),
	)
	.handler(async ({ data }) => {
		const [
			{ withWebsiteMutation },
			{ setAccountPackageCodemodsOptOut },
			{ setResponseStatus },
		] = await Promise.all([
			import('./mutation-context.ts'),
			import('../../src/app/account-package-codemods-opt-out.ts'),
			import('@tanstack/react-start/server'),
		])
		return withWebsiteMutation({}, async (context) => {
			const result = await setAccountPackageCodemodsOptOut({
				...context,
				...data,
			})
			setResponseStatus(result.status)
			return result.data
		})
	})

export const setPackageRedirectToApp = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			packageId: z.string().trim().min(1),
			redirectPageToApp: z.boolean(),
		}),
	)
	.handler(async ({ data }) => {
		const [
			{ withWebsiteMutation },
			{ setAccountPackageRedirectToApp },
			{ setResponseStatus },
		] = await Promise.all([
			import('./mutation-context.ts'),
			import('../../src/app/account-package-redirect-to-app.ts'),
			import('@tanstack/react-start/server'),
		])
		return withWebsiteMutation({}, async (context) => {
			const result = await setAccountPackageRedirectToApp({
				...context,
				...data,
			})
			setResponseStatus(result.status)
			return result.data
		})
	})

export const setPackageInternetVisible = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			packageId: z.string().trim().min(1),
			internetVisible: z.boolean(),
			confirmName: z.string(),
		}),
	)
	.handler(async ({ data }) => {
		const [
			{ withWebsiteMutation },
			{ setAccountPackageInternetVisible },
			{ setResponseStatus },
		] = await Promise.all([
			import('./mutation-context.ts'),
			import('../../src/app/account-package-capability-approval.ts'),
			import('@tanstack/react-start/server'),
		])
		return withWebsiteMutation(
			{
				guestCapability: {
					name: 'packageUpdate',
					args: { changes: { internet_visible: data.internetVisible } },
				},
			},
			async (context) => {
				const result = await setAccountPackageInternetVisible({
					...context,
					...data,
				})
				setResponseStatus(result.status)
				return result.data
			},
		)
	})

export const approvePackageCapabilities = createServerFn({ method: 'POST' })
	.validator(
		z.strictObject({
			packageId: z.string().trim().min(1),
			fingerprint: z.string(),
		}),
	)
	.handler(async ({ data }) => {
		const [
			{ withWebsiteMutation },
			{ approveAccountPackageCapabilities },
			{ setResponseStatus },
		] = await Promise.all([
			import('./mutation-context.ts'),
			import('../../src/app/account-package-capability-approval.ts'),
			import('@tanstack/react-start/server'),
		])
		return withWebsiteMutation({}, async (context) => {
			const result = await approveAccountPackageCapabilities({
				...context,
				...data,
			})
			setResponseStatus(result.status)
			return result.data
		})
	})

export const approvePackageCapabilitiesAndGoPublic = createServerFn({
	method: 'POST',
})
	.validator(
		z.strictObject({
			packageId: z.string().trim().min(1),
			fingerprint: z.string(),
			requestId: z.string().trim().min(1),
		}),
	)
	.handler(async ({ data }) => {
		const [
			{ withWebsiteMutation },
			{ approveAccountPackageCapabilitiesAndGoPublic },
			{ setResponseStatus },
		] = await Promise.all([
			import('./mutation-context.ts'),
			import('../../src/app/account-package-capability-approval.ts'),
			import('@tanstack/react-start/server'),
		])
		return withWebsiteMutation(
			{ guestCapability: { name: 'communityPublish' } },
			async (context) => {
				const result = await approveAccountPackageCapabilitiesAndGoPublic({
					...context,
					...data,
				})
				setResponseStatus(result.status)
				return result.data
			},
		)
	})

export const approvePackageCredentialNeeds = createServerFn({ method: 'POST' })
	.validator(
		z.strictObject({
			packageId: z.string().trim().min(1),
			requestId: z.string(),
		}),
	)
	.handler(async ({ data }) => {
		const [
			{ withWebsiteMutation },
			{ approveAccountPackageCredentialNeeds },
			{ setResponseStatus },
		] = await Promise.all([
			import('./mutation-context.ts'),
			import('../../src/app/account-package-capability-approval.ts'),
			import('@tanstack/react-start/server'),
		])
		return withWebsiteMutation({}, async (context) => {
			const result = await approveAccountPackageCredentialNeeds({
				...context,
				...data,
			})
			setResponseStatus(result.status)
			return result.data
		})
	})

export const approvePackageWentPublic = createServerFn({ method: 'POST' })
	.validator(
		z.strictObject({
			packageId: z.string().trim().min(1),
			requestId: z.string(),
		}),
	)
	.handler(async ({ data }) => {
		const [
			{ withWebsiteMutation },
			{ approveAccountPackageWentPublic },
			{ setResponseStatus },
		] = await Promise.all([
			import('./mutation-context.ts'),
			import('../../src/app/account-package-capability-approval.ts'),
			import('@tanstack/react-start/server'),
		])
		return withWebsiteMutation(
			{ guestCapability: { name: 'communityPublish' } },
			async (context) => {
				const result = await approveAccountPackageWentPublic({
					...context,
					...data,
				})
				setResponseStatus(result.status)
				return result.data
			},
		)
	})

export const mergePackageMergeRequest = createServerFn({ method: 'POST' })
	.validator(
		z.strictObject({
			packageId: z.string().trim().min(1),
			requestId: z.string().trim().min(1),
			expectedHeadCommit: z.string().trim().min(1),
			expectedBaseCommit: z.string().trim().min(1),
			credentialNeedsApproved: z.boolean().optional(),
		}),
	)
	.handler(async ({ data }) => {
		const [
			{ withWebsiteMutation },
			{ mergePackageMergeRequest: merge },
			{ getSavedPackageByIdInAnyOrg },
			{ setResponseStatus },
		] = await Promise.all([
			import('./mutation-context.ts'),
			import('#worker/package-capabilities/package-merge-requests.ts'),
			import('../../src/package-registry/repo.ts'),
			import('@tanstack/react-start/server'),
		])
		return withWebsiteMutation({}, async (context) => {
			const savedPackage = await getSavedPackageByIdInAnyOrg(
				context.env.APP_DB,
				data.packageId,
			)
			if (!savedPackage) throw new Error('Package not found.')
			const result = await merge({
				env: context.env,
				packageId: data.packageId,
				requestId: data.requestId,
				ownerUserId: savedPackage.userId,
				mergerUserId: context.user.mcpUser.userId,
				via: 'website',
				expectedHeadCommit: data.expectedHeadCommit,
				expectedBaseCommit: data.expectedBaseCommit,
				credentialNeedsApproved: data.credentialNeedsApproved,
			})
			setResponseStatus(result.status === 'merged' ? 200 : 409)
			return result
		})
	})

export const rejectPackageMergeRequest = createServerFn({ method: 'POST' })
	.validator(
		z.strictObject({
			packageId: z.string().trim().min(1),
			requestId: z.string().trim().min(1),
			reason: z.string().max(200).optional(),
		}),
	)
	.handler(async ({ data }) => {
		const [
			{ withWebsiteMutation },
			{ rejectPackageMergeRequest: reject },
			{ getSavedPackageByIdInAnyOrg },
			{ setResponseStatus },
		] = await Promise.all([
			import('./mutation-context.ts'),
			import('#worker/package-capabilities/package-merge-requests.ts'),
			import('../../src/package-registry/repo.ts'),
			import('@tanstack/react-start/server'),
		])
		return withWebsiteMutation({}, async (context) => {
			const savedPackage = await getSavedPackageByIdInAnyOrg(
				context.env.APP_DB,
				data.packageId,
			)
			if (!savedPackage) throw new Error('Package not found.')
			const result = await reject({
				env: context.env,
				ownerUserId: savedPackage.userId,
				packageId: data.packageId,
				actorUserId: context.user.mcpUser.userId,
				requestId: data.requestId,
				reason: data.reason,
			})
			setResponseStatus(200)
			return result
		})
	})

export const updatePackageMergeRequestDescription = createServerFn({
	method: 'POST',
})
	.validator(
		z.strictObject({
			packageId: z.string().trim().min(1),
			requestId: z.string().trim().min(1),
			description: z.string().max(20_000),
		}),
	)
	.handler(async ({ data }) => {
		const [
			{ withWebsiteMutation },
			{ getPackageMergeRequestForPackage, updatePackageMergeRequest },
			{ getSavedPackageByIdInAnyOrg },
		] = await Promise.all([
			import('./mutation-context.ts'),
			import('#worker/package-capabilities/package-merge-requests.ts'),
			import('../../src/package-registry/repo.ts'),
		])
		return withWebsiteMutation({}, async (context) => {
			const savedPackage = await getSavedPackageByIdInAnyOrg(
				context.env.APP_DB,
				data.packageId,
			)
			if (!savedPackage) throw new Error('Package not found.')
			const current = await getPackageMergeRequestForPackage({
				env: context.env,
				ownerUserId: savedPackage.userId,
				packageId: data.packageId,
				actorUserId: context.user.mcpUser.userId,
				requestId: data.requestId,
			})
			if (!current.canEditDescription) {
				throw new Error('You cannot edit this merge request.')
			}
			return await updatePackageMergeRequest({
				env: context.env,
				ownerUserId: savedPackage.userId,
				packageId: data.packageId,
				actorUserId: context.user.mcpUser.userId,
				requestId: data.requestId,
				title: current.title,
				description: data.description,
			})
		})
	})

export const openPackageMergeRequestFromWebsite = createServerFn({
	method: 'POST',
})
	.validator(
		z.strictObject({
			packageId: z.string().trim().min(1),
			branch: z.string().trim().min(1),
			title: z.string().trim().min(1).max(200),
			description: z.string().max(20_000).optional(),
		}),
	)
	.handler(async ({ data }) => {
		const [
			{ withWebsiteMutation },
			{ openPackageMergeRequest: open },
			{ getSavedPackageByIdInAnyOrg },
			{ setResponseStatus },
		] = await Promise.all([
			import('./mutation-context.ts'),
			import('#worker/package-capabilities/package-merge-requests.ts'),
			import('../../src/package-registry/repo.ts'),
			import('@tanstack/react-start/server'),
		])
		return withWebsiteMutation({}, async (context) => {
			const savedPackage = await getSavedPackageByIdInAnyOrg(
				context.env.APP_DB,
				data.packageId,
			)
			if (!savedPackage) throw new Error('Package not found.')
			const request = await open({
				env: context.env,
				ownerUserId: savedPackage.userId,
				packageId: savedPackage.id,
				actorUserId: context.user.mcpUser.userId,
				branch: data.branch,
				title: data.title,
				description: data.description,
			})
			setResponseStatus(201)
			return request
		})
	})

export const deletePackage = createServerFn({ method: 'POST' })
	.validator(
		z.object({ packageId: z.string().trim().min(1), confirmName: z.string() }),
	)
	.handler(async ({ data }) => {
		const [
			{ withWebsiteMutation },
			{ deleteAccountPackage },
			{ setResponseStatus },
		] = await Promise.all([
			import('./mutation-context.ts'),
			import('../../src/app/account-package-delete.ts'),
			import('@tanstack/react-start/server'),
		])
		return withWebsiteMutation({}, async (context) => {
			const result = await deleteAccountPackage({ ...context, ...data })
			setResponseStatus(result.status)
			return result.data
		})
	})

export const adoptPackageFork = createServerFn({ method: 'POST' })
	.validator(
		z.object({ packageId: z.string().trim().min(1), reviewNote: z.string() }),
	)
	.handler(async ({ data }) => {
		const [
			{ withWebsiteMutation },
			{ adoptAccountPackageFork },
			{ setResponseStatus },
		] = await Promise.all([
			import('./mutation-context.ts'),
			import('../../src/app/account-package-adopt.ts'),
			import('@tanstack/react-start/server'),
		])
		return withWebsiteMutation({}, async (context) => {
			const result = await adoptAccountPackageFork({ ...context, ...data })
			setResponseStatus(result.status)
			return result.data
		})
	})
