import { expect, test } from 'vitest'
import {
	findImportBoundaryViolation,
	getImportBoundariesForFile,
} from './local-plugin.js'

const mcpFile = 'packages/worker/src/mcp/capabilities/admin/admin-user-get.ts'
const packageRegistryFile = 'packages/worker/src/package-registry/repo.ts'
const appFile = 'packages/worker/src/app/handlers/admin-users.ts'

test('request auth cannot import the background-cookie parser or its operations', () => {
	for (const file of [
		'auth-session',
		'request-auth-cache',
		'authenticated-user',
		'session-info',
	]) {
		for (const specifier of [
			'#app/account-switch-cookies.ts',
			'./account-switch-cookies.ts',
			'./browser-account-switch.ts',
		]) {
			expect(
				findImportBoundaryViolation(
					`packages/worker/src/app/${file}.ts`,
					specifier,
				),
			).toMatch(/Request auth must not import/)
		}
	}
	expect(
		findImportBoundaryViolation(
			'packages/worker/src/app/browser-account-switch.ts',
			'#app/account-switch-cookies.ts',
		),
	).toBe(null)
})

test('the layer boundaries forbid upward imports and never allow handler imports', () => {
	expect(
		findImportBoundaryViolation(mcpFile, '#worker/admin/users-data.ts'),
	).toBe(null)
	expect(
		findImportBoundaryViolation(mcpFile, '#app/admin-users-data.ts'),
	).toMatch(/#mcp\/\* must not import from #app\/\*/)
	expect(
		findImportBoundaryViolation(mcpFile, '#app/community-public.ts'),
	).toMatch(/#mcp\/\* must not import from #app\/\*/)
	// Public-origin resolution moved to a neutral module, so the app-layer path
	// is no longer allowlisted and the neutral one needs no exception.
	expect(findImportBoundaryViolation(mcpFile, '#app/app-base-url.ts')).toMatch(
		/#mcp\/\* must not import from #app\/\*/,
	)
	expect(findImportBoundaryViolation(mcpFile, '#worker/app-base-url.ts')).toBe(
		null,
	)

	// Request handlers are never allowlistable, even by adding a specifier.
	expect(
		findImportBoundaryViolation(mcpFile, '#app/handlers/admin-users.ts'),
	).toMatch(/must never import an #app\/handlers\/\* request handler/)

	expect(
		findImportBoundaryViolation(
			packageRegistryFile,
			'#worker/vectorize/vector-ids.ts',
		),
	).toBe(null)
	expect(
		findImportBoundaryViolation(
			packageRegistryFile,
			'#mcp/capabilities/vector-ids.ts',
		),
	).toMatch(/#worker\/package-registry\/\* must not import from #mcp\/\*/)
	expect(
		findImportBoundaryViolation(packageRegistryFile, '#mcp/fetch-gateway.ts'),
	).toMatch(/#worker\/package-registry\/\* must not import from #mcp\/\*/)

	// The app layer sits above both, so it may import downward freely.
	expect(getImportBoundariesForFile(appFile)).toEqual([])
	expect(
		findImportBoundaryViolation(appFile, '#worker/secrets/service.ts'),
	).toBe(null)
	expect(
		findImportBoundaryViolation(appFile, '#universal/loader-data.ts'),
	).toBe(null)

	// Windows-style paths resolve to the same boundaries.
	expect(
		getImportBoundariesForFile(mcpFile.replaceAll('/', '\\')).map(
			(boundary: { id: string }) => boundary.id,
		),
	).toEqual(['mcp-to-app'])
})

test('client and universal modules cannot import server layers', () => {
	const clientFile = 'packages/worker/client/routes/account.tsx'
	const universalFile = 'packages/worker/universal/loader-data.ts'
	const clientTestFile =
		'packages/worker/client/routes/secret-normalization.node.test.ts'

	expect(findImportBoundaryViolation(clientFile, '#app/routes.ts')).toMatch(
		/Client and universal modules must not import/,
	)
	expect(
		findImportBoundaryViolation(clientFile, '#worker/identity/permissions.ts'),
	).toMatch(/Client and universal modules must not import/)
	expect(
		findImportBoundaryViolation(clientFile, '#worker/secrets/service.ts'),
	).toMatch(/Client and universal modules must not import/)
	expect(findImportBoundaryViolation(clientFile, '#universal/routes.ts')).toBe(
		null,
	)

	expect(
		findImportBoundaryViolation(universalFile, '#app/handlers/home.ts'),
	).toMatch(/Client and universal modules must not import/)
	expect(
		findImportBoundaryViolation(universalFile, '#client/app-root.tsx'),
	).toMatch(/#universal\/\* must not import #client\/\*/)
	expect(
		findImportBoundaryViolation(
			universalFile,
			'#universal/community-public-types.ts',
		),
	).toBe(null)

	// Client tests may import server modules to assert parity.
	expect(getImportBoundariesForFile(clientTestFile)).toEqual([])
	expect(
		findImportBoundaryViolation(
			clientTestFile,
			'#worker/secrets/allowed-hosts.ts',
		),
	).toBe(null)
})

test('shared secrets and error primitives cannot import the MCP layer', () => {
	const secretsFile =
		'packages/worker/src/secrets/legacy-placeholder-gateway.ts'
	for (const specifier of [
		'#mcp/fetch-gateway.ts',
		'#worker/mcp/fetch-gateway.ts',
		'../mcp/fetch-gateway.ts',
	]) {
		expect(findImportBoundaryViolation(secretsFile, specifier)).toMatch(
			/shared primitives and must not import from #mcp/,
		)
	}
	expect(
		findImportBoundaryViolation(
			'packages/worker/src/errors/caller-error.ts',
			'#mcp/executor.ts',
		),
	).toMatch(/shared primitives/)
	expect(
		findImportBoundaryViolation(secretsFile, '#worker/mcp-client/repo.ts'),
	).toBe(null)
	expect(
		findImportBoundaryViolation(secretsFile, '#worker/fetch-gateway-props.ts'),
	).toBe(null)
})

test('worker paths to app and MCP follow the same rules as their aliases', () => {
	for (const [file, specifier] of [
		[mcpFile, '#app/package-page.ts'],
		[mcpFile, '#app/handlers/admin-users.ts'],
		[packageRegistryFile, '#mcp/capabilities/webhooks/shared.ts'],
	] as const) {
		const violation = findImportBoundaryViolation(file, specifier)
		expect(violation).not.toBe(null)
		expect(
			findImportBoundaryViolation(file, specifier.replace('#', '#worker/')),
		).toBe(violation)
	}
})
