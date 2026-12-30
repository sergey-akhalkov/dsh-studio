export const PLACEMENT_REASONS = {
    providerUnavailable: 'automation placement service is unavailable while a cluster is configured',
    unknown: 'cluster setup status is unknown',
    removedConfirmation: 'cluster setup was removed; confirm standalone mode for this removal',
};
export function placementServiceAvailable(service) {
    if (typeof service !== 'object' || service === null)
        return false;
    const candidate = service;
    return (typeof candidate.createLeaderTask === 'function' &&
        typeof candidate.leadershipSnapshot === 'function');
}
export function decidePlacement(status, providerAvailable, standaloneConfirmedFor) {
    if (status.status === 'configured') {
        if (!providerAvailable) {
            return {
                status: 'configured',
                mode: 'blocked',
                previouslyConfigured: status.previouslyConfigured,
                confirmationRequired: false,
                confirmationId: null,
                providerAvailable: false,
                reason: PLACEMENT_REASONS.providerUnavailable,
            };
        }
        return {
            status: 'configured',
            mode: 'cluster',
            previouslyConfigured: status.previouslyConfigured,
            confirmationRequired: false,
            confirmationId: null,
            providerAvailable: true,
            reason: null,
        };
    }
    if (status.status === 'unknown') {
        const reason = status.reason !== undefined && status.reason.trim() !== ''
            ? status.reason
            : PLACEMENT_REASONS.unknown;
        return {
            status: 'unknown',
            mode: 'blocked',
            previouslyConfigured: status.previouslyConfigured,
            confirmationRequired: false,
            confirmationId: null,
            providerAvailable,
            reason,
        };
    }
    if (status.previouslyConfigured) {
        const removalId = status.removalId ?? null;
        const confirmed = removalId !== null && standaloneConfirmedFor === removalId;
        if (confirmed) {
            return {
                status: 'unconfigured',
                mode: 'standalone',
                previouslyConfigured: true,
                confirmationRequired: false,
                confirmationId: null,
                providerAvailable,
                reason: null,
            };
        }
        return {
            status: 'unconfigured',
            mode: 'blocked',
            previouslyConfigured: true,
            confirmationRequired: true,
            confirmationId: removalId,
            providerAvailable,
            reason: PLACEMENT_REASONS.removedConfirmation,
        };
    }
    return {
        status: 'unconfigured',
        mode: 'standalone',
        previouslyConfigured: false,
        confirmationRequired: false,
        confirmationId: null,
        providerAvailable,
        reason: null,
    };
}
