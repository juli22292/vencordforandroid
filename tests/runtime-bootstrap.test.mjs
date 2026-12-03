import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

import { Settings, SettingsStoreService } from "../src/core/Settings.js";

test("native settings preserve edits made while stored settings are still loading", async () => {
    const store = new SettingsStoreService();
    const writes = [];
    let finishRead;
    const ready = store.connectNativeCache({
        getItem: () => new Promise((resolve) => { finishRead = resolve; }),
        setItem: (_key, value) => writes.push(JSON.parse(value))
    });

    store.set("autoUpdate", false);
    store.setPluginOption("TextReplace", "stringRules", [{ find: "hi", replace: "hello" }]);
    store.setPluginEnabled("SilentTyping", false);
    finishRead(JSON.stringify({
        safeMode: true,
        plugins: {
            SilentTyping: { enabled: true, options: { showTypingIn: "123" } },
            TextReplace: { enabled: true, options: { regexRules: [{ find: "^ok", replace: "OK" }] } }
        }
    }));

    assert.equal(await ready, true);
    assert.equal(writes.length, 1);
    assert.equal(store.get("safeMode"), true);
    assert.equal(store.get("autoUpdate"), false);
    assert.deepEqual(store.getPluginConfig("SilentTyping"), { enabled: false, options: { showTypingIn: "123" } });
    assert.deepEqual(store.getPluginConfig("TextReplace"), {
        enabled: true,
        options: {
            regexRules: [{ find: "^ok", replace: "OK" }],
            stringRules: [{ find: "hi", replace: "hello" }]
        }
    });
});

test("startup logs real evaluation and starts when Discord's native cache lookup throws", async () => {
    const logs = [];
    const prior = {
        define: Object.getOwnPropertyDescriptor(globalThis, "__d"),
        require: globalThis.__r,
        turbo: globalThis.__turboModuleProxy,
        log: globalThis.nativeLoggingHook,
        vencord: globalThis.Vencord,
        runtime: globalThis.VencordForAndroid
    };
    try {
        Settings.set("autoUpdate", false);
        globalThis.nativeLoggingHook = (line) => logs.push(line);
        globalThis.__turboModuleProxy = () => { throw new Error("module unavailable via TurboModule"); };
        globalThis.__r = () => {};
        const { VencordForAndroid: runtime } = await import("../src/index.js");
        await new Promise(setImmediate);
        assert.equal(runtime.getRuntimeStatus().phase, "ready");
        assert.equal(runtime.getRuntimeStatus().storage, "fallback");
        assert.ok(logs.some((log) => log.includes("bootstrap evaluated")));
        assert.ok(logs.some((log) => log.includes("runtime ready")));
        runtime.uninstall();
    } finally {
        if (prior.define) Object.defineProperty(globalThis, "__d", prior.define);
        else delete globalThis.__d;
        globalThis.__r = prior.require;
        globalThis.__turboModuleProxy = prior.turbo;
        globalThis.nativeLoggingHook = prior.log;
        globalThis.Vencord = prior.vencord;
        globalThis.VencordForAndroid = prior.runtime;
    }
});

test("early bootstrap starts when Metro's first factory has a nonzero ID", async () => {
    const prior = {
        define: Object.getOwnPropertyDescriptor(globalThis, "__d"),
        require: Object.getOwnPropertyDescriptor(globalThis, "__r"),
        vencord: globalThis.Vencord,
        runtime: globalThis.VencordForAndroid
    };
    try {
        delete globalThis.__d;
        delete globalThis.__r;
        Settings.set("autoUpdate", false);
        const { VencordForAndroid: runtime } = await import("../src/index.js?early-entry");
        assert.equal(runtime.getRuntimeStatus().phase, "waiting");

        const factories = new Map();
        globalThis.__d = (factory, id) => factories.set(id, factory);
        globalThis.__r = (id) => {
            const record = { exports: {} };
            factories.get(id)(globalThis, globalThis.__r, null, null, record, record.exports, []);
            return record.exports;
        };
        globalThis.__d((_global, _require, _importDefault, _importAll, _record, exports) => {
            exports.hostValue = "native";
        }, 42);
        assert.equal(globalThis.__r(42).hostValue, "native");
        await new Promise(setImmediate);
        assert.equal(runtime.getRuntimeStatus().phase, "ready");
        runtime.uninstall();
    } finally {
        if (prior.define) Object.defineProperty(globalThis, "__d", prior.define);
        else delete globalThis.__d;
        if (prior.require) Object.defineProperty(globalThis, "__r", prior.require);
        else delete globalThis.__r;
        globalThis.Vencord = prior.vencord;
        globalThis.VencordForAndroid = prior.runtime;
    }
});

test("locked writable Metro definitions still observe a matching factory loaded by another module", async () => {
    const patcherSource = await readFile(new URL("../src/core/Patcher.js", import.meta.url), "utf8");
    const patcherScript = patcherSource.replace(/^export default Patcher;\s*$/m, "").replace(/^export const /gm, "const ");
    const result = runInNewContext(`${patcherScript}
        const factories = new Map();
        const define = (factory, id) => factories.set(id, factory);
        Object.defineProperty(globalThis, "__d", { value: define, writable: true });
        function load(id) {
            const record = { exports: {} };
            factories.get(id)(globalThis, load, null, null, record, record.exports, []);
            return record.exports;
        }
        let started = 0;
        let match = null;
        const hooked = Patcher.observeMetroDefinitions(() => started++);
        Patcher.waitFor(["hostMarker"], (module) => {
            if (module.hostMarker === "decoy") {
                load(4);
                return false;
            }
            match = module.hostMarker;
        });
        __d((_global, _require, _importDefault, _importAll, _record, exports) => { exports.hostMarker = "decoy"; }, 3);
        __d((_global, _require, _importDefault, _importAll, _record, exports) => { exports.hostMarker = "target"; }, 4);
        load(3);
        JSON.stringify({ hooked, started, match });
    `);
    assert.deepEqual(JSON.parse(result), { hooked: true, started: 1, match: "target" });
});
