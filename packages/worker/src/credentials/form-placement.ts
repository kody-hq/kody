import { z } from 'zod'
import { readBoundedBodyBytes } from '#mcp/capabilities/integrations/read-bounded-body.ts'
import {
	approvedBodyEndpoints,
	bodyFieldNameSchema,
	bodyPlacementTarget,
	maxCredentialBodyBytes,
} from './body-placement.ts'
import { CredentialRequestRefusedError } from './credential-request.ts'

const safeFormFieldPattern = /^[^"\p{Cc}]+$/u
const formField = bodyFieldNameSchema.regex(safeFormFieldPattern)

export const formPlacementSchema = z
	.strictObject({
		kind: z.literal('body'),
		...bodyPlacementTarget,
		mediaType: z.enum([
			'application/x-www-form-urlencoded',
			'multipart/form-data',
		]),
		fields: z.array(formField).min(1).max(16),
		selectors: z
			.array(
				z.strictObject({
					field: formField,
					value: z
						.string()
						.max(1000)
						.regex(/^[^\r\n]*$/u),
				}),
			)
			.max(16)
			.default([]),
	})
	.superRefine((profile, ctx) => {
		if (approvedBodyEndpoints(profile).length === 0) {
			ctx.addIssue({
				code: 'custom',
				message: 'Specify either endpoint or endpoints, but not both.',
			})
		}
		const names = [
			...profile.fields,
			...profile.selectors.map(({ field }) => field),
		]
		if (new Set(names).size !== names.length) {
			ctx.addIssue({
				code: 'custom',
				message: 'Placed fields and resource selectors must be distinct.',
			})
		}
	})

function refuse(message: string): never {
	throw new CredentialRequestRefusedError('invalid_request', message)
}

export async function prepareFormPlacement(
	profile: z.infer<typeof formPlacementSchema>,
	request: Request,
) {
	const contentType = request.headers.get('content-type') ?? ''
	const multipart = profile.mediaType === 'multipart/form-data'
	const matchesMediaType = multipart
		? /^multipart\/form-data\s*;\s*boundary=(?:"[0-9A-Za-z'()+_,./:=? -]{1,70}"|[0-9A-Za-z'+_.-]{1,70})$/i.test(
				contentType,
			)
		: /^application\/x-www-form-urlencoded(?:\s*;\s*charset\s*=\s*utf-8)?$/i.test(
				contentType,
			)
	if (
		!approvedBodyEndpoints(profile).includes(request.url) ||
		request.method !== profile.method ||
		!matchesMediaType ||
		request.headers.has('content-encoding') ||
		!request.body
	) {
		refuse(
			'This request does not match the approved credential placement endpoint, method, and media type.',
		)
	}
	let body: FormData | URLSearchParams
	try {
		const incoming = new Response(request.body, { headers: request.headers })
		const bytes = await readBoundedBodyBytes(incoming, maxCredentialBodyBytes)
		body = multipart
			? await new Response(new Uint8Array(bytes), {
					headers: { 'content-type': contentType },
				}).formData()
			: new URLSearchParams(
					new TextDecoder('utf-8', { fatal: true }).decode(bytes),
				)
	} catch {
		refuse(
			'The credential placement requires a valid form body within the size limit.',
		)
	}
	if (multipart) {
		for (const name of body.keys()) {
			if (!safeFormFieldPattern.test(name))
				refuse(
					'The credential placement form contains an unsupported field name.',
				)
		}
	}
	if (profile.fields.some((name) => body.has(name)))
		refuse('Omit the placed fields from the form body.')
	for (const { field, value } of profile.selectors) {
		const values = body.getAll(field)
		if (values.length !== 1 || values[0] !== value)
			refuse(
				'The request does not match the approved credential placement resource.',
			)
	}
	return (value: string) => {
		if (multipart && /\r|\n/u.test(value))
			refuse('The credential value is not valid for multipart field placement.')
		let filledBody = body
		if (body instanceof FormData) {
			const ordered = new FormData()
			let pendingFields = profile.fields
			for (const [name, entry] of body) {
				if (typeof entry !== 'string' && pendingFields.length > 0) {
					for (const field of pendingFields) ordered.append(field, value)
					pendingFields = []
				}
				ordered.append(name, entry)
			}
			for (const field of pendingFields) ordered.append(field, value)
			filledBody = ordered
		} else {
			for (const name of profile.fields) body.append(name, value)
		}
		return { body: filledBody, sealed: false, substitutedValues: [value] }
	}
}
