import type {
    AppConfig,
    AppUpdateState,
    CompatReport,
    DiscordInstall,
    EnvStatus,
    LogLine,
    StageResult,
    TaskResult,
    TaskState,
    UserPlugin,
    VencordStatus
} from "@shared/types";
import { create } from "zustand";

export type Page = "dashboard" | "install" | "plugins" | "console" | "settings";
type Scope = "config" | "env" | "discord" | "vencord" | "plugins";

export interface Toast {
    id: number;
    kind: "success" | "error" | "info";
    title: string;
    text?: string;
}

interface State {
    page: Page;
    config: AppConfig | null;
    env: EnvStatus | null;
    discord: DiscordInstall[];
    vencord: VencordStatus | null;
    plugins: UserPlugin[];
    task: TaskState | null;
    toasts: Toast[];
    loaded: Record<Scope, boolean>;
    stage: StageResult | null;
    logOpen: boolean;
    compat: CompatReport | null;
    appUpdate: AppUpdateState;
    appUpdateDismissed: boolean;
    setPage(p: Page): void;
    setStage(s: StageResult | null): void;
    setLogOpen(open: boolean): void;
    refresh(...scopes: Scope[]): Promise<void>;
    refreshCompat(): Promise<CompatReport | null>;
    toast(t: Omit<Toast, "id">): void;
    dismissToast(id: number): void;
}

let toastId = 1;
const MAX_LOGS = 4000;

/** Output lines live in their own store: they change many times per second during a build and must not re-run every selector of the app. */
export const useLogStore = create<{ logs: LogLine[]; append(lines: LogLine[]): void; clear(): void }>(set => ({
    logs: [],
    append: lines =>
        set(s => {
            const logs = s.logs.concat(lines);
            return { logs: logs.length > MAX_LOGS ? logs.slice(-MAX_LOGS + 500) : logs };
        }),
    clear: () => set({ logs: [] })
}));

export async function clearLogs() {
    await window.vu.clearLogs();
    useLogStore.getState().clear();
}

export const useStore = create<State>((set, get) => ({
    page: "dashboard",
    config: null,
    env: null,
    discord: [],
    vencord: null,
    plugins: [],
    task: null,
    toasts: [],
    loaded: { config: false, env: false, discord: false, vencord: false, plugins: false },
    stage: null,
    logOpen: false,
    compat: null,
    appUpdate: { phase: "idle" },
    appUpdateDismissed: false,
    setPage: page => set({ page }),
    setStage: stage => set({ stage }),
    setLogOpen: logOpen => set({ logOpen }),

    async refresh(...scopes) {
        const all: Scope[] = scopes.length ? scopes : ["config", "env", "discord", "vencord", "plugins"];
        const jobs: Promise<void>[] = [];
        const mark = (s: Scope) => set(st => ({ loaded: { ...st.loaded, [s]: true } }));
        for (const s of all) {
            const job = (async () => {
                try {
                    switch (s) {
                        case "config":
                            set({ config: await window.vu.getConfig() });
                            break;
                        case "env":
                            set({ env: await window.vu.env.status() });
                            break;
                        case "discord":
                            set({ discord: await window.vu.discord.list() });
                            break;
                        case "vencord":
                            set({ vencord: await window.vu.vencord.status() });
                            break;
                        case "plugins":
                            set({ plugins: await window.vu.plugins.list() });
                            break;
                    }
                } catch (e) {
                    console.error(`refresh ${s}`, e);
                } finally {
                    mark(s);
                }
            })();
            jobs.push(job);
        }
        await Promise.all(jobs);
    },

    async refreshCompat() {
        try {
            const compat = await window.vu.vencord.compat();
            set({ compat });
            return compat;
        } catch (e) {
            console.error("compatibility check", e);
            return null;
        }
    },

    toast(t) {
        const id = toastId++;
        set(st => ({ toasts: [...st.toasts, { ...t, id }].slice(-4) }));
        setTimeout(() => get().dismissToast(id), t.kind === "error" ? 9000 : 4500);
    },
    dismissToast(id) {
        set(st => ({ toasts: st.toasts.filter(t => t.id !== id) }));
    }
}));

let pending = new Set<Scope>();
let timer: ReturnType<typeof setTimeout> | null = null;

function scheduleRefresh(scopes: Scope[]) {
    for (const s of scopes) pending.add(s);
    if (timer) return;
    timer = setTimeout(() => {
        const list = [...pending];
        pending = new Set();
        timer = null;
        useStore.getState().refresh(...list);
    }, 120);
}

export function initStore() {
    const st = useStore.getState();
    st.refresh();
    window.vu.getLogs().then(logs => useLogStore.setState({ logs }));
    window.vu.currentTask().then(task => task && useStore.setState({ task }));
    window.vu.appUpdate.state().then(appUpdate => useStore.setState({ appUpdate }));

    return window.vu.onEvent(e => {
        if (e.type === "logs") {
            useLogStore.getState().append(e.lines);
        } else if (e.type === "task") {
            const prev = useStore.getState().task;
            useStore.setState({ task: e.task });
            if (e.task.status !== "running" && prev?.status === "running") {
                scheduleRefresh(["vencord", "discord", "plugins", "config"]);
            }
        } else if (e.type === "changed") {
            scheduleRefresh(e.scope);
        } else if (e.type === "appUpdate") {
            useStore.setState({ appUpdate: e.state });
        }
    });
}

export const useBusy = () => useStore(s => s.task?.status === "running");

export async function act<T>(promise: Promise<TaskResult<T>>, success?: string | ((data: T | undefined) => string | null)) {
    const res = await promise;
    const { toast } = useStore.getState();
    if (res.ok) {
        const msg = typeof success === "function" ? success(res.data) : success;
        if (msg) toast({ kind: "success", title: msg });
    } else if (res.error) {
        toast({ kind: "error", title: res.error, text: res.hint });
    }
    return res;
}
