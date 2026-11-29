import * as Result from 'effect/Result'
import { z } from 'zod'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'

export function vaultItemRefContext(ownerId: OwnerId, bindingId: string) {
	return `vault-item:${ownerId}:${bindingId}`
}

const vaultItemConfigSchema = z.strictObject({
	kind: z.literal('vault-item'),
	bindingId: z.string().min(1),
	providerId: z.string().min(1),
	encryptedRef: z.string().min(1),
})

export function readVaultItemConfig(raw: string | null) {
	if (!raw) return null
	return Result.getOrElse(
		Result.try(
			() => vaultItemConfigSchema.safeParse(JSON.parse(raw)).data ?? null,
		),
		() => null,
	)
}
