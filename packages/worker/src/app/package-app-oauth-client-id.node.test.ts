import { expect, test } from 'vitest'
import {
	formatPackageAppOauthClientId,
	parsePackageAppOauthClientId,
} from '#app/package-app-oauth-client-id.ts'

test('package-app OAuth client ids are owner/leaf with optional @', () => {
	expect(parsePackageAppOauthClientId('@kentcdodds/world-builder')).toEqual({
		username: 'kentcdodds',
		kodyId: 'world-builder',
		packageKodyId: 'world-builder',
		appId: null,
		clientId: 'kentcdodds/world-builder',
	})
	expect(parsePackageAppOauthClientId('kentcdodds/world-builder')).toEqual({
		username: 'kentcdodds',
		kodyId: 'world-builder',
		packageKodyId: 'world-builder',
		appId: null,
		clientId: 'kentcdodds/world-builder',
	})
	expect(parsePackageAppOauthClientId('bad')).toBeNull()
	expect(parsePackageAppOauthClientId('ab/x')).toBeNull()
	expect(parsePackageAppOauthClientId('kentcdodds/a/b')).toBeNull()
	expect(parsePackageAppOauthClientId('kentcdodds/%ZZdemo')).toBeNull()
	expect(parsePackageAppOauthClientId('KentCDodds/World-Builder')).toEqual({
		username: 'kentcdodds',
		kodyId: 'world-builder',
		packageKodyId: 'world-builder',
		appId: null,
		clientId: 'kentcdodds/world-builder',
	})
	expect(
		formatPackageAppOauthClientId({
			username: 'KentCDodds',
			kodyId: 'Demo',
		}),
	).toBe('kentcdodds/demo')
})

test('a named app of a package is its own OAuth client', () => {
	expect(parsePackageAppOauthClientId('@kentcdodds/newsletter@admin')).toEqual({
		username: 'kentcdodds',
		kodyId: 'newsletter@admin',
		packageKodyId: 'newsletter',
		appId: 'admin',
		clientId: 'kentcdodds/newsletter@admin',
	})
	// The `default` app keeps the package's existing client id.
	expect(
		parsePackageAppOauthClientId('kentcdodds/newsletter@default'),
	).toMatchObject({
		kodyId: 'newsletter',
		appId: null,
		clientId: 'kentcdodds/newsletter',
	})
	expect(
		parsePackageAppOauthClientId('kentcdodds/newsletter@Bad_App'),
	).toBeNull()
})
