(() => {
  if (globalThis.__T3_EXT_MD__) return;

  const WA = globalThis.WebAssembly;
  if (!WA || typeof WA.Instance !== 'function' || typeof WA.Module !== 'function') return;

  const STORAGE_KEY = 't3-plugins:v1';
  const PLUGIN_ID = 'markdown-tilde-fix';
  // T3's bundled Markdown WASM engine packs parser option flags into memory byte 31:
  // bit 0 (1): cjk, bit 1 (2): math, bit 2 (4): singleTilde === false, ...
  const FLAGS_BYTE_OFFSET = 31;
  const NO_SINGLE_TILDE_BIT = 4;

  function readInitialEnabled() {
    try {
      const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
      if (!raw) return true;
      const parsed = JSON.parse(raw);
      const entry = parsed?.plugins?.[PLUGIN_ID];
      if (entry && typeof entry.enabled === 'boolean') return entry.enabled;
    } catch {}
    return true;
  }

  let enabled = readInitialEnabled();
  let hookedCount = 0;
  let renderCount = 0;
  let patchedRenderCount = 0;

  const NativeInstance = WA.Instance;
  const NativeModule = WA.Module;
  const NativeMemory = WA.Memory;
  const NativeInstantiate = typeof WA.instantiate === 'function' ? WA.instantiate.bind(WA) : null;
  const wrappedCache = new WeakMap();

  function isT3MarkdownModule(mod) {
    if (!(mod instanceof NativeModule)) return false;
    try {
      if (NativeModule.imports(mod).length !== 0) return false;
      const exportsList = NativeModule.exports(mod);
      if (exportsList.length !== 3) return false;
      let hasMemory = false;
      let hasSeed = false;
      let hasRender = false;
      for (const item of exportsList) {
        if (item.name === 'memory' && item.kind === 'memory') hasMemory = true;
        else if (item.name === 'seed' && item.kind === 'function') hasSeed = true;
        else if (item.name === 'render' && item.kind === 'function') hasRender = true;
      }
      return hasMemory && hasSeed && hasRender;
    } catch {
      return false;
    }
  }

  function wrapInstance(instance, mod) {
    if (!instance || !isT3MarkdownModule(mod)) return instance;
    const cached = wrappedCache.get(instance);
    if (cached) return cached;

    const origExports = instance.exports;
    if (
      !origExports ||
      !(origExports.memory instanceof NativeMemory) ||
      typeof origExports.render !== 'function'
    ) {
      return instance;
    }

    const origRender = origExports.render;
    const wrappedRender = function t3ExtMarkdownRender(...args) {
      renderCount += 1;
      if (enabled) {
        const buf = origExports.memory.buffer;
        if (buf && buf.byteLength > FLAGS_BYTE_OFFSET) {
          new Uint8Array(buf)[FLAGS_BYTE_OFFSET] |= NO_SINGLE_TILDE_BIT;
          patchedRenderCount += 1;
        }
      }
      return origRender.apply(this, args);
    };

    const wrappedExports = Object.freeze({
      memory: origExports.memory,
      seed: origExports.seed,
      render: wrappedRender,
    });

    const proxy = new Proxy(instance, {
      get(target, prop) {
        if (prop === 'exports') return wrappedExports;
        const val = Reflect.get(target, prop, target);
        return typeof val === 'function' ? val.bind(target) : val;
      },
    });

    hookedCount += 1;
    wrappedCache.set(instance, proxy);
    return proxy;
  }

  WA.Instance = new Proxy(NativeInstance, {
    construct(target, args, newTarget) {
      const instance = Reflect.construct(target, args, newTarget);
      return wrapInstance(instance, args[0]);
    },
  });

  if (NativeInstantiate) {
    WA.instantiate = function t3ExtInstantiate(source, importObject) {
      const promise = NativeInstantiate(source, importObject);
      if (source instanceof NativeModule) {
        return promise.then((instance) => wrapInstance(instance, source));
      }
      return promise.then((result) => {
        if (result && result.module && result.instance) {
          const wrapped = wrapInstance(result.instance, result.module);
          if (wrapped !== result.instance) {
            return { module: result.module, instance: wrapped };
          }
        }
        return result;
      });
    };
  }

  globalThis.__T3_EXT_MD__ = {
    isEnabled() {
      return enabled;
    },
    setEnabled(next) {
      enabled = Boolean(next);
    },
    getStats() {
      return { enabled, hookedCount, renderCount, patchedRenderCount };
    },
  };
})();
