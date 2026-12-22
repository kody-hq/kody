import { z } from 'zod'

const grandfatheredInjectSchema = z.discriminatedUnion('kind', [
	z.object({
		kind: z.literal('header'),
		name: z.string().min(1),
		format: z.string().min(1),
	}),
	z.object({ kind: z.literal('query'), param: z.string().min(1) }),
])

export const grandfatheredCredentialBindingSchema = z.object({
	hosts: z.array(z.string().regex(/^[a-z0-9.-]+$/)).min(1),
	inject: grandfatheredInjectSchema,
})

export type GrandfatheredCredentialBinding = z.infer<
	typeof grandfatheredCredentialBindingSchema
>

export function readGrandfatheredBinding(json: string) {
	try {
		const parsed = grandfatheredCredentialBindingSchema.safeParse(
			JSON.parse(json),
		)
		return parsed.success ? parsed.data : null
	} catch {
		return null
	}
}

export function grandfatheredInjectionMatches(
	expected: GrandfatheredCredentialBinding['inject'],
	actual: unknown,
) {
	const parsed = grandfatheredInjectSchema.safeParse(actual)
	if (!parsed.success) return false
	const inject = parsed.data
	if (inject.kind === 'query')
		return expected.kind === 'query' && inject.param === expected.param
	return (
		expected.kind === 'header' &&
		inject.name.toLowerCase() === expected.name.toLowerCase() &&
		inject.format === expected.format
	)
}
