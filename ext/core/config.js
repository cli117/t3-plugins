const STORAGE_KEY = 't3-plugins:v1';

export function createConfigStore() {
  const listeners = new Set();
  const schemas = new Map();
  let state = loadRaw();

  function loadRaw() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return { version: 1, ui: {}, plugins: {} };
      const parsed = JSON.parse(raw);
      return {
        version: 1,
        ui: parsed && typeof parsed.ui === 'object' ? parsed.ui : {},
        plugins: parsed && typeof parsed.plugins === 'object' ? parsed.plugins : {},
      };
    } catch {
      return { version: 1, ui: {}, plugins: {} };
    }
  }

  function save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (err) {
      console.error('[t3-plugins] failed to persist config:', err);
    }
  }

  function notify(pluginId) {
    for (const fn of listeners) {
      try {
        fn(pluginId);
      } catch (err) {
        console.error('[t3-plugins] config listener error:', err);
      }
    }
  }

  function defaultsFor(def) {
    const settings = {};
    for (const field of def.settingsSchema || []) {
      settings[field.key] = field.default;
    }
    return {
      enabled: def.defaultEnabled !== false,
      settings,
    };
  }

  return {
    register(pluginDef) {
      schemas.set(pluginDef.id, pluginDef);
      const base = defaultsFor(pluginDef);
      const existing = state.plugins[pluginDef.id];
      if (!existing || typeof existing !== 'object') {
        state.plugins[pluginDef.id] = base;
      } else {
        state.plugins[pluginDef.id] = {
          enabled: typeof existing.enabled === 'boolean' ? existing.enabled : base.enabled,
          settings: { ...base.settings, ...(existing.settings || {}) },
        };
      }
    },
    isEnabled(pluginId) {
      return Boolean(state.plugins[pluginId]?.enabled);
    },
    setEnabled(pluginId, enabled) {
      const entry = state.plugins[pluginId] || { enabled: true, settings: {} };
      entry.enabled = Boolean(enabled);
      state.plugins[pluginId] = entry;
      save();
      notify(pluginId);
    },
    getSettings(pluginId) {
      return { ...(state.plugins[pluginId]?.settings || {}) };
    },
    updateSetting(pluginId, key, value) {
      const entry = state.plugins[pluginId] || { enabled: true, settings: {} };
      entry.settings = { ...entry.settings, [key]: value };
      state.plugins[pluginId] = entry;
      save();
      notify(pluginId);
    },
    resetPlugin(pluginId) {
      const def = schemas.get(pluginId);
      if (!def) return;
      state.plugins[pluginId] = defaultsFor(def);
      save();
      notify(pluginId);
    },
    getUi() {
      return { ...state.ui };
    },
    updateUi(patch) {
      state.ui = { ...state.ui, ...patch };
      save();
      notify('__ui__');
    },
    exportJson() {
      return JSON.stringify(state, null, 2);
    },
    importJson(text) {
      const parsed = JSON.parse(text);
      if (!parsed || typeof parsed !== 'object' || typeof parsed.plugins !== 'object') {
        throw new Error('Invalid config JSON');
      }
      state = {
        version: 1,
        ui: parsed.ui && typeof parsed.ui === 'object' ? parsed.ui : {},
        plugins: parsed.plugins,
      };
      for (const def of schemas.values()) this.register(def);
      save();
      notify('*');
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}
