export declare function requestDesktopGrant({ challenge, origin, fetchFn, }: {
    challenge: string;
    origin?: string;
    fetchFn?: typeof fetch;
}): Promise<string>;
export declare function openDesktopApproval(value: string): Promise<boolean>;
