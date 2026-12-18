import { createConfigStore } from './config.js';
import { createStore } from './store.js';
import { createUiHost } from './settings-panel.js';
import { tpsMeterPlugin } from '../plugins/tps-meter.js';
import { settledCleanerPlugin } from '../plugins/settled-cleaner.js';
import { markdownTildeFixPlugin } from '../plugins/markdown-tilde-fix.js';

const BUILTIN_PLUGINS = [tpsMeterPlugin, settledCleanerPlugin, markdownTildeFixPlugin];

function boot() {
  if (window.T3Plugins) return;
  const wsHook = globalThis.__T3_EXT_WS__ || null;
  const config = createConfigStore();
  const store = createStore(wsHook);

  for (const def of BUILTIN_PLUGINS) config.register(def);

  const ui = createUiHost({ config, store, plugins: BUILTIN_PLUGINS });
  ui.mount();

  const mounted = new Map();

  function syncPlugin(def) {
    const shouldEnable = config.isEnabled(def.id);
    const inst = mounted.get(def.id);
    if (shouldEnable && !inst) {
      try {
        const handle = def.mount({
          store,
          ui,
          config,
          getSettings: () => config.getSettings(def.id),
        });
        mounted.set(def.id, handle || {});
      } catch (err) {
        console.error(`[t3-plugins] failed to mount ${def.id}:`, err);
      }
    } else if (!shouldEnable && inst) {
      mounted.delete(def.id);
      try {
        inst.unmount?.();
      } catch (err) {
        console.error(`[t3-plugins] failed to unmount ${def.id}:`, err);
      }
    } else if (shouldEnable && inst) {
      try {
        inst.onSettingsChange?.(config.getSettings(def.id));
      } catch (err) {
        console.error(`[t3-plugins] failed to update ${def.id}:`, err);
      }
    }
  }

  for (const def of BUILTIN_PLUGINS) syncPlugin(def);
  store.start();

  config.subscribe((pluginId) => {
    if (pluginId === '__ui__') return;
    if (pluginId === '*') {
      for (const def of BUILTIN_PLUGINS) syncPlugin(def);
      return;
    }
    const def = BUILTIN_PLUGINS.find((p) => p.id === pluginId);
    if (def) syncPlugin(def);
  });

  window.T3Plugins = {
    version: window.__T3_EXT_META__ || {},
    plugins: BUILTIN_PLUGINS,
    config,
    store,
    ui,
    ws: wsHook,
    markdown: globalThis.__T3_EXT_MD__ || null,
  };
}

boot();
