/**
 * Ambient browser / runtime globals for zero-build JSDoc typecheck (`tsc -p jsconfig.json`).
 * Lives outside `public/` so it adds zero bytes to browser/Worker bundles.
 */
declare const CHILLIN_API_URL: string | undefined;

interface TrustedHTML {
    toString(): string;
}

interface TrustedScriptURL {
    toString(): string;
}

interface TrustedTypePolicy {
    createHTML(input: string): TrustedHTML;
    createScriptURL?(input: string): TrustedScriptURL;
}

interface TrustedTypePolicyFactory {
    createPolicy(
        name: string,
        rules: {
            createHTML?: (input: string) => string;
            createScriptURL?: (input: string) => string;
        }
    ): TrustedTypePolicy;
}

declare const trustedTypes: TrustedTypePolicyFactory | undefined;

interface Window {
    DOMPurify?: {
        sanitize(dirty: string, config?: Record<string, any>): string;
    };
}
