import {
	BoundedBodyTooLargeError,
	readBoundedBody,
} from '#mcp/capabilities/integrations/read-bounded-body.ts'
import { verifyRestoreSignature } from '@kody-internal/shared/dr-restore-signature.ts'
import { handleDrRestoreRequest } from './dr-restore.ts'
import { handleMailboxImportRequest } from './mailbox-import-maintenance.ts'

type RestoreEnv = Env & { RESTORE_SIGNING_KEY: string; RESTORE_AUDIT: R2Bucket }
const handlers = new Map([
	['/stores', handleDrRestoreRequest],
	['/mailbox', handleMailboxImportRequest],
])

async function dispatch(request: Request, env: RestoreEnv) {
	const url = new URL(request.url)
	const handler = handlers.get(url.pathname)
	if (!handler || url.search || request.method !== 'POST')
		return new Response(null, { status: 404 })
	if (!request.headers.has('x-dr-signature'))
		return new Response(null, { status: 403 })
	let body: string
	try {
		body = await readBoundedBody(
			new Response(request.body, { headers: request.headers }),
			256 * 1024,
		)
	} catch (error) {
		if (error instanceof BoundedBodyTooLargeError)
			return new Response(null, { status: 413 })
		throw error
	}
	const nonce = await verifyRestoreSignature(
		request,
		env.RESTORE_SIGNING_KEY,
		body,
	)
	if (!nonce) return new Response(null, { status: 403 })
	// Strongly consistent conditional create consumes this signed request once.
	const accepted = await env.RESTORE_AUDIT.put(
		'requests/' + nonce,
		JSON.stringify({ path: url.pathname, at: new Date().toISOString() }),
		{ onlyIf: { etagDoesNotMatch: '*' } },
	)
	if (!accepted) return new Response(null, { status: 409 })
	// The maintenance helpers also check a local bearer and use it to sign
	// Mailbox cursors. Never forward caller headers or send this key over HTTP.
	return handler(
		new Request(request.url, {
			method: 'POST',
			body,
			headers: { authorization: 'Bearer ' + env.DR_RESTORE_SECRET },
		}),
		env,
	)
}

// oxlint-disable-next-line import/no-default-export -- Cloudflare Worker entrypoint.
export default {
	async fetch(request: Request, env: RestoreEnv) {
		const path = new URL(request.url).pathname
		const operation = handlers.has(path) ? path : 'unknown'
		const id = crypto.randomUUID()
		console.log(JSON.stringify({ event: 'dr-restore-attempt', id, operation }))
		let status = 500
		try {
			const response = await dispatch(request, env)
			status = response.status
			return response
		} finally {
			console.log(
				JSON.stringify({ event: 'dr-restore-result', id, operation, status }),
			)
		}
	},
}
