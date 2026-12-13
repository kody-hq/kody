import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import type { Plugin } from 'vite'
import {
	publishBuilderArtifactPath,
	publishBuilderDiscoveryPath,
} from '../packages/shared/src/publish-builder-artifact.ts'
import { buildPublishBuilder } from './build-publish-builder.mjs'

export const publishBuilderDigestDefine = '__KODY_PUBLISH_BUILDER_DIGEST__'

async function packPublishBuilder(directory: string) {
	const entry = (
		await readFile(join(directory, 'publish-builder.js'))
	).toString('base64')
	const wasmDir = join(directory, 'publish-builder-wasm')
	const names = (await readdir(wasmDir)).sort()
	const wasm = await Promise.all(
		names.map(async (name) => [
			name,
			(await readFile(join(wasmDir, name))).toString('base64'),
		]),
	)
	return gzipSync(JSON.stringify({ entry, wasm: Object.fromEntries(wasm) }))
}

export async function buildServedPublishBuilder() {
	const directory = await mkdtemp(join(tmpdir(), 'kody-served-builder-'))
	try {
		await buildPublishBuilder({ outDir: directory })
		const bytes = await packPublishBuilder(directory)
		const digest = createHash('sha256').update(bytes).digest('hex')
		return { bytes, digest }
	} finally {
		await rm(directory, { recursive: true, force: true })
	}
}

export function servePublishBuilder({
	bytes,
	digest,
}: {
	bytes: Uint8Array
	digest: string
}): Plugin {
	const artifactPath = publishBuilderArtifactPath(digest)
	const discovery = JSON.stringify({ digest })
	return {
		name: 'kody-serve-publish-builder',
		configureServer(server) {
			server.middlewares.use((request, response, next) => {
				if (request.method !== 'GET') return next()
				if (request.url === artifactPath) {
					response.setHeader('Content-Type', 'application/octet-stream')
					response.setHeader(
						'Cache-Control',
						'public, max-age=31536000, immutable',
					)
					response.end(bytes)
				} else if (request.url === publishBuilderDiscoveryPath) {
					response.setHeader('Content-Type', 'application/json')
					response.setHeader('Cache-Control', 'no-store')
					response.end(discovery)
				} else {
					next()
				}
			})
		},
		generateBundle() {
			if (this.environment.name !== 'client') return
			this.emitFile({
				type: 'asset',
				fileName: artifactPath.slice(1),
				source: bytes,
			})
		},
	}
}
