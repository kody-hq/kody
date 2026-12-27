import type { SettledBridge } from './bridge.ts'
import {
	currentVisitTicket,
	identityOnlyAnswer,
	ticketNamesVisitor,
	type IdentityOnlyVisitor,
} from './visit.ts'

export type McpServerNamesOrLoader =
	| Array<unknown>
	| (() => Promise<unknown>)
	| null
	| undefined

export type KodyProxyBridge = Pick<
	SettledBridge,
	'callCapability' | 'appRateLimit' | 'appSpendGet' | 'appPublisherGet'
>

type KodyCall = (args?: unknown) => Promise<unknown>

export function createKodyProxy(
	runtimeBridge: KodyProxyBridge,
	mcpServerNamesOrLoader: McpServerNamesOrLoader,
	identity: IdentityOnlyVisitor | null = null,
) {
	const isProxyLookupKey = (name: string | symbol): name is symbol | 'then' =>
		typeof name !== 'string' || name === 'then'
	const createOpenNamespaceProxy = <T>(getValue: (name: string) => T) =>
		new Proxy({} as Record<string, T>, {
			get(_target, name) {
				if (isProxyLookupKey(name)) return undefined
				return getValue(name)
			},
			has(_target, name) {
				return !isProxyLookupKey(name)
			},
			getOwnPropertyDescriptor(_target, name) {
				if (isProxyLookupKey(name)) return undefined
				return {
					configurable: true,
					enumerable: true,
					writable: true,
					value: getValue(name),
				}
			},
		})
	// Workerd destructures `const { home } = kody.mcp` via ownKeys then
	// GOPD. Advertise connected server names so home is not undefined.
	// Empty/missing names stay open (GOPD still returns getValue) so a
	// listing failure does not hide Get. Only a non-empty list restricts
	// has/GOPD. Tool namespaces stay fully open.
	//
	// Entrypoints that statically reference kody.mcp preload names before
	// author code runs (array argument). Hello-world / non-MCP apps pass a
	// loader instead so listMcpServerNames runs only on first kody.mcp touch.
	const mcpNamesState: { known: Array<string>; restrict: boolean } = {
		known: [],
		restrict: false,
	}
	let mcpNamesLoadPromise: Promise<Array<string>> | null = null
	const applyMcpServerNames = (names: unknown) => {
		mcpNamesState.known = [
			...new Set(
				(Array.isArray(names) ? names : []).filter(
					(name): name is string => typeof name === 'string' && name.length > 0,
				),
			),
		]
		mcpNamesState.restrict = mcpNamesState.known.length > 0
		return mcpNamesState.known
	}
	const ensureMcpServerNames = () => {
		if (mcpNamesLoadPromise) return mcpNamesLoadPromise
		if (Array.isArray(mcpServerNamesOrLoader)) {
			applyMcpServerNames(mcpServerNamesOrLoader)
			mcpNamesLoadPromise = Promise.resolve(mcpNamesState.known)
			return mcpNamesLoadPromise
		}
		const loader =
			typeof mcpServerNamesOrLoader === 'function'
				? mcpServerNamesOrLoader
				: async () => []
		mcpNamesLoadPromise = Promise.resolve()
			.then(() => loader())
			.then((names) => applyMcpServerNames(names))
			.catch(() => applyMcpServerNames([]))
		return mcpNamesLoadPromise
	}
	if (Array.isArray(mcpServerNamesOrLoader)) {
		void ensureMcpServerNames()
	}
	const createMcpServerNamespaceProxy = <T>(getValue: (name: string) => T) =>
		new Proxy({} as Record<string, T>, {
			get(_target, name) {
				if (isProxyLookupKey(name)) return undefined
				void ensureMcpServerNames()
				return getValue(name)
			},
			has(_target, name) {
				if (isProxyLookupKey(name)) return false
				if (!mcpNamesState.restrict) return true
				return mcpNamesState.known.includes(name)
			},
			ownKeys() {
				return [...mcpNamesState.known]
			},
			getOwnPropertyDescriptor(_target, name) {
				if (isProxyLookupKey(name)) return undefined
				if (mcpNamesState.restrict && !mcpNamesState.known.includes(name)) {
					return undefined
				}
				return {
					configurable: true,
					enumerable: true,
					writable: true,
					value: getValue(name),
				}
			},
		})
	const mcp = createMcpServerNamespaceProxy((serverName) => {
		const callTool =
			(toolName: string): KodyCall =>
			async (args = {}) =>
				await runtimeBridge.callCapability({
					name: `mcp:${serverName}:${toolName}`,
					args,
					visitTicket: await currentVisitTicket(),
				})
		return createOpenNamespaceProxy<unknown>((name) => {
			if (name === '$tools') return createOpenNamespaceProxy(callTool)
			if (name.startsWith('$')) {
				throw new Error(
					`kody.mcp[${JSON.stringify(serverName)}].${name} is not available in a package app. Apps can call tools through $tools.`,
				)
			}
			// The direct call kody.mcp[server].tool(args) from before $tools.
			// Remove when: package codemod 0023-mcp-tools-namespace scans
			// show no saved package calls a tool directly.
			return callTool(name)
		})
	})
	const touchMcp = () => {
		void ensureMcpServerNames()
		return mcp
	}
	return new Proxy({} as { mcp: typeof mcp } & Record<string, KodyCall>, {
		get(_target, property) {
			if (typeof property !== 'string' || property === 'then') return undefined
			if (property === 'mcp') return touchMcp()
			if (property.startsWith('mcp:')) {
				throw new Error(
					`MCP server tool "${property}" is not available as a flat kody function. Use kody.mcp[serverName].$tools.toolName(input) instead.`,
				)
			}
			if (property === 'appRateLimit') {
				return async (args: unknown = {}) =>
					await runtimeBridge.appRateLimit(args)
			}
			if (property === 'appSpendGet') {
				return async () => await runtimeBridge.appSpendGet()
			}
			if (property === 'appPublisherGet') {
				return async () => await runtimeBridge.appPublisherGet()
			}
			return async (args: unknown = {}) => {
				const visitTicket = await currentVisitTicket()
				const identityAnswer = ticketNamesVisitor(visitTicket)
					? null
					: identityOnlyAnswer(identity, property)
				if (identityAnswer) return identityAnswer
				return await runtimeBridge.callCapability({
					name: property,
					args,
					visitTicket,
				})
			}
		},
		has(_target, property) {
			return property === 'mcp'
		},
		ownKeys() {
			return ['mcp']
		},
		getOwnPropertyDescriptor(_target, property) {
			if (property !== 'mcp') return undefined
			return {
				configurable: true,
				enumerable: true,
				writable: true,
				value: touchMcp(),
			}
		},
	})
}
