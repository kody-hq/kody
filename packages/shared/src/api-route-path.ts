export function apiRoutePathSegments(pathname: string): Array<string> {
	return pathname.split('/').filter(Boolean)
}
