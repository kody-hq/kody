import { expect, test, vi } from 'vitest'
import { fetchLinkPreviewTitle } from './link-preview.ts'

test('fetches a public page title without credentials or redirects', async () => {
	const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
		new Response(
			'<title>Fallback</title><meta property="og:title" content="Research &amp; Development &amp;amp;">',
			{
				headers: { 'content-type': 'text/html' },
			},
		),
	)
	try {
		await expect(
			fetchLinkPreviewTitle('https://example.com/plan#details'),
		).resolves.toBe('Research & Development &amp;')
		expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
			new URL('https://example.com/plan'),
			expect.objectContaining({
				redirect: 'manual',
				headers: { accept: 'text/html' },
			}),
		)
		await expect(
			fetchLinkPreviewTitle('https://localhost/plan'),
		).resolves.toBeNull()
		await expect(
			fetchLinkPreviewTitle('https://name:password@example.com/plan'),
		).resolves.toBeNull()
		expect(fetchMock).toHaveBeenCalledTimes(1)
		fetchMock.mockResolvedValueOnce(
			Response.redirect('https://example.com/other'),
		)
		await expect(
			fetchLinkPreviewTitle('https://example.com/plan'),
		).resolves.toBeNull()
		expect(fetchMock).toHaveBeenCalledTimes(2)
	} finally {
		fetchMock.mockRestore()
	}
})

test('an explicit Files lookup still supports a public custom HTTPS port', async () => {
	const url = 'https://example.com:8443/guide'
	using upstream = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
		new Response('<title>Guide 101</title>', {
			headers: { 'content-type': 'text/html' },
		}),
	)
	await expect(fetchLinkPreviewTitle(url)).resolves.toBe('Guide 101')
	expect(upstream).toHaveBeenCalledExactlyOnceWith(
		new URL(url),
		expect.objectContaining({ redirect: 'manual' }),
	)
})

test('Files keeps the HTML title fallback and stops reading long pages before later metadata', async () => {
	const cancel = vi.fn()
	const body = new ReadableStream<Uint8Array>({
		start(controller) {
			controller.enqueue(
				new TextEncoder().encode(
					'<meta name="twitter:title" content="Only for cards"><title> A &amp;\n B </title>' +
						' '.repeat(128 * 1024) +
						'<meta property="og:title" content="Too late">',
				),
			)
		},
		cancel,
	})
	using fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
		new Response(body, {
			headers: { 'content-type': 'Text/HTML; charset=utf-8' },
		}),
	)
	await expect(fetchLinkPreviewTitle('https://example.com/long')).resolves.toBe(
		'A & B',
	)
	expect(fetchMock).toHaveBeenCalledOnce()
	expect(cancel).toHaveBeenCalledOnce()
})

test('Files discards non-HTML bodies even when the type starts with text/html', async () => {
	const cancel = vi.fn()
	using fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
		new Response(new ReadableStream<Uint8Array>({ cancel }), {
			headers: { 'content-type': 'text/html+other' },
		}),
	)
	await expect(
		fetchLinkPreviewTitle('https://example.com/other'),
	).resolves.toBeNull()
	expect(fetchMock).toHaveBeenCalledOnce()
	expect(cancel).toHaveBeenCalledOnce()
})
