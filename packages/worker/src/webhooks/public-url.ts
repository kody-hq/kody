/** The endpoint path up to (and without) the URL secret segment. */
export function buildWebhookEndpointPathPrefix(input: {
	username: string
	packageKodyId: string
	webhookName: string
}) {
	return `/@${encodeURIComponent(input.username)}/webhooks/${encodeURIComponent(input.packageKodyId)}/${encodeURIComponent(input.webhookName)}/`
}

export function buildWebhookEndpointUrl(input: {
	origin: string
	username: string
	packageKodyId: string
	webhookName: string
	urlSecret: string
}) {
	return new URL(
		`${buildWebhookEndpointPathPrefix(input)}${encodeURIComponent(input.urlSecret)}`,
		input.origin,
	).toString()
}
