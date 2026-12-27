import { redactSecrets } from './redact.js';
import { loginCommand } from './resolver.js';
/** Sanitized runtime and configuration status with owner-run setup onboarding. */
export class TodStatusService {
    #options;
    constructor(options) {
        this.#options = options;
    }
    async get(exec) {
        const { comparison } = await this.#options.resolver.describe(this.#options.refreshHours, this.#options.now?.());
        const selected = comparison.selected;
        let authentication;
        if (selected === null) {
            authentication = {
                state: 'unavailable',
                tokenConfigured: false,
                trustCertsConfigured: false,
                credentialStorage: 'none',
                message: comparison.selectionError ?? 'No usable OneDev CLI executable is available.',
            };
        }
        else {
            try {
                authentication = await this.#options.auth.check(exec, selected);
            }
            catch (error) {
                if (exec.signal.aborted)
                    throw error;
                authentication = {
                    state: 'unknown',
                    tokenConfigured: false,
                    trustCertsConfigured: false,
                    credentialStorage: 'none',
                    message: redactSecrets(error instanceof Error ? error.message : String(error)),
                };
            }
        }
        const loginRequired = selected !== null &&
            (authentication.state === 'unauthenticated' || authentication.state === 'invalid');
        return {
            executable: selected,
            runtime: comparison,
            authentication,
            loginRequired,
            ...(loginRequired && selected !== null
                ? { loginCommand: loginCommand(selected.path, this.#options.platform) }
                : {}),
        };
    }
}
