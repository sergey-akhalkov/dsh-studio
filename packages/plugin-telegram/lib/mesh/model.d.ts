/** Deterministic Hub state machine: every replica applies the same Raft commands. */
import type { InlineKeyboard } from '../telegram-client.js';
import { type HubCommand, type HubState, type HubTopic, type MeshQuestionAnswer, type StoredInteraction } from './protocol.js';
/** Render one question or approval card and its current inline keyboard. */
export declare function renderInteractionCard(interaction: StoredInteraction): {
    readonly text: string;
    readonly replyMarkup: InlineKeyboard;
};
/** Human-readable short outcome for one question answer batch. */
export declare function describeAnswer(answer: MeshQuestionAnswer): string;
/** Apply one committed command without side effects or wall-clock reads. */
export declare function applyHubCommand(previous: HubState, command: HubCommand, options?: {
    readonly provisional?: boolean;
}): HubState;
/** Convenience reducer used by tests and the Hub state holder. */
export declare class HubStateMachine {
    private current;
    private readonly source;
    constructor(initial?: HubState, source?: () => HubState);
    get state(): HubState;
    apply(_index: number, _term: number, command: unknown): void;
    reset(snapshot: HubState): void;
    snapshot(): HubState;
}
/** Key used for the single owner `/new` draft. */
export declare const DRAFT_KEY = "owner";
export declare function topicFor(state: HubState, nodeId: string, sessionId: string): HubTopic | undefined;
export declare function requireTopic(state: HubState, nodeId: string, sessionId: string): HubTopic | undefined;
