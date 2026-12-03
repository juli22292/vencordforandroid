import assert from "node:assert/strict";
import test from "node:test";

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
