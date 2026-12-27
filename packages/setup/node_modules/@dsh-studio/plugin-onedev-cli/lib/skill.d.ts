import type { SkillProvider } from '@deepseek-ai/dsh-skill';
export declare const SKILL_NAME = "onedev-cli";
export declare const SKILL_DESCRIPTION = "Use for OneDev work through the plugin's tod_status, tod_help, and tod_run tools: discover installed tod commands, choose safe non-interactive invocations, query and edit issues, pull requests and builds, run jobs, configure the tod config file through the owner's terminal, and recover uncertain writes.";
/** Build the provider that lists one candidate and reads its body on demand. */
export declare function createSkillProvider(): SkillProvider;
