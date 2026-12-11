import { Worker } from "node:worker_threads";
import type { CompatIssue, CompatReport, PluginCompat } from "@shared/types";
import { getConfig } from "../core/config";
import { gitOutput } from "../core/exec";
import { getSpawnEnv, pathReady, which } from "../core/path";
import { listPlugins } from "../plugins/library";
import type { CompatJob, CompatJobResult } from "./compatWorker";
import workerPath from "./compatWorker?modulePath";
import { isVencordRepo, vencordDir } from "./repo";

const WORKER_TIMEOUT_MS = 120_000;

let inFlight: Promise<CompatReport | null> | null = null;

function runWorker(job: CompatJob): Promise<CompatJobResult> {
    return new Promise((resolve, reject) => {
        const worker = new Worker(workerPath, { workerData: job });
        const timer = setTimeout(() => {
            worker.terminate();
            reject(new Error("The compatibility check timed out."));
        }, WORKER_TIMEOUT_MS);
        worker.once("message", (message: { ok: true; result: CompatJobResult } | { ok: false; error: string }) => {
            clearTimeout(timer);
            worker.terminate();
            if (message.ok) resolve(message.result);
            else reject(new Error(message.error));
        });
        worker.once("error", error => {
            clearTimeout(timer);
            reject(error);
        });
        worker.once("exit", code => {
            clearTimeout(timer);
            if (code !== 0) reject(new Error(`The compatibility check stopped (exit code ${code}).`));
        });
    });
}

async function buildReport(): Promise<CompatReport | null> {
    await pathReady();
    const dir = vencordDir();
    if (!isVencordRepo(dir) || !which("git")) return null;
    const plugins = listPlugins()
        .filter(plugin => plugin.enabled)
        .map(({ id, name, path }) => ({ id, name, path }));
    if (!plugins.length) return { current: [] };

    const behind = getConfig().lastUpdate?.behind ?? 0;
    const upstream = behind > 0 ? await gitOutput(["rev-parse", "--verify", "--quiet", "@{u}"], dir) : undefined;
    const { current, update } = await runWorker({ repoDir: dir, plugins, upstream: upstream || undefined, env: getSpawnEnv() });
    return { current, update: upstream && update ? { target: upstream.slice(0, 8), plugins: update } : undefined };
}

/** Checks the enabled user plugins against the installed Vencord version and – if there is one – the pending update. */
export function getCompatReport(): Promise<CompatReport | null> {
    // Requests that arrive while a check is running get its result instead of starting a second one.
    inFlight ??= buildReport().finally(() => {
        inFlight = null;
    });
    return inFlight;
}

export function describeCompatIssue(issue: CompatIssue) {
    const where = `${issue.file}:${issue.line}`;
    return issue.name ? `“${issue.name}” from ${issue.module} (${where})` : `the module ${issue.module} (${where})`;
}

export const describePluginCompat = (plugin: PluginCompat) => `${plugin.name ?? plugin.id} uses ${plugin.issues.map(describeCompatIssue).join(", ")}`;
