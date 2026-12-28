/** Remote-agents Host half. Cluster services are implemented by the Host lane. */
import type { Context } from '@deepseek-ai/cordis';
export declare const name = "@dsh-studio/plugin-remote-agents";
export declare const inject: readonly string[];
/** Host plugin entry; the cluster service attaches here in the Host implementation lane. */
export declare function apply(_ctx: Context): void;
