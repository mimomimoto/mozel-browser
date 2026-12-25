// Mozel's part of what an extension finds as `chrome` and `browser`, in its own world (its pages and its worker). The script of
// electron-chrome-extensions builds `chrome` from a table of definitions, each made over the engine's own; this module
// changes the table before that happens (scripts/extension-preload.mjs puts it there, scripts/build.mjs bundles it).
//
// - What the engine does better itself is left to it: webRequest, storage.managed, storage.sync, and which sites an
//   extension may see (the package compares patterns as text).
// - An event of the package's can be left again and asked whether it is listened to; the package's could not (its
//   `removeListener` removed nothing, `hasListener` threw).
// - chrome.downloads is there for an extension that asks for it, answered by main/extension-downloads.ts.
// - The names beside the functions (constants, lists of values) and events that never come here: shared/extension-names.ts.
// - What Chrome does when it installs, updates or starts an extension and Electron does not: `onInstalled` and
//   `onStartup` say so, and the lists of rules its manifest turns on are turned on, once for each version.
//
// Everything here runs in the extension's world: it holds nothing the extension could not ask for itself, and main
// checks every message (main/extension-guard.ts).

import { EXTENSION_EVENTS_THAT_NEVER_COME, EXTENSION_NAMES } from '../shared/extension-names.ts';
import { OWN_RULES_ID } from '../shared/own-rules.ts';

type Callback = (value?: unknown) => void;
type Api = Record<string, unknown>;

/** The pieces of the package's script this works with. */
interface Kit {
  chrome: Record<string, Api | undefined>;
  /** The table: how each part of `chrome` is made over the engine's own (`base`). */
  definitions: Record<string, { shouldInject?: () => boolean; factory: (base: Api) => unknown }>;
  /** The class of the package's events. */
  Event: new (name: string) => PackageEvent;
  /** The package's way to main. */
  electron: {
    invokeExtension: (extensionId: string, name: string, options: object, ...args: unknown[]) => Promise<unknown>;
    addExtensionListener: (extensionId: string, name: string, listener: (...args: unknown[]) => void) => void;
  };
  extensionId: string;
  manifest: { permissions?: unknown[]; background?: { service_worker?: string; page?: string }; declarative_net_request?: { rule_resources?: unknown[] } };
  /** Runs `run` while `chrome.runtime.lastError` says `why`. */
  failing: (why: string | undefined, run: () => void) => void;
}

interface PackageEvent {
  name: string;
  addListener: (listener: (...args: unknown[]) => unknown) => void;
  removeListener: (listener: (...args: unknown[]) => unknown) => void;
  hasListener: (listener: (...args: unknown[]) => unknown) => boolean;
  hasListeners: () => boolean;
}

/** `null` and an error's text, as main answers them. */
interface Said {
  value?: unknown;
  error?: string;
}

/**
 * Puts a part that was made under every name the engine gives an extension: `chrome` and `browser`, two objects with the
 * same parts. An extension made for browsers of every maker takes `browser` wherever it is there, and found only the
 * engine's own functions in it. The engine writes its own again whenever another extension comes or goes, and stops at
 * the first it cannot replace: so this one cannot be replaced by defining it, only by the extension setting it.
 */
export function place(names: ReadonlyArray<object | undefined>, part: string, made: unknown): void {
  for (const name of names) {
    if (!name) continue;
    let now = made;
    Object.defineProperty(name, part, { get: () => now, set: (other: unknown) => void (now = other), enumerable: true, configurable: false });
  }
}

const DOWNLOADS = ['acceptDanger', 'cancel', 'download', 'erase', 'getFileIcon', 'open', 'pause', 'removeFile', 'resume', 'search', 'setShelfEnabled', 'setUiOptions', 'show', 'showDefaultFolder'];

export function extend({ chrome, definitions, Event, electron, extensionId, manifest, failing }: Kit): void {
  const permissions = (manifest.permissions ?? []).filter((one): one is string => typeof one === 'string' && !one.includes('://') && one !== '<all_urls>');
  const main = (name: string, ...args: unknown[]): Promise<unknown> => electron.invokeExtension(extensionId, name, {}, ...args);
  const runtime = chrome['runtime'] as { lastError?: { message?: string } } | undefined;
  /** Asks the engine itself, with a callback: an extension of the older manifest gets no promises from it. */
  const engine = (api: Api, name: string, ...args: unknown[]): Promise<unknown> =>
    new Promise((resolve, reject) => {
      (api[name] as (...args: unknown[]) => void).call(api, ...args, (value: unknown) => {
        const failed = runtime?.lastError;
        if (failed) reject(new Error(failed.message ?? 'Unknown error'));
        else resolve(value);
      });
    });

  /** The answer as Chrome gives it: to a callback, with `lastError` set while it runs, or as a promise. */
  const answer = (asked: Promise<Said>, callback: Callback | undefined): Promise<unknown> | undefined => {
    if (!callback) {
      return asked.then((said) => {
        if (said.error !== undefined) throw new Error(said.error);
        return said.value;
      });
    }
    void asked.then((said) => failing(said.error, () => (said.error === undefined && said.value !== undefined ? callback(said.value) : callback())));
    return undefined;
  };
  const callbackOf = (args: unknown[]): Callback | undefined => (typeof args.at(-1) === 'function' ? (args.pop() as Callback) : undefined);
  const settled = (promise: Promise<unknown>): Promise<Said> =>
    promise.then(
      (value) => ({ value }),
      (error: unknown) => ({ error: error instanceof Error ? error.message : String(error) }),
    );

  // ----- events -----------------------------------------------------------------------------------

  const sayTo = (heard: ReadonlySet<(...args: unknown[]) => unknown>, args: unknown[]): void => {
    for (const one of [...heard]) {
      try {
        one(...args);
      } catch (error) {
        // One that throws keeps nothing from the others; the error is reported as an uncaught one.
        setTimeout(() => {
          throw error;
        });
      }
    }
  };
  const listeners = new WeakMap<PackageEvent, Set<(...args: unknown[]) => unknown>>();
  Object.assign(Event.prototype as object, {
    addListener(this: PackageEvent, listener: (...args: unknown[]) => unknown) {
      const there = listeners.get(this);
      if (there) return void there.add(listener);
      const heard = new Set([listener]);
      listeners.set(this, heard);
      electron.addExtensionListener(extensionId, this.name, (...args) => sayTo(heard, args));
    },
    removeListener(this: PackageEvent, listener: (...args: unknown[]) => unknown) {
      listeners.get(this)?.delete(listener);
    },
    hasListener(this: PackageEvent, listener: (...args: unknown[]) => unknown) {
      return listeners.get(this)?.has(listener) === true;
    },
    hasListeners(this: PackageEvent) {
      return (listeners.get(this)?.size ?? 0) > 0;
    },
  });

  // ----- left to the engine ------------------------------------------------------------------------

  delete definitions['webRequest'];
  definitions['storage'] = { shouldInject: () => chrome['storage'] !== undefined, factory: (base) => ({ ...base, sync: syncOver(base['sync'] as Api, base['local'] as Api) }) };

  /**
   * chrome.storage.sync, for an extension that was there when it was still kept in chrome.storage.local (until Mozel
   * 0.1.0 took the engine's own): what it does not find in the new place it finds in the old one. For any other
   * extension this is the engine's own.
   */
  function syncOver(sync: Api, local: Api): Api {
    let older: Promise<boolean> | null = null;
    const isOlder = (): Promise<boolean> => (older ??= main('mozel.syncInLocal').then((said) => said === true));
    const read = async (keys: unknown): Promise<unknown> => {
      if (!(await isOlder())) return engine(sync, 'get', keys ?? null);
      // (Keys may be a name, a list of them, every one, or an object of names with what each is where it is not kept.)
      const defaults = typeof keys === 'object' && keys !== null && !Array.isArray(keys) ? keys : null;
      const names = defaults ? Object.keys(defaults) : (keys ?? null);
      const [now, before] = await Promise.all([engine(sync, 'get', names), engine(local, 'get', names)]);
      return { ...defaults, ...(before as object), ...(now as object) };
    };
    return {
      // (The functions of a storage area ask to be called on the engine's own object.)
      ...Object.fromEntries(Object.entries(sync).map(([name, value]) => [name, typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(sync) : value])),
      get: (...args: unknown[]) => {
        const callback = callbackOf(args);
        return answer(settled(read(args[0])), callback);
      },
      remove: (...args: unknown[]) => {
        const callback = callbackOf(args);
        const both = isOlder().then((old) => Promise.all([engine(sync, 'remove', args[0]), old ? engine(local, 'remove', args[0]) : null]));
        return answer(settled(both.then(() => undefined)), callback);
      },
      clear: (...args: unknown[]) => {
        const callback = callbackOf(args);
        const both = engine(sync, 'clear').then(() => {
          older = Promise.resolve(false);
          return main('mozel.syncCleared');
        });
        return answer(settled(both.then(() => undefined)), callback);
      },
    };
  }

  // The engine knows which sites an extension may see, whatever the pattern it is asked with; it does not know every
  // permission's name (Electron says of some that they are unknown), so those are read from the manifest.
  const packagePermissions = definitions['permissions'];
  if (packagePermissions) {
    const { factory } = packagePermissions;
    packagePermissions.factory = (base) => {
      const made = factory(base) as Api;
      const contains = async (asked: { permissions?: unknown; origins?: unknown }): Promise<boolean> => {
        const names = Array.isArray(asked?.permissions) ? (asked.permissions as unknown[]) : [];
        const origins = Array.isArray(asked?.origins) ? (asked.origins as unknown[]) : [];
        return names.every((name) => permissions.includes(name as string)) && (origins.length === 0 || (await engine(base, 'contains', { origins })) === true);
      };
      const request = made['request'] as (asked: unknown) => Promise<unknown>;
      return {
        ...made,
        contains: (...args: unknown[]) => {
          const callback = callbackOf(args);
          return answer(settled(contains(args[0] as object)), callback);
        },
        getAll: (...args: unknown[]) => {
          const callback = callbackOf(args);
          const all = engine(base, 'getAll').then((said) => ({ permissions: [...permissions], origins: (said as { origins?: string[] }).origins ?? [] }));
          return answer(settled(all), callback);
        },
        request: (...args: unknown[]) => {
          const callback = callbackOf(args);
          return answer(settled(contains(args[0] as object).then((held) => held || request(args[0]))), callback);
        },
      };
    };
  }

  // The package makes nothing of an item that is changed later.
  const packageMenus = definitions['contextMenus'];
  if (packageMenus) {
    const { factory } = packageMenus;
    packageMenus.factory = (base) =>
      Object.assign(factory(base) as Api, {
        update: (...args: unknown[]) => {
          const callback = callbackOf(args);
          // (A listener of its own, `onclick`, stays in this world: it cannot be sent.)
          const changes = Object.fromEntries(Object.entries(args[1] ?? {}).filter(([, value]) => typeof value !== 'function'));
          return answer(main('mozel.menuUpdate', args[0], changes).then((said) => (said as Said | undefined) ?? {}), callback);
        },
      });
  }

  // The package takes a notification's picture as a place in the extension's folder or as data, and shows nothing at all
  // for the address extensions give it (`chrome.runtime.getURL`).
  const packageNotifications = definitions['notifications'];
  if (packageNotifications) {
    const { factory } = packageNotifications;
    const picture = async (address: unknown): Promise<unknown> => {
      const url = typeof address === 'string' ? URL.parse(address) : null;
      if (url?.protocol === 'chrome-extension:' && url.host === extensionId) return decodeURIComponent(url.pathname);
      if (!url || !['blob:', 'http:', 'https:'].includes(url.protocol)) return address;
      const read = new FileReader();
      read.readAsDataURL(await (await fetch(url)).blob());
      return new Promise((resolve, reject) => {
        read.onload = () => resolve(read.result);
        read.onerror = () => reject(new Error('Unable to download all specified images.'));
      });
    };
    packageNotifications.factory = (base) => {
      const made = factory(base) as Api;
      const create = made['create'] as (...args: unknown[]) => Promise<unknown>;
      return Object.assign(made, {
        create: (...args: unknown[]) => {
          const callback = callbackOf(args);
          const options = (args.pop() ?? {}) as { iconUrl?: unknown };
          return answer(settled(picture(options.iconUrl).then((iconUrl) => create(...args, { ...options, iconUrl }))), callback);
        },
      });
    };
  }

  // ----- downloads -----------------------------------------------------------------------------------

  definitions['downloads'] = {
    shouldInject: () => permissions.includes('downloads'),
    factory: () => ({
      ...Object.fromEntries(
        DOWNLOADS.map((name) => [
          name,
          (...args: unknown[]) => {
            const callback = callbackOf(args);
            return answer(main(`downloads.${name}`, ...args).then((said) => (said as Said | undefined) ?? { error: `chrome.downloads.${name} was not answered` }), callback);
          },
        ]),
      ),
      ...Object.fromEntries(['onChanged', 'onCreated', 'onDeterminingFilename', 'onErased'].map((name) => [name, new Event(`downloads.${name}`)])),
    }),
  };

  // ----- names --------------------------------------------------------------------------------------------

  for (const part of new Set([...Object.keys(EXTENSION_NAMES), ...Object.keys(EXTENSION_EVENTS_THAT_NEVER_COME)])) {
    const definition = definitions[part];
    if (!definition) continue;
    const { factory } = definition;
    definition.factory = (base) => {
      const made = factory(base) as Api;
      const events = Object.fromEntries((EXTENSION_EVENTS_THAT_NEVER_COME[part] ?? []).map((name) => [name, new Event(`${part}.${name}`)]));
      for (const [name, value] of Object.entries({ ...EXTENSION_NAMES[part], ...events })) if (!(name in made)) made[name] = value;
      return made;
    };
  }

  // ----- installed, updated, started -------------------------------------------------------------------

  // The background script asks for this news once it has said what it listens to: a message main sends by itself is lost
  // while a worker is still starting.
  const background = 'ServiceWorkerGlobalScope' in globalThis || (manifest.background?.service_worker === undefined && location.pathname === `/${manifest.background?.page ?? '_generated_background_page.html'}`);
  let asked = false;
  const news = (): { api: Api; say: (...args: unknown[]) => void; heard: () => boolean } => {
    const heard = new Set<(...args: unknown[]) => unknown>();
    return {
      api: {
        addListener: (listener: (...args: unknown[]) => unknown) => {
          heard.add(listener);
          if (asked || !background) return;
          asked = true;
          setTimeout(() => {
            void main('mozel.news', { installed: installed.heard(), startup: startup.heard() }).then((said) => {
              const { installed: details, startup: started } = (said ?? {}) as { installed?: unknown; startup?: unknown };
              if (started === true) startup.say();
              if (details) installed.say(details);
            });
          });
        },
        removeListener: (listener: (...args: unknown[]) => unknown) => void heard.delete(listener),
        hasListener: (listener: (...args: unknown[]) => unknown) => heard.has(listener),
        hasListeners: () => heard.size > 0,
      },
      say: (...args) => sayTo(heard, args),
      heard: () => heard.size > 0,
    };
  };
  const installed = news();
  const startup = news();
  const packageRuntime = definitions['runtime'];
  if (packageRuntime) {
    const { factory } = packageRuntime;
    packageRuntime.factory = (base) => Object.assign(factory(base) as Api, { onInstalled: installed.api, onStartup: startup.api });
  }

  // Mozel's own rules lie in an extension beside this one (main/request-path.ts): it is not the user's, and no other
  // extension is shown it or may end it.
  const others = chrome['management'];
  if (others) {
    definitions['management'] = {
      factory: (base) => {
        const hidden = (name: string) => (...args: unknown[]) => {
          if (args[0] !== OWN_RULES_ID) return (base[name] as (...args: unknown[]) => unknown).call(base, ...args);
          const callback = callbackOf(args);
          return answer(Promise.resolve({ error: `Failed to find extension with id ${OWN_RULES_ID}.` }), callback);
        };
        return {
          ...base,
          ...Object.fromEntries(['get', 'getPermissionWarningsById', 'setEnabled', 'uninstall'].filter((name) => typeof base[name] === 'function').map((name) => [name, hidden(name)])),
          ...(typeof base['getAll'] === 'function'
            ? {
                getAll: (...args: unknown[]) => {
                  const callback = callbackOf(args);
                  return answer(settled(engine(base, 'getAll').then((all) => (all as Array<{ id: string }>).filter((one) => one.id !== OWN_RULES_ID))), callback);
                },
              }
            : {}),
        };
      },
    };
  }

  // The lists of rules its manifest turns on (declarative_net_request). Only the engine can read them, and it does so
  // when it is told to turn one on: Chrome's installer does that, Electron does not.
  const rules = chrome['declarativeNetRequest'];
  if (rules && manifest.declarative_net_request?.rule_resources?.length) {
    const set = main('mozel.lists').then(async (due) => {
      const lists = due as { on: string[]; off: string[] } | null | undefined;
      if (!lists) return;
      // Off first: a list of an earlier version is read anew only then.
      await engine(rules, 'updateEnabledRulesets', { disableRulesetIds: [...lists.on, ...lists.off] });
      if (lists.on.length > 0) await engine(rules, 'updateEnabledRulesets', { enableRulesetIds: lists.on });
      await main('mozel.listsSet');
    });
    set.catch((error: unknown) => console.warn('The lists of rules in the manifest could not be turned on:', error));
    // An extension that looks at its lists, or changes them, does so after that.
    definitions['declarativeNetRequest'] = {
      factory: (base) => {
        const after = (name: string) => (...args: unknown[]) => {
          const callback = callbackOf(args);
          return answer(settled(set.catch(() => undefined).then(() => engine(base, name, ...args))), callback);
        };
        return { ...base, getEnabledRulesets: after('getEnabledRulesets'), updateEnabledRulesets: after('updateEnabledRulesets') };
      },
    };
  }
}
