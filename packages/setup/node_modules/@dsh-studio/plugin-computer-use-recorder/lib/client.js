window.__ModuleLoader__.load({
  id: "@dsh-studio/plugin-computer-use-recorder",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    "use strict";
    var __defProp = Object.defineProperty;
    var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
    var __getOwnPropNames = Object.getOwnPropertyNames;
    var __hasOwnProp = Object.prototype.hasOwnProperty;
    var __export = (target, all) => {
      for (var name in all)
        __defProp(target, name, { get: all[name], enumerable: true });
    };
    var __copyProps = (to, from, except, desc) => {
      if (from && typeof from === "object" || typeof from === "function") {
        for (let key of __getOwnPropNames(from))
          if (!__hasOwnProp.call(to, key) && key !== except)
            __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
      }
      return to;
    };
    var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

    // packages/plugin-computer-use-recorder/src/client/index.ts
    var index_exports = {};
    __export(index_exports, {
      apply: () => apply
    });
    module.exports = __toCommonJS(index_exports);

    // packages/plugin-computer-use-recorder/src/host/contracts.ts
    var REPORT_PATH = "/plugins/dsh-studio-computer-use-recorder/report";
    var REPORT_PROTOCOL = 1;
    var HARD_MAX_OUTPUT_BYTES = 2e7;
    var DEFAULT_MAX_DURATION_SECONDS = 30;
    var DEFAULT_MAX_OUTPUT_LONG_EDGE = 1440;
    var DEFAULT_MAX_CONCURRENT = 2;
    var DEFAULT_MAX_STAGING_BYTES = 1073741824;
    var DEFAULT_MAX_CAPTURE_PIXELS = 8294400;
    var DEFAULT_PREFLIGHT_TIMEOUT_MS = 1e4;
    var DEFAULT_FINALIZATION_TIMEOUT_MS = 12e4;
    var DEFAULT_MAX_ENCODE_ATTEMPTS = 18;
    var MIN_PREFLIGHT_MS = 2e3;
    var RUNTIME_MAX_BYTES = 16 * 1024 * 1024;
    var DEFAULT_CONFIG = Object.freeze({
      maxDurationSeconds: DEFAULT_MAX_DURATION_SECONDS,
      maxOutputBytes: HARD_MAX_OUTPUT_BYTES,
      maxOutputLongEdge: DEFAULT_MAX_OUTPUT_LONG_EDGE,
      maxConcurrentRecordings: DEFAULT_MAX_CONCURRENT,
      maxStagingBytes: DEFAULT_MAX_STAGING_BYTES,
      maxCapturePixels: DEFAULT_MAX_CAPTURE_PIXELS,
      preflightTimeoutMs: DEFAULT_PREFLIGHT_TIMEOUT_MS,
      finalizationTimeoutMs: DEFAULT_FINALIZATION_TIMEOUT_MS,
      maxEncodeAttempts: DEFAULT_MAX_ENCODE_ATTEMPTS
    });

    // packages/plugin-computer-use-recorder/src/client/index.ts
    var telemetry = /* @__PURE__ */ new WeakMap();
    var selectors = /* @__PURE__ */ new WeakMap();
    var selectorCounter = 0;
    var sending = false;
    function telemetryOf(video) {
      let current = telemetry.get(video);
      if (current) return current;
      current = { stamps: [], last: 0, pending: false };
      telemetry.set(video, current);
      return current;
    }
    function ensureFrameLoop(video) {
      const current = telemetryOf(video);
      const request = video.requestVideoFrameCallback;
      if (typeof request !== "function" || current.pending) return;
      current.pending = true;
      const again = () => {
        if (!video.isConnected) {
          current.pending = false;
          return;
        }
        request.call(video, () => {
          const time = performance.now();
          current.last = time;
          current.stamps.push(time);
          if (current.stamps.length > 240) current.stamps.shift();
          again();
        });
      };
      again();
    }
    function telemetrySample(video, now) {
      const current = telemetryOf(video);
      ensureFrameLoop(video);
      const windowStart = now - (MIN_PREFLIGHT_MS + 1e3);
      while (current.stamps.length > 0 && current.stamps[0] < windowStart) current.stamps.shift();
      if (current.stamps.length < 2) return { presentedFps: null, maxGapMs: null, sampleMs: 0 };
      const first = current.stamps[0];
      const last = current.stamps[current.stamps.length - 1];
      const span = last - first;
      let gap = 0;
      for (let i = 1; i < current.stamps.length; i += 1)
        gap = Math.max(gap, current.stamps[i] - current.stamps[i - 1]);
      return {
        presentedFps: (current.stamps.length - 1) / (span / 1e3),
        maxGapMs: gap,
        sampleMs: span
      };
    }
    function currentSessionId(ctx) {
      const get = (name) => {
        if (typeof ctx.get === "function") {
          try {
            return ctx.get(name);
          } catch {
            return void 0;
          }
        }
        return ctx[name];
      };
      const uiSession = get("uiSession");
      const current = uiSession?.adapter?.current?.getSnapshot?.()?.key;
      if (typeof current === "string" && current !== "") return current;
      const sessions = get("sessions");
      const byId = sessions?.list?.getSnapshot?.()?.byId;
      if (byId && typeof byId === "object") {
        for (const [id, value] of Object.entries(byId)) {
          if (typeof value === "object" && value !== null && (value.retainedBy?.mainView ?? 0) > 0)
            return id;
        }
      }
      return null;
    }
    function selectorOf(panel) {
      let selector = selectors.get(panel);
      if (!selector) {
        selector = `preview-${++selectorCounter}`;
        selectors.set(panel, selector);
      }
      return selector;
    }
    function chromeHidden(panel) {
      if (panel.matches(":hover")) return false;
      const focused = document.activeElement;
      return !(focused !== null && panel.contains(focused));
    }
    function intersects(a, b) {
      return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
    }
    function layerCovers(panel, rect) {
      const roles = '[role="dialog"],[role="alertdialog"],[role="menu"],[role="alert"],[role="status"],[aria-modal="true"]';
      for (const element of document.querySelectorAll(roles)) {
        if (panel.contains(element)) continue;
        const style = getComputedStyle(element);
        if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") continue;
        const bounds = element.getBoundingClientRect();
        if (bounds.width > 0 && bounds.height > 0 && intersects(rect, bounds)) return true;
      }
      for (const other of document.querySelectorAll("section[aria-label]")) {
        if (other === panel || !other.querySelector('[data-corner="nw"]')) continue;
        const style = getComputedStyle(other);
        if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") continue;
        const bounds = other.getBoundingClientRect();
        if (bounds.width > 0 && bounds.height > 0 && intersects(rect, bounds)) return true;
      }
      return false;
    }
    function occluded(panel, rect) {
      const points = [
        [rect.left + rect.width / 2, rect.top + rect.height / 2],
        [rect.left + rect.width * 0.25, rect.top + rect.height * 0.25],
        [rect.left + rect.width * 0.75, rect.top + rect.height * 0.25],
        [rect.left + rect.width * 0.25, rect.top + rect.height * 0.75],
        [rect.left + rect.width * 0.75, rect.top + rect.height * 0.75]
      ];
      for (const [x, y] of points) {
        if (x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight) return true;
        const top = document.elementFromPoint(x, y);
        if (!top || !panel.contains(top)) return true;
      }
      return layerCovers(panel, rect);
    }
    function readPreviews(now) {
      const result = [];
      const panels = document.querySelectorAll("section[aria-label]");
      for (const panel of panels) {
        if (!["nw", "ne", "sw", "se"].every((corner) => panel.querySelector(`[data-corner="${corner}"]`)))
          continue;
        const video = panel.querySelector("video");
        if (!video) continue;
        const rect = panel.getBoundingClientRect();
        const style = getComputedStyle(panel);
        const visible = panel.isConnected && document.visibilityState === "visible" && rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
        const sample = telemetrySample(video, now);
        const streaming = panel.getAttribute("aria-busy") !== "true" && !video.paused && (video.readyState >= 2 || video.videoWidth > 0);
        result.push({
          selector: selectorOf(panel),
          label: panel.getAttribute("aria-label") ?? "",
          rect: { x: rect.left, y: rect.top, width: rect.width, height: rect.height },
          visible,
          chromeHidden: chromeHidden(panel),
          occluded: occluded(panel, rect),
          streaming,
          ...sample
        });
      }
      return result;
    }
    function rendererId() {
      const cryptoApi = globalThis.crypto;
      if (cryptoApi && typeof cryptoApi.randomUUID === "function") return cryptoApi.randomUUID();
      return `renderer-${Math.random().toString(36).slice(2)}-${Date.now().toString(36)}`;
    }
    function apply(ctx) {
      const renderer = rendererId();
      let generation = 0;
      const send = async () => {
        if (sending) return;
        const sessionId = currentSessionId(ctx);
        if (sessionId === null) return;
        sending = true;
        try {
          const payload = {
            protocol: REPORT_PROTOCOL,
            rendererId: renderer,
            generation: ++generation,
            sessionId,
            documentVisible: document.visibilityState === "visible",
            window: {
              screenX: window.screenX,
              screenY: window.screenY,
              outerWidth: window.outerWidth,
              outerHeight: window.outerHeight,
              innerWidth: window.innerWidth,
              innerHeight: window.innerHeight,
              dpr: window.devicePixelRatio || 1
            },
            previews: readPreviews(performance.now()),
            observedAt: Date.now()
          };
          await fetch(REPORT_PATH, {
            method: "POST",
            credentials: "same-origin",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(payload)
          });
        } catch {
        } finally {
          sending = false;
        }
      };
      const timer = window.setInterval(() => {
        void send();
      }, 250);
      void send();
      const stop = () => {
        window.clearInterval(timer);
      };
      if (typeof ctx.effect === "function") ctx.effect(() => stop);
      else window.addEventListener("beforeunload", stop, { once: true });
    }
    return module.exports;
  },
});
