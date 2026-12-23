import { useSyncExternalStore } from 'react'
import { isInMobileApp } from './mobile-shell.ts'

const subscribe = () => () => {}
export function useInMobileApp() {
	return useSyncExternalStore(subscribe, isInMobileApp, () => false)
}
