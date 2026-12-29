import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

type Cookie = { url: string; name: string; value: string }
type Transport = (request: Request) => Promise<Response>

export function desktopSignInClient(source?: string) {
	if (source !== undefined) {
		if (!/^[a-f0-9]{40}$/.test(source))
			throw new Error('Expected a published desktop Source commit SHA.')
		try {
			execFileSync(
				'git',
				['merge-base', '--is-ancestor', source, 'origin/main'],
				{
					stdio: 'ignore',
				},
			)
		} catch (cause) {
			throw new Error(
				`Published desktop Source ${source} is not verified on origin/main.`,
				{
					cause,
				},
			)
		}
	}
	const desktop = new URL('../../desktop/', import.meta.url)
	const require = createRequire(new URL('main.cjs', desktop))
	const read = (file: string) =>
		source
			? execFileSync('git', ['show', `${source}:packages/desktop/${file}`], {
					encoding: 'utf8',
				})
			: readFileSync(new URL(file, desktop), 'utf8')
	const modules = new Map<string, unknown>()
	function load(file: string): unknown {
		if (modules.has(file)) return modules.get(file)
		const module = { exports: {} }
		runInNewContext(
			read(file),
			{
				module,
				require: (name: string) =>
					name.startsWith('./') ? load(name.slice(2)) : require(name),
				URL,
				URLSearchParams,
				AbortController,
				Buffer,
				setTimeout,
				clearTimeout,
			},
			{ filename: file },
		)
		modules.set(file, module.exports)
		return module.exports
	}

	const main = ts.createSourceFile(
		'main.cjs',
		read('main.cjs'),
		ts.ScriptTarget.Latest,
		true,
		ts.ScriptKind.JS,
	)
	const ipc = main.statements.find(
		(statement) =>
			ts.isExpressionStatement(statement) &&
			ts.isCallExpression(statement.expression) &&
			statement.expression.expression.getText(main) === 'ipcMain.handle' &&
			statement.expression.arguments.some(
				(arg, index) =>
					index === 0 &&
					ts.isStringLiteral(arg) &&
					arg.text === 'kody:authentication',
			),
	)
	const supports = main.statements.find(
		(statement) =>
			ts.isFunctionDeclaration(statement) &&
			statement.name?.text === 'supportsBrowserLogin',
	)
	if (!ipc || !supports)
		throw new Error(
			'Desktop sign-in probe could not load the client entry points.',
		)

	const login = load('browser-login.cjs') as object
	return async ({
		origin,
		transport,
		approve,
		mode,
		cookies,
	}: {
		origin: string
		transport: Transport
		approve: (url: URL) => Promise<string>
		mode: 'login' | 'signup'
		cookies: Map<string, Cookie>
	}) => {
		let cookie: Cookie | undefined
		let browserError: unknown
		let exchangeStatus: number | undefined
		const fetch = async (url: string, init: RequestInit) => {
			const response = await transport(new Request(url, init))
			exchangeStatus = response.status
			return response
		}
		const browserWindow = {
			webContents: {
				session: {
					cookies: {
						get: async ({ url }: { url: string }) =>
							[...cookies.values()].filter((entry) => entry.url === url),
						remove: async (url: string, name: string) => {
							if (cookies.get(name)?.url === url) cookies.delete(name)
						},
						set: (value: Cookie) => {
							cookie = value
							cookies.set(value.name, value)
						},
					},
				},
			},
			isDestroyed: () => false,
		}
		const client = runInNewContext(
			`let authenticate, loginAttempt, loginWindow, pendingInstallLink;
			const ipcMain = { handle: (_name, handler) => { authenticate = handler } };
			${ipc.getText(main)}
			${supports.getText(main)}
			({ authenticate, supportsBrowserLogin });`,
			{
				appOrigin: origin,
				...login,
				parseString: require('set-cookie-parser').parseString,
				AbortSignal,
				URL,
				fetch,
				net: { fetch },
				navigationFor: () => true,
				BrowserWindow: { fromWebContents: () => browserWindow },
				packageApps: undefined,
				quitting: false,
				showApp: () => {},
				app: {},
				shell: {},
				openInBrowser: async (url: string) => {
					try {
						const callback = new URL(await approve(new URL(url)))
						const expected = new URL(
							new URL(url).searchParams.get('callback') ?? '',
						)
						if (
							expected.hostname !== '127.0.0.1' ||
							callback.origin !== expected.origin
						)
							throw new Error(
								'Browser approval returned a different callback origin.',
							)
						const result = await globalThis.fetch(callback, {
							signal: AbortSignal.timeout(3_000),
						})
						if (!result.ok)
							throw new Error(`Loopback callback returned ${result.status}.`)
					} catch (error) {
						browserError = error
						throw error
					}
				},
			},
			{ filename: 'desktop-main-signin.cjs' },
		) as {
			supportsBrowserLogin: () => Promise<boolean>
			authenticate: (
				event: { sender: object },
				mode: string,
			) => Promise<{ error?: string }>
		}
		if (!(await client.supportsBrowserLogin()))
			throw new Error('Desktop did not detect browser sign-in support.')
		const result = await client.authenticate({ sender: {} }, mode)
		if (!cookie || result.error)
			throw new Error(
				`Desktop could not import the session (exchange ${exchangeStatus ?? 'not reached'}): ${browserError instanceof Error ? browserError.message : (result.error ?? 'no cookie')}`,
			)
		return cookie
	}
}
