export type PromptAsset = 'bootstrap.md' | 'maintenance.md' | 'escalation.md';
/** Private first-line marker identifying plugin-owned bootstrap tasks. */
export declare const BOOTSTRAP_MARKER = "<!-- dsh-studio:dependencies bootstrap=1 -->";
/** Read a packaged prompt asset from source or built-lib layouts. */
export declare function loadPromptAsset(name: PromptAsset): string;
export declare function bootstrapPrompt(): string;
/** True when a Schedule task prompt is a plugin-owned bootstrap instruction. */
export declare function isBootstrapPrompt(prompt: string): boolean;
export declare function maintenancePrompt(): string;
export declare function escalationPrompt(): string;
export declare function promptHash(prompt: string): string;
export declare const TASK_TITLE_PREFIX = "Dependencies \u2014 ";
/** Task title bounded to Schedule's 120-character limit. */
export declare function taskTitleFor(repositoryTitle: string): string;
