import {
	WebsiteAuthenticationError,
	withWebsiteRead,
} from './mutation-context.ts'

export function desktopAlertSocket({ request }: { request: Request }) {
	const url = new URL(request.url)
	const [protocol, device] =
		request.headers.get('Sec-WebSocket-Protocol')?.split(/,\s*/) ?? []
	if (protocol !== 'kody-alerts' || !device || device.length !== 36)
		return new Response(null, { status: 403 })
	if (
		request.headers.get('Origin') !== url.origin ||
		request.headers.get('Upgrade')?.toLowerCase() !== 'websocket'
	)
		return new Response(null, { status: 403 })
	return withWebsiteRead({}, async ({ env, user }) => {
		const person = user.mcpUser.userId
		if (url.searchParams.get('person') !== person)
			return new Response(null, { status: 403 })
		return env.DESKTOP_ALERTS.getByName(person).fetch('https://alerts/socket', {
			headers: { Upgrade: 'websocket', 'X-Alert-Device': device },
		})
	}).catch((error: unknown) => {
		if (error instanceof WebsiteAuthenticationError)
			return new Response(null, { status: 401 })
		throw error
	})
}
