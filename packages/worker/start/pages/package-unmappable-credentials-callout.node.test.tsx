import { expect, test } from 'vitest'
import { unmappableCredentialOwnerNotice } from '#worker/credentials/package-unmappable-credentials.ts'
import { renderStartPage } from '../test-support/render-start-page.ts'
import {
	PackageUnmappableCredentialsCallout,
	splitNoticeParagraphs,
} from './package-unmappable-credentials-callout.tsx'

const sampleNotice = unmappableCredentialOwnerNotice({
	packageLabel: 'This package',
	credentials: [
		{
			needKey: 'stripe',
			credentialName: null,
			reason: 'publisher',
		},
	],
})

test('renders nothing when notice is absent', async () => {
	const html = await renderStartPage(
		<PackageUnmappableCredentialsCallout
			notice={undefined}
			collaboratorsHref="/@kentcdodds/kody-video/collaborators"
		/>,
	)
	expect(html).not.toContain('package-unmappable-credentials-notice')
	expect(html).not.toContain('Changes are owner-only')
})

test('renders a brief inline explainer with Collaborators link and detail popover trigger', async () => {
	const html = await renderStartPage(
		<PackageUnmappableCredentialsCallout
			notice={sampleNotice}
			collaboratorsHref="/@kentcdodds/kody-video/collaborators"
		/>,
	)
	expect(html).toContain('Changes are owner-only')
	expect(html).toContain('package-unmappable-credentials-details-trigger')
	expect(html).toContain('More details about owner-only changes')
	expect(html).toContain('Open Collaborators')
	expect(html).toContain('/@kentcdodds/kody-video/collaborators')
	expect(html).not.toContain('allow_changes_despite_unmappable_credentials')
})

test('omits the Open Collaborators link when already on Collaborators with an allowable grant', async () => {
	const html = await renderStartPage(
		<PackageUnmappableCredentialsCallout
			notice={sampleNotice}
			hasAllowableGrant
		/>,
	)
	expect(html).toContain('Changes are owner-only')
	expect(html).toContain('package-unmappable-credentials-details-trigger')
	expect(html).not.toContain('Open Collaborators')
	expect(html).toContain('unless allowed on a grant below')
})

test('does not point at a grant control below when no allowable grant is shown', async () => {
	const html = await renderStartPage(
		<PackageUnmappableCredentialsCallout
			notice={sampleNotice}
			hasAllowableGrant={false}
		/>,
	)
	expect(html).toContain('Changes are owner-only')
	expect(html).not.toContain('unless allowed on a grant below')
	expect(html).toContain(
		'An org Owner can allow a specific person or team on their grant.',
	)
})

test('reports fail-closed credential check errors accurately instead of claiming unmappable credentials', async () => {
	const uncheckedNotice = unmappableCredentialOwnerNotice({
		packageLabel: 'This package',
		credentials: [
			{
				needKey: '',
				credentialName: null,
				reason: 'unchecked',
			},
		],
	})
	const html = await renderStartPage(
		<PackageUnmappableCredentialsCallout notice={uncheckedNotice} />,
	)
	expect(html).toContain('could not be checked just now')
	expect(html).not.toContain('This package uses unmappable org credentials')
})

test('does not misclassify a credential whose name contains "could not be checked"', async () => {
	const namedNotice = unmappableCredentialOwnerNotice({
		packageLabel: 'This package',
		credentials: [
			{
				needKey: 'api',
				credentialName: 'could not be checked',
				reason: 'unmappable',
			},
		],
	})
	const html = await renderStartPage(
		<PackageUnmappableCredentialsCallout notice={namedNotice} />,
	)
	expect(html).toContain('This package uses unmappable org credentials')
})

test('splits the owner notice into three readable detail paragraphs', () => {
	const paragraphs = splitNoticeParagraphs(sampleNotice)
	expect(paragraphs).toHaveLength(3)
	expect(paragraphs[0]).toContain('need "stripe"')
	expect(paragraphs[1]).toContain('They always act as the owning org')
	expect(paragraphs[2]).toContain('An org Owner can allow')
})
