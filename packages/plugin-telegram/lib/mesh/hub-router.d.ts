import type { InlineKeyboard, TelegramCallbackQuery, TelegramMessage } from '../telegram-client.js';
import { type ConnectorMedia, type ConnectorStatus, type HubAction, type HubState, type MeshSessionRow, type StoredInteraction } from './protocol.js';
/** Deterministic short callback token for a Hub action. */
export declare function actionToken(action: HubAction): string;
/** Look up the interaction named by a callback marker. */
export declare function findInteraction(state: HubState, callRef: string): {
    readonly key: string;
    readonly interaction: StoredInteraction;
} | undefined;
/** Parse the trailing action marker from a quoted bot card. */
export declare function meshMarker(text: string | undefined): {
    callRef: string;
    copyId: string;
} | undefined;
/** Context supplying the identity checks of the Bound Hub. */
export interface MeshRoutingContext {
    readonly ownerId: number;
    readonly chatId: number;
    readonly boundChatId?: number;
    readonly boundOwnerId?: number;
    readonly botId?: number;
    readonly botUsername?: string;
    readonly state: HubState;
}
/** One message action the Hub executes. */
export type HubMessageAction = {
    readonly kind: 'ignore';
} | {
    readonly kind: 'start';
} | {
    readonly kind: 'machines';
} | {
    readonly kind: 'sessions';
} | {
    readonly kind: 'inbox';
    readonly threadId?: number;
} | {
    readonly kind: 'new';
    readonly idea: string;
    readonly targetNode?: string;
} | {
    readonly kind: 'stop';
    readonly nodeId: string;
    readonly sessionId: string;
    readonly threadId: number;
} | {
    readonly kind: 'verbosity';
    readonly nodeId: string;
    readonly sessionId: string;
    readonly threadId: number;
    readonly verbose: boolean;
} | {
    readonly kind: 'prompt';
    readonly nodeId: string;
    readonly sessionId: string;
    readonly threadId: number;
    readonly text: string;
} | {
    readonly kind: 'media';
    readonly nodeId: string;
    readonly sessionId: string;
    readonly threadId: number;
    readonly media: ConnectorMedia;
} | {
    readonly kind: 'reply';
    readonly callRef: string;
    readonly copyId: string;
    readonly text: string;
    readonly threadId: number;
} | {
    readonly kind: 'general-text';
    readonly text: string;
} | {
    readonly kind: 'superseded';
    readonly nodeId: string;
    readonly sessionId: string;
    readonly threadId: number;
    readonly authoritativeThreadId?: number;
} | {
    readonly kind: 'unsupported';
};
/** Classify one Telegram message for the mesh Hub. */
export declare function classifyHubMessage(message: TelegramMessage, context: MeshRoutingContext): HubMessageAction;
/** Callback actions decoded without trusting any user-supplied id as authority. */
export type HubCallbackAction = {
    readonly kind: 'act';
    readonly token: string;
} | {
    readonly kind: 'page';
    readonly scope: 'sessions' | 'machines' | 'inbox';
    readonly offset: number;
} | {
    readonly kind: 'question';
    readonly callRef: string;
    readonly copyId: string;
    readonly questionIndex: number;
    readonly optionIndex: number;
} | {
    readonly kind: 'question-done';
    readonly callRef: string;
    readonly copyId: string;
} | {
    readonly kind: 'approval';
    readonly callRef: string;
    readonly copyId: string;
    readonly decision: 'allow' | 'reject';
} | {
    readonly kind: 'unknown';
};
/** Decode one callback payload. */
export declare function parseHubCallback(data: string | undefined): HubCallbackAction;
/** Authorize one callback query by owner, bound chat and valid payload. */
export declare function classifyHubCallback(query: TelegramCallbackQuery, context: MeshRoutingContext): HubCallbackAction;
/** One machine with its live connector status during a picker refresh. */
export interface MachineView {
    readonly nodeId: string;
    readonly label: string;
    readonly online: boolean;
    readonly error?: string;
    readonly status?: ConnectorStatus;
    readonly sessions?: readonly MeshSessionRow[];
}
/** Render the root-session picker across machines. */
export declare function renderSessionsPanel(machines: readonly MachineView[], offset?: number): {
    readonly text: string;
    readonly keyboard: InlineKeyboard;
    readonly actions: Record<string, HubAction>;
};
/** Render the machine status panel. */
export declare function renderMachinesPanel(machines: readonly MachineView[]): {
    readonly text: string;
    readonly keyboard: InlineKeyboard;
};
/** Render `/inbox` attention items. */
export declare function renderInboxPanel(state: HubState, offset?: number): {
    readonly text: string;
    readonly keyboard: InlineKeyboard;
};
/** Render the first `/new` wizard step. */
export declare function renderNewMachines(machines: readonly MachineView[]): {
    readonly text: string;
    readonly keyboard: InlineKeyboard;
    readonly actions: Record<string, HubAction>;
};
/** Render the workspace step; a default-directory button is always available. */
export declare function renderNewWorkspaces(status: ConnectorStatus): {
    readonly text: string;
    readonly keyboard: InlineKeyboard;
    readonly actions: Record<string, HubAction>;
};
/** Render the preset step; an absent default uses the Host default preset. */
export declare function renderNewPresets(status: ConnectorStatus, workspaceId?: string): {
    readonly text: string;
    readonly keyboard: InlineKeyboard;
    readonly actions: Record<string, HubAction>;
};
/** Render an outcome edit for the latest copy of an interaction. */
export declare function renderInteractionOutcome(interaction: StoredInteraction): {
    readonly text: string;
    readonly replyMarkup: null;
};
/** Check a message thread against the replicated topic table. */
export declare function topicForThread(state: HubState, threadId: number | undefined): import("./protocol.js").HubTopic | undefined;
/** Whether a reply destination belongs to the given session. */
export declare function threadMatchesSession(state: HubState, nodeId: string, sessionId: string, threadId: number): boolean;
