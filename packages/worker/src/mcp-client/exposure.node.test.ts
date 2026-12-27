import { expect, test } from 'vitest'
import {
	exposedMcpName,
	exposedMcpUri,
	isMcpExposed,
	normalizeMcpServerExposure,
	parseExposedMcpUri,
	parseMcpServerExposure,
} from './exposure.ts'

test('exposed names and URIs carry the server and map back exactly', () => {
	expect(exposedMcpName('helpdesk', 'triage')).toBe('helpdesk/triage')
	for (const uri of [
		'tickets://42',
		'tickets://{id}/notes{?page}',
		'git+ssh://host/repo',
		'urn:isbn:1',
		'file:///a%20b',
	]) {
		const exposed = exposedMcpUri('help-desk-2', uri)
		expect(exposed).toBe(`kody+help-desk-2+${uri}`)
		expect(parseExposedMcpUri(exposed!)).toEqual({
			serverName: 'help-desk-2',
			uri,
		})
	}
	// Two servers with the same resource never collide.
	expect(exposedMcpUri('a', 'x://1')).not.toBe(exposedMcpUri('b', 'x://1'))
	expect(exposedMcpUri('helpdesk', 'no-scheme')).toBeNull()
	expect(parseExposedMcpUri('tickets://42')).toBeNull()
	expect(parseExposedMcpUri('kody+helpdesk+no-scheme')).toBeNull()
})

test('exposure is off unless a kind is turned on', () => {
	expect(parseMcpServerExposure(null)).toBeNull()
	expect(parseMcpServerExposure('not json')).toBeNull()
	expect(parseMcpServerExposure('{"tools":"all"}')).toBeNull()
	expect(normalizeMcpServerExposure({})).toBeNull()
	const exposure = parseMcpServerExposure(
		'{"prompts":"all","resources":["tickets://1","tickets://1"]}',
	)
	expect(exposure).toEqual({ prompts: 'all', resources: ['tickets://1'] })
	expect(isMcpExposed(exposure, 'prompts', 'anything')).toBe(true)
	expect(isMcpExposed(exposure, 'resources', 'tickets://1')).toBe(true)
	expect(isMcpExposed(exposure, 'resources', 'tickets://2')).toBe(false)
	expect(isMcpExposed(exposure, 'resourceTemplates', 'tickets://{id}')).toBe(
		false,
	)
	expect(isMcpExposed(null, 'prompts', 'triage')).toBe(false)
})
