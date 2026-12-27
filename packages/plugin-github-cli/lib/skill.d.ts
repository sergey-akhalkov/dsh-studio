import type { SkillProvider } from '@deepseek-ai/dsh-skill';
export declare const SKILL_NAME = "github-cli";
export declare const SKILL_DESCRIPTION = "Use for GitHub work through the plugin's gh_status, gh_help, and gh_run tools: discover installed GitHub CLI commands, choose safe non-interactive invocations, review pull requests, inspect Actions, target repositories, authenticate through the owner's terminal, and recover uncertain writes.";
/** Build the provider that lists one candidate and reads its body on demand. */
export declare function createSkillProvider(): SkillProvider;
