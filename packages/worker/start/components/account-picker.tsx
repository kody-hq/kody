/** @jsxImportSource @emotion/react */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useServerFn } from '@tanstack/react-start'
import { spacing } from '#universal/styles/tokens.ts'
import { createContext, useContext, type ReactNode, type Ref } from 'react'
import {
	loadAccountPicker,
	signOutAllAccounts,
	startAddAccount,
	switchAccount,
} from '#start/server/browser-account-switch'
import {
	maxBrowserAccounts,
	type AccountPickerData,
	type AccountPickerRow,
} from '#universal/account-switching.ts'
import { navigateAfterAccountChange } from '../account-change.ts'
import { leaveAfterSignOut } from '../sign-out-departure.ts'
import { renderIcon } from './icon.tsx'
import { MenuItem } from './menu.tsx'
import {
	renderIconWell,
	switcherActionsCss,
	switcherEyebrowCss,
	switcherLeadingCss,
	switcherRowCss,
	switcherRowDetailCss,
	switcherRowLabelCss,
	switcherRowTextCss,
} from './switcher-menu.tsx'
import { UserAvatar } from './user-avatar.tsx'

export const AccountPickerPreview =
	createContext<Array<AccountPickerRow> | null>(null)

export function PickerButton(props: {
	children: ReactNode
	onClick: () => void
	menu?: boolean
	disabled?: boolean
	current?: boolean
	label?: string
	title?: string
	testId?: string
	buttonRef?: Ref<HTMLButtonElement>
}) {
	const row = (
		// oxlint-disable-next-line kody-custom/prefer-shared-button -- switcher row uses the shared MenuItem
		<button
			ref={props.buttonRef}
			type="button"
			css={pickerButtonCss}
			disabled={props.disabled}
			aria-current={props.current ? 'true' : undefined}
			aria-label={props.label}
			title={props.title}
			data-testid={props.testId}
			onClick={props.onClick}
		>
			{props.children}
		</button>
	)
	return props.menu ? (
		<MenuItem
			nativeButton
			disabled={props.disabled}
			closeOnClick={false}
			render={row}
		/>
	) : (
		row
	)
}

function PickerIdentity({
	row,
	continuing,
}: {
	row: AccountPickerRow
	continuing?: boolean
}) {
	return (
		<>
			<span css={switcherLeadingCss}>
				<UserAvatar
					displayName={row.name}
					avatarUrl={row.avatarUrl}
					size={28}
					variant="well"
				/>
			</span>
			<span css={switcherRowTextCss}>
				<span css={switcherRowLabelCss}>
					{continuing ? `Continue as ${row.name}` : row.name}
				</span>
				<span css={switcherRowDetailCss}>{`@${row.username}`}</span>
				{row.status === 'sign-in-again' ? (
					<span css={switcherRowDetailCss}>Sign in again</span>
				) : null}
			</span>
			{row.status === 'current' ? renderIcon('check', { size: '1rem' }) : null}
		</>
	)
}

type PickerAction =
	| { type: 'switch'; index: number; targetId: string }
	| { type: 'add'; index?: number }
	| { type: 'sign-out' }

function usePickerActions(
	expectedActor: string | null,
	redirectTo?: string | null,
) {
	const add = useServerFn(startAddAccount)
	const activate = useServerFn(switchAccount)
	const signOut = useServerFn(signOutAllAccounts)
	const queryClient = useQueryClient()
	return useMutation({
		mutationFn: async (action: PickerAction) => {
			switch (action.type) {
				case 'add':
					if (!expectedActor) throw new Error('Sign in to add an account.')
					return add({
						data: { expectedActor, index: action.index, redirectTo },
					})
				case 'switch':
					return activate({
						data: {
							expectedActor,
							index: action.index,
							targetId: action.targetId,
							redirectTo,
						},
					})
				case 'sign-out':
					return signOut({ data: { expectedActor } })
			}
		},
		onSuccess: ({ location }, action) => {
			if (action.type === 'sign-out')
				return leaveAfterSignOut(queryClient, () =>
					navigateAfterAccountChange(location),
				)
			if (action.type === 'add') window.location.assign(location)
			else navigateAfterAccountChange(location)
		},
		onError: (error) => {
			if (error.message.startsWith('Your browser account changed'))
				window.location.reload()
		},
	})
}

export function AccountsPicker({
	expectedActor,
	onBack,
	menu = false,
	redirectTo,
}: {
	expectedActor: string | null
	onBack: () => void
	menu?: boolean
	redirectTo?: string
}) {
	const load = useServerFn(loadAccountPicker)
	const previewRows = useContext(AccountPickerPreview)
	const query = useQuery({
		queryKey: ['browser-account-picker', expectedActor],
		queryFn: () => load(),
		gcTime: 0,
		enabled: !previewRows,
	})
	const actions = usePickerActions(expectedActor, redirectTo)
	const rows = previewRows ?? query.data?.rows
	const pending = !previewRows && query.isPending
	const dispatch = (action: PickerAction) => {
		if (!previewRows) actions.mutate(action)
	}
	const atCapacity = (rows?.length ?? 0) >= maxBrowserAccounts
	const error = actions.error ?? query.error
	return (
		<div
			role="group"
			aria-label="Accounts"
			aria-busy={pending || actions.isPending}
		>
			<PickerButton menu={menu} onClick={onBack} label="Back to your account">
				<span css={switcherLeadingCss}>
					{renderIcon('arrow-left', { size: '1rem' })}
				</span>
				<span css={switcherEyebrowCss}>Accounts</span>
			</PickerButton>
			<div css={{ position: 'relative', minHeight: '3rem' }}>
				{rows?.map((row) => (
					<PickerButton
						menu={menu}
						key={row.index}
						current={row.status === 'current'}
						disabled={actions.isPending || row.status === 'current'}
						onClick={() =>
							dispatch(
								row.status === 'sign-in-again'
									? { type: 'add', index: row.index }
									: {
											type: 'switch',
											index: row.index,
											targetId: row.targetId,
										},
							)
						}
					>
						<PickerIdentity row={row} />
					</PickerButton>
				))}
				{pending ? (
					<span role="status" css={pickerStatusCss}>
						Loading accounts…
					</span>
				) : null}
			</div>
			<div css={switcherActionsCss}>
				<PickerButton
					menu={menu}
					onClick={() => dispatch({ type: 'add' })}
					disabled={!rows || actions.isPending || atCapacity}
					title={
						atCapacity
							? 'Sign out of an account before adding another.'
							: undefined
					}
				>
					<span css={switcherLeadingCss}>{renderIconWell('plus')}</span>
					<span css={switcherRowTextCss}>
						<span css={switcherRowLabelCss}>Add account</span>
						{atCapacity ? (
							<span css={switcherRowDetailCss}>Account limit reached</span>
						) : null}
					</span>
				</PickerButton>
				{rows && rows.length > 1 ? (
					<PickerButton
						menu={menu}
						disabled={actions.isPending}
						onClick={() => dispatch({ type: 'sign-out' })}
					>
						<span css={switcherLeadingCss}>{renderIconWell('lock')}</span>
						<span css={switcherRowLabelCss}>Sign out of all accounts</span>
					</PickerButton>
				) : null}
			</div>
			{error ? <p role="alert">{error.message}</p> : null}
		</div>
	)
}

export function ContinueBrowserAccounts({
	picker,
	redirectTo,
}: {
	picker: AccountPickerData
	redirectTo: string | null
}) {
	const actions = usePickerActions(null, redirectTo)
	if (!picker.rows.length) return null
	return (
		<div role="group" aria-label="Continue as" aria-busy={actions.isPending}>
			{picker.rows.map((row) => (
				<PickerButton
					key={row.index}
					disabled={actions.isPending}
					onClick={() =>
						actions.mutate({
							type: 'switch',
							index: row.index,
							targetId: row.targetId,
						})
					}
				>
					<PickerIdentity row={row} continuing />
				</PickerButton>
			))}
			{actions.error ? <p role="alert">{actions.error.message}</p> : null}
		</div>
	)
}

const pickerButtonCss = {
	...switcherRowCss,
	font: 'inherit',
	textAlign: 'start',
	width: '100%',
	background: 'transparent',
	border: 0,
	cursor: 'pointer',
	'&:disabled': { cursor: 'default' },
} as const

const pickerStatusCss = {
	position: 'absolute',
	inset: 0,
	padding: spacing.sm,
} as const
