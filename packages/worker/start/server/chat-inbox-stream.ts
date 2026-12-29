import {
	WebsiteAuthenticationError,
	withWebsiteRead,
} from './mutation-context.ts'

export function inboxSocket({ request }: { request: Request }) {
	const url = new URL(request.url)
	if (
		request.headers.get('Origin') !== url.origin ||
		request.headers.get('Upgrade')?.toLowerCase() !== 'websocket'
	)
		return new Response(null, { status: 403 })
	return withWebsiteRead({}, async ({ env, user }) => {
		const person = user.mcpUser.userId
		if (url.searchParams.get('person') !== person)
			return new Response(null, { status: 403 })
		return env.DESKTOP_ALERTS.getByName(person).fetch('https://alerts/inbox', {
			headers: { Upgrade: 'websocket' },
		})
	}).catch((error: unknown) => {
		if (error instanceof WebsiteAuthenticationError)
			return new Response(null, { status: 401 })
		throw error
	})
}
