import { expect, test, vi } from 'vitest'

const validateCredentialCallMap = vi.hoisted(() =>
	vi.fn(async () => ({ warnings: [], map: new Map() })),
)
vi.mock('#worker/credentials/credential-client.ts', async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	validateCredentialCallMap,
}))

const { createCredentialClientKodyTools } =
	await import('./credential-client-tools.ts')
const { credentialClientToolNames } =
	await import('./execute-modules/credential-client-source.ts')

function checkTool(
	runEntries?: () => Promise<{
		packageIds: Array<string>
		entryByKey: Map<string, string>
	} | null>,
) {
	const tools = createCredentialClientKodyTools({
		env: {} as Env,
		callerContext: { baseUrl: 'https://kody.test' } as never,
		options: {
			binding: 'binding',
			callMap: new Map([['github', ['github-bot']]]) as never,
			resolvePackageId: async (requested) =>
				requested === 'kpb1.entry' ? 'pkg-entry' : null,
			...(runEntries ? { runEntries } : {}),
		},
	})
	return tools[credentialClientToolNames.check]!
}

test('credentialClientCheck validates picks against every entry the binding signs', async () => {
	validateCredentialCallMap.mockClear()
	const check = checkTool(async () => ({
		packageIds: ['pkg-entry', 'pkg-github'],
		entryByKey: new Map([['github', 'pkg-github']]),
	}))
	await check({ packageId: 'kpb1.entry' })
	expect(validateCredentialCallMap).toHaveBeenCalledWith(
		expect.objectContaining({ packageIds: ['pkg-entry', 'pkg-github'] }),
	)
})

test('credentialClientCheck falls back to the claimed package without entries', async () => {
	validateCredentialCallMap.mockClear()
	await checkTool(async () => null)({ packageId: 'kpb1.entry' })
	expect(validateCredentialCallMap).toHaveBeenLastCalledWith(
		expect.objectContaining({ packageIds: ['pkg-entry'] }),
	)
	await checkTool()({})
	expect(validateCredentialCallMap).toHaveBeenLastCalledWith(
		expect.objectContaining({ packageIds: [] }),
	)
})
