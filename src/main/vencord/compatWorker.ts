import { parentPort, workerData } from "node:worker_threads";
import type { PluginCompat } from "@shared/types";
import { analyzeCompat, type CompatPlugin } from "./compat";

export interface CompatJob {
    repoDir: string;
    plugins: CompatPlugin[];
    upstream?: string;
    env: NodeJS.ProcessEnv;
}

export interface CompatJobResult {
    current: PluginCompat[];
    update: PluginCompat[] | null;
}

/** Runs the compatibility check off the main thread: scanning plugin files and Vencord sources is CPU-bound. */
async function run({ repoDir, plugins, upstream, env }: CompatJob): Promise<CompatJobResult> {
    const [current, update] = await Promise.all([
        analyzeCompat(repoDir, plugins, "HEAD", undefined, env),
        upstream ? analyzeCompat(repoDir, plugins, upstream, "HEAD", env) : null
    ]);
    return { current, update };
}

run(workerData as CompatJob).then(
    result => parentPort?.postMessage({ ok: true, result }),
    error => parentPort?.postMessage({ ok: false, error: String((error as Error)?.message ?? error) })
);
