// effect-migration: needs packages/worker/src/app/package-app-origin.ts:dispatchPackageAppOriginRequest compose the timed custom-host lookup so first-party requests can reach CLI metadata
import { exports } from 'cloudflare:workers'
import { expect, test } from 'vitest'
import {
	cliClientIdMetadataPath,
	cliOAuthCallbackUrl,
} from './cli-client-metadata.ts'

async function workerFetch(request: Request) {
	return await exports.default.fetch(request)
}

test('worker serves CLI CIMD before the OAuth wrapper and reflects Origin for CORS', async () => {
	const documentUrl = `https://kody.codes${cliClientIdMetadataPath}`
	const response = await workerFetch(new Request(documentUrl))
	expect(response.status).toBe(200)
	expect(response.headers.get('Content-Type')).toBe('application/json')
	const body = (await response.json()) as {
		client_id: string
		redirect_uris: Array<string>
	}
	expect(body.client_id).toBe(documentUrl)
	expect(body.redirect_uris).toEqual([cliOAuthCallbackUrl])

	const first = await workerFetch(
		new Request(documentUrl, { headers: { Origin: 'https://as.example' } }),
	)
	expect(first.headers.get('Access-Control-Allow-Origin')).toBe(
		'https://as.example',
	)
	expect(first.headers.get('Vary')?.split(/\s*,\s*/)).toContain('Origin')
})
