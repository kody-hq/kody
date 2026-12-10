export const authuserParam = 'authuser'

export function stripAccountHint(url: URL) {
	return url.search
		.slice(1)
		.split('&')
		.filter((pair) => {
			const name = pair.split('=', 1)[0]
			return new URLSearchParams(`name=${name}`).get('name') !== authuserParam
		})
		.join('&')
}

export function withAccountHint(href: string, recipientUserId: string) {
	if (!/^[a-f0-9]{64}$/.test(recipientUserId)) return href
	const base = 'https://kody.invalid'
	const url = new URL(href, base)
	const clean = stripAccountHint(url)
	url.search = `${clean ? clean + '&' : ''}${authuserParam}=${recipientUserId}`
	return url.origin === base
		? `${url.pathname}${url.search}${url.hash}`
		: url.href
}
