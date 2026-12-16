(() => {
  if (globalThis.__T3_EXT_WS__) return;

  const NativeWebSocket = globalThis.WebSocket;
  if (typeof NativeWebSocket !== 'function') return;

  const decoder = new TextDecoder();
  const FRAME_PART_PREFIX = '\u001e';
  const sockets = new Map();
  const listeners = new Set();
  const preBuffer = [];
  const MAX_PREBUFFER = 1500;
  let nextSocketId = 1;
  let nextRpcId = 900000001;
  let attached = false;

  function toText(data) {
    if (typeof data === 'string') return data;
    if (data instanceof ArrayBuffer) return decoder.decode(data);
    if (ArrayBuffer.isView(data)) return decoder.decode(data);
    return null;
  }

  function tryParseRpcFrames(data) {
    const text = toText(data);
    if (!text) return null;
    const trimmed = text.trimStart();
    if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null;
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) return { frames: parsed, wasArray: true };
      if (parsed && typeof parsed === 'object' && typeof parsed._tag === 'string') {
        return { frames: [parsed], wasArray: false };
      }
      return null;
    } catch {
      return null;
    }
  }

  function emit(event) {
    if (!attached) {
      if (preBuffer.length >= MAX_PREBUFFER) {
        const dropIdx = preBuffer.findIndex(
          (item) => item.kind !== 'in' || !isSnapshotFrame(item.msg),
        );
        preBuffer.splice(dropIdx === -1 ? 0 : dropIdx, 1);
      }
      preBuffer.push(event);
      return;
    }
    for (const fn of listeners) {
      try {
        fn(event);
      } catch (err) {
        console.error('[t3-plugins] ws listener error:', err);
      }
    }
  }

  function isSnapshotFrame(msg) {
    if (!msg || msg._tag !== 'Chunk' || !Array.isArray(msg.values)) return false;
    return msg.values.some((v) => v && typeof v === 'object' && v.kind === 'snapshot');
  }

  function extractRpcError(cause) {
    if (!cause) return 'RPC failed';
    if (typeof cause === 'string') return cause;
    if (Array.isArray(cause.reasons) && cause.reasons.length > 0) {
      const first = cause.reasons[0];
      const err = first?.error ?? first?.defect ?? first;
      if (typeof err === 'string') return err;
      if (err && typeof err.message === 'string') return err.message;
      return JSON.stringify(err);
    }
    if (typeof cause.message === 'string') return cause.message;
    return JSON.stringify(cause);
  }

  class T3ExtWebSocket extends NativeWebSocket {
    constructor(url, protocols) {
      if (protocols !== undefined) super(url, protocols);
      else super(url);

      const socketId = nextSocketId++;
      let hasFrameParts = false;
      try {
        hasFrameParts = new URL(String(url), globalThis.location?.href).searchParams.get('frameParts') === '1';
      } catch {}
      const rec = {
        id: socketId,
        ws: this,
        url: String(url),
        isRpc: false,
        hasFrameParts,
        framePartBuf: '',
        idIsString: false,
        headersIsArray: false,
        pending: new Map(),
        eventState: new WeakMap(),
        msgListeners: new Map(),
        onMessageRaw: null,
        onMessageWrapped: null,
      };
      this.__t3ext = rec;
      sockets.set(socketId, rec);

      super.addEventListener('close', () => {
        for (const entry of rec.pending.values()) {
          clearTimeout(entry.timer);
          entry.reject(new Error('WebSocket closed'));
        }
        rec.pending.clear();
        rec.framePartBuf = '';
        sockets.delete(socketId);
        emit({ kind: 'close', socketId, at: Date.now() });
      });
    }

    send(data) {
      const rec = this.__t3ext;
      const parsed = tryParseRpcFrames(data);
      if (parsed) {
        const at = Date.now();
        for (const msg of parsed.frames) {
          if (msg && msg._tag === 'Request' && typeof msg.tag === 'string') {
            rec.isRpc = true;
            rec.idIsString = typeof msg.id === 'string';
            rec.headersIsArray = Array.isArray(msg.headers);
          }
          if (rec.isRpc && msg && typeof msg._tag === 'string') {
            emit({ kind: 'out', socketId: rec.id, msg, at });
          }
        }
      }
      return super.send(data);
    }

    __inspectIncoming(ev) {
      const rec = this.__t3ext;
      const cached = rec.eventState.get(ev);
      if (cached !== undefined) return cached;

      if (!rec.isRpc && !rec.hasFrameParts) {
        rec.eventState.set(ev, ev);
        return ev;
      }

      let rawData = ev.data;
      let wasAssembled = false;
      if (rec.hasFrameParts && typeof rawData === 'string') {
        if (rawData.startsWith(FRAME_PART_PREFIX)) {
          rec.framePartBuf += rawData.slice(1);
          rec.eventState.set(ev, null);
          return null;
        }
        if (rec.framePartBuf.length > 0) {
          rawData = rec.framePartBuf + rawData;
          rec.framePartBuf = '';
          wasAssembled = true;
        }
      }

      const wrapAssembled = () =>
        wasAssembled
          ? new MessageEvent('message', {
              data: rawData,
              origin: ev.origin,
              lastEventId: ev.lastEventId,
            })
          : ev;

      if (!rec.isRpc) {
        const out = wrapAssembled();
        rec.eventState.set(ev, out);
        return out;
      }

      const parsed = tryParseRpcFrames(rawData);
      if (!parsed) {
        const out = wrapAssembled();
        rec.eventState.set(ev, out);
        return out;
      }

      const at = Date.now();
      const passthrough = [];
      let swallowed = false;

      for (const msg of parsed.frames) {
        const reqKey =
          msg && (msg._tag === 'Chunk' || msg._tag === 'Exit') && msg.requestId !== undefined
            ? String(msg.requestId)
            : null;
        const owned = reqKey !== null ? rec.pending.get(reqKey) : undefined;
        if (owned) {
          swallowed = true;
          if (owned.interrupted) {
            if (msg._tag === 'Exit') {
              clearTimeout(owned.timer);
              rec.pending.delete(reqKey);
            }
            continue;
          }
          if (msg._tag === 'Chunk' && Array.isArray(msg.values)) {
            if (owned.match) {
              const hit = msg.values.find(owned.match);
              if (hit !== undefined) {
                owned.interrupted = true;
                clearTimeout(owned.timer);
                owned.timer = setTimeout(() => rec.pending.delete(reqKey), 5000);
                try {
                  NativeWebSocket.prototype.send.call(
                    rec.ws,
                    JSON.stringify({ _tag: 'Interrupt', requestId: msg.requestId }),
                  );
                } catch {}
                owned.resolve(hit);
                continue;
              }
            }
            owned.chunks.push(...msg.values);
            try {
              NativeWebSocket.prototype.send.call(
                rec.ws,
                JSON.stringify({ _tag: 'Ack', requestId: msg.requestId }),
              );
            } catch {}
          } else if (msg._tag === 'Exit') {
            clearTimeout(owned.timer);
            rec.pending.delete(reqKey);
            if (owned.match) {
              owned.reject(new Error('Stream ended before matching chunk'));
            } else if (msg.exit && msg.exit._tag === 'Success') {
              owned.resolve(owned.chunks.length > 0 ? { value: msg.exit.value, chunks: owned.chunks } : msg.exit.value);
            } else {
              owned.reject(new Error(extractRpcError(msg.exit?.cause)));
            }
          }
          continue;
        }
        passthrough.push(msg);
        emit({ kind: 'in', socketId: rec.id, msg, at });
      }

      let result = ev;
      if (swallowed) {
        if (passthrough.length === 0) {
          result = null;
        } else {
          const payload = parsed.wasArray ? passthrough : passthrough[0];
          result = new MessageEvent('message', {
            data: JSON.stringify(payload),
            origin: ev.origin,
            lastEventId: ev.lastEventId,
          });
        }
      } else if (wasAssembled) {
        result = wrapAssembled();
      }
      rec.eventState.set(ev, result);
      return result;
    }

    addEventListener(type, listener, options) {
      if (type !== 'message' || !listener) {
        return super.addEventListener(type, listener, options);
      }
      const rec = this.__t3ext;
      const key = listener;
      const once = Boolean(options && typeof options === 'object' && options.once);
      const passOpts = once ? { ...options, once: false } : options;
      const wrapped = (ev) => {
        const forwarded = this.__inspectIncoming(ev);
        if (!forwarded) return;
        if (once) {
          rec.msgListeners.delete(key);
          super.removeEventListener(type, wrapped, passOpts);
        }
        if (typeof listener === 'function') listener.call(this, forwarded);
        else if (typeof listener.handleEvent === 'function') listener.handleEvent(forwarded);
      };
      rec.msgListeners.set(key, wrapped);
      return super.addEventListener(type, wrapped, passOpts);
    }

    removeEventListener(type, listener, options) {
      if (type !== 'message' || !listener) {
        return super.removeEventListener(type, listener, options);
      }
      const rec = this.__t3ext;
      const wrapped = rec.msgListeners.get(listener);
      if (wrapped) {
        rec.msgListeners.delete(listener);
        return super.removeEventListener(type, wrapped, options);
      }
      return super.removeEventListener(type, listener, options);
    }

    get onmessage() {
      return this.__t3ext.onMessageRaw;
    }

    set onmessage(fn) {
      const rec = this.__t3ext;
      if (rec.onMessageWrapped) {
        super.removeEventListener('message', rec.onMessageWrapped);
        rec.onMessageWrapped = null;
      }
      rec.onMessageRaw = typeof fn === 'function' ? fn : null;
      if (rec.onMessageRaw) {
        rec.onMessageWrapped = (ev) => {
          const forwarded = this.__inspectIncoming(ev);
          if (forwarded) rec.onMessageRaw.call(this, forwarded);
        };
        super.addEventListener('message', rec.onMessageWrapped);
      }
    }
  }

  globalThis.WebSocket = T3ExtWebSocket;

  globalThis.__T3_EXT_WS__ = {
    subscribe(fn) {
      listeners.add(fn);
      if (!attached) {
        attached = true;
        const backlog = preBuffer.splice(0, preBuffer.length);
        for (const item of backlog) {
          try {
            fn(item);
          } catch (err) {
            console.error('[t3-plugins] ws replay error:', err);
          }
        }
      }
      return () => listeners.delete(fn);
    },
    listRpcSockets() {
      const out = [];
      for (const rec of sockets.values()) {
        if (rec.isRpc && rec.ws.readyState === NativeWebSocket.OPEN) {
          out.push({ id: rec.id, url: rec.url });
        }
      }
      return out;
    },
    rpcFirstChunk(socketId, tag, payload, match, { timeoutMs = 15000 } = {}) {
      const rec = sockets.get(socketId);
      if (!rec || rec.ws.readyState !== NativeWebSocket.OPEN) {
        return Promise.reject(new Error(`RPC socket ${socketId} is not open`));
      }
      const rawId = nextRpcId++;
      const id = rec.idIsString ? String(rawId) : rawId;
      const reqKey = String(rawId);
      const frame = {
        _tag: 'Request',
        id,
        tag,
        payload,
        headers: rec.headersIsArray ? [] : {},
      };
      return new Promise((resolve, reject) => {
        const entry = {
          chunks: [],
          match,
          interrupted: false,
          resolve,
          reject,
          timer: setTimeout(() => {
            rec.pending.delete(reqKey);
            try {
              NativeWebSocket.prototype.send.call(rec.ws, JSON.stringify({ _tag: 'Interrupt', requestId: id }));
            } catch {}
            reject(new Error(`RPC timeout (${tag})`));
          }, timeoutMs),
        };
        rec.pending.set(reqKey, entry);
        try {
          NativeWebSocket.prototype.send.call(rec.ws, JSON.stringify(frame));
        } catch (err) {
          clearTimeout(entry.timer);
          rec.pending.delete(reqKey);
          reject(err);
        }
      });
    },
    rpcCall(socketId, tag, payload, { timeoutMs = 15000 } = {}) {
      const rec = sockets.get(socketId);
      if (!rec || rec.ws.readyState !== NativeWebSocket.OPEN) {
        return Promise.reject(new Error(`RPC socket ${socketId} is not open`));
      }
      const rawId = nextRpcId++;
      const id = rec.idIsString ? String(rawId) : rawId;
      const reqKey = String(rawId);
      const frame = {
        _tag: 'Request',
        id,
        tag,
        payload,
        headers: rec.headersIsArray ? [] : {},
      };
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          rec.pending.delete(reqKey);
          reject(new Error(`RPC timeout (${tag})`));
        }, timeoutMs);
        rec.pending.set(reqKey, { chunks: [], resolve, reject, timer });
        try {
          NativeWebSocket.prototype.send.call(rec.ws, JSON.stringify(frame));
        } catch (err) {
          clearTimeout(timer);
          rec.pending.delete(reqKey);
          reject(err);
        }
      });
    },
  };
})();
