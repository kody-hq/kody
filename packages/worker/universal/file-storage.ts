import { z } from 'zod'

export const filePackBytes = 100_000_000_000
export const filePackPriceCents = { month: 1000, year: 12000 } as const
export const maxFilePacks = 100
export const filePackQuantitySchema = z.number().int().min(0).max(maxFilePacks)

export const fileStorageQuotaError =
	'This workspace has reached its included file storage limit.'
// A single upload can exceed the remaining space before the meter is full.
export const fileStorageQuotaNotice =
	'There isn’t enough space to save this file.'
export const fileStorageUsageSchema = z.object({
	includedBytes: z.number().int().nonnegative(),
	usedBytes: z.number().int().nonnegative().nullable(),
	external: z.boolean(),
})

export const fileStorageConfigSchema = z.object({
	id: z.string().uuid(),
	endpoint: z.string().url().max(300),
	bucket: z
		.string()
		.min(3)
		.max(63)
		.regex(/^[a-z0-9][a-z0-9.-]*[a-z0-9]$/),
	region: z.string().min(1).max(64).default('auto'),
	credentialName: z.string().min(1).max(200),
	authorizedBy: z.string().optional(),
	credentialId: z.string().optional(),
})
export type FileStorageConfig = z.infer<typeof fileStorageConfigSchema>
const fileStorageIncludedSummarySchema = z.object({
	revisionCount: z.number().int().nonnegative(),
	bytes: z.number().int().nonnegative(),
})
const fileStorageMigrationFailureSchema = z.object({
	fileId: z.string(),
	revisionId: z.string(),
	error: z.string(),
})
export const fileStorageMigrationStatusSchema = z.object({
	state: z.enum(['idle', 'running', 'completed', 'failed']),
	targetStorageId: z.string().uuid().nullable(),
	totalRevisions: z.number().int().nonnegative(),
	migratedRevisions: z.number().int().nonnegative(),
	failedRevisions: z.number().int().nonnegative(),
	totalBytes: z.number().int().nonnegative(),
	migratedBytes: z.number().int().nonnegative(),
	remainingRevisions: z.number().int().nonnegative(),
	remainingBytes: z.number().int().nonnegative(),
	startedAt: z.string().nullable(),
	updatedAt: z.string().nullable(),
	completedAt: z.string().nullable(),
	lastError: z.string().nullable(),
	failures: z.array(fileStorageMigrationFailureSchema),
})
export type FileStorageMigrationStatus = z.infer<
	typeof fileStorageMigrationStatusSchema
>
export const fileStorageStatusSchema = z.object({
	automaticCleanup: z.boolean().default(false),
	active: fileStorageConfigSchema.nullable(),
	providers: z.array(fileStorageConfigSchema),
	includedStorage: fileStorageIncludedSummarySchema,
	migration: fileStorageMigrationStatusSchema.nullable(),
})
