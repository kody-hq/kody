import { css } from '@tokenami/css'
import { useRef } from 'react'
import { Combobox } from '@base-ui/react/combobox'
import {
	overlayItemCss,
	overlayPopupCss,
	overlayPositionerCss,
} from '../components/overlay-styles.ts'
import type { FileMetadata } from '#universal/files.ts'
import type { PageBlock } from '#universal/workspace-page.ts'
import { colors, typography, spacing } from '#universal/styles/tokens.ts'

type TextKind = Extract<PageBlock, { text: string }>['kind']
const blockTypes: Array<{
	kind: TextKind
	label: string
	icon: string
	description: string
}> = [
	{ kind: 'paragraph', label: 'Text', icon: 'T', description: '' },
	{
		kind: 'heading',
		label: 'Heading',
		icon: 'H',
		description: 'Section title',
	},
	{
		kind: 'bullet',
		label: 'Bulleted list',
		icon: '≡',
		description: 'An unordered list',
	},
	{
		kind: 'ordered',
		label: 'Numbered list',
		icon: '1.',
		description: 'An ordered list',
	},
	{ kind: 'task', label: 'Checklist', icon: '☑', description: 'Track a task' },
	{
		kind: 'quote',
		label: 'Quote',
		icon: '❞',
		description: 'Set off a quotation',
	},
	{
		kind: 'callout',
		label: 'Callout',
		icon: '!',
		description: 'Highlight an important note',
	},
	{
		kind: 'collapse',
		label: 'Collapsible block',
		icon: '▸',
		description: 'Hide or show content',
	},
	{
		kind: 'link',
		label: 'Link card',
		icon: '↗',
		description: 'Preview a link',
	},
	{
		kind: 'mermaid',
		label: 'Mermaid diagram',
		icon: '◇',
		description: 'Draw a diagram from text',
	},
	{
		kind: 'code',
		label: 'Code',
		icon: '</>',
		description: 'Preserve code formatting',
	},
]
export type BlockChoice =
	| { kind: TextKind | 'toc' | 'table' }
	| { kind: 'file'; fileId: string }

export function BlockPicker({
	anchor,
	initialQuery = '',
	files,
	includeNonTextBlocks,
	onSelect,
	onClose,
}: {
	anchor: DOMRect
	initialQuery?: string
	files: Array<FileMetadata>
	includeNonTextBlocks: boolean
	onSelect: (choice: BlockChoice) => void
	onClose: (restoreFocus?: boolean) => void
}) {
	const input = useRef<HTMLInputElement>(null)
	const choices = [
		...blockTypes.map((type) => ({
			id: type.kind,
			label: type.label,
			icon: type.icon,
			description: type.description,
			choice: { kind: type.kind } as BlockChoice,
		})),
		...(includeNonTextBlocks
			? [
					{
						id: 'toc',
						label: 'Table of contents',
						icon: '≡',
						description: 'Link to headings on this page',
						choice: { kind: 'toc' } as BlockChoice,
					},
				]
			: []),
		...(includeNonTextBlocks
			? [
					{
						id: 'table',
						label: 'Table',
						icon: '▦',
						description: 'Rows and columns',
						choice: { kind: 'table' } as BlockChoice,
					},
				]
			: []),
		...(includeNonTextBlocks
			? files.map((file) => ({
					id: file.id,
					label: file.name,
					icon: '↗',
					description: 'Embed file',
					choice: { kind: 'file', fileId: file.id } as BlockChoice,
				}))
			: []),
	]
	return (
		<Combobox.Root<(typeof choices)[number]>
			open
			items={choices}
			defaultInputValue={initialQuery}
			autoHighlight
			itemToStringLabel={(entry) => entry.label}
			filter={(entry, query) =>
				(entry.label + ' ' + entry.description)
					.toLowerCase()
					.includes(query.toLowerCase().trim())
			}
			onOpenChange={(open, details) => {
				if (!open && details.reason !== 'item-press')
					onClose(details.reason === 'escape-key')
			}}
			onValueChange={(entry) => {
				if (entry) onSelect(entry.choice)
			}}
		>
			<Combobox.Portal>
				<Combobox.Positioner
					anchor={{ getBoundingClientRect: () => anchor }}
					align="start"
					sideOffset={4}
					{...css(overlayPositionerCss)}
				>
					<Combobox.Popup
						aria-label="Choose a block"
						initialFocus={input}
						finalFocus={false}
						{...css(overlayPopupCss, { '--width': '284px' })}
					>
						<Combobox.Input
							ref={input}
							aria-label="Search blocks and files"
							placeholder="Search blocks and files…"
							{...css({
								'--width': '100%',
								'--box-sizing': 'border-box',
								'--border': '0',
								'--border-bottom': `1px solid ${colors.borderSubtle}`,
								'--padding': `${spacing.sm} ${spacing.sm}`,
								'--background': 'transparent',
								'--color': 'currentColor',
								'--font-size': typography.fontSize.xs,
							})}
						/>
						<Combobox.List
							aria-label="Block types and files"
							{...css({ '--padding-top': spacing.xs })}
						>
							{(entry: (typeof choices)[number]) => (
								<Combobox.Item
									key={entry.id}
									value={entry}
									aria-label={entry.label}
									{...css(overlayItemCss)}
								>
									<span
										aria-hidden="true"
										{...css({
											'--width': '32px',
											'--height': '32px',
											'--border': `1px solid ${colors.border}`,
											'--border-radius': '5px',
											'--display': 'grid',
											'--place-items': 'center',
											'--background': colors.background,
											'--font-size': entry.icon.length > 1 ? '11px' : '20px',
											'--font-weight': 550,
											'--flex-shrink': 0,
										})}
									>
										{entry.icon}
									</span>
									<span
										{...css({
											'--display': 'grid',
											'--gap': '1px',
											'--min-width': '0',
										})}
									>
										<span
											{...css({
												'--font-size': typography.fontSize.xs,
												'--font-weight': 550,
												'--overflow': 'hidden',
												'--text-overflow': 'ellipsis',
												'--white-space': 'nowrap',
											})}
										>
											{entry.label}
										</span>
										<span
											{...css({
												'--font-size': '11px',
												'--color': colors.textMuted,
											})}
										>
											{entry.description}
										</span>
									</span>
								</Combobox.Item>
							)}
						</Combobox.List>
						<Combobox.Empty
							{...css({ '--padding': spacing.sm, '--color': colors.textMuted })}
						>
							No matching blocks or files.
						</Combobox.Empty>
					</Combobox.Popup>
				</Combobox.Positioner>
			</Combobox.Portal>
		</Combobox.Root>
	)
}
