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
			minBlockSize="1px"
			loadWhenVisible
			placeholder={null}
		>
			{({ apps, hosted }) => {
				const direct = mode === 'mcp' ? [] : apps
				const tools = mode === 'oauth' ? [] : hosted
				if (!direct.length && !tools.length) return null
				const choices = renderIntegrationCatalogs(
					direct,
					tools,
					filter,
					orgSlug,
				)
				return (
					<section
						aria-label="Choose a service"
						css={{ ...cardCss, display: 'grid', gap: spacing.md, minWidth: 0 }}
					>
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
						{direct.length > 0 && tools.length > 0 ? (
							<p css={descriptionCss}>
								Try direct sign-in first. For a package that uses a provider’s
								tools, choose the hosted option.
							</p>
						) : null}
						{choices ? (
							<div
								css={{
									maxBlockSize: 'min(28rem, 55dvh)',
									overflowY: 'auto',
									minWidth: 0,
									padding: spacing.xs,
								}}
							>
								{choices}
							</div>
						) : (
							<p role="status" css={descriptionCss}>
								No services match. Try a different search or use the setup
								options below.
							</p>
						)}
					</section>
				)
			}}
		</PageSection>
	)
}
