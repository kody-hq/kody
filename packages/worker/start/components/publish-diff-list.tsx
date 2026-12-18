/** @jsxImportSource @emotion/react */
import type { CSSObject } from '@emotion/react'
import type { AccountPackagePublishDiffFile } from '#universal/loader-data.ts'
import { reviewFilename } from '#universal/review-filename.ts'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import { renderIcon } from './icon.tsx'

export function PublishDiffList(props: {
	files: Array<AccountPackagePublishDiffFile>
	omittedCount: number
	heading?: string
}) {
	return (
		<section
			data-testid="package-publish-diff"
			css={{ display: 'grid', gap: spacing.sm }}
		>
			<h3
				css={{
					margin: 0,
					fontSize: typography.fontSize.base,
					fontWeight: typography.fontWeight.semibold,
					color: colors.text,
				}}
			>
				{props.heading ??
					(props.files.length === 0
						? 'Could not load a file diff for these commits'
						: `${props.files.length} file${props.files.length === 1 ? '' : 's'} changed`)}
			</h3>
			{props.omittedCount > 0 ? (
				<p css={{ margin: 0, color: colors.textMuted }}>
					{props.omittedCount} more file
					{props.omittedCount === 1 ? '' : 's'} omitted.
				</p>
			) : null}
			{props.files.length > 0 ? (
				<ul aria-label="Changed files" css={diffFilesCss}>
					{props.files.map((file) => (
						<li key={file.path}>
							<details
								data-testid="package-publish-diff-file"
								data-status={file.status}
								css={diffFileCss}
							>
								<summary css={diffSummaryCss}>
									{renderIcon('chevron-right')}
									<span css={diffStatusCss}>{file.status}</span>
									<code css={{ direction: 'ltr', unicodeBidi: 'isolate' }}>
										{reviewFilename(file.path)}
									</code>
								</summary>
								{file.binary ? (
									<PublishDiffBinaryChange binary={file.binary} />
								) : file.patch ? (
									<pre css={diffPatchCss}>{file.patch}</pre>
								) : (
									<p css={diffUnavailableCss}>
										Preview unavailable for this file.
									</p>
								)}
							</details>
						</li>
					))}
				</ul>
			) : null}
		</section>
	)
}

function shortBinaryHash(
	binary: NonNullable<AccountPackagePublishDiffFile['binary']>['before'],
) {
	return binary ? binary.sha256.slice(0, 12) : 'none'
}

function PublishDiffBinaryChange({
	binary,
}: {
	binary: NonNullable<AccountPackagePublishDiffFile['binary']>
}) {
	const current = binary.after ?? binary.before
	const wasm = binary.after?.wasm ?? null
	return (
		<div data-testid="package-publish-diff-binary" css={diffBinaryCss}>
			<p css={{ margin: 0 }}>
				Binary changed (<code>{shortBinaryHash(binary.before)}</code> to{' '}
				<code>{shortBinaryHash(binary.after)}</code>)
				{current ? `, ${current.byteSize.toLocaleString()} bytes` : ''}
			</p>
			{binary.after ? (
				<p css={{ margin: 0, color: colors.textMuted }}>
					SHA-256 <code>{binary.after.sha256}</code>
				</p>
			) : null}
			{wasm ? (
				<p css={{ margin: 0, color: colors.textMuted }}>
					WebAssembly imports:{' '}
					{wasm.imports.length > 0 ? wasm.imports.join(', ') : 'none'}. Exports:{' '}
					{wasm.exports.length > 0 ? wasm.exports.join(', ') : 'none'}.
				</p>
			) : null}
		</div>
	)
}

const diffBinaryCss: CSSObject = {
	display: 'grid',
	gap: spacing.xs,
	padding: spacing.sm,
	borderTop: `1px solid ${colors.border}`,
	fontSize: typography.fontSize.sm,
	color: colors.text,
	'& code': {
		font: `500 0.8rem/1.3 ${typography.fontFamilyMono}`,
		wordBreak: 'break-all',
	},
}

const diffFilesCss: CSSObject = {
	margin: 0,
	padding: 0,
	listStyle: 'none',
	borderRadius: radius.md,
	border: `1px solid ${colors.border}`,
	backgroundColor: colors.background,
	overflow: 'hidden',
	'& > li + li': { borderBlockStart: `1px solid ${colors.border}` },
}

const diffFileCss: CSSObject = {
	'&[open] > summary > [data-icon]': { transform: 'rotate(90deg)' },
}

const diffSummaryCss: CSSObject = {
	display: 'flex',
	alignItems: 'center',
	gap: spacing.xs,
	padding: spacing.sm,
	cursor: 'pointer',
	color: colors.text,
	'&::-webkit-details-marker': { display: 'none' },
	'&:hover': { backgroundColor: colors.primarySoftest },
	'&:focus-visible': {
		outline: `2px solid ${colors.primary}`,
		outlineOffset: '-2px',
	},
	'& > [data-icon]': {
		flexShrink: 0,
		color: colors.textMuted,
		'@media (prefers-reduced-motion: no-preference)': {
			transition: 'transform 150ms ease',
		},
	},
	'& code': {
		font: `500 0.85rem/1.3 ${typography.fontFamilyMono}`,
		overflowWrap: 'anywhere',
	},
}

const diffStatusCss: CSSObject = {
	flexShrink: 0,
	fontSize: typography.fontSize.xs,
	fontWeight: typography.fontWeight.semibold,
	textTransform: 'uppercase',
	letterSpacing: '0.04em',
	color: colors.textMuted,
}

const diffPatchCss: CSSObject = {
	margin: 0,
	padding: spacing.sm,
	overflowX: 'auto',
	borderTop: `1px solid ${colors.border}`,
	font: `400 0.78rem/1.45 ${typography.fontFamilyMono}`,
	whiteSpace: 'pre-wrap',
	color: colors.text,
}

const diffUnavailableCss: CSSObject = {
	margin: 0,
	padding: spacing.sm,
	borderTop: `1px solid ${colors.border}`,
	color: colors.textMuted,
}
