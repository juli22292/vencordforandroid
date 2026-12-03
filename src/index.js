import { Settings, SettingsStore, PlainSettings, definePluginSettings, OptionType } from "./core/Settings.js";
import { Patcher, Webpack, Metro } from "./core/Patcher.js";
import { PluginManager, definePlugin } from "./core/PluginManager.js";
import { Updater, CORE_VERSION, CORE_REPO, CORRUPTED_VERSIONS } from "./core/Updater.js";
import { BUILTIN_PLUGINS } from "./plugins/builtinPlugins.js";
import { SettingsInjector } from "./ui/DiscordSettingsInjector.js";

function logRuntime(message, level = 1) {
    const text = `[VencordForAndroid] ${message}`;
    try {
        if (typeof globalThis.nativeLoggingHook === "function") globalThis.nativeLoggingHook(text, level);
        else globalThis.console?.[level >= 3 ? "error" : "log"]?.(text);
    } catch {}
}

function findNativeSettingsCache() {
    const lookups = [
        () => globalThis.__turboModuleProxy?.("NativeCacheModule"),
        () => globalThis.nativeModuleProxy?.NativeCacheModule,
        () => Patcher.Common.ReactNative?.TurboModuleRegistry?.get?.("NativeCacheModule"),
        () => Patcher.Common.ReactNative?.NativeModules?.NativeCacheModule,
        () => Patcher.Common.ReactNative?.NativeModules?.MMKVManager
    ];
    for (const lookup of lookups) {
        try {
            const candidate = lookup();
            if (typeof candidate?.getItem === "function" && typeof candidate.setItem === "function") return candidate;
        } catch {}
    }
    return null;
}

class VencordForAndroidRuntime {
    constructor() {
        this.version = CORE_VERSION;
        this.corruptedVersions = CORRUPTED_VERSIONS;
        this.repository = CORE_REPO;
        this.initialized = false;
        this.phase = "waiting";
        this.storage = "pending";
        this.Settings = Settings;
        this.SettingsStore = SettingsStore;
        this.PlainSettings = PlainSettings;
        this.Patcher = Patcher;
        this.Webpack = Webpack;
        this.Metro = Metro;
        this.Plugins = PluginManager;
        this.Updater = Updater;
        this.UI = SettingsInjector;
        this.definePlugin = definePlugin;
        this.definePluginSettings = definePluginSettings;
        this.OptionType = OptionType;
    }

    init() {
        if (this.initialized) return;
        PluginManager.registerAll(BUILTIN_PLUGINS);
        this.initialized = true;
        try {
            SettingsInjector.init();
        } catch (error) {
            logRuntime(`settings setup failed: ${error}`, 3);
        }
    }

    async startPlugins() {
        if (!this.initialized || this.phase !== "waiting") return;
        this.phase = "starting";
        try {
            const hasNativeCache = await Settings.connectNativeCache(findNativeSettingsCache());
            if (!this.initialized) return;
            this.storage = hasNativeCache ? "native" : "fallback";
            PluginManager.startAllEnabled();
            this.phase = "ready";
            logRuntime(`runtime ready v${this.version} (storage: ${this.storage}; plugins: ${PluginManager.running.size})`);
            if (Settings.get("autoUpdate") && typeof fetch === "function") {
                void Updater.checkForUpdates();
            }
        } catch (error) {
            this.phase = "failed";
            logRuntime(`runtime startup failed: ${error}`, 3);
        }
    }

    getRuntimeStatus() {
        return { phase: this.phase, storage: this.storage, startedPlugins: PluginManager.running.size };
    }

    uninstall() {
        SettingsInjector.unpatchAll();
        PluginManager.uninstallAll();
        this.initialized = false;
        this.phase = "stopped";
    }
}

export const VencordForAndroid = new VencordForAndroidRuntime();

const startVencordPlugins = () => {
    // Let synchronous Metro startup finish before looking up native modules.
    Promise.resolve().then(() => VencordForAndroid.startPlugins()).catch((err) => {
        globalThis.console?.error?.("[VencordForAndroid] Startup failed:", err);
    });
};

if (!globalThis.VencordForAndroid?.initialized) {
    const previous = globalThis.VencordForAndroid;
    globalThis.VencordForAndroid = VencordForAndroid;
    if (!globalThis.Vencord || globalThis.Vencord === previous) globalThis.Vencord = VencordForAndroid;
    logRuntime(`bootstrap evaluated v${CORE_VERSION}`);
    try {
        if (!Patcher.observeMetroDefinitions(startVencordPlugins)) {
            logRuntime("Metro definition hook is unavailable", 3);
        }
    } catch (error) {
        logRuntime(`Metro setup failed: ${error}`, 3);
    }
    try {
        VencordForAndroid.init();
    } catch (error) {
        logRuntime(`runtime initialization failed: ${error}`, 3);
    }
    if (typeof globalThis.__r === "function") startVencordPlugins();
}

export default VencordForAndroid;
