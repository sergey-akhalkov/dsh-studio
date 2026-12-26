import type { Context } from '@deepseek-ai/cordis';
import type { SkillProvider } from '@deepseek-ai/dsh-skill';
/**
 * Answer-page adapter: shadows the separately installed upstream
 * answer-me-with-html skill with the DSH catalog description and deployment
 * policy, then registers one short always-on trigger section. The upstream
 * bundle owns the skill bytes, references, licenses, and renderer; this plugin
 * ships none of them and lists no skill without that package. The adapter rank
 * sits between a user skill and the bundled root, so a local override still
 * wins.
 */
/** Cordis plugin name, equal to the package name. */
export declare const name = "@dsh-studio/plugin-answer-page";
/** Services the registration depends on. */
export declare const inject: string[];
export declare function resolveUpstreamDirectory(env?: NodeJS.ProcessEnv): string | undefined;
/** Build the provider that shadows one installed upstream skill. */
export declare function createSkillProvider(directory: string): SkillProvider;
/** Row configuration; only an explicit false hides the trigger section. */
interface BundleConfig {
    alwaysOn?: boolean;
}
/** Register the installed upstream adapter and, unless opted out, the trigger section. */
export declare function apply(ctx: Context, config?: BundleConfig): void;
export {};
