import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import {
	authFailureDetectionRuleSchema,
	isHtmlAuthFailureResponse,
	matchesJsonAuthFailureRule,
	normalizeAuthFailureDetectionRule,
	parseAuthFailureDetectionJson,
	serializeAuthFailureDetectionRule,
} from './auth-failure-detection.ts'

const slackPreset = {
	json: {
		equals: { ok: false },
		field: 'error',
		values: ['invalid_auth', 'not_authed', 'token_expired', 'token_revoked'],
	},
	htmlResponseHosts: ['files.slack.com'],
}

test('authFailureDetectionRuleSchema validates and normalizes generic rules', () => {
	const parsed = authFailureDetectionRuleSchema.parse({
		json: {
			equals: { ok: false, code: 401 },
			field: ' error ',
			values: ['token_expired', 'token_expired', 'invalid_auth'],
		},
		htmlResponseHosts: ['FILES.Example.COM', 'files.example.com'],
	})
	expect(normalizeAuthFailureDetectionRule(parsed)).toEqual({
		json: {
			equals: { code: 401, ok: false },
			field: 'error',
			values: ['invalid_auth', 'token_expired'],
		},
		htmlResponseHosts: ['files.example.com'],
	})
})

test('authFailureDetectionRuleSchema rejects invalid, unbounded, or regex-like rules', () => {
	expect(authFailureDetectionRuleSchema.safeParse({}).success).toBe(false)
	expect(authFailureDetectionRuleSchema.safeParse({ json: {} }).success).toBe(
		false,
	)
	expect(
		authFailureDetectionRuleSchema.safeParse({
			json: { field: 'error' },
		}).success,
	).toBe(false)
	expect(
		authFailureDetectionRuleSchema.safeParse({
			json: { values: ['invalid_auth'] },
		}).success,
	).toBe(false)
	expect(
		authFailureDetectionRuleSchema.safeParse({
			htmlResponseHosts: ['*.example.com'],
		}).success,
	).toBe(false)
	expect(
		authFailureDetectionRuleSchema.safeParse({
			htmlResponseHosts: ['https://files.example.com'],
		}).success,
	).toBe(false)
	expect(
		authFailureDetectionRuleSchema.safeParse({
			htmlResponseHosts: ['files.example.com/path'],
		}).success,
	).toBe(false)
	expect(
		authFailureDetectionRuleSchema.safeParse({
			json: { field: '__proto__', values: ['bad'] },
		}).success,
	).toBe(false)
	expect(
		authFailureDetectionRuleSchema.safeParse({
			json: {
				equals: Object.fromEntries(
					Array.from({ length: 11 }, (_, i) => [`k${i}`, i]),
				),
			},
		}).success,
	).toBe(false)
	expect(
		authFailureDetectionRuleSchema.safeParse({
			json: {
				field: 'error',
				values: Array.from({ length: 21 }, (_, i) => `err_${i}`),
			},
		}).success,
	).toBe(false)
	expect(
		authFailureDetectionRuleSchema.safeParse({
			htmlResponseHosts: Array.from(
				{ length: 11 },
				(_, i) => `h${i}.example.com`,
			),
		}).success,
	).toBe(false)
})

test('serialize and parse round-trip and ignore malformed stored JSON', () => {
	const serialized = serializeAuthFailureDetectionRule(slackPreset)
	expect(serialized).toBeTruthy()
	expect(parseAuthFailureDetectionJson(serialized)).toEqual(slackPreset)
	expect(parseAuthFailureDetectionJson(null)).toBeNull()
	expect(parseAuthFailureDetectionJson('not json')).toBeNull()
	expect(parseAuthFailureDetectionJson('{}')).toBeNull()
})

test('matchesJsonAuthFailureRule and isHtmlAuthFailureResponse evaluate strictly', () => {
	expect(
		matchesJsonAuthFailureRule(
			{ ok: false, error: 'token_expired' },
			slackPreset.json,
		),
	).toBe(true)
	expect(
		matchesJsonAuthFailureRule(
			{ ok: false, error: 'channel_not_found' },
			slackPreset.json,
		),
	).toBe(false)
	expect(
		matchesJsonAuthFailureRule(
			{ ok: true, error: 'token_expired' },
			slackPreset.json,
		),
	).toBe(false)
	expect(
		matchesJsonAuthFailureRule({ ok: false, error: 123 }, slackPreset.json),
	).toBe(false)
	expect(matchesJsonAuthFailureRule([{ ok: false }], slackPreset.json)).toBe(
		false,
	)
	expect(
		matchesJsonAuthFailureRule(
			{ status: 'unauthorized' },
			{ equals: { status: 'unauthorized' } },
		),
	).toBe(true)

	const htmlResp = new Response('<html>login</html>', {
		headers: { 'content-type': 'text/html; charset=utf-8' },
	})
	Object.defineProperty(htmlResp, 'url', {
		value: 'https://FILES.EXAMPLE.COM/download/1',
	})
	expect(
		isHtmlAuthFailureResponse(htmlResp, 'text/html; charset=utf-8', [
			'files.example.com',
		]),
	).toBe(true)
	expect(
		isHtmlAuthFailureResponse(htmlResp, 'text/html; charset=utf-8', [
			'example.com',
		]),
	).toBe(false)
	expect(
		isHtmlAuthFailureResponse(htmlResp, 'application/json', [
			'files.example.com',
		]),
	).toBe(false)
})

test('migration 0474 backfills Slack preset only on existing Slack-like apps and preserves explicit rules', () => {
	const migrationsDirectory = new URL('../../migrations/', import.meta.url)
	const migrationFileName = '0474-oauth-app-auth-failure-detection.sql'
	const sqlite = new DatabaseSync(':memory:')
	for (const name of readdirSync(migrationsDirectory)
		.filter((name) => name.endsWith('.sql') && name < migrationFileName)
		.sort()) {
		sqlite.exec(readFileSync(new URL(name, migrationsDirectory), 'utf8'))
	}

	// User apps:
	// 1. Slack by api_base_url (exact slack.com)
	sqlite
		.prepare(
			`INSERT INTO user_oauth_apps (user_id, slug, provider, client_id, token_url, api_base_url, flow)
			 VALUES ('u1', 'app-api', 'chat', 'c1', 'https://auth.example.com/token', 'https://slack.com/api', 'pkce')`,
		)
		.run()
	// 2. Slack by api_base_url (subdomain + port)
	sqlite
		.prepare(
			`INSERT INTO user_oauth_apps (user_id, slug, provider, client_id, token_url, api_base_url, flow)
			 VALUES ('u1', 'app-sub', 'chat', 'c2', 'https://auth.example.com/token', 'https://api.slack.com:443/v1', 'pkce')`,
		)
		.run()
	// 3. Slack by connection name starting with slack
	sqlite
		.prepare(
			`INSERT INTO user_oauth_apps (user_id, slug, provider, client_id, token_url, api_base_url, flow)
			 VALUES ('u1', 'app-name', 'chat', 'c3', 'https://auth.example.com/token', 'https://proxy.example.com/api', 'pkce')`,
		)
		.run()
	sqlite
		.prepare(
			`INSERT INTO user_integrations (user_id, name, app_slug, required_hosts_json) VALUES ('u1', 'slack-work', 'app-name', '["proxy.example.com"]')`,
		)
		.run()
	// 4. Slack by required_hosts_json
	sqlite
		.prepare(
			`INSERT INTO user_oauth_apps (user_id, slug, provider, client_id, token_url, api_base_url, flow)
			 VALUES ('u1', 'app-host', 'chat', 'c4', 'https://auth.example.com/token', 'https://proxy.example.com/api', 'pkce')`,
		)
		.run()
	sqlite
		.prepare(
			`INSERT INTO user_integrations (user_id, name, app_slug, required_hosts_json) VALUES ('u1', 'team-chat', 'app-host', '["proxy.example.com","files.slack.com"]')`,
		)
		.run()
	// 5. Lookalike / non-Slack apps that must NOT be backfilled
	sqlite
		.prepare(
			`INSERT INTO user_oauth_apps (user_id, slug, provider, client_id, token_url, api_base_url, flow)
			 VALUES ('u1', 'app-lookalike', 'chat', 'c5', 'https://auth.example.com/token', 'https://slack.com.chat.test/api', 'pkce')`,
		)
		.run()
	sqlite
		.prepare(
			`INSERT INTO user_integrations (user_id, name, app_slug, required_hosts_json) VALUES ('u1', 'my-slack', 'app-lookalike', '["notslack.com","slack.com.chat.test"]')`,
		)
		.run()
	sqlite
		.prepare(
			`INSERT INTO user_oauth_apps (user_id, slug, provider, client_id, token_url, api_base_url, flow)
			 VALUES ('u1', 'app-spotify', 'spotify', 'c6', 'https://accounts.spotify.com/api/token', 'https://api.spotify.com/v1', 'pkce')`,
		)
		.run()
	sqlite
		.prepare(
			`INSERT INTO user_integrations (user_id, name, app_slug, required_hosts_json) VALUES ('u1', 'spotify', 'app-spotify', '["api.spotify.com"]')`,
		)
		.run()

	// Platform apps:
	sqlite
		.prepare(
			`INSERT INTO platform_oauth_apps (slug, provider, client_id, token_url, authorize_url, api_base_url, flow)
			 VALUES ('slack', 'slack', 'pc1', 'https://slack.com/api/oauth.v2.access', 'https://slack.com/oauth/v2/authorize', 'https://slack.com/api', 'confidential')`,
		)
		.run()
	sqlite
		.prepare(
			`INSERT INTO platform_oauth_apps (slug, provider, client_id, token_url, authorize_url, api_base_url, flow)
			 VALUES ('github', 'github', 'pc2', 'https://github.com/login/oauth/access_token', 'https://github.com/login/oauth/authorize', 'https://api.github.com', 'confidential')`,
		)
		.run()
	sqlite
		.prepare(
			`INSERT INTO platform_oauth_apps (slug, provider, client_id, token_url, authorize_url, api_base_url, flow)
			 VALUES ('slack-by-conn', 'chat', 'pc3', 'https://proxy.example.com/token', 'https://proxy.example.com/auth', 'https://proxy.example.com', 'confidential')`,
		)
		.run()
	sqlite
		.prepare(
			`INSERT INTO user_integrations (user_id, name, platform_app_slug, required_hosts_json) VALUES ('u1', 'slack-bot', 'slack-by-conn', '["proxy.example.com"]')`,
		)
		.run()

	const migrationSql = readFileSync(
		new URL(migrationFileName, migrationsDirectory),
		'utf8',
	)
	sqlite.exec(migrationSql)

	const userRows = sqlite
		.prepare(
			`SELECT slug, auth_failure_detection_json FROM user_oauth_apps ORDER BY slug ASC`,
		)
		.all() as Array<{
		slug: string
		auth_failure_detection_json: string | null
	}>
	const userBySlug = Object.fromEntries(
		userRows.map((row) => [
			row.slug,
			parseAuthFailureDetectionJson(row.auth_failure_detection_json),
		]),
	)
	expect(userBySlug).toEqual({
		'app-api': slackPreset,
		'app-host': slackPreset,
		'app-lookalike': null,
		'app-name': slackPreset,
		'app-spotify': null,
		'app-sub': slackPreset,
	})

	const platformRows = sqlite
		.prepare(
			`SELECT slug, auth_failure_detection_json FROM platform_oauth_apps ORDER BY slug ASC`,
		)
		.all() as Array<{
		slug: string
		auth_failure_detection_json: string | null
	}>
	const platformBySlug = Object.fromEntries(
		platformRows.map((row) => [
			row.slug,
			parseAuthFailureDetectionJson(row.auth_failure_detection_json),
		]),
	)
	expect(platformBySlug).toEqual({
		github: null,
		slack: slackPreset,
		'slack-by-conn': slackPreset,
	})

	// Explicit rules must not be overwritten if backfill UPDATEs re-run.
	const customRule = { json: { equals: { custom: true } } }
	sqlite
		.prepare(
			`UPDATE user_oauth_apps SET auth_failure_detection_json = ? WHERE slug = 'app-api'`,
		)
		.run(JSON.stringify(customRule))
	const updateOnlySql = migrationSql
		.split(';')
		.filter((stmt) => stmt.trim().toUpperCase().startsWith('UPDATE'))
		.join(';')
	sqlite.exec(updateOnlySql)
	const afterReRun = sqlite
		.prepare(
			`SELECT auth_failure_detection_json FROM user_oauth_apps WHERE slug = 'app-api'`,
		)
		.get() as { auth_failure_detection_json: string | null }
	expect(
		parseAuthFailureDetectionJson(afterReRun.auth_failure_detection_json),
	).toEqual(customRule)
})
