import type { ClusterSetupStatus } from '@dsh-studio/mesh-core';
export type PlacementStatusValue = 'configured' | 'unconfigured' | 'unknown';
export type PlacementMode = 'cluster' | 'standalone' | 'blocked';
export interface PlacementSnapshot {
    readonly status: PlacementStatusValue;
    readonly mode: PlacementMode;
    readonly previouslyConfigured: boolean;
    readonly confirmationRequired: boolean;
    readonly confirmationId: string | null;
    readonly providerAvailable: boolean;
    readonly reason: string | null;
}
export declare const PLACEMENT_REASONS: {
    readonly providerUnavailable: 'automation placement service is unavailable while a cluster is configured';
    readonly unknown: 'cluster setup status is unknown';
    readonly removedConfirmation: 'cluster setup was removed; confirm standalone mode for this removal';
};
export declare function placementServiceAvailable(service: unknown): boolean;
export interface LeadershipSnapshot {
    readonly activeLeader: boolean;
    readonly quorum?: boolean;
    readonly leaderNodeId?: string | null;
    readonly term?: number;
    readonly epoch?: number | null;
}
export type SuppressionCause = 'non-leader-active-leader' | 'no-active-leader' | 'no-quorum' | 'unknown';
export interface PlacementObservation {
    readonly id: string;
    readonly taskId: string;
    readonly messageId?: string;
    readonly occurrenceAt?: string;
    readonly cause: SuppressionCause;
    readonly leadership: LeadershipSnapshot;
    readonly recordedAt: string;
}
export declare function decidePlacement(status: ClusterSetupStatus, providerAvailable: boolean, standaloneConfirmedFor: string | undefined): PlacementSnapshot;
