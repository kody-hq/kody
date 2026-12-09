import {
	cliClientIdMetadataPath,
	cliClientName,
} from '#worker/cli-client-metadata.ts'
import type { OAuthAuthorizeClientVerification } from '#universal/loader-data.ts'

const officialCliLabel = 'Kody CLI'
const unverifiedClientLabel = 'Unverified app'

/**
 * Names only Kody's own clients may present. Compared after folding case,
 * compatibility forms and every non-alphanumeric character, so `Kody CLI`,
 * `kody-cli` and `＠KodyCodes/CLI` all match.
 *
 * Permanent: dynamic registration is anonymous, so a self-chosen name must
 * never pass for a first-party app.
 */
const reservedClientNameKeys = new Set([
	'kody',
	'kodycli',
	'kodyapp',
	'kodyofficial',
	'kodycodes',
	'kodycodescli',
	'officialkody',
	'officialkodycli',
])

function clientNameKey(name: string) {
	return name
		.normalize('NFKC')
		.toLowerCase()
		.replace(/[^a-z0-9]/g, '')
}

export function isReservedKodyClientName(name: unknown) {
	if (typeof name !== 'string') return false
	const key = clientNameKey(name)
	return (
		reservedClientNameKeys.has(key) ||
		key.startsWith('kodycodes') ||
		key.startsWith('kodycli')
	)
}

/**
 * RFC 7591 metadata fields that name the client: `client_name` and its
 * language-tagged variants (`client_name#ja`).
 */
export function findReservedClientNameField(metadata: unknown) {
	if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata))
		return null
	for (const [key, value] of Object.entries(metadata)) {
		if (key !== 'client_name' && !key.startsWith('client_name#')) continue
		if (isReservedKodyClientName(value)) return key
	}
	return null
}

export function officialCliClientId(origin: string) {
	return `${new URL(origin).origin}${cliClientIdMetadataPath}`
}

function metadataDocumentHost(clientId: string) {
	try {
		const url = new URL(clientId)
		return url.protocol === 'https:' && url.pathname !== '/'
			? url.hostname
			: null
	} catch {
		return null
	}
}

/**
 * What the consent screen may claim about an OAuth client. Only the official
 * CLI's Client ID Metadata Document URL on this origin is Kody; another
 * HTTPS client_id proves its host served the document; a dynamically
 * registered client proves nothing, so its self-chosen name never borrows a
 * Kody name.
 */
export function describeOAuthClientForConsent(input: {
	clientId: string
	clientName: string | null | undefined
	origin: string
}): {
	name: string
	verification: OAuthAuthorizeClientVerification
	host: string | null
} {
	if (input.clientId === officialCliClientId(input.origin)) {
		return { name: officialCliLabel, verification: 'kody', host: null }
	}
	const host = metadataDocumentHost(input.clientId)
	const verification = host ? 'domain' : 'unverified'
	const rawName = input.clientName?.trim() || null
	const name =
		rawName && rawName !== cliClientName && !isReservedKodyClientName(rawName)
			? rawName
			: (host ?? unverifiedClientLabel)
	return { name, verification, host }
}

const registrationBodyLimitBytes = 1024 * 1024

async function readTextWithLimit(request: Request, limit: number) {
	if (!request.body) return ''
	const reader = request.body.getReader()
	const chunks: Array<Uint8Array> = []
	let size = 0
	for (;;) {
		const { done, value } = await reader.read()
		if (done) break
		size += value.byteLength
		if (size > limit) {
			// Cancel failure only means the stream already closed; the caller 413s.
			await reader.cancel().catch(() => {})
			return null
		}
		chunks.push(value)
	}
	const bytes = new Uint8Array(size)
	let offset = 0
	for (const chunk of chunks) {
		bytes.set(chunk, offset)
		offset += chunk.byteLength
	}
	return new TextDecoder().decode(bytes)
}

function registrationErrorResponse(
	request: Request,
	status: number,
	error: string,
	description: string,
) {
	const headers = new Headers({
		'Cache-Control': 'no-store',
		'Content-Type': 'application/json',
	})
	const origin = request.headers.get('Origin')
	if (origin) {
		headers.set('Access-Control-Allow-Origin', origin)
		headers.set('Vary', 'Origin')
	}
	return new Response(
		JSON.stringify({ error, error_description: description }),
		{ status, headers },
	)
}

/**
 * Screens anonymous RFC 7591 registration before the OAuth provider stores
 * it: a dynamically registered client may not call itself a Kody app. Returns
 * the request to hand to the provider (body re-attached) or a rejection.
 */
export async function screenOAuthClientRegistration(
	request: Request,
): Promise<{ request: Request } | { response: Response }> {
	const declaredLength = Number.parseInt(
		request.headers.get('Content-Length') || '0',
		10,
	)
	// The provider answers oversized declared bodies itself without reading.
	if (declaredLength > registrationBodyLimitBytes) return { request }
	const text = await readTextWithLimit(request, registrationBodyLimitBytes)
	if (text === null) {
		return {
			response: registrationErrorResponse(
				request,
				413,
				'invalid_request',
				'Request payload too large, must be under 1 MiB',
			),
		}
	}
	let metadata: unknown = null
	try {
		metadata = JSON.parse(text)
	} catch {
		// The provider reports invalid JSON with its own error shape.
	}
	const reservedField = findReservedClientNameField(metadata)
	if (reservedField) {
		return {
			response: registrationErrorResponse(
				request,
				400,
				'invalid_client_metadata',
				`${reservedField} is reserved for Kody's own apps. Choose a name for your app.`,
			),
		}
	}
	return {
		request: new Request(request, { method: request.method, body: text }),
	}
}
