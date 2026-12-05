import { credential } from 'kody:runtime'

export default async function check({ verifierUrl, nonce }) {
	const client = await credential('status-canary')
	const response = await client.fetch(verifierUrl, {
		method: 'POST',
		headers: { 'X-Canary-Nonce': nonce },
		redirect: 'error',
	})
	return response.ok ? response.text() : null
}
