import { randomBytes } from 'node:crypto'
import { lookup as dnsLookup } from 'node:dns/promises'
import {
	createServer,
	request as httpRequest,
	type IncomingMessage,
} from 'node:http'
import { BlockList, connect, isIP, type Socket } from 'node:net'

/**
 * The domain allowlist for a sandboxed command (ADR 0108). Seatbelt filters
 * network by address, not name, so the sandbox may reach only this proxy on
 * 127.0.0.1, and the proxy (in the daemon, outside the sandbox) checks each
 * HTTP request or HTTPS `CONNECT` against the command's host names. It never
 * connects to a private, loopback or link-local address, so an allowed name
 * that resolves to the LAN or the machine itself is refused.
 */

export type SandboxProxyRule = {
	host: string
	/** `*.example.com`: subdomains only, not example.com itself. */
	subdomains: boolean
	ports: Array<number>
}

export type SandboxProxy = {
	password: string
	port: number
	/** `host:port` destinations refused so far, for the command's output. */
	refused: Set<string>
	close: () => Promise<void>
}

type Lookup = (
	host: string,
) => Promise<Array<{ address: string; family: number }>>

const nonPublic = new BlockList()
for (const [address, prefix] of [
	['0.0.0.0', 8],
	['10.0.0.0', 8],
	['100.64.0.0', 10],
	['127.0.0.0', 8],
	['169.254.0.0', 16],
	['172.16.0.0', 12],
	['192.168.0.0', 16],
	['224.0.0.0', 4],
	['240.0.0.0', 4],
] as const) {
	nonPublic.addSubnet(address, prefix, 'ipv4')
}
for (const [address, prefix] of [
	['::', 128],
	['::1', 128],
	['fc00::', 7],
	['fe80::', 10],
	['ff00::', 8],
] as const) {
	nonPublic.addSubnet(address, prefix, 'ipv6')
}

export function isPublicAddress(address: string) {
	const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)
	const plain = mapped?.[1] ?? address
	const family = isIP(plain)
	if (family === 0) return false
	return !nonPublic.check(plain, family === 4 ? 'ipv4' : 'ipv6')
}

export function proxyAllows(
	rules: ReadonlyArray<SandboxProxyRule>,
	host: string,
	port: number,
) {
	const name = host.toLowerCase().replace(/\.$/, '')
	return rules.some(
		(rule) =>
			rule.ports.includes(port) &&
			(rule.subdomains ? name.endsWith(`.${rule.host}`) : name === rule.host),
	)
}

function splitHostPort(authority: string, defaultPort: number) {
	const bracketed = /^\[([^\]]+)\](?::(\d+))?$/.exec(authority)
	if (bracketed) {
		return {
			host: bracketed[1]!,
			port: bracketed[2] ? Number(bracketed[2]) : defaultPort,
		}
	}
	const index = authority.lastIndexOf(':')
	if (index > 0 && /^\d+$/.test(authority.slice(index + 1))) {
		return {
			host: authority.slice(0, index),
			port: Number(authority.slice(index + 1)),
		}
	}
	return { host: authority, port: defaultPort }
}

function refusal(host: string, port: number, why: string) {
	return `Kody sandbox: ${host}:${port} ${why}. The machine's operator allows hosts in the command's "sandbox.network".\n`
}

export async function startSandboxProxy(input: {
	rules: ReadonlyArray<SandboxProxyRule>
	lookup?: Lookup
}): Promise<SandboxProxy> {
	const lookup: Lookup =
		input.lookup ?? ((host) => dnsLookup(host, { all: true, verbatim: true }))
	const refused = new Set<string>()
	const sockets = new Set<Socket>()
	let closed = false
	const password = randomBytes(32).toString('hex')
	const auth = 'Basic ' + Buffer.from('kody:' + password).toString('base64')
	const requests = new Set<ReturnType<typeof httpRequest>>()

	/** The public address to dial, or why not. */
	async function resolve(
		host: string,
		port: number,
	): Promise<{ error: string } | { address: string }> {
		if (!proxyAllows(input.rules, host, port)) {
			refused.add(`${host}:${port}`)
			return {
				error: refusal(
					host,
					port,
					"is not in this command's network allowlist",
				),
			}
		}
		const addresses = isIP(host)
			? [{ address: host, family: isIP(host) }]
			: await lookup(host).catch(() => [])
		if (addresses.length === 0) {
			return { error: refusal(host, port, 'did not resolve') }
		}
		if (!addresses.every((entry) => isPublicAddress(entry.address))) {
			refused.add(`${host}:${port}`)
			return {
				error: refusal(
					host,
					port,
					'resolves to a private or local address, which the sandbox never reaches',
				),
			}
		}
		return { address: addresses[0]!.address }
	}

	const server = createServer(async (req, res) => {
		if (req.headers['proxy-authorization'] !== auth) {
			res.writeHead(407, { 'proxy-authenticate': 'Basic realm="Kody"' }).end()
			return
		}
		let target: URL
		try {
			target = new URL(req.url ?? '')
		} catch {
			res.writeHead(400).end('Kody sandbox proxy: send absolute URLs.\n')
			return
		}
		if (target.protocol !== 'http:') {
			res.writeHead(400).end('Kody sandbox proxy: use CONNECT for HTTPS.\n')
			return
		}
		const host = target.hostname.replace(/^\[|\]$/g, '')
		const port = target.port ? Number(target.port) : 80
		const resolved = await resolve(host, port)
		if (closed || req.socket.destroyed || res.destroyed) return
		if ('error' in resolved) {
			res.writeHead(403, { 'content-type': 'text/plain' }).end(resolved.error)
			return
		}
		const headers = { ...req.headers }
		delete headers['proxy-connection']
		delete headers['proxy-authorization']
		const upstream = httpRequest(
			{
				host: resolved.address,
				port,
				method: req.method,
				path: `${target.pathname}${target.search}`,
				headers: { ...headers, host: target.host },
			},
			(response: IncomingMessage) => {
				res.writeHead(response.statusCode ?? 502, response.headers)
				response.pipe(res)
			},
		)
		requests.add(upstream)
		const cancel = () => upstream.destroy()
		res.once('close', cancel)
		upstream.once('close', () => {
			requests.delete(upstream)
			res.off('close', cancel)
		})
		upstream.on('error', () => {
			if (!res.headersSent) res.writeHead(502)
			res.end()
		})
		req.pipe(upstream)
	})

	server.on(
		'connect',
		async (req: IncomingMessage, client: Socket, head: Buffer) => {
			if (req.headers['proxy-authorization'] !== auth) {
				client.end(
					'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="Kody"\r\nConnection: close\r\n\r\n',
				)
				return
			}
			sockets.add(client)
			client.on('close', () => sockets.delete(client))
			client.on('error', () => {})
			const { host: rawHost, port } = splitHostPort(req.url ?? '', 443)
			const host = rawHost.replace(/^\[|\]$/g, '')
			const resolved = await resolve(host, port)
			if (closed || client.destroyed) return
			if ('error' in resolved) {
				const body = resolved.error
				client.end(
					`HTTP/1.1 403 Forbidden\r\ncontent-type: text/plain\r\ncontent-length: ${Buffer.byteLength(body)}\r\nconnection: close\r\n\r\n${body}`,
				)
				return
			}
			const upstream = connect({ host: resolved.address, port })
			sockets.add(upstream)
			upstream.on('close', () => sockets.delete(upstream))
			upstream.once('connect', () => {
				client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
				if (head.length > 0) upstream.write(head)
				upstream.pipe(client)
				client.pipe(upstream)
			})
			upstream.on('error', () => {
				if (!client.destroyed) {
					client.end('HTTP/1.1 502 Bad Gateway\r\nconnection: close\r\n\r\n')
				}
			})
			client.on('close', () => upstream.destroy())
		},
	)
	server.on('connection', (socket: Socket) => {
		sockets.add(socket)
		socket.on('close', () => sockets.delete(socket))
	})

	await new Promise<void>((resolveListen, reject) => {
		server.once('error', reject)
		server.listen(0, '127.0.0.1', () => resolveListen())
	})
	const address = server.address()
	const port = typeof address === 'object' && address ? address.port : 0
	server.unref()
	return {
		port,
		password,
		refused,
		close: async () => {
			closed = true
			for (const request of requests) request.destroy()
			for (const socket of sockets) socket.destroy()
			await new Promise<void>((done) => server.close(() => done()))
		},
	}
}
