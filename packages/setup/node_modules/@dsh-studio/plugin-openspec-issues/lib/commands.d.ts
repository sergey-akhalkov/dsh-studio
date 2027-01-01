export declare const COMMAND_DEFINITION_ID = "@dsh-studio/plugin-openspec-issues/command";
export declare const COMMAND_USAGE = "usage: /openspec-issues status | reconcile [binding] | retry <item> | rebind <item> <session>";
export interface CommandDeps {
    readonly engine: {
        status(): Record<string, unknown>;
        retry(key: string): Promise<void>;
        rebind(key: string, sessionId: string): Promise<void>;
    };
    readonly reconciler: {
        trigger(bindingId?: string): void;
    };
}
export declare function commandHandler(deps: CommandDeps): (invocation: {
    rawInput?: string;
}) => Promise<{
    kind: 'success';
    text: string;
}>;
