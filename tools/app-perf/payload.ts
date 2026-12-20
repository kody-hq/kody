import { writeFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { brotliCompressSync, constants, gzipSync } from 'node:zlib'
import { chromium, type Response } from 'playwright'
import { playwrightCookiesFromHeader } from '../control-kody/browse.ts'

// Compress each response separately. Combining files before compression would
// overstate the savings from common CSS declarations and module imports.
function size(content: Buffer) {
	return {
		bytes: content.length,
		gzip: gzipSync(content, { level: 6 }).length,
		br: brotliCompressSync(content, {
			params: { [constants.BROTLI_PARAM_QUALITY]: 6 },
		}).length,
	}
}

type Size = ReturnType<typeof size>

function sum(sizes: Iterable<Size>) {
	const total = { bytes: 0, gzip: 0, br: 0 }
	for (const entry of sizes) {
		total.bytes += entry.bytes
		total.gzip += entry.gzip
		total.br += entry.br
	}
	return total
}

export async function sampleDocument(url: URL, cookie?: string) {
	const samples = []
	for (let index = 0; index < 5; index++) {
		const response = await fetch(url, {
			headers: { accept: 'text/html', ...(cookie && { cookie }) },
			redirect: 'error',
		})
		if (
			(!response.ok && response.status !== 404) ||
			!response.headers.get('content-type')?.includes('text/html') ||
			(samples.length && response.status !== samples[0]?.status)
		) {
			throw new Error(
				`Unexpected document for ${url.pathname} (HTTP ${response.status})`,
			)
		}
		const content = Buffer.from(await response.arrayBuffer())
		samples.push({
			status: response.status,
			html: size(content),
			styleTags: content.toString().match(/<style\b/gi)?.length ?? 0,
		})
	}
	samples.sort((a, b) => a.html.gzip - b.html.gzip)
	return {
		...samples[2]!,
		samplesGzip: samples.map((sample) => sample.html.gzip),
	}
}

export async function runPayload(
	argv: Array<string>,
	{ origin, readCookie }: { origin: string; readCookie: () => Promise<string> },
) {
	const { values, positionals } = parseArgs({
		args: argv,
		allowPositionals: true,
		options: { out: { type: 'string' }, 'signed-in': { type: 'boolean' } },
	})
	if (!positionals.length) throw new Error('Provide at least one route.')
	const routes = positionals.map((path) => {
		const url = new URL(path, origin)
		if (url.origin !== origin)
			throw new Error(`Expected a same-origin route, got ${path}`)
		return { path, url }
	})
	const cookie = values['signed-in'] ? await readCookie() : undefined
	const browser = await chromium.launch()
	try {
		const results = []
		// Cache only the size of immutable assets. Each page starts with an
		// empty browser cache and the requested login state.
		const built = new Map<string, Size>()
		for (const { path, url } of routes) {
			const documentSample = await sampleDocument(url, cookie)
			const page = await browser.newPage({
				viewport: { width: 1440, height: 900 },
				colorScheme: 'light',
				reducedMotion: 'reduce',
				serviceWorkers: 'block',
			})
			if (cookie)
				await page
					.context()
					.addCookies(playwrightCookiesFromHeader(cookie, origin))
			await page.route('**/*', (route) =>
				new URL(route.request().url()).origin === origin
					? route.continue()
					: route.abort(),
			)
			const files = new Map<string, Response>()
			const errors: Array<string> = []
			page.on('pageerror', (error) => errors.push(error.message))
			page.on('response', (response) => {
				const resource = new URL(response.url())
				if (resource.origin !== origin) return
				if (!response.ok() && response.url() !== url.href) {
					errors.push(`${response.status()} ${resource.pathname}`)
				}
				if (/\.(js|css)$/.test(resource.pathname)) {
					files.set(resource.pathname + resource.search, response)
				}
			})
			const navigation = await page.goto(url.href, {
				waitUntil: 'domcontentloaded',
			})
			if (
				navigation?.status() !== documentSample.status ||
				page.url() !== url.href
			) {
				throw new Error(`Inconsistent document response for ${path}`)
			}
			await page.waitForFunction(
				() => document.documentElement.dataset.hydrated === 'true',
			)
			await page.waitForLoadState('networkidle')
			const js: Array<Size> = []
			const stylesheets: Record<string, Size> = {}
			for (const [file, response] of files) {
				const asset = built.get(file) ?? size(await response.body())
				if (file.startsWith('/assets/')) built.set(file, asset)
				if (new URL(response.url()).pathname.endsWith('.js')) js.push(asset)
				else stylesheets[file] = asset
			}
			await page.close()
			const css = sum(Object.values(stylesheets))
			const scripts = sum(js)
			const cold = sum([documentSample.html, css, scripts])
			results.push({
				path,
				...documentSample,
				scripts,
				jsCount: js.length,
				css,
				stylesheets,
				cold,
				errors,
			})
			console.log(
				`${path}  ${cold.gzip} B gzip (HTML ${documentSample.html.gzip}, CSS ${css.gzip}, JS ${scripts.gzip})`,
			)
			for (const error of errors) console.warn(`${path}: ${error}`)
		}
		if (values.out)
			await writeFile(values.out, JSON.stringify(results, null, 2) + '\n')
	} finally {
		await browser.close()
	}
}
