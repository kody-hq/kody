import { credential } from 'kody:runtime'

// Set these before publishing. Never derive the destination from the app.
const builderRepo = 'YOUR-ACCOUNT/PRIVATE-BUILDER'
const siteId = 'YOUR-KODY-PACKAGE-ID'
const publicKey = 'BASE64-SPKI-PUBLIC-KEY'

// The Kody package loader invokes the default export.
// oxlint-disable-next-line import/no-default-export
export default async function buildProvider(job) {
	if (
		job.buildRequest?.version !== 1 ||
		job.buildRequest.commit !== job.commit ||
		job.buildRequest.assetDirectory !== job.assetDirectory ||
		job.buildRequest.packageId !== siteId ||
		job.packageId !== siteId ||
		job.assetDirectory !== 'dist' ||
		!/^[0-9a-f]{40}$/.test(job.commit)
	)
		throw new Error('Unexpected build request.')
	const { ticket, ...metadata } = job
	const request = JSON.stringify(metadata)
	const encoder = new globalThis.TextEncoder()
	const key = await globalThis.crypto.subtle.importKey(
		'spki',
		Uint8Array.from(globalThis.atob(publicKey), (c) => c.charCodeAt(0)),
		{ name: 'RSA-OAEP', hash: 'SHA-256' },
		false,
		['encrypt'],
	)
	// The dispatch event is visible to workflow readers. Bind the encrypted
	// ticket to the exact public metadata so a modified request fails to open.
	const sealed = await globalThis.crypto.subtle.encrypt(
		{ name: 'RSA-OAEP', label: encoder.encode(request) },
		key,
		encoder.encode(ticket),
	)
	const github = await credential('dispatch')
	const response = await github.fetch(
		'https://api.github.com/repos/' +
			builderRepo +
			'/actions/workflows/kody-build.yml/dispatches',
		{
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
				'User-Agent': 'kody-github-builder',
			},
			body: JSON.stringify({
				ref: 'main',
				inputs: {
					request,
					sealed: globalThis.btoa(
						String.fromCharCode(...new Uint8Array(sealed)),
					),
				},
			}),
		},
	)
	return { accepted: response.ok }
}
