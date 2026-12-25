// What Mozel changes in electron-chrome-extensions' preload script (MIT) before it is registered (scripts/build.mjs):
// the extension's side of native messaging, whose other side is Mozel's own (src/main/native-hosts.ts), as Chrome's
// documentation has it, and the place where src/preload/extension-world.ts changes the package's table of definitions
// before `chrome` is made from it. Each change replaces an exact piece of the package's text; one that is not found once
// stops the build, so a new version of the package is looked at before it ships.
//
// - `chrome.runtime` was a copy that left `lastError` behind: no error of any API reached an extension that asks for it.
// - `sendNativeMessage` says what went wrong, by `lastError` with a callback, by a rejected promise without one.
// - A port that ends says why (`lastError` inside `onDisconnect`), hands itself to its listeners, does not call an
//   extension's own `disconnect()` an end from the other side, and refuses messages afterwards.
// - It printed every call and every answer into the extension's console, native messages among them.
// - It put its functions on `chrome` alone and froze that; the engine hands out a second name, `browser`, and an extension
//   made for browsers of every maker takes that one (`place` in extension-world.ts).

/** The package's text with Mozel's pieces in it. `world`: src/preload/extension-world.ts bundled as `mozelWorld`. */
export function extensionPreload(text, world) {
  let out = text;
  const put = (old, now, times = 1) => {
    const found = out.split(old).length - 1;
    if (found !== times) throw new Error(`electron-chrome-extensions' preload script has changed (${found} of ${times}): ${old.trim().slice(0, 80)}`);
    out = out.split(old).join(now);
  };

  put('      if (true) {\n        console.log(fnName, args);\n      }\n', '');
  put('      if (true) {\n        console.log(fnName, "(result)", result);\n      }\n', '');
  put('      if (true) {\n        console.log(name, "(result)", ...args);\n      }\n', '');
  put(
    '      Object.keys(apiDefinitions).forEach((key) => {\n',
    `${world}
      mozelWorld.extend({ chrome, definitions: apiDefinitions, Event: ExtensionEvent, electron, extensionId, manifest, failing });
      Object.keys(apiDefinitions).forEach((key) => {\n`,
  );
  put(
    `        Object.defineProperty(chrome, apiName, {
          value: api.factory(baseApi),
          enumerable: true,
          configurable: true
        });`,
    '        mozelWorld.place([chrome, globalThis.browser], apiName, api.factory(baseApi));',
  );
  put('      Object.freeze(chrome);\n', '');

  // Why a connection ended comes with its last message.
  put(
    `import_electron2.ipcRenderer.once(\`crx-native-msg-\${connectionId}-disconnect\`, () => {
        import_electron2.ipcRenderer.off(\`crx-native-msg-\${connectionId}\`, onMessage);
        disconnect();
      });`,
    `import_electron2.ipcRenderer.once(\`crx-native-msg-\${connectionId}-disconnect\`, (_event, why) => {
        import_electron2.ipcRenderer.off(\`crx-native-msg-\${connectionId}\`, onMessage);
        disconnect(why);
      });`,
  );

  // The page's world: what \`chrome.runtime.lastError\` says while a callback of Mozel's runs.
  put(
    `      class NativePort {
        constructor() {`,
    `      let failure;
      const failing = (why, run) => {
        failure = why ? { message: String(why) } : void 0;
        try {
          run();
        } finally {
          failure = void 0;
        }
      };
      class NativePort {
        constructor() {`,
  );
  put(
    `          this.onMessage._emit(message);
        }
        _disconnect() {
          this.disconnect();
        }
        postMessage(message) {
          this._send(message);
        }
        disconnect() {
          if (this.connected) {
            electron.disconnectNative(extensionId, this.connectionId);
            this.onDisconnect._emit();
            this.connected = false;
          }
        }`,
    `          if (this.connected) this.onMessage._emit(message, this);
        }
        _disconnect(why) {
          if (!this.connected) return;
          this.connected = false;
          failing(why, () => this.onDisconnect._emit(this));
        }
        postMessage(message) {
          if (!this.connected) throw new Error("Attempting to use a disconnected port object");
          this._send(message);
        }
        disconnect() {
          if (!this.connected) return;
          this.connected = false;
          electron.disconnectNative(extensionId, this.connectionId);
        }`,
  );
  put(
    `            this.listeners.splice(index, 1);
          }
        }
      }`,
    `            this.listeners.splice(index, 1);
          }
        }
        hasListener(callback) {
          return this.listeners.includes(callback);
        }
        hasListeners() {
          return this.listeners.length > 0;
        }
      }`,
  );
  put(
    `        runtime: {
          factory: (base) => {
            return {
              ...base,`,
    `        runtime: {
          factory: (base) => {
            const api = {
              ...base,`,
  );
  put(
    `              sendNativeMessage: invokeExtension2("runtime.sendNativeMessage")
            };
          }
        },`,
    `              sendNativeMessage: (application, message, callback) => {
                const asked = electron.invokeExtension(extensionId, "runtime.sendNativeMessage", {}, application, message).then((said) => said || { error: "Access to the specified native messaging host is forbidden." });
                if (typeof callback === "function") {
                  asked.then((said) => failing(said.error, () => callback(said.value)));
                  return void 0;
                }
                return asked.then((said) => {
                  if (said.error) throw new Error(said.error);
                  return said.value;
                });
              }
            };
            Object.defineProperty(api, "lastError", { enumerable: true, configurable: true, get: () => failure || base && base.lastError });
            return api;
          }
        },`,
  );
  return out;
}
