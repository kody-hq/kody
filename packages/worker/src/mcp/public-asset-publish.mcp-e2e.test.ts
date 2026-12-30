import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { expect, test } from 'vitest'
import {
	createMcpClient,
	createUniqueTestUser,
	startPublishTestServer,
} from '../../../../tools/mcp-test-support.ts'
import { silenceExpectedConsoleWarns } from '#worker/test-support/console-spies.ts'

test(
	'a publisher can update, rebuild and restore public images without build providers',
	{ timeout: 240_000 },
	async () => {
		silenceExpectedConsoleWarns([
			/Ignoring duplicate module:.*generated\/esbuild\.wasm/,
		])
		await using server = await startPublishTestServer()
		const user = createUniqueTestUser()
		await using mcp = await createMcpClient(server.origin, user, server)
		async function call<T>(
			operation: string,
			params: Record<string, unknown>,
		): Promise<T> {
			const response = await mcp.client.callTool({
				name: 'execute',
				arguments: {
					code: `import { kody } from 'kody:runtime'
export default (input) => kody.${operation}(input)`,
					params,
				},
			})
			if (response.isError) throw new Error(JSON.stringify(response.content))
			const structured = response.structuredContent as {
				result: T
				error?: unknown
			}
			expect(structured.error).toBeUndefined()
			return structured.result
		}
		const name = `@${user.username}/gallery`
		const { package_id } = await call<{ package_id: string }>('packageSave', {
			files: [
				{
					path: 'package.json',
					content: JSON.stringify({
						name,
						private: true,
						exports: { '.': './index.ts' },
						kody: {
							id: 'gallery',
							description: 'Public image gallery',
							app: { entry: './app.ts', assets: './public' },
						},
					}),
				},
				{
					path: 'README.md',
					content: '# Gallery\n\n## Intent\n\nServe gallery images.\n',
				},
				{
					path: 'AGENTS.md',
					content: '# Gallery\n\nVerify the public image.\n',
				},
				{
					path: 'index.ts',
					content: 'export default function main() { return true }\n',
				},
				{
					path: 'app.ts',
					content:
						'export default { fetch() { return new Response("Gallery") } }\n',
				},
				{ path: 'public/initial.txt', content: 'Initial release' },
			],
		})
		await server.makeAppPublic(package_id)
		async function publish(params: Record<string, string>) {
			const { workflow_id } = await call<{ workflow_id: string }>(
				'packagePublishExternalPush',
				{ package_id, ...params },
			)
			expect(workflow_id).toBeTruthy()
			for (;;) {
				await delay(500)
				const run = await call<{
					status: string
					available: boolean
					result: { status: string }
					last_error: string
				}>('packageRunResult', { workflow_id })
				if (
					run.available ||
					['complete', 'errored', 'terminated', 'cancelled'].includes(
						run.status,
					)
				) {
					if (run.last_error) throw new Error(run.last_error)
					expect(['published', 'already_published']).toContain(
						run.result?.status,
					)
					return
				}
			}
		}
		const image = (color: string) =>
			`<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1" fill="${color}"/></svg>`
		async function upload(color: string) {
			const ticket = await call<{
				upload_path: string
				upload_ticket: string
				build_id: string
			}>('packagePublishBuildCreate', {
				package_id,
				origin: 'cli',
				assets_only: true,
			})
			const body = image(color)
			const sha256 = createHash('sha256').update(body).digest('hex')
			async function send(action: string, payload?: string) {
				const response = await fetch(
					server.origin + ticket.upload_path + '/assets/' + action,
					{
						method: action === sha256 ? 'PUT' : 'POST',
						body: payload,
						headers: {
							authorization: 'Bearer ' + ticket.upload_ticket,
							'content-type':
								action === sha256
									? 'application/octet-stream'
									: 'application/json',
						},
					},
				)
				if (!response.ok) throw new Error(await response.text())
				return response
			}
			const prepared = await send(
				'prepare',
				JSON.stringify({
					directory: 'public',
					immutable: [],
					files: [{ path: 'image.svg', bytes: body.length, sha256 }],
				}),
			)
			if ((await prepared.json<{ missing: Array<string> }>()).missing.length)
				await send(sha256, body)
			const { digest } = await (await send('seal')).json<{ digest: string }>()
			await publish({ assets_build_id: ticket.build_id })
			return digest
		}
		// The serving source is cached for 15 seconds, including its asset digest.
		async function visit(color: string) {
			await expect
				.poll(
					async () => {
						const response = await fetch(
							`${server.origin}/@${user.username}/packages/gallery/_assets/image.svg`,
							{ redirect: 'error' },
						)
						expect(response.status).toBe(200)
						expect(response.headers.get('content-type')).toContain(
							'image/svg+xml',
						)
						return await response.text()
					},
					{ timeout: 25000, interval: 1000 },
				)
				.toBe(image(color))
		}
		const red = await upload('red')
		await visit('red')
		const blue = await upload('blue')
		await visit('blue')
		await publish({})
		expect(await server.servingAssetDigest(package_id)).toBe(blue)
		await visit('blue')
		expect(await upload('blue')).toBe(blue)
		expect(await server.servingAssetDigest(package_id)).toBe(blue)
		await visit('blue')
		await publish({ assets_manifest_digest: red })
		await visit('red')
	},
)
