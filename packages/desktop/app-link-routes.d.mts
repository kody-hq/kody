type AppLinkComponent = { '/': string; exclude?: true; comment: string }
export const appLinkComponents: Array<AppLinkComponent>
export function browserOnly(path: string, comment: string): AppLinkComponent
export function inApp(path: string, comment: string): AppLinkComponent
export function isDesktopPage(pathname: string): boolean
