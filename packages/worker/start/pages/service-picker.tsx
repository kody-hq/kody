/** @jsxImportSource @emotion/react */
import { useState } from 'react'
import { integrationCatalogQuery } from '../integration-catalog-query.ts'
import { useMatchedPageScope } from '../use-matched-page-scope.ts'
import { PageSection } from '../components/page-section.tsx'
import { Input } from '../components/input.tsx'
import { spacing } from '#universal/styles/tokens.ts'
import {
	cardCss,
	fieldLabelCss,
	descriptionCss,
} from '#universal/styles/style-primitives.ts'
import { renderIntegrationCatalogs } from './platform-integration-catalog.tsx'

// Reserve the same space before and after loading. The server list and its
// search field can already be in use when the deferred catalog arrives.
const pickerHeight = 'clamp(18rem, 58dvh, 32rem)'

/** Reuse the Integrations page query. Choosing a service opens setup before consent. */
export function ServicePicker({
	orgSlug,
	mode,
}: {
	orgSlug: string
	mode: 'all' | 'mcp' | 'oauth'
}) {
	const { actorKey } = useMatchedPageScope()
	const [filter, setFilter] = useState('')
	return (
		<PageSection
			query={integrationCatalogQuery(actorKey, { orgSlug })}
			label="Available services"
			minBlockSize={pickerHeight}
			loadWhenVisible
			placeholder={<p css={descriptionCss}>Loading available services…</p>}
		>
			{({ apps, hosted }) => {
				const direct = mode === 'mcp' ? [] : apps
				const tools = mode === 'oauth' ? [] : hosted
				const choices = renderIntegrationCatalogs(
					direct,
					tools,
					filter,
					orgSlug,
				)
				if (!direct.length && !tools?.length) return choices
				return (
					<section
						aria-label="Choose a service"
						css={{
							...cardCss,
							display: 'grid',
							blockSize: pickerHeight,
							gridTemplateRows: 'auto minmax(0,1fr)',
							gap: spacing.md,
							minWidth: 0,
						}}
					>
						<div css={{ display: 'grid', gap: spacing.sm }}>
							<label css={{ display: 'grid', gap: spacing.xs }}>
								<span css={fieldLabelCss}>Find a service</span>
								<Input
									type="search"
									autoComplete="off"
									placeholder="Search by name or task"
									value={filter}
									onChange={(event) => setFilter(event.currentTarget.value)}
								/>
							</label>
							{direct.length > 0 && tools && tools.length > 0 ? (
								<p css={descriptionCss}>
									Try direct sign-in first. For a package that uses a provider’s
									tools, choose the hosted option.
								</p>
							) : null}
						</div>
						<div
							css={{
								overflowY: 'auto',
								minWidth: 0,
								padding: spacing.xs,
							}}
						>
							{choices ?? (
								<p role="status" css={descriptionCss}>
									No services match. Try a different search or use the setup
									options below.
								</p>
							)}
						</div>
					</section>
				)
			}}
		</PageSection>
	)
}
