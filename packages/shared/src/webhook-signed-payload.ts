export const webhookSignedPayloadValues = [
	'body',
	'timestamp.body',
	'url.form-sorted',
] as const

export type WebhookSignedPayload = (typeof webhookSignedPayloadValues)[number]
