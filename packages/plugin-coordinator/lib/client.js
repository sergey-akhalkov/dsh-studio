window.__ModuleLoader__.load({
  id: "@dsh-studio/plugin-coordinator",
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

    // packages/plugin-coordinator/src/client/index.tsx
    var index_exports = {};
    __export(index_exports, {
      EN: () => EN,
      NS: () => NS,
      REGISTRATION_ID: () => REGISTRATION_ID,
      SLOT: () => SLOT,
      apply: () => apply,
      inject: () => inject
    });
    module.exports = __toCommonJS(index_exports);

    // packages/plugin-coordinator/src/client/mark.tsx
    var import_dsh_client_ui_primitives = require("@deepseek-ai/dsh-client-ui-primitives");
    var import_react = require("react");
    var import_jsx_runtime = require("react/jsx-runtime");
    var MARK_CSS = `
    .dsh-coordinator-mark { display: inline-flex; align-items: center; justify-content: center; width: 14px; height: 14px; flex: none; color: var(--dsw-alias-label-tertiary); }
    `;
    function CoordinatorMark({ sessionId, lookup, t }) {
      const subscribe = (0, import_react.useCallback)(
        (listener) => sessionId === void 0 ? () => void 0 : lookup.subscribe(sessionId, listener),
        [lookup, sessionId]
      );
      const getSnapshot = (0, import_react.useCallback)(() => lookup.isCoordinator(sessionId), [lookup, sessionId]);
      const coordinator = (0, import_react.useSyncExternalStore)(subscribe, getSnapshot);
      if (!coordinator) return null;
      const label = t("mark.label");
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
        "span",
        {
          className: "dsh-coordinator-mark",
          "data-coordinator-mark": "",
          role: "img",
          "aria-label": label,
          title: label,
          children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("style", { children: MARK_CSS }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)(import_dsh_client_ui_primitives.IconUsersOutlineRegular, { size: 14 })
          ]
        }
      );
    }

    // packages/plugin-coordinator/src/host/session-lookup.ts
    var COORDINATOR_SESSIONS_PATH = "/api/coordinator/sessions";
    var MAX_LOOKUP_SESSIONS = 100;
    function coordinatorSessionsUrl(sessionIds) {
      const ids = [];
      for (const id of new Set(sessionIds)) {
        if (id === "") continue;
        ids.push(id);
        if (ids.length === MAX_LOOKUP_SESSIONS) break;
      }
      return `${COORDINATOR_SESSIONS_PATH}?sessions=${ids.map(encodeURIComponent).join(",")}`;
    }
    function decodeCoordinatorIds(body) {
      if (typeof body !== "object" || body === null) return [];
      const value = body.coordinators;
      if (!Array.isArray(value)) return [];
      return value.filter((id) => typeof id === "string" && id !== "").slice(0, MAX_LOOKUP_SESSIONS);
    }

    // packages/plugin-coordinator/src/client/store.ts
    var LOOKUP_POLL_MS = 1e4;
    async function defaultFetch(url) {
      const response = await fetch(url, { headers: { accept: "application/json" } });
      if (!response.ok) throw new Error(`the coordinator lookup failed (${String(response.status)})`);
      return await response.json();
    }
    function createCoordinatorLookup(options = {}) {
      const listeners = /* @__PURE__ */ new Map();
      const coordinatorIds = /* @__PURE__ */ new Set();
      const read = options.fetch ?? defaultFetch;
      const intervalMs = options.intervalMs ?? LOOKUP_POLL_MS;
      const setTimer = options.setInterval ?? ((callback, ms) => globalThis.setInterval(callback, ms));
      const clearTimer = options.clearInterval ?? ((handle) => globalThis.clearInterval(handle));
      let inFlight = false;
      let scheduled = false;
      let disposed = false;
      const publish = (next) => {
        const changed = [...listeners.keys()].filter(
          (sessionId) => coordinatorIds.has(sessionId) !== next.has(sessionId)
        );
        coordinatorIds.clear();
        for (const sessionId of next) coordinatorIds.add(sessionId);
        for (const sessionId of changed) {
          for (const listener of listeners.get(sessionId) ?? []) listener();
        }
      };
      const poll = async () => {
        scheduled = false;
        if (disposed || inFlight) return;
        const sessions = [...listeners.keys()];
        if (sessions.length === 0) return;
        inFlight = true;
        try {
          const next = /* @__PURE__ */ new Set();
          for (let index = 0; index < sessions.length; index += MAX_LOOKUP_SESSIONS) {
            const body = await read(
              coordinatorSessionsUrl(sessions.slice(index, index + MAX_LOOKUP_SESSIONS))
            );
            for (const id of decodeCoordinatorIds(body)) next.add(id);
          }
          if (disposed) return;
          publish(next);
        } catch {
        } finally {
          inFlight = false;
        }
      };
      const schedule = () => {
        if (disposed || scheduled) return;
        scheduled = true;
        queueMicrotask(() => {
          void poll();
        });
      };
      const timer = setTimer(() => {
        void poll();
      }, intervalMs);
      return {
        subscribe(sessionId, listener) {
          if (disposed) return () => void 0;
          const existing = listeners.get(sessionId) ?? /* @__PURE__ */ new Set();
          existing.add(listener);
          listeners.set(sessionId, existing);
          schedule();
          return () => {
            existing.delete(listener);
            if (existing.size === 0) listeners.delete(sessionId);
          };
        },
        isCoordinator(sessionId) {
          return sessionId !== void 0 && coordinatorIds.has(sessionId);
        },
        dispose() {
          disposed = true;
          listeners.clear();
          coordinatorIds.clear();
          clearTimer(timer);
        }
      };
    }

    // packages/plugin-coordinator/src/client/index.tsx
    var import_jsx_runtime2 = require("react/jsx-runtime");
    var inject = ["slots", "locale"];
    var NS = "dsh-studio-coordinator";
    var REGISTRATION_ID = "dsh-studio-coordinator";
    var SLOT = "sidebar.session.row.leading";
    var EN = {
      "mark.label": "Coordinator session"
    };
    function apply(ctx) {
      const slots = ctx.get("slots");
      const locale = ctx.get("locale");
      if (slots === void 0 || locale === void 0) return;
      const t = locale.bind(NS);
      ctx.effect(() => locale.register(NS, "en", EN));
      const lookup = createCoordinatorLookup();
      ctx.effect(() => () => lookup.dispose());
      ctx.effect(
        () => slots.inject(
          SLOT,
          () => slots.register(
            { name: SLOT, id: REGISTRATION_ID, order: 20, locale: NS },
            (props) => /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(CoordinatorMark, { sessionId: props.sessionId, lookup, t })
          )
        )
      );
    }
    return module.exports;
  },
});
