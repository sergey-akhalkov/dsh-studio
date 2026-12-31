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

    // packages/plugin-computer-use-recorder/src/client/index.tsx
    var index_exports = {};
    __export(index_exports, {
      EN: () => EN,
      NS: () => NS,
      ROW_CONFIG_KEYS: () => ROW_CONFIG_KEYS,
      RU: () => RU,
      RecorderSettingsPage: () => RecorderSettingsPage,
      apply: () => apply2,
      inject: () => inject
    });
    module.exports = __toCommonJS(index_exports);
    var import_react = require("react");

    // packages/plugin-computer-use-recorder/src/host/contracts.ts
    var REPORT_PATH = "/plugins/dsh-studio-computer-use-recorder/report";
    var REPORT_PROTOCOL = 1;
    var OUTPUT_FPS = 24;
    var MIN_OUTPUT_FPS = 10;
    var MAX_OUTPUT_FPS = 30;
    var HARD_MAX_OUTPUT_BYTES = 2e7;
    var MIN_OUTPUT_BYTES = 65536;
    var MIN_OUTPUT_EDGE = 240;
    var MAX_OUTPUT_EDGE = 1440;
    var DEFAULT_OUTPUT_WIDTH = 720;
    var DEFAULT_OUTPUT_HEIGHT = 576;
    var DEFAULT_OUTPUT_SIZE_MODE = "native";
    var DEFAULT_MAX_CONCURRENT = 2;
    var DEFAULT_MAX_STAGING_BYTES = 1073741824;
    var DEFAULT_MAX_CAPTURE_PIXELS = 8294400;
    var DEFAULT_PREFLIGHT_TIMEOUT_MS = 1e4;
    var DEFAULT_FINALIZATION_TIMEOUT_MS = 12e4;
    var DEFAULT_MAX_ENCODE_ATTEMPTS = 18;
    var MIN_PREFLIGHT_MS = 2e3;
    var RUNTIME_MAX_BYTES = 16 * 1024 * 1024;
    var DEFAULT_CONFIG = Object.freeze({
      frameRate: OUTPUT_FPS,
      maxOutputBytes: HARD_MAX_OUTPUT_BYTES,
      outputSizeMode: DEFAULT_OUTPUT_SIZE_MODE,
      outputWidth: DEFAULT_OUTPUT_WIDTH,
      outputHeight: DEFAULT_OUTPUT_HEIGHT,
      maxConcurrentRecordings: DEFAULT_MAX_CONCURRENT,
      maxStagingBytes: DEFAULT_MAX_STAGING_BYTES,
      maxCapturePixels: DEFAULT_MAX_CAPTURE_PIXELS,
      preflightTimeoutMs: DEFAULT_PREFLIGHT_TIMEOUT_MS,
      finalizationTimeoutMs: DEFAULT_FINALIZATION_TIMEOUT_MS,
      maxEncodeAttempts: DEFAULT_MAX_ENCODE_ATTEMPTS
    });

    // packages/plugin-computer-use-recorder/src/client/observer.ts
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

    // packages/plugin-computer-use-recorder/src/client/settings.ts
    function isRecord(value) {
      return typeof value === "object" && value !== null && !Array.isArray(value);
    }
    function formatWeight(bytes) {
      return String(Number((bytes / 1e6).toFixed(4)));
    }
    function numericField(record, key, fallback) {
      const value = record[key];
      return typeof value === "number" && Number.isFinite(value) ? String(value) : String(fallback);
    }
    function draftFromValues(value) {
      const record = isRecord(value) ? value : {};
      return {
        sizeMode: record.outputSizeMode === "fixed" ? "fixed" : "native",
        width: numericField(record, "outputWidth", DEFAULT_OUTPUT_WIDTH),
        height: numericField(record, "outputHeight", DEFAULT_OUTPUT_HEIGHT),
        weight: typeof record.maxOutputBytes === "number" && Number.isFinite(record.maxOutputBytes) ? formatWeight(record.maxOutputBytes) : formatWeight(DEFAULT_CONFIG.maxOutputBytes),
        frameRate: numericField(record, "frameRate", DEFAULT_CONFIG.frameRate),
        duration: typeof record.maxDurationSeconds === "number" && Number.isFinite(record.maxDurationSeconds) ? String(record.maxDurationSeconds) : ""
      };
    }
    function weightBytes(draft) {
      const weight = draft.weight.trim().replace(",", ".");
      if (!/^\d+(?:\.\d+)?$/u.test(weight)) return void 0;
      const mb = Number(weight);
      if (!Number.isFinite(mb)) return void 0;
      const bytes = Math.round(mb * 1e6);
      return bytes >= MIN_OUTPUT_BYTES && bytes <= HARD_MAX_OUTPUT_BYTES ? bytes : void 0;
    }
    function evenEdgeInvalid(value) {
      const number = Number(value);
      return !/^\d+$/u.test(value) || !Number.isSafeInteger(number) || number < MIN_OUTPUT_EDGE || number > MAX_OUTPUT_EDGE || number % 2 !== 0;
    }
    function validateRecorderSettings(draft) {
      const errors = {};
      if (draft.sizeMode === "fixed") {
        if (evenEdgeInvalid(draft.width.trim())) errors.width = true;
        if (evenEdgeInvalid(draft.height.trim())) errors.height = true;
      }
      if (weightBytes(draft) === void 0) errors.weight = true;
      const frameRate = draft.frameRate.trim();
      const frameRateNumber = Number(frameRate);
      if (!/^\d+$/u.test(frameRate) || !Number.isSafeInteger(frameRateNumber) || frameRateNumber < MIN_OUTPUT_FPS || frameRateNumber > MAX_OUTPUT_FPS) {
        errors.frameRate = true;
      }
      const duration = draft.duration.trim();
      if (duration !== "" && (!/^\d+$/u.test(duration) || !Number.isSafeInteger(Number(duration)) || Number(duration) < 1)) {
        errors.duration = true;
      }
      return errors;
    }
    function buildRecorderSettingsOps(draft, initial = draftFromValues({})) {
      const errors = validateRecorderSettings(draft);
      if (Object.keys(errors).length > 0) return { ok: false, errors };
      const ops = [];
      if (draft.sizeMode !== initial.sizeMode) {
        ops.push({ op: "set", path: ["outputSizeMode"], value: draft.sizeMode });
      }
      const width = Number(draft.width.trim());
      if (draft.sizeMode === "fixed" && width !== Number(initial.width.trim())) {
        ops.push({ op: "set", path: ["outputWidth"], value: width });
      }
      const height = Number(draft.height.trim());
      if (draft.sizeMode === "fixed" && height !== Number(initial.height.trim())) {
        ops.push({ op: "set", path: ["outputHeight"], value: height });
      }
      const bytes = weightBytes(draft);
      if (bytes !== weightBytes(initial)) {
        ops.push({ op: "set", path: ["maxOutputBytes"], value: bytes });
      }
      const frameRate = Number(draft.frameRate.trim());
      if (frameRate !== Number(initial.frameRate.trim())) {
        ops.push({ op: "set", path: ["frameRate"], value: frameRate });
      }
      const duration = draft.duration.trim();
      if (duration !== initial.duration.trim()) {
        if (duration === "") ops.push({ op: "unset", path: ["maxDurationSeconds"] });
        else ops.push({ op: "set", path: ["maxDurationSeconds"], value: Number(duration) });
      }
      return { ok: true, ops };
    }
    function sameRecorderSettingsDraft(left, right) {
      return left.sizeMode === right.sizeMode && left.width.trim() === right.width.trim() && left.height.trim() === right.height.trim() && left.weight.trim() === right.weight.trim() && left.frameRate.trim() === right.frameRate.trim() && left.duration.trim() === right.duration.trim();
    }

    // packages/plugin-computer-use-recorder/src/client/index.tsx
    var import_jsx_runtime = require("react/jsx-runtime");
    var inject = ["slots", "locale"];
    var NS = "dsh-studio-computer-use-recorder-settings";
    var ROW_CONFIG_KEYS = [
      "@dsh-studio/setup#dsh-studio-computer-use-recorder",
      "@dsh-studio/plugin-computer-use-recorder#dsh-studio-computer-use-recorder"
    ];
    var EN = {
      summary: "Output size, file size, frame rate and duration for Computer Use recordings.",
      intro: "Recording settings for the Computer Use plugin. Saved values apply to new recordings without restarting DSH.",
      sizeMode: "Output size",
      sizeModeNative: "Window size (native)",
      sizeModeFixed: "Specify resolution",
      sizeModeHint: "Native records the whole DSH window at its actual pixel size. Fixed resolution uses the width and height below.",
      resolution: "Resolution",
      width: "Width, px",
      widthHint: "Fixed-resolution video width in pixels, even number from 240 to 1440. Default: 720.",
      height: "Height, px",
      heightHint: "Fixed-resolution video height in pixels, even number from 240 to 1440. Default: 576.",
      weight: "File size",
      weightHint: "Maximum MP4 file size in megabytes, 0.1\u201320 MB. Default: 20 MB.",
      frameRate: "Frame rate",
      frameRateHint: "Video frame rate from 10 to 30 fps. Default: 24 fps.",
      duration: "Max duration, sec",
      durationHint: "Optional maximum recording duration in seconds; leave empty for no limit (default).",
      save: "Save",
      saving: "Saving\u2026",
      discard: "Discard",
      saved: "Saved. New recordings use these settings.",
      saveFailed: "The Host refused the change. Check the values and that the profile is writable.",
      unavailable: "The configuration form is not available. Reload the page and try again.",
      loading: "Loading settings\u2026",
      readOnly: "The profile is read-only; these settings cannot be changed here.",
      note: "Native size records the whole DSH window at its physical pixel size; fixed mode uses width \xD7 height. The H.264 encoder may raise CRF or downscale the result to fit the size limit; the lossless capture.mkv is removed after a successful save.",
      "error.width": "Width must be an even integer from 240 to 1440 px.",
      "error.height": "Height must be an even integer from 240 to 1440 px.",
      "error.weight": "File size must be from 0.1 to 20 MB (for example 20 or 12.5).",
      "error.frameRate": "Frame rate must be an integer from 10 to 30 fps.",
      "error.duration": "Duration must be a positive integer number of seconds or empty."
    };
    var RU = {
      summary: "\u0420\u0430\u0437\u043C\u0435\u0440 \u0432\u044B\u0432\u043E\u0434\u0430, \u0432\u0435\u0441, \u0444\u0440\u0435\u0439\u043C\u0440\u0435\u0439\u0442 \u0438 \u0434\u043B\u0438\u0442\u0435\u043B\u044C\u043D\u043E\u0441\u0442\u044C \u0437\u0430\u043F\u0438\u0441\u0435\u0439 Computer Use.",
      intro: "\u041D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0438 \u0437\u0430\u043F\u0438\u0441\u0438 \u043F\u043B\u0430\u0433\u0438\u043D\u0430 Computer Use. \u0421\u043E\u0445\u0440\u0430\u043D\u0451\u043D\u043D\u044B\u0435 \u0437\u043D\u0430\u0447\u0435\u043D\u0438\u044F \u043F\u0440\u0438\u043C\u0435\u043D\u044F\u044E\u0442\u0441\u044F \u043A \u043D\u043E\u0432\u044B\u043C \u0437\u0430\u043F\u0438\u0441\u044F\u043C \u0431\u0435\u0437 \u043F\u0435\u0440\u0435\u0437\u0430\u043F\u0443\u0441\u043A\u0430 DSH.",
      sizeMode: "\u0420\u0430\u0437\u043C\u0435\u0440 \u0432\u0438\u0434\u0435\u043E",
      sizeModeNative: "\u0420\u0430\u0437\u043C\u0435\u0440 \u043E\u043A\u043D\u0430 (\u043D\u0430\u0442\u0438\u0432\u043D\u043E)",
      sizeModeFixed: "\u0423\u043A\u0430\u0437\u0430\u0442\u044C \u0440\u0430\u0437\u0440\u0435\u0448\u0435\u043D\u0438\u0435",
      sizeModeHint: "\u041D\u0430\u0442\u0438\u0432\u043D\u043E \u0437\u0430\u043F\u0438\u0441\u044B\u0432\u0430\u0435\u0442 \u0432\u0441\u0451 \u043E\u043A\u043D\u043E DSH \u0432 \u0435\u0433\u043E \u0440\u0435\u0430\u043B\u044C\u043D\u044B\u0445 \u043F\u0438\u043A\u0441\u0435\u043B\u044F\u0445. \u042F\u0432\u043D\u043E\u0435 \u0440\u0430\u0437\u0440\u0435\u0448\u0435\u043D\u0438\u0435 \u0438\u0441\u043F\u043E\u043B\u044C\u0437\u0443\u0435\u0442 \u0448\u0438\u0440\u0438\u043D\u0443 \u0438 \u0432\u044B\u0441\u043E\u0442\u0443 \u043D\u0438\u0436\u0435.",
      resolution: "\u0420\u0430\u0437\u0440\u0435\u0448\u0435\u043D\u0438\u0435",
      width: "\u0428\u0438\u0440\u0438\u043D\u0430, px",
      widthHint: "\u0428\u0438\u0440\u0438\u043D\u0430 \u0432\u0438\u0434\u0435\u043E \u0432 \u0444\u0438\u043A\u0441\u0438\u0440\u043E\u0432\u0430\u043D\u043D\u043E\u043C \u0440\u0435\u0436\u0438\u043C\u0435, \u0447\u0451\u0442\u043D\u043E\u0435 \u0447\u0438\u0441\u043B\u043E \u043E\u0442 240 \u0434\u043E 1440. \u041F\u043E \u0443\u043C\u043E\u043B\u0447\u0430\u043D\u0438\u044E: 720.",
      height: "\u0412\u044B\u0441\u043E\u0442\u0430, px",
      heightHint: "\u0412\u044B\u0441\u043E\u0442\u0430 \u0432\u0438\u0434\u0435\u043E \u0432 \u0444\u0438\u043A\u0441\u0438\u0440\u043E\u0432\u0430\u043D\u043D\u043E\u043C \u0440\u0435\u0436\u0438\u043C\u0435, \u0447\u0451\u0442\u043D\u043E\u0435 \u0447\u0438\u0441\u043B\u043E \u043E\u0442 240 \u0434\u043E 1440. \u041F\u043E \u0443\u043C\u043E\u043B\u0447\u0430\u043D\u0438\u044E: 576.",
      weight: "\u0412\u0435\u0441 \u0444\u0430\u0439\u043B\u0430",
      weightHint: "\u041C\u0430\u043A\u0441\u0438\u043C\u0430\u043B\u044C\u043D\u044B\u0439 \u0432\u0435\u0441 MP4 \u0432 \u043C\u0435\u0433\u0430\u0431\u0430\u0439\u0442\u0430\u0445, 0,1\u201320 \u041C\u0411. \u041F\u043E \u0443\u043C\u043E\u043B\u0447\u0430\u043D\u0438\u044E: 20 \u041C\u0411.",
      frameRate: "\u041A\u0430\u0434\u0440\u043E\u0432 \u0432 \u0441\u0435\u043A\u0443\u043D\u0434\u0443",
      frameRateHint: "\u0427\u0430\u0441\u0442\u043E\u0442\u0430 \u043A\u0430\u0434\u0440\u043E\u0432 \u0432\u0438\u0434\u0435\u043E \u043E\u0442 10 \u0434\u043E 30 fps. \u041F\u043E \u0443\u043C\u043E\u043B\u0447\u0430\u043D\u0438\u044E: 24 fps.",
      duration: "\u041C\u0430\u043A\u0441\u0438\u043C\u0430\u043B\u044C\u043D\u0430\u044F \u0434\u043B\u0438\u0442\u0435\u043B\u044C\u043D\u043E\u0441\u0442\u044C, \u0441",
      durationHint: "\u041D\u0435\u043E\u0431\u044F\u0437\u0430\u0442\u0435\u043B\u044C\u043D\u043E\u0435 \u043E\u0433\u0440\u0430\u043D\u0438\u0447\u0435\u043D\u0438\u0435 \u0434\u043B\u0438\u0442\u0435\u043B\u044C\u043D\u043E\u0441\u0442\u0438 \u0437\u0430\u043F\u0438\u0441\u0438 \u0432 \u0441\u0435\u043A\u0443\u043D\u0434\u0430\u0445; \u043F\u0443\u0441\u0442\u043E \u2014 \u0431\u0435\u0437 \u043E\u0433\u0440\u0430\u043D\u0438\u0447\u0435\u043D\u0438\u044F (\u043F\u043E \u0443\u043C\u043E\u043B\u0447\u0430\u043D\u0438\u044E).",
      save: "\u0421\u043E\u0445\u0440\u0430\u043D\u0438\u0442\u044C",
      saving: "\u0421\u043E\u0445\u0440\u0430\u043D\u0435\u043D\u0438\u0435\u2026",
      discard: "\u0421\u0431\u0440\u043E\u0441\u0438\u0442\u044C",
      saved: "\u0421\u043E\u0445\u0440\u0430\u043D\u0435\u043D\u043E. \u041D\u043E\u0432\u044B\u0435 \u0437\u0430\u043F\u0438\u0441\u0438 \u0438\u0441\u043F\u043E\u043B\u044C\u0437\u0443\u044E\u0442 \u044D\u0442\u0438 \u043D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0438.",
      saveFailed: "Host \u043E\u0442\u043A\u043B\u043E\u043D\u0438\u043B \u0438\u0437\u043C\u0435\u043D\u0435\u043D\u0438\u0435. \u041F\u0440\u043E\u0432\u0435\u0440\u044C\u0442\u0435 \u0437\u043D\u0430\u0447\u0435\u043D\u0438\u044F \u0438 \u0434\u043E\u0441\u0442\u0443\u043F\u043D\u043E\u0441\u0442\u044C \u043F\u0440\u043E\u0444\u0438\u043B\u044F \u0434\u043B\u044F \u0437\u0430\u043F\u0438\u0441\u0438.",
      unavailable: "\u0424\u043E\u0440\u043C\u0430 \u043D\u0430\u0441\u0442\u0440\u043E\u0435\u043A \u043D\u0435\u0434\u043E\u0441\u0442\u0443\u043F\u043D\u0430. \u041E\u0431\u043D\u043E\u0432\u0438\u0442\u0435 \u0441\u0442\u0440\u0430\u043D\u0438\u0446\u0443 \u0438 \u043F\u043E\u043F\u0440\u043E\u0431\u0443\u0439\u0442\u0435 \u0441\u043D\u043E\u0432\u0430.",
      loading: "\u0417\u0430\u0433\u0440\u0443\u0437\u043A\u0430 \u043D\u0430\u0441\u0442\u0440\u043E\u0435\u043A\u2026",
      readOnly: "\u041F\u0440\u043E\u0444\u0438\u043B\u044C \u0434\u043E\u0441\u0442\u0443\u043F\u0435\u043D \u0442\u043E\u043B\u044C\u043A\u043E \u0434\u043B\u044F \u0447\u0442\u0435\u043D\u0438\u044F; \u0438\u0437\u043C\u0435\u043D\u0438\u0442\u044C \u043D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0438 \u0437\u0434\u0435\u0441\u044C \u043D\u0435\u043B\u044C\u0437\u044F.",
      note: "\u041D\u0430\u0442\u0438\u0432\u043D\u044B\u0439 \u0440\u0435\u0436\u0438\u043C \u0437\u0430\u043F\u0438\u0441\u044B\u0432\u0430\u0435\u0442 \u0432\u0441\u0451 \u043E\u043A\u043D\u043E DSH \u0432 \u0435\u0433\u043E \u0444\u0438\u0437\u0438\u0447\u0435\u0441\u043A\u043E\u043C \u0440\u0430\u0437\u043C\u0435\u0440\u0435; \u0444\u0438\u043A\u0441\u0438\u0440\u043E\u0432\u0430\u043D\u043D\u044B\u0439 \u2014 \u0448\u0438\u0440\u0438\u043D\u0443 \xD7 \u0432\u044B\u0441\u043E\u0442\u0443. H.264-\u044D\u043D\u043A\u043E\u0434\u0435\u0440 \u043C\u043E\u0436\u0435\u0442 \u043F\u043E\u0432\u044B\u0441\u0438\u0442\u044C CRF \u0438\u043B\u0438 \u0443\u043C\u0435\u043D\u044C\u0448\u0438\u0442\u044C \u0438\u0442\u043E\u0433\u043E\u0432\u044B\u0439 MP4, \u0447\u0442\u043E\u0431\u044B \u0443\u043B\u043E\u0436\u0438\u0442\u044C\u0441\u044F \u0432 \u043B\u0438\u043C\u0438\u0442 \u0432\u0435\u0441\u0430; lossless-\u043C\u0430\u0441\u0442\u0435\u0440 capture.mkv \u0443\u0434\u0430\u043B\u044F\u0435\u0442\u0441\u044F \u043F\u043E\u0441\u043B\u0435 \u0443\u0441\u043F\u0435\u0448\u043D\u043E\u0433\u043E \u0441\u043E\u0445\u0440\u0430\u043D\u0435\u043D\u0438\u044F.",
      "error.width": "\u0428\u0438\u0440\u0438\u043D\u0430 \u0434\u043E\u043B\u0436\u043D\u0430 \u0431\u044B\u0442\u044C \u0447\u0451\u0442\u043D\u044B\u043C \u0446\u0435\u043B\u044B\u043C \u0447\u0438\u0441\u043B\u043E\u043C \u043E\u0442 240 \u0434\u043E 1440 px.",
      "error.height": "\u0412\u044B\u0441\u043E\u0442\u0430 \u0434\u043E\u043B\u0436\u043D\u0430 \u0431\u044B\u0442\u044C \u0447\u0451\u0442\u043D\u044B\u043C \u0446\u0435\u043B\u044B\u043C \u0447\u0438\u0441\u043B\u043E\u043C \u043E\u0442 240 \u0434\u043E 1440 px.",
      "error.weight": "\u0412\u0435\u0441 \u0444\u0430\u0439\u043B\u0430 \u0434\u043E\u043B\u0436\u0435\u043D \u0431\u044B\u0442\u044C \u043E\u0442 0,1 \u0434\u043E 20 \u041C\u0411 (\u043D\u0430\u043F\u0440\u0438\u043C\u0435\u0440 20 \u0438\u043B\u0438 12,5).",
      "error.frameRate": "\u0424\u0440\u0435\u0439\u043C\u0440\u0435\u0439\u0442 \u0434\u043E\u043B\u0436\u0435\u043D \u0431\u044B\u0442\u044C \u0446\u0435\u043B\u044B\u043C \u0447\u0438\u0441\u043B\u043E\u043C \u043E\u0442 10 \u0434\u043E 30 fps.",
      "error.duration": "\u0414\u043B\u0438\u0442\u0435\u043B\u044C\u043D\u043E\u0441\u0442\u044C \u0434\u043E\u043B\u0436\u043D\u0430 \u0431\u044B\u0442\u044C \u043F\u043E\u043B\u043E\u0436\u0438\u0442\u0435\u043B\u044C\u043D\u044B\u043C \u0446\u0435\u043B\u044B\u043C \u0447\u0438\u0441\u043B\u043E\u043C \u0441\u0435\u043A\u0443\u043D\u0434 \u0438\u043B\u0438 \u043F\u0443\u0441\u0442\u043E\u0439."
    };
    var CSS = `
    .dsh-recorder-settings { display: flex; flex-direction: column; gap: 18px; max-width: 720px; color: var(--dsw-alias-label-primary); font-size: 13px; }
    .dsh-recorder-settings__intro { margin: 0; color: var(--dsw-alias-label-secondary); line-height: 1.5; }
    .dsh-recorder-settings__field { display: flex; flex-direction: column; gap: 6px; }
    .dsh-recorder-settings__label { color: var(--dsw-alias-label-primary); font-weight: 600; }
    .dsh-recorder-settings__hint { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.45; }
    .dsh-recorder-settings__input { box-sizing: border-box; width: 100%; min-height: 36px; padding: 7px 10px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font: inherit; outline: none; }
    .dsh-recorder-settings__input:focus { border-color: var(--dsw-alias-brand-primary); box-shadow: 0 0 0 1px var(--dsw-alias-brand-primary); }
    .dsh-recorder-settings__input[aria-invalid="true"] { border-color: var(--dsw-alias-state-error-primary); }
    .dsh-recorder-settings__input:disabled { opacity: .6; cursor: not-allowed; }
    .dsh-recorder-settings__error { margin: 0; color: var(--dsw-alias-state-error-primary); font-size: 12px; }
    .dsh-recorder-settings__note { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; }
    .dsh-recorder-settings__ok { margin: 0; color: var(--dsw-alias-state-success-primary); font-size: 12px; }
    .dsh-recorder-settings__actions { display: flex; align-items: center; gap: 8px; padding-top: 2px; }
    .dsh-recorder-settings__button { min-height: 32px; padding: 6px 14px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); font: inherit; cursor: pointer; }
    .dsh-recorder-settings__button:disabled { opacity: .5; cursor: not-allowed; }
    .dsh-recorder-settings__button--primary { border-color: transparent; background: var(--dsw-alias-label-primary); color: var(--dsw-alias-bg-base); }
    .dsh-recorder-settings__button:hover:not(:disabled) { filter: brightness(1.08); }
    `;
    var fallbackTranslate = (key) => EN[key] ?? key;
    function FieldError({
      field,
      errors,
      t
    }) {
      if (errors[field] !== true) return null;
      return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-recorder-settings__error", role: "alert", children: t(`error.${field}`) });
    }
    function RecorderSettingsPage(props) {
      const t = props.t ?? fallbackTranslate;
      const form = props.form;
      const state = form?.state;
      const stableRevision = state?.revision;
      const stableStatus = state?.status;
      const [draft, setDraft] = (0, import_react.useState)(() => draftFromValues(state?.value));
      const [errors, setErrors] = (0, import_react.useState)({});
      const [saving, setSaving] = (0, import_react.useState)(false);
      const [saved, setSaved] = (0, import_react.useState)(false);
      const [failed, setFailed] = (0, import_react.useState)(false);
      const lastRevision = (0, import_react.useRef)(/* @__PURE__ */ Symbol("initial"));
      const id = (0, import_react.useId)();
      (0, import_react.useEffect)(() => {
        if (lastRevision.current === stableRevision) return;
        lastRevision.current = stableRevision;
        setDraft(draftFromValues(state?.value));
        setErrors({});
      }, [stableRevision, stableStatus]);
      if (props.view === "summary") return t("summary");
      if (form === void 0 || state === void 0 || form.mutate === void 0) {
        return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-recorder-settings", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("style", { children: CSS }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-recorder-settings__note", role: "status", children: t("unavailable") })
        ] });
      }
      if (stableStatus === "loading") {
        return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-recorder-settings", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("style", { children: CSS }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-recorder-settings__note", role: "status", children: t("loading") })
        ] });
      }
      if (stableStatus === "unavailable") {
        return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-recorder-settings", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("style", { children: CSS }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-recorder-settings__note", role: "status", children: t("unavailable") })
        ] });
      }
      const writable = state.writable !== false;
      const initialDraft = draftFromValues(state.value);
      const dirty = !sameRecorderSettingsDraft(draft, initialDraft);
      const disabled = saving || !writable;
      const updateDraft = (field, value) => {
        setDraft((current) => ({ ...current, [field]: value }));
        setErrors((current) => {
          if (field === "sizeMode") return {};
          if (current[field] === void 0) return current;
          const next = { ...current };
          delete next[field];
          return next;
        });
        setSaved(false);
        setFailed(false);
      };
      const discard = () => {
        setDraft(initialDraft);
        setErrors({});
        setSaved(false);
        setFailed(false);
      };
      const save = async () => {
        const built = buildRecorderSettingsOps(draft, initialDraft);
        if (!built.ok) {
          setErrors(built.errors);
          setSaved(false);
          setFailed(false);
          return;
        }
        setErrors({});
        setSaving(true);
        setSaved(false);
        setFailed(false);
        try {
          const accepted = await form.mutate?.(built.ops, state.revision);
          if (accepted === true) setSaved(true);
          else setFailed(true);
        } catch {
          setFailed(true);
        } finally {
          setSaving(false);
        }
      };
      const fieldId = (field) => `${id}-${field}`;
      const errorField = (field) => errors[field] === true;
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-recorder-settings", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("style", { children: CSS }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-recorder-settings__intro", children: t("intro") }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-recorder-settings__field", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("label", { className: "dsh-recorder-settings__label", htmlFor: fieldId("sizeMode"), children: t("sizeMode") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
            "select",
            {
              id: fieldId("sizeMode"),
              className: "dsh-recorder-settings__input",
              value: draft.sizeMode,
              disabled,
              "aria-describedby": `${fieldId("sizeMode")}-hint`,
              onChange: (event) => updateDraft("sizeMode", event.target.value),
              children: [
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("option", { value: "native", children: t("sizeModeNative") }),
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("option", { value: "fixed", children: t("sizeModeFixed") })
              ]
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { id: `${fieldId("sizeMode")}-hint`, className: "dsh-recorder-settings__hint", children: t("sizeModeHint") })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-recorder-settings__field", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("label", { className: "dsh-recorder-settings__label", htmlFor: fieldId("width"), children: t("width") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "input",
            {
              id: fieldId("width"),
              className: "dsh-recorder-settings__input",
              type: "text",
              inputMode: "numeric",
              spellCheck: false,
              value: draft.width,
              disabled: disabled || draft.sizeMode === "native",
              "aria-invalid": errorField("width"),
              "aria-describedby": `${fieldId("width")}-hint`,
              onChange: (event) => updateDraft("width", event.target.value)
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { id: `${fieldId("width")}-hint`, className: "dsh-recorder-settings__hint", children: t("widthHint") }),
          draft.sizeMode === "fixed" ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)(FieldError, { field: "width", errors, t }) : null
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-recorder-settings__field", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("label", { className: "dsh-recorder-settings__label", htmlFor: fieldId("height"), children: t("height") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "input",
            {
              id: fieldId("height"),
              className: "dsh-recorder-settings__input",
              type: "text",
              inputMode: "numeric",
              spellCheck: false,
              value: draft.height,
              disabled: disabled || draft.sizeMode === "native",
              "aria-invalid": errorField("height"),
              "aria-describedby": `${fieldId("height")}-hint`,
              onChange: (event) => updateDraft("height", event.target.value)
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { id: `${fieldId("height")}-hint`, className: "dsh-recorder-settings__hint", children: t("heightHint") }),
          draft.sizeMode === "fixed" ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)(FieldError, { field: "height", errors, t }) : null
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-recorder-settings__field", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("label", { className: "dsh-recorder-settings__label", htmlFor: fieldId("weight"), children: t("weight") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "input",
            {
              id: fieldId("weight"),
              className: "dsh-recorder-settings__input",
              type: "text",
              inputMode: "decimal",
              spellCheck: false,
              value: draft.weight,
              disabled,
              "aria-invalid": errorField("weight"),
              "aria-describedby": `${fieldId("weight")}-hint`,
              onChange: (event) => updateDraft("weight", event.target.value)
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { id: `${fieldId("weight")}-hint`, className: "dsh-recorder-settings__hint", children: t("weightHint") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(FieldError, { field: "weight", errors, t })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-recorder-settings__field", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("label", { className: "dsh-recorder-settings__label", htmlFor: fieldId("frameRate"), children: t("frameRate") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "input",
            {
              id: fieldId("frameRate"),
              className: "dsh-recorder-settings__input",
              type: "text",
              inputMode: "numeric",
              spellCheck: false,
              value: draft.frameRate,
              disabled,
              "aria-invalid": errorField("frameRate"),
              "aria-describedby": `${fieldId("frameRate")}-hint`,
              onChange: (event) => updateDraft("frameRate", event.target.value)
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { id: `${fieldId("frameRate")}-hint`, className: "dsh-recorder-settings__hint", children: t("frameRateHint") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(FieldError, { field: "frameRate", errors, t })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-recorder-settings__field", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("label", { className: "dsh-recorder-settings__label", htmlFor: fieldId("duration"), children: t("duration") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "input",
            {
              id: fieldId("duration"),
              className: "dsh-recorder-settings__input",
              type: "text",
              inputMode: "numeric",
              spellCheck: false,
              value: draft.duration,
              disabled,
              "aria-invalid": errorField("duration"),
              "aria-describedby": `${fieldId("duration")}-hint`,
              onChange: (event) => updateDraft("duration", event.target.value)
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { id: `${fieldId("duration")}-hint`, className: "dsh-recorder-settings__hint", children: t("durationHint") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(FieldError, { field: "duration", errors, t })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-recorder-settings__note", children: t("note") }),
        !writable ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-recorder-settings__note", role: "status", children: t("readOnly") }) : null,
        saved ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-recorder-settings__ok", role: "status", children: t("saved") }) : null,
        failed ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-recorder-settings__error", role: "alert", children: t("saveFailed") }) : null,
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-recorder-settings__actions", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "button",
            {
              type: "button",
              className: "dsh-recorder-settings__button dsh-recorder-settings__button--primary",
              disabled: disabled || !dirty,
              onClick: () => {
                void save();
              },
              children: saving ? t("saving") : t("save")
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "button",
            {
              type: "button",
              className: "dsh-recorder-settings__button",
              disabled: disabled || !dirty,
              onClick: discard,
              children: t("discard")
            }
          )
        ] })
      ] });
    }
    function apply2(ctx) {
      apply(ctx);
      const slots = ctx.get("slots");
      const locale = ctx.get("locale");
      if (slots === void 0 || locale === void 0) return;
      ctx.effect(() => locale.register(NS, "en", EN));
      ctx.effect(() => locale.register(NS, "ru", RU));
      ctx.effect(
        () => slots.inject("plugins.row.config", () => {
          const disposers = ROW_CONFIG_KEYS.map(
            (key) => slots.register(
              { name: "plugins.row.config", key, locale: NS },
              (props) => RecorderSettingsPage(props)
            )
          );
          return () => {
            for (const dispose of disposers) dispose();
          };
        })
      );
    }
    return module.exports;
  },
});
