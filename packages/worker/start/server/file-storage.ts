import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import {
	fileStorageConfigSchema,
	filePackQuantitySchema,
	fileStorageMigrationStatusSchema,
	fileStorageStatusSchema,
} from '#universal/file-storage.ts'
const scope = z.object({ orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/) })
export const readFileStorage = createServerFn({ method: 'GET' })
	.validator(scope)
	.handler(async ({ data }) => {
		const [
			{ withWebsiteRead },
			{ websiteCapabilityContext },
			{ getFileStorage },
		] = await Promise.all([
			import('./mutation-context.ts'),
			import('../../src/app/website-capability.ts'),
			import('../../src/files/storage-settings.ts'),
		])
		return withWebsiteRead({ scope: { orgSlug: data.orgSlug } }, (context) =>
			getFileStorage(websiteCapabilityContext(context)).then((result) =>
				fileStorageStatusSchema.parse(result),
			),
		)
	})
export const readFileStorageCredentials = createServerFn({ method: 'GET' })
	.validator(scope)
	.handler(async ({ data }) => {
		const [
			{ withWebsiteRead },
			{ websiteCapabilityContext },
			{ listFileStorageCredentialNames },
		] = await Promise.all([
			import('./mutation-context.ts'),
			import('../../src/app/website-capability.ts'),
			import('../../src/files/storage-settings.ts'),
		])
		return withWebsiteRead({ scope: { orgSlug: data.orgSlug } }, (context) =>
			listFileStorageCredentialNames(websiteCapabilityContext(context)),
		)
	})
export const setFileStorage = createServerFn({ method: 'POST' })
	.validator(
		scope.extend({ configuration: fileStorageConfigSchema.nullable() }),
	)
	.handler(async ({ data }) => {
		const [
			{ withWebsiteMutation },
			{ websiteCapabilityContext },
			{ configureFileStorage },
		] = await Promise.all([
			import('./mutation-context.ts'),
			import('../../src/app/website-capability.ts'),
			import('../../src/files/storage-settings.ts'),
		])
		return withWebsiteMutation(
			{ scope: { orgSlug: data.orgSlug } },
			(context) =>
				configureFileStorage(
					websiteCapabilityContext(context),
					data.configuration,
				).then((result) => fileStorageStatusSchema.parse(result)),
		)
	})
export const startFileStorageMigration = createServerFn({ method: 'POST' })
	.validator(scope)
	.handler(async ({ data }) => {
		const [
			{ withWebsiteMutation },
			{ websiteCapabilityContext },
			{ startFileStorageMigration: start },
		] = await Promise.all([
			import('./mutation-context.ts'),
			import('../../src/app/website-capability.ts'),
			import('../../src/files/storage-settings.ts'),
		])
		return withWebsiteMutation(
			{ scope: { orgSlug: data.orgSlug } },
			(context) =>
				start(websiteCapabilityContext(context)).then((result) =>
					fileStorageMigrationStatusSchema.parse(result),
				),
		)
	})

export const updateFileRetention = createServerFn({ method: 'POST' })
	.validator(scope.extend({ enabled: z.boolean() }))
	.handler(async ({ data }) => {
		const [
			{ withWebsiteMutation },
			{ websiteCapabilityContext },
			{ setFileRetention },
		] = await Promise.all([
			import('./mutation-context.ts'),
			import('../../src/app/website-capability.ts'),
			import('../../src/files/storage-settings.ts'),
		])
		return withWebsiteMutation(
			{ scope: { orgSlug: data.orgSlug } },
			(context) =>
				setFileRetention(websiteCapabilityContext(context), data.enabled).then(
					(status) => fileStorageStatusSchema.parse(status),
				),
		)
	})

export const readFileStoragePlan = createServerFn({ method: 'GET' })
	.validator(scope)
	.handler(async ({ data }) => {
		const [
			{ withWebsiteRead },
			{ websiteCapabilityContext },
			{ readStoragePlan },
		] = await Promise.all([
			import('./mutation-context.ts'),
			import('../../src/app/website-capability.ts'),
			import('../../src/billing/file-storage.ts'),
		])
		return withWebsiteRead({ scope: { orgSlug: data.orgSlug } }, (context) =>
			readStoragePlan(websiteCapabilityContext(context)),
		)
	})

async function storageResult<T>(operation: Promise<T>) {
	try {
		return { ok: true as const, value: await operation }
	} catch (error) {
		const { isMcpCallerError } = await import('#worker/errors/caller-error.ts')
		if (isMcpCallerError(error) && error instanceof Error)
			return { ok: false as const, message: error.message }
		throw error
	}
}

export const previewFileStorageChange = createServerFn({ method: 'POST' })
	.validator(
		scope.extend({
			quantity: filePackQuantitySchema,
			interval: z.enum(['month', 'year']).optional(),
		}),
	)
	.handler(async ({ data }) => {
		const [
			{ withWebsiteMutation },
			{ websiteCapabilityContext },
			{ quoteStorage },
		] = await Promise.all([
			import('./mutation-context.ts'),
			import('../../src/app/website-capability.ts'),
			import('../../src/billing/file-storage.ts'),
		])
		return withWebsiteMutation(
			{ scope: { orgSlug: data.orgSlug } },
			(context) =>
				storageResult(
					quoteStorage(
						websiteCapabilityContext(context),
						data.quantity,
						data.interval,
					),
				),
		)
	})

export const confirmFileStorageChange = createServerFn({ method: 'POST' })
	.validator(scope.extend({ token: z.string().min(1).max(4096) }))
	.handler(async ({ data }) => {
		const [
			{ withWebsiteMutation },
			{ websiteCapabilityContext },
			{ confirmStorage },
		] = await Promise.all([
			import('./mutation-context.ts'),
			import('../../src/app/website-capability.ts'),
			import('../../src/billing/file-storage.ts'),
		])
		return withWebsiteMutation(
			{ scope: { orgSlug: data.orgSlug } },
			(context) =>
				storageResult(
					confirmStorage(websiteCapabilityContext(context), data.token),
				),
		)
	})

export const fileStoragePaymentMethod = createServerFn({ method: 'POST' })
	.validator(scope)
	.handler(async ({ data }) => {
		const [
			{ withWebsiteMutation },
			{ websiteCapabilityContext },
			{ storagePaymentMethod },
		] = await Promise.all([
			import('./mutation-context.ts'),
			import('../../src/app/website-capability.ts'),
			import('../../src/billing/file-storage.ts'),
		])
		return withWebsiteMutation(
			{ scope: { orgSlug: data.orgSlug } },
			(context) =>
				storageResult(storagePaymentMethod(websiteCapabilityContext(context))),
		)
	})
