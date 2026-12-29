/** @jsxImportSource @emotion/react */
import { useState } from 'react'
import type { McpServerExposure } from '#worker/mcp-client/exposure.ts'
import { Button } from '../components/button.tsx'
import { Checkbox } from '../components/choice-controls.tsx'
import {
	type McpServerListItem,
	mcpCodeCss,
	mcpDetailSectionCss,
} from './account-mcp-servers-shared.tsx'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import {
	descriptionCss,
	sectionTitleCss,
} from '#universal/styles/style-primitives.ts'

const kinds = [
	{ key: 'prompts', label: 'Prompts' },
	{ key: 'resources', label: 'Resources' },
	{ key: 'resourceTemplates', label: 'Resource templates' },
] as const

const choiceCss = {
	display: 'flex',
	gap: spacing.xs,
	alignItems: 'center',
	minWidth: 0,
	color: colors.text,
	fontSize: typography.fontSize.sm,
	overflowWrap: 'anywhere',
} as const

/**
 * Choose which prompts, resources and resource templates of this server
 * Kody publishes on its own /mcp endpoint. Nothing is published by default.
 */
export function McpServerExposureForm(props: {
	server: McpServerListItem
	saving: boolean
	onSave: (exposure: McpServerExposure) => void
}) {
	const { server, saving, onSave } = props
	const [draft, setDraft] = useState<McpServerExposure>(server.exposure ?? {})
	const headingId = `mcp-server-exposure-heading-${server.id}`
	const toolsOnly = Boolean(server.allowedTools)
	return (
		<section
			data-testid="mcp-server-exposure"
			aria-labelledby={headingId}
			css={mcpDetailSectionCss}
		>
			<h3 id={headingId} css={sectionTitleCss}>
				Publish on Kody MCP
			</h3>
			<p css={{ ...descriptionCss, fontSize: typography.fontSize.sm }}>
				Choose which prompts and resources of this server appear on your Kody
				MCP endpoint, named like{' '}
				<code css={mcpCodeCss}>{server.name}/name</code>. Nothing is published
				until you choose it. Tools are never published; call them from execute.
			</p>
			{toolsOnly ? (
				<p css={{ ...descriptionCss, fontSize: typography.fontSize.sm }}>
					This connection is limited to chosen tools, so it has no prompts or
					resources to publish.
				</p>
			) : (
				<>
					{kinds.map(({ key, label }) => {
						const value = draft[key]
						const available = server.exposable?.[key] ?? []
						// Keep a chosen entry the server no longer lists visible.
						const options = [
							...new Set([
								...available,
								...(Array.isArray(value) ? value : []),
							]),
						]
						const chosen = Array.isArray(value) ? value : []
						return (
							<fieldset
								key={key}
								css={{
									display: 'grid',
									gap: spacing.xs,
									margin: 0,
									padding: 0,
									border: 'none',
									minWidth: 0,
								}}
							>
								<legend
									css={{
										padding: 0,
										color: colors.text,
										fontSize: typography.fontSize.sm,
										fontWeight: typography.fontWeight.medium,
									}}
								>
									{label}
								</legend>
								<label css={choiceCss}>
									<Checkbox
										checked={value === 'all'}
										disabled={saving}
										onChange={() =>
											setDraft({
												...draft,
												[key]: value === 'all' ? undefined : 'all',
											})
										}
									/>
									<span>All, including ones added later</span>
								</label>
								{value === 'all' ? null : options.length === 0 ? (
									<p
										css={{
											...descriptionCss,
											fontSize: typography.fontSize.sm,
										}}
									>
										This server lists none.
									</p>
								) : (
									<div
										css={{
											display: 'grid',
											gap: spacing.xs,
											paddingLeft: spacing.lg,
										}}
									>
										{options.map((option) => {
											const checked = chosen.includes(option)
											return (
												<label key={option} css={choiceCss}>
													<Checkbox
														checked={checked}
														disabled={saving}
														onChange={() => {
															const next = checked
																? chosen.filter((item) => item !== option)
																: [...chosen, option]
															setDraft({
																...draft,
																[key]: next.length > 0 ? next : undefined,
															})
														}}
													/>
													<code css={mcpCodeCss}>{option}</code>
												</label>
											)
										})}
									</div>
								)}
							</fieldset>
						)
					})}
					<div>
						<Button
							type="button"
							data-testid="save-mcp-server-exposure"
							disabled={saving}
							onClick={() => onSave(draft)}
							variant="secondary"
							mobileFullWidth
							pending={saving}
							pendingLabel="Saving…"
						>
							Save published items
						</Button>
					</div>
				</>
			)}
		</section>
	)
}
