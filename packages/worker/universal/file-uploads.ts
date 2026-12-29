import { z } from 'zod'
import { fileIdSchema, fileMediaTypeSchema, fileNameSchema } from './files.ts'

// Keep single-object copies within the R2 and S3 PUT limit. The inline API
// retains its independent bound because it returns JSON through an RPC.
export const managedUploadLimit = 5_000_000_000
export const uploadPartBytes = 8 * 1024 * 1024
export const uploadSpecSchema = z.object({
	fileId: fileIdSchema,
	writeId: fileIdSchema,
	bytes: z.number().int().min(1).max(managedUploadLimit),
	target: z.discriminatedUnion('kind', [
		z.object({
			kind: z.literal('create'),
			name: fileNameSchema,
			mediaType: fileMediaTypeSchema,
			parentId: fileIdSchema.optional(),
		}),
		z.object({ kind: z.literal('replace'), baseRevisionId: fileIdSchema }),
	]),
})
export type UploadSpec = z.infer<typeof uploadSpecSchema>
export function uploadPartSize(bytes: number, part: number) {
	if (
		!Number.isSafeInteger(part) ||
		part < 1 ||
		part > Math.ceil(bytes / uploadPartBytes)
	)
		return 0
	return Math.min(uploadPartBytes, bytes - (part - 1) * uploadPartBytes)
}
