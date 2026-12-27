import { redactSecrets } from './redact.js';
import { loginCommand, validateHostname } from './resolver.js';
/** Sanitized runtime and auth status with owner-run login onboarding. */
export class GhStatusService {
    #options;
    constructor(options) {
        this.#options = options;
    }
    async get(exec, hostname) {
        const host = validateHostname(hostname);
        const { comparison } = await this.#options.resolver.describe(this.#options.refreshHours, this.#options.now?.());
        const selected = comparison.selected;
        let authentication;
        if (selected === null) {
            authentication = {
                host,
                state: 'unavailable',
                accounts: [],
                plaintextFallback: false,
                message: comparison.selectionError ?? 'No usable GitHub CLI executable is available.',
            };
        }
        else {
            try {
                authentication = await this.#options.auth.check(exec, selected, host);
            }
            catch (error) {
                if (exec.signal.aborted)
                    throw error;
                authentication = {
                    host,
                    state: 'unknown',
                    accounts: [],
                    plaintextFallback: false,
                    message: redactSecrets(error instanceof Error ? error.message : String(error)),
                };
            }
        }
        const loginRequired = selected !== null &&
            (authentication.state === 'unauthenticated' || authentication.state === 'invalid');
        return {
            host,
            executable: selected,
            runtime: comparison,
            authentication,
            loginRequired,
            ...(loginRequired && selected !== null
                ? { loginCommand: loginCommand(selected.path, host, this.#options.platform) }
                : {}),
        };
    }
}
