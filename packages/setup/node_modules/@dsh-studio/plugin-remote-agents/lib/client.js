window.__ModuleLoader__.load({
  id: "@dsh-studio/plugin-remote-agents",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    "use strict";
    var __defProp = Object.defineProperty;
    var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
    var __getOwnPropNames = Object.getOwnPropertyNames;
    var __hasOwnProp = Object.prototype.hasOwnProperty;
    var __export = (target, all) => {
      for (var name2 in all)
        __defProp(target, name2, { get: all[name2], enumerable: true });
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

    // packages/plugin-remote-agents/src/client/index.tsx
    var index_exports = {};
    __export(index_exports, {
      WorkspacesRenderBoundary: () => WorkspacesRenderBoundary,
      apply: () => apply,
      name: () => name
    });
    module.exports = __toCommonJS(index_exports);
    var import_react4 = require("react");

    // packages/plugin-remote-agents/src/client/session.tsx
    var import_react = require("react");

    // packages/plugin-remote-agents/src/client/types.ts
    var REMOTE_PANEL_ID = "remote-agents-session";
    var API_BASE = "/api/plugins/dsh-studio-remote-agents";
    var WORKSPACES_FLAG_KEY = "dsh.remoteAgents.workspacesOverride";
    var PREFERRED_OWNER_KEY = "dsh.remoteAgents.preferredOwnerCredential";

    // packages/plugin-remote-agents/src/client/api.ts
    var ApiError = class extends Error {
      constructor(code, message, nodeId) {
        super(message);
        this.code = code;
        this.nodeId = nodeId;
      }
      code;
      nodeId;
      name = "ApiError";
    };
    async function requestJson(path, init) {
      let response;
      try {
        response = await fetch(path, {
          ...init,
          headers: {
            accept: "application/json",
            ...init?.body === void 0 ? {} : { "content-type": "application/json" },
            ...init?.headers ?? {}
          }
        });
      } catch (error) {
        throw new ApiError("network", error instanceof Error ? error.message : "request failed");
      }
      let body;
      try {
        body = await response.json();
      } catch {
        throw new ApiError("invalid-response", `HTTP ${String(response.status)}`);
      }
      const envelope = body;
      if (!response.ok || envelope.ok === false) {
        throw new ApiError(
          envelope.error?.code ?? `http-${String(response.status)}`,
          envelope.error?.message ?? `HTTP ${String(response.status)}`,
          envelope.error?.nodeId
        );
      }
      return body;
    }
    var get = (path) => requestJson(`${API_BASE}${path}`);
    var post = (path, body) => requestJson(`${API_BASE}${path}`, { method: "POST", body: JSON.stringify(body) });
    async function fetchHostState() {
      const data = await get("/state");
      return {
        loaded: true,
        configured: data.configured === true,
        ...data.activation === void 0 ? {} : { activation: data.activation },
        ...typeof data.localNodeId === "string" ? { localNodeId: data.localNodeId } : {},
        ...data.cluster === void 0 ? {} : { cluster: data.cluster },
        ...data.admin === void 0 ? {} : { admin: data.admin },
        ...data.owner === void 0 ? {} : { owner: data.owner }
      };
    }
    async function fetchCatalog() {
      const data = await get("/catalog");
      return {
        ...data.local === void 0 ? {} : { local: data.local },
        peers: data.peers ?? []
      };
    }
    async function fetchSession(nodeId, sessionId, afterSeq) {
      const query = new URLSearchParams({ node: nodeId, sessionId });
      if (afterSeq !== void 0) query.set("afterSeq", String(afterSeq));
      const data = await get(`/session?${query.toString()}`);
      return data.result;
    }
    async function promptSession(nodeId, sessionId, text, requestId) {
      const data = await post("/prompt", {
        node: nodeId,
        sessionId,
        text,
        requestId
      });
      return data.outcome;
    }
    async function stopSession(nodeId, sessionId, requestId) {
      const data = await post("/stop", {
        node: nodeId,
        sessionId,
        requestId
      });
      return data.outcome;
    }
    async function decideInteraction(nodeId, interactionId, value, proof, requestId) {
      const data = await post("/decision", {
        node: nodeId,
        interactionId,
        value,
        ...proof === void 0 ? {} : { proof },
        ...requestId === void 0 ? {} : { requestId }
      });
      if (data.outcome !== void 0 && data.outcome.outcome !== "accepted") {
        throw new ApiError(
          data.outcome.code ?? "delivery-unknown",
          data.outcome.message ?? "decision delivery could not be confirmed",
          nodeId
        );
      }
      if (data.interaction === void 0) {
        throw new ApiError("delivery-unknown", "decision result was not confirmed", nodeId);
      }
      return { interaction: data.interaction };
    }
    async function failOwnerRequest(requestId, code, message) {
      await post("/owner/fail", {
        requestId,
        code,
        ...message === void 0 ? {} : { message }
      });
    }
    async function beginOwnerRegistration(label) {
      const data = await post("/owner/begin", {
        kind: "registration",
        ...label === void 0 ? {} : { label }
      });
      return data.handle;
    }
    async function beginOwnerAssertion(input) {
      const data = await post("/owner/begin", {
        kind: "assertion",
        ...input
      });
      return data.handle;
    }
    async function beginAdminAssertion(input) {
      const data = await post("/admin/begin", input);
      return data.handle;
    }
    async function fetchOwnerRequest(requestId) {
      const data = await get(
        `/owner?id=${encodeURIComponent(requestId)}`
      );
      return data.request;
    }
    async function adminAction(body) {
      return await post("/admin", body);
    }
    async function fetchRelations(sessionId) {
      const data = await get(`/relations?sessionId=${encodeURIComponent(sessionId)}`);
      return { kind: data.kind, rows: data.rows ?? [] };
    }
    async function waitForOwnerRequest(requestId, signal) {
      const deadline = Date.now() + 125e3;
      while (Date.now() < deadline) {
        if (signal?.aborted === true)
          throw new ApiError("cancelled", "owner verification was cancelled");
        const view = await fetchOwnerRequest(requestId);
        if (view.state === "completed") return view;
        if (view.state === "failed") {
          throw new ApiError(
            view.error?.code ?? "verification-failed",
            view.error?.message ?? "owner verification failed"
          );
        }
        await new Promise((resolve) => setTimeout(resolve, 900));
      }
      throw new ApiError("timed-out", "owner verification timed out");
    }

    // packages/plugin-remote-agents/src/client/focus.ts
    function captureFocusRestorer() {
      const active = typeof document === "undefined" ? null : document.activeElement;
      return () => {
        const restore = () => {
          if (active === null || active.isConnected === false) return;
          if (typeof active.focus === "function") active.focus();
        };
        if (typeof setTimeout === "function") setTimeout(restore, 0);
        else restore();
      };
    }

    // packages/plugin-remote-agents/src/client/state.ts
    var Store = class {
      value;
      listeners = /* @__PURE__ */ new Set();
      constructor(initial) {
        this.value = initial;
      }
      getSnapshot = () => this.value;
      subscribe = (listener) => {
        this.listeners.add(listener);
        return () => {
          this.listeners.delete(listener);
        };
      };
      set(next) {
        if (Object.is(this.value, next)) return;
        this.value = next;
        for (const listener of [...this.listeners]) listener();
      }
    };
    function readStorage(key) {
      try {
        return typeof window === "undefined" ? null : window.localStorage.getItem(key);
      } catch {
        return null;
      }
    }
    function writeStorage(key, value) {
      try {
        if (typeof window !== "undefined") window.localStorage.setItem(key, value);
      } catch {
      }
    }
    function persistentBoolean(key) {
      const store = new Store(readStorage(key) === "1");
      const originalSet = store.set.bind(store);
      store.set = (next) => {
        writeStorage(key, next ? "1" : "0");
        originalSet(next);
      };
      return store;
    }
    var workspacesFlag = persistentBoolean(WORKSPACES_FLAG_KEY);
    var preferredOwnerCredential = new Store(readStorage(PREFERRED_OWNER_KEY) ?? "");
    function setPreferredOwnerCredential(credentialId) {
      writeStorage(PREFERRED_OWNER_KEY, credentialId);
      preferredOwnerCredential.set(credentialId);
    }
    var remoteSelection = new Store(null);
    var localSelection = new Store(null);
    var drafts = /* @__PURE__ */ new Map();
    function draftKey(nodeId, sessionId) {
      return `${nodeId}\0${sessionId}`;
    }
    var pendingPrompts = /* @__PURE__ */ new Map();
    var pendingStops = /* @__PURE__ */ new Map();
    function promptCommandId(key, text) {
      const existing = pendingPrompts.get(key);
      if (existing?.text === text) return existing.requestId;
      const requestId = globalThis.crypto.randomUUID();
      pendingPrompts.set(key, { text, requestId });
      return requestId;
    }
    function settlePromptCommand(key, requestId, outcome) {
      if (outcome !== "accepted" && outcome !== "refused") return;
      if (pendingPrompts.get(key)?.requestId === requestId) pendingPrompts.delete(key);
    }
    function stopCommandId(key) {
      const existing = pendingStops.get(key);
      if (existing !== void 0) return existing;
      const requestId = globalThis.crypto.randomUUID();
      pendingStops.set(key, requestId);
      return requestId;
    }
    function settleStopCommand(key, requestId, outcome) {
      if (outcome !== "accepted" && outcome !== "refused") return;
      if (pendingStops.get(key) === requestId) pendingStops.delete(key);
    }
    function createLatestRequestGuard() {
      let current = 0;
      return {
        begin: () => ++current,
        isCurrent: (request) => request === current,
        invalidate: () => {
          current += 1;
        }
      };
    }
    function mergeHistory(previous, next, append) {
      if (!append || next.reset) return next.history;
      const lastSeq = previous.at(-1)?.seq ?? -1;
      const fresh = next.history.filter((event) => event.seq > lastSeq);
      return fresh.length === 0 ? previous : [...previous, ...fresh];
    }
    var sessionCache = /* @__PURE__ */ new Map();
    function createHostRuntime() {
      const state = new Store({ loaded: false, configured: false });
      const catalog = new Store({ loaded: false, peers: [] });
      let timer;
      let inFlight = false;
      const refresh = async () => {
        if (inFlight) return;
        inFlight = true;
        try {
          let nextState;
          try {
            nextState = await fetchHostState();
          } catch (error) {
            const previous = state.getSnapshot();
            const code = typeof error === "object" && error !== null && "code" in error ? String(error.code) : "network";
            const unavailable = code === "http-404" || code === "invalid-response";
            nextState = {
              ...previous,
              loaded: true,
              configured: unavailable ? false : previous.configured,
              error: error instanceof Error ? error.message : "Remote Agents is unavailable"
            };
          }
          state.set(nextState);
          if (!nextState.configured) {
            catalog.set({ loaded: true, peers: [] });
            return;
          }
          try {
            const result = await fetchCatalog();
            catalog.set({
              loaded: true,
              ...result.local === void 0 ? {} : { local: result.local },
              peers: result.peers
            });
          } catch (error) {
            const previous = catalog.getSnapshot();
            catalog.set({
              ...previous,
              loaded: true,
              error: error instanceof Error ? error.message : "catalog failed"
            });
          }
        } finally {
          inFlight = false;
        }
      };
      return {
        state,
        catalog,
        refresh,
        start() {
          if (timer !== void 0) return;
          void refresh();
          timer = setInterval(() => void refresh(), 3500);
        },
        stop() {
          if (timer !== void 0) clearInterval(timer);
          timer = void 0;
        }
      };
    }

    // packages/plugin-remote-agents/src/client/session.tsx
    var import_jsx_runtime = require("react/jsx-runtime");
    var scrollPositions = /* @__PURE__ */ new Map();
    function parseQuestions(interaction) {
      return (interaction.questions ?? []).filter(
        (item) => typeof item === "object" && item !== null && !Array.isArray(item)
      );
    }
    function eventText(data) {
      if (typeof data === "string") return data;
      if (typeof data !== "object" || data === null) return void 0;
      const record = data;
      if (typeof record.text === "string" && record.text.trim() !== "") return record.text;
      if (typeof record.message === "string" && record.message.trim() !== "") return record.message;
      if (Array.isArray(record.content)) {
        const parts = record.content.map((part) => {
          if (typeof part === "string") return part;
          if (typeof part === "object" && part !== null && "text" in part) {
            const text = part.text;
            return typeof text === "string" ? text : "";
          }
          return "";
        }).filter((part) => part !== "");
        if (parts.length > 0) return parts.join("\n");
      }
      if (typeof record.content === "string") return record.content;
      return void 0;
    }
    function summarize(data) {
      if (data === void 0) return "";
      try {
        const text = JSON.stringify(data);
        if (text === void 0) return "";
        return text.length > 1200 ? `${text.slice(0, 1200)}\u2026` : text;
      } catch {
        return String(data);
      }
    }
    function EventRow({ event }) {
      const type = event.type;
      const text = eventText(event.data);
      if ((type === "user/message" || type.startsWith("user/")) && text !== void 0) {
        return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ra-msg user", "data-ra-event": type, children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "ra-msg-role", children: "You" }),
          text
        ] });
      }
      if ((type === "assistant/message" || type.startsWith("assistant/")) && text !== void 0) {
        return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ra-msg assistant", "data-ra-event": type, children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "ra-msg-role", children: "Assistant" }),
          text
        ] });
      }
      const summary = summarize(event.data);
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("details", { className: "ra-event", "data-ra-event": type, children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("summary", { children: [
          type,
          typeof event.time === "number" ? ` \xB7 ${new Date(event.time).toLocaleTimeString()}` : ""
        ] }),
        summary === "" ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("pre", { children: summary })
      ] });
    }
    function questionTitle(question) {
      return typeof question.question === "string" ? question.question : typeof question.header === "string" ? question.header : "Question";
    }
    function decisionValueKey(value) {
      if (typeof value === "string") return value;
      try {
        return JSON.stringify(value);
      } catch {
        return String(value);
      }
    }
    function QuestionCard(props) {
      const questions = parseQuestions(props.interaction);
      const [selected, setSelected] = (0, import_react.useState)({});
      const [custom, setCustom] = (0, import_react.useState)({});
      const answer = () => {
        props.onSubmit({
          answers: questions.map((question) => {
            const id = typeof question.id === "string" ? question.id : "question";
            const chosen = selected[id] ?? [];
            const other = custom[id]?.trim();
            return {
              id,
              selected: chosen,
              ...other === void 0 || other === "" ? {} : { custom: other }
            };
          })
        });
      };
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ra-card q", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "ra-card-title", children: "Question" }),
        questions.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "ra-card-desc", children: "The session asked a question without structured details." }) : questions.map((question, index) => {
          const id = typeof question.id === "string" ? question.id : `question-${String(index)}`;
          const options = Array.isArray(question.options) ? question.options.filter(
            (option) => typeof option === "object" && option !== null
          ) : [];
          const multi = question.multiSelect === true;
          return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ra-card-desc", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("strong", { children: questionTitle(question) }) }),
            typeof question.detail === "string" ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "ra-card-note", children: question.detail }) : null,
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "ra-card-actions", style: { marginTop: 6 }, children: options.map((option) => {
              const label = typeof option.label === "string" ? option.label : String(option);
              const active = (selected[id] ?? []).includes(label);
              return /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
                "button",
                {
                  type: "button",
                  className: `ra-btn${active ? " ra-primary" : ""}`,
                  disabled: props.disabled,
                  "aria-pressed": active,
                  title: typeof option.description === "string" ? option.description : void 0,
                  onClick: () => setSelected((previous) => {
                    const current = previous[id] ?? [];
                    return {
                      ...previous,
                      [id]: multi ? active ? current.filter((item) => item !== label) : [...current, label] : [label]
                    };
                  }),
                  children: label
                },
                label
              );
            }) }),
            options.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
              "input",
              {
                type: "text",
                "aria-label": `Answer to ${questionTitle(question)}`,
                placeholder: "Your answer",
                disabled: props.disabled,
                value: custom[id] ?? "",
                onChange: (event) => setCustom((previous) => ({ ...previous, [id]: event.target.value })),
                style: { marginTop: 6, width: "100%", boxSizing: "border-box" }
              }
            ) : null
          ] }, id);
        }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "ra-card-actions", children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          "button",
          {
            type: "button",
            className: "ra-btn ra-primary",
            disabled: props.disabled,
            onClick: answer,
            children: "Submit answer"
          }
        ) }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "ra-card-note", children: "Remote answers may require owner verification on this PC." })
      ] });
    }
    function SessionView(props) {
      const { target, hostState, services } = props;
      const key = draftKey(target.nodeId, target.sessionId);
      const cached = sessionCache.get(key);
      const [result, setResult] = (0, import_react.useState)(cached?.result ?? null);
      const [history, setHistory] = (0, import_react.useState)(cached?.history ?? []);
      const [offline, setOffline] = (0, import_react.useState)(false);
      const [error, setError] = (0, import_react.useState)(null);
      const [notice, setNotice] = (0, import_react.useState)(null);
      const [busy, setBusy] = (0, import_react.useState)(false);
      const [draft, setDraft] = (0, import_react.useState)(drafts.get(key) ?? "");
      const [relations, setRelations] = (0, import_react.useState)({ kind: "none", rows: [] });
      const [verification, setVerification] = (0, import_react.useState)(null);
      const [verificationError, setVerificationError] = (0, import_react.useState)(null);
      const resultRef = (0, import_react.useRef)(result);
      const historyRef = (0, import_react.useRef)(history);
      const draftRef = (0, import_react.useRef)(draft);
      const offlineRef = (0, import_react.useRef)(false);
      const requestGuardRef = (0, import_react.useRef)(createLatestRequestGuard());
      const threadRef = (0, import_react.useRef)(null);
      resultRef.current = result;
      historyRef.current = history;
      draftRef.current = draft;
      const applyResult = (0, import_react.useCallback)(
        (next, append) => {
          setResult(next);
          setHistory((previous) => {
            return mergeHistory(previous, next, append);
          });
          setOffline(false);
          offlineRef.current = false;
          setError(null);
          const mergedHistory = mergeHistory(historyRef.current, next, append);
          resultRef.current = next;
          historyRef.current = mergedHistory;
          sessionCache.set(key, { result: next, history: mergedHistory });
        },
        [key]
      );
      const refresh = (0, import_react.useCallback)(
        async (force = false) => {
          if (offlineRef.current && !force) return;
          const requestSeq = requestGuardRef.current.begin();
          try {
            const current = resultRef.current;
            const next = await fetchSession(
              target.nodeId,
              target.sessionId,
              current === null ? void 0 : current.cursor
            );
            if (!requestGuardRef.current.isCurrent(requestSeq)) return;
            applyResult(next, current !== null);
          } catch (cause) {
            if (!requestGuardRef.current.isCurrent(requestSeq)) return;
            const code = cause instanceof ApiError ? cause.code : "network";
            const message = cause instanceof Error ? cause.message : "read failed";
            setOffline(true);
            offlineRef.current = true;
            setError(`${target.nodeId}: ${message}`);
            if (code === "session-not-found") setResult(null);
          }
        },
        [applyResult, target.nodeId, target.sessionId]
      );
      (0, import_react.useEffect)(() => {
        draftRef.current = drafts.get(key) ?? "";
        setDraft(draftRef.current);
        void refresh();
        const timer = setInterval(() => {
          if (!offlineRef.current) void refresh();
        }, 2600);
        return () => {
          requestGuardRef.current.invalidate();
          clearInterval(timer);
        };
      }, [key, refresh]);
      (0, import_react.useEffect)(() => {
        let disposed = false;
        const load = async () => {
          try {
            const next = await fetchRelations(target.sessionId);
            if (!disposed) {
              setRelations({
                kind: next.kind,
                rows: next.rows
              });
            }
          } catch {
          }
        };
        void load();
        const timer = setInterval(() => void load(), 6e3);
        return () => {
          disposed = true;
          clearInterval(timer);
        };
      }, [target.sessionId]);
      (0, import_react.useEffect)(() => {
        const node = threadRef.current;
        if (node === null) return;
        const saved = scrollPositions.get(key);
        if (saved !== void 0) node.scrollTop = saved;
        const onScroll = () => {
          scrollPositions.set(key, node.scrollTop);
        };
        node.addEventListener("scroll", onScroll);
        return () => node.removeEventListener("scroll", onScroll);
      }, [key]);
      const localNodeId = hostState.localNodeId;
      const session = result?.session ?? null;
      const capability = result?.capabilities;
      const readOnly = offline || capability?.prompt !== true;
      const title = result?.title ?? target.title ?? target.sessionId;
      const role = session?.role ?? target.role ?? (relations.kind === "none" ? void 0 : relations.kind);
      const pending = (result?.pendingInteractions ?? []).filter((item) => item.status === "pending");
      const openRelated = (row) => {
        if (row.nodeId === localNodeId) {
          remoteSelection.set(null);
          services.layout?.selectPanel(null);
          services.uiWorkspace?.openSession(row.sessionId);
          return;
        }
        remoteSelection.set({
          nodeId: row.nodeId,
          sessionId: row.sessionId,
          title: row.title,
          ...row.role === void 0 ? {} : { role: row.role },
          ...row.leadSessionId === void 0 ? {} : { leadSessionId: row.leadSessionId },
          ...row.taskId === void 0 ? {} : { taskId: row.taskId }
        });
        services.layout?.selectPanel("remote-agents-session");
      };
      const send = async () => {
        const text = draftRef.current;
        if (readOnly || busy || text.trim() === "") return;
        setBusy(true);
        setNotice(null);
        const requestId = promptCommandId(key, text);
        try {
          const outcome = await promptSession(target.nodeId, target.sessionId, text, requestId);
          settlePromptCommand(key, requestId, outcome.outcome);
          if (outcome.outcome === "accepted") {
            drafts.delete(key);
            setDraft("");
            draftRef.current = "";
            await refresh();
          } else {
            const prefix = outcome.outcome === "refused" ? "Send refused" : outcome.outcome === "unknown" ? "Send outcome unknown; retry reuses this request id" : `Send ${outcome.outcome}`;
            setNotice(`${prefix}${outcome.message === void 0 ? "" : `: ${outcome.message}`}`);
          }
        } catch (cause) {
          setNotice(
            `Send outcome unknown; retry reuses this request id: ${cause instanceof Error ? cause.message : "send failed"}`
          );
        } finally {
          setBusy(false);
        }
      };
      const stop = async () => {
        if (busy || offline) return;
        setBusy(true);
        setNotice(null);
        const requestId = stopCommandId(key);
        try {
          const outcome = await stopSession(target.nodeId, target.sessionId, requestId);
          settleStopCommand(key, requestId, outcome.outcome);
          setNotice(
            outcome.outcome === "accepted" ? "Stop accepted." : outcome.outcome === "refused" ? `Stop refused${outcome.message === void 0 ? "" : `: ${outcome.message}`}` : `Stop outcome unknown; retry reuses this request id${outcome.message === void 0 ? "" : `: ${outcome.message}`}`
          );
          await refresh();
        } catch (cause) {
          setNotice(
            `Stop outcome unknown; retry reuses this request id: ${cause instanceof Error ? cause.message : "stop failed"}`
          );
        } finally {
          setBusy(false);
        }
      };
      const decide = async (interaction, value) => {
        if (offline || busy) return;
        const restoreFocus = captureFocusRestorer();
        setBusy(true);
        setNotice(null);
        setVerificationError(null);
        try {
          const requestId = `decision:${interaction.id}:${decisionValueKey(value)}`;
          if (localNodeId !== void 0 && target.nodeId === localNodeId) {
            await decideInteraction("local", interaction.id, value, void 0, requestId);
            await refresh();
            return;
          }
          const owners = hostState.admin?.owners ?? [];
          if (owners.length === 0) {
            throw new Error(
              "No enrolled owner device on this PC; enroll one in Remote agents settings."
            );
          }
          const preferred = preferredOwnerCredential.getSnapshot();
          const owner = owners.find((item) => item.credentialId === preferred) ?? owners[0];
          if (owner === void 0) throw new Error("No enrolled owner device on this PC");
          const handle = await beginOwnerAssertion({
            credentialId: owner.credentialId,
            interaction,
            interactionId: interaction.id,
            node: target.nodeId,
            value
          });
          setVerification({
            interactionId: interaction.id,
            requestId: handle.requestId,
            url: handle.url,
            label: owner.label ?? owner.credentialId.slice(0, 8)
          });
          try {
            if (typeof window === "undefined" || typeof window.open !== "function") {
              throw new Error("system browser is not available");
            }
            window.open(handle.url, "_blank", "noopener,noreferrer");
          } catch (browserError) {
            await failOwnerRequest(
              handle.requestId,
              "missing-browser",
              browserError instanceof Error ? browserError.message : "system browser is not available"
            ).catch(() => void 0);
            throw new ApiError(
              "missing-browser",
              "the system browser could not open the owner verification page"
            );
          }
          const view = await waitForOwnerRequest(handle.requestId);
          if (view.proof === void 0) throw new Error("owner verification returned no proof");
          await decideInteraction(target.nodeId, interaction.id, value, view.proof, requestId);
          setVerification(null);
          await refresh();
        } catch (cause) {
          const message = cause instanceof ApiError ? `${cause.code}: ${cause.message}` : cause instanceof Error ? cause.message : "decision failed";
          setVerificationError(message);
          setNotice(message);
        } finally {
          setBusy(false);
          restoreFocus();
        }
      };
      return /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
        "div",
        {
          className: "ra-remote-panel",
          "data-ra-node": target.nodeId,
          "data-ra-session": target.sessionId,
          children: /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ra-remote-main", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ra-remote-head", children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
                "button",
                {
                  type: "button",
                  className: "ra-icon-btn",
                  title: "Return to conversation",
                  "aria-label": "Return to conversation",
                  onClick: () => services.layout?.selectPanel(null),
                  children: "\u2190"
                }
              ),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "ra-remote-head-title", children: title }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "ra-remote-head-meta", children: [
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: `ra-dot ${offline ? "offline" : "online"}` }),
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: target.nodeId }),
                role === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "ra-badge", children: role })
              ] }),
              session?.running === true && offline === false ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
                "button",
                {
                  type: "button",
                  className: "ra-btn",
                  disabled: busy || capability?.stop !== true,
                  onClick: () => void stop(),
                  children: "Stop"
                }
              ) : null
            ] }),
            offline ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ra-banner", role: "status", children: [
              target.nodeId,
              " is offline \u2014 showing the last loaded history as read-only. Sending and decisions are disabled. Drafts are preserved and not auto-sent. Select Retry to reconnect.",
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
                "button",
                {
                  type: "button",
                  className: "ra-btn",
                  style: { marginLeft: 8 },
                  onClick: () => {
                    offlineRef.current = false;
                    void refresh(true);
                  },
                  children: "Retry"
                }
              )
            ] }) : null,
            error === null ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "ra-banner error", role: "alert", children: error }),
            notice === null ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "ra-banner error", role: "status", children: notice }),
            verification === null ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ra-banner", role: "status", children: [
              "Waiting for owner verification (",
              verification.label,
              ") in the system browser.",
              " ",
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("a", { href: verification.url, target: "_blank", rel: "noreferrer", children: "Open owner verification page" }),
              ". The decision applies only after the waiting PC confirms it."
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ra-remote-body", children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ra-thread-wrap", children: [
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
                  "div",
                  {
                    className: "ra-thread",
                    ref: threadRef,
                    role: "log",
                    "aria-label": "Remote session history",
                    children: history.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "ra-empty", children: result === null ? "Loading history\u2026" : "No events in this session yet." }) : history.map((event) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)(EventRow, { event }, event.seq))
                  }
                ),
                verificationError === null ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ra-banner error", role: "alert", children: [
                  "Owner verification: ",
                  verificationError
                ] }),
                /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ra-composer", children: [
                  /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
                    "textarea",
                    {
                      className: "ra-textarea",
                      "aria-label": "Message the remote session",
                      placeholder: readOnly ? offline ? "Offline \u2014 history is read-only" : "This session cannot accept messages" : "Message the remote session",
                      value: draft,
                      disabled: readOnly || busy,
                      onChange: (event) => {
                        const next = event.target.value;
                        setDraft(next);
                        draftRef.current = next;
                        drafts.set(key, next);
                      },
                      onKeyDown: (event) => {
                        if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                          event.preventDefault();
                          void send();
                        }
                      }
                    }
                  ),
                  /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
                    "button",
                    {
                      type: "button",
                      className: "ra-btn ra-primary",
                      disabled: readOnly || busy || draft.trim() === "",
                      onClick: () => void send(),
                      children: "Send"
                    }
                  )
                ] })
              ] }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("aside", { className: "ra-panel-side", "aria-label": "Session panel", children: [
                /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ra-panel-section", children: [
                  /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "ra-panel-head", children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: "Environment" }) }),
                  /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ra-panel-value", children: [
                    "PC: ",
                    target.nodeId,
                    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("br", {}),
                    "Workspace: ",
                    result?.workspace?.title ?? "unassigned",
                    result?.workspace?.path === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
                      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("br", {}),
                      result.workspace.path
                    ] })
                  ] })
                ] }),
                /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ra-panel-section", children: [
                  /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ra-panel-head", children: [
                    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: "Subagents" }),
                    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "ra-panel-count", children: result?.subagents.length ?? 0 })
                  ] }),
                  (result?.subagents ?? []).length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "ra-empty", children: "No subagents" }) : (result?.subagents ?? []).map((row) => /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
                    "button",
                    {
                      type: "button",
                      className: "ra-panel-row",
                      onClick: () => openRelated(row),
                      children: [
                        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "ra-panel-row-title", children: row.title }),
                        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "ra-panel-row-sub", children: row.running ? "Running" : row.attention ? "Needs you" : "Done" })
                      ]
                    },
                    row.sessionId
                  ))
                ] }),
                pending.length === 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ra-panel-section", children: [
                  /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ra-panel-head", children: [
                    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: "Waiting for you" }),
                    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "ra-panel-count", children: pending.length })
                  ] }),
                  pending.map(
                    (interaction) => interaction.kind === "approval" ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ra-card", children: [
                      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ra-card-title", children: [
                        "Approval needed: ",
                        interaction.toolName ?? "tool"
                      ] }),
                      interaction.reason === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "ra-card-desc", children: interaction.reason }),
                      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ra-card-actions", children: [
                        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
                          "button",
                          {
                            type: "button",
                            className: "ra-btn ra-primary",
                            disabled: busy || offline || verification !== null,
                            onClick: () => void decide(interaction, "allowed-once"),
                            children: "Allow"
                          }
                        ),
                        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
                          "button",
                          {
                            type: "button",
                            className: "ra-btn ra-danger",
                            disabled: busy || offline || verification !== null,
                            onClick: () => void decide(interaction, "rejected"),
                            children: "Deny"
                          }
                        )
                      ] }),
                      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "ra-card-note", children: localNodeId === target.nodeId ? "Decided as the local owner UI on this PC." : "Opens this PC\u2019s loopback owner page for user verification." })
                    ] }, interaction.id) : /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
                      QuestionCard,
                      {
                        interaction,
                        disabled: busy || offline || verification !== null,
                        onSubmit: (value) => void decide(interaction, value)
                      },
                      interaction.id
                    )
                  )
                ] }),
                relations.kind === "none" || relations.rows.length === 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ra-panel-section", children: [
                  /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ra-panel-head", children: [
                    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: relations.kind === "lead" ? "Remote subordinary agents" : "Lead agent" }),
                    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "ra-panel-count", children: relations.rows.length })
                  ] }),
                  relations.rows.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "ra-empty", children: "None" }) : relations.rows.map((row) => /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
                    "button",
                    {
                      type: "button",
                      className: "ra-panel-row",
                      onClick: () => openRelated(row),
                      children: [
                        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "ra-panel-row-title", children: row.title }),
                        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "ra-panel-row-sub", children: [
                          row.nodeId,
                          " \xB7",
                          " ",
                          row.attention ? "Needs approval" : row.running ? "Running" : "Done",
                          row.taskId === void 0 ? "" : ` \xB7 ${row.taskId}`
                        ] })
                      ]
                    },
                    `${row.nodeId}:${row.sessionId}`
                  ))
                ] })
              ] })
            ] })
          ] })
        }
      );
    }
    function RemoteSessionPanel(props) {
      const selection = (0, import_react.useSyncExternalStore)(remoteSelection.subscribe, remoteSelection.getSnapshot);
      const hostState = (0, import_react.useSyncExternalStore)(props.host.state.subscribe, props.host.state.getSnapshot);
      if (selection === null) {
        return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "ra-remote-panel", children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "ra-empty", children: "Select a remote session in Workspaces." }) });
      }
      return /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
        SessionView,
        {
          target: selection,
          hostState,
          services: props.services
        },
        `${selection.nodeId}:${selection.sessionId}`
      );
    }

    // packages/plugin-remote-agents/src/client/settings.tsx
    var import_react2 = require("react");

    // packages/plugin-remote-agents/src/client/roles.ts
    function roleOfNode(voters, workers, nodeId) {
      const voter = voters?.includes(nodeId) === true;
      const worker = workers?.includes(nodeId) === true;
      if (voter && worker) return "both";
      if (voter) return "voter";
      if (worker) return "worker";
      return "none";
    }
    function roleLabel(role) {
      if (role === "both") return "Voter and worker";
      if (role === "voter") return "Voter";
      if (role === "worker") return "Worker";
      return "Paired only";
    }
    function roleChangeKinds(current, target) {
      const currentVoter = current === "voter" || current === "both";
      const currentWorker = current === "worker" || current === "both";
      const wantVoter = target !== "worker";
      const wantWorker = target !== "voter";
      const kinds = [];
      if (currentVoter && !wantVoter) kinds.push("voter.remove");
      if (currentWorker && !wantWorker) kinds.push("worker.remove");
      if (!currentVoter && wantVoter) kinds.push("voter.add");
      if (!currentWorker && wantWorker) kinds.push("worker.add");
      return kinds;
    }

    // packages/plugin-remote-agents/src/client/settings.tsx
    var import_jsx_runtime2 = require("react/jsx-runtime");
    function openOwnerPage(url) {
      if (typeof window === "undefined" || typeof window.open !== "function") {
        throw new Error("system browser is not available");
      }
      window.open(url, "_blank", "noopener,noreferrer");
    }
    function messageOf(error) {
      return error instanceof Error ? error.message : String(error);
    }
    function RemoteSettings(props) {
      const state = (0, import_react2.useSyncExternalStore)(props.host.state.subscribe, props.host.state.getSnapshot);
      const flag = (0, import_react2.useSyncExternalStore)(workspacesFlag.subscribe, workspacesFlag.getSnapshot);
      const preferred = (0, import_react2.useSyncExternalStore)(
        preferredOwnerCredential.subscribe,
        preferredOwnerCredential.getSnapshot
      );
      const [notice, setNotice] = (0, import_react2.useState)(null);
      const [error, setError] = (0, import_react2.useState)(null);
      const [busy, setBusy] = (0, import_react2.useState)(false);
      const [role, setRole] = (0, import_react2.useState)("voter");
      const [ownerLabel, setOwnerLabel] = (0, import_react2.useState)("");
      const [invitationText, setInvitationText] = (0, import_react2.useState)("");
      const [pairingCode, setPairingCode] = (0, import_react2.useState)({});
      const [joinInvitation, setJoinInvitation] = (0, import_react2.useState)("");
      const [joinNode, setJoinNode] = (0, import_react2.useState)("");
      const [joinId, setJoinId] = (0, import_react2.useState)("");
      const [joinCode, setJoinCode] = (0, import_react2.useState)("");
      const [roleTargets, setRoleTargets] = (0, import_react2.useState)({});
      const admin = state.admin;
      const owners = admin?.owners ?? [];
      const signingCredential = owners.find((owner) => owner.credentialId === preferred)?.credentialId ?? owners[0]?.credentialId;
      const configured = admin?.configured === true || state.configured;
      const run = async (action) => {
        const restoreFocus = captureFocusRestorer();
        setBusy(true);
        setError(null);
        setNotice(null);
        try {
          await action();
          await props.host.refresh();
        } catch (cause) {
          setError(messageOf(cause));
        } finally {
          setBusy(false);
          restoreFocus();
        }
      };
      const assertWithOwner = async (input) => {
        if (signingCredential === void 0) {
          throw new Error("No trusted owner device is available to prove this action");
        }
        const handle = await beginAdminAssertion({
          ...input,
          credentialId: signingCredential
        });
        try {
          openOwnerPage(handle.url);
        } catch (browserError) {
          await failOwnerRequest(handle.requestId, "missing-browser", messageOf(browserError)).catch(
            () => void 0
          );
          throw browserError;
        }
        const view = await waitForOwnerRequest(handle.requestId);
        if (view.proof === void 0) throw new Error("owner verification returned no proof");
        return view.proof;
      };
      const enrollOwner = async () => {
        const handle = await beginOwnerRegistration(ownerLabel.trim() || void 0);
        try {
          openOwnerPage(handle.url);
        } catch (browserError) {
          await failOwnerRequest(handle.requestId, "missing-browser", messageOf(browserError)).catch(
            () => void 0
          );
          throw browserError;
        }
        const view = await waitForOwnerRequest(handle.requestId);
        if (view.registration === void 0) throw new Error("registration returned no credential");
        const registration = view.registration;
        if (!configured) {
          await adminAction({
            action: "configure",
            role,
            ...ownerLabel.trim() === "" ? {} : { label: ownerLabel.trim() },
            bootstrapOwner: { registration, localConfirmation: true }
          });
          setNotice(`Cluster configured with owner device ${registration.credentialId.slice(0, 8)}.`);
          setOwnerLabel("");
          return;
        }
        const proof = await assertWithOwner({ action: "owner.add", registration });
        await adminAction({ action: "owner.add", registration, proof });
        setNotice(`Owner device ${registration.credentialId.slice(0, 8)} added.`);
        setOwnerLabel("");
      };
      const removeOwner = async (owner) => {
        if (typeof window !== "undefined" && !window.confirm(`Revoke owner device ${owner.label ?? owner.credentialId.slice(0, 8)}?`)) {
          return;
        }
        const proof = await assertWithOwner({
          action: "owner.remove",
          targetCredentialId: owner.credentialId
        });
        await adminAction({ action: "owner.remove", credentialId: owner.credentialId, proof });
        setNotice("Owner device removed.");
      };
      const createInvitation = async () => {
        const result = await adminAction({ action: "invite" });
        setInvitationText(JSON.stringify(result.invitation));
        setNotice("Pairing invitation created. Share it with the joining PC.");
      };
      const confirmPairing = async (invitationId) => {
        const code = (pairingCode[invitationId] ?? "").trim();
        if (code === "") throw new Error("Enter the code shown on the joining PC");
        await adminAction({ action: "pair.confirm", invitationId, code });
        setNotice("Pairing confirmation recorded.");
      };
      const denyPairing = async (invitationId, joinerNodeId) => {
        if (typeof window !== "undefined" && !window.confirm(`Deny pairing request from ${joinerNodeId}?`)) {
          return;
        }
        await adminAction({ action: "pair.deny", invitationId });
        setNotice(`Pairing request from ${joinerNodeId} denied.`);
      };
      const joinPairing = async () => {
        const invitation = JSON.parse(joinInvitation);
        await adminAction({
          action: "pair.join",
          invitation,
          inviterNodeId: joinNode.trim(),
          invitationId: joinId.trim(),
          code: joinCode.trim()
        });
        setNotice("Joined the trusted PC.");
      };
      const revokeNode = async (nodeId) => {
        if (typeof window !== "undefined" && !window.confirm(`Revoke paired PC ${nodeId}?`)) return;
        const proof = await assertWithOwner({ action: "revoke", nodeId });
        await adminAction({ action: "revoke", nodeId, proof });
        setNotice(`Node ${nodeId} revoked.`);
      };
      const changeRole = async (nodeId, target) => {
        const current = roleOfNode(admin?.voters, admin?.workers, nodeId);
        if (current === target) {
          setNotice(`Role for ${nodeId} is already ${roleLabel(target)}.`);
          return;
        }
        if (typeof window !== "undefined" && !window.confirm(
          `Change role of ${nodeId} from ${roleLabel(current)} to ${roleLabel(target)}? The trusted nodes receive the change only after owner verification.`
        )) {
          return;
        }
        const proofs = {};
        for (const kind of roleChangeKinds(current, target)) {
          proofs[kind] = await assertWithOwner({ action: kind, nodeId });
        }
        await adminAction({ action: "node.role", nodeId, role: target, proofs });
        setNotice(`Role for ${nodeId} updated to ${roleLabel(target)}.`);
      };
      return /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "ra-settings", children: [
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("h2", { children: "Remote agents" }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("p", { children: "Paired PCs elect a leader and expose their real workspaces and sessions inside Workspaces. Remote actions require an owner device verified by this PC's loopback owner page." }),
        notice === null ? null : /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("div", { className: "ra-settings-notice ok", role: "status", children: notice }),
        error === null ? null : /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("div", { className: "ra-settings-notice error", role: "alert", children: error }),
        busy ? /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("div", { className: "ra-settings-notice", role: "status", children: "Working\u2026" }) : null,
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("h3", { children: "This PC" }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "ra-settings-row", children: [
          /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("span", { children: [
            "Activation:",
            " ",
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("code", { children: state.activation ?? (configured ? "configured" : "enabled-unconfigured") })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("span", { children: [
            "Node: ",
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("code", { children: admin?.nodeId ?? state.localNodeId ?? "not configured" })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("span", { children: [
            "Role: ",
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("code", { children: admin?.role ?? "\u2014" })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("span", { children: [
            "Leader: ",
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("code", { children: admin?.leaderId ?? "\u2014" })
          ] })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "ra-settings-row", children: [
          /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("span", { children: [
            "Cluster: ",
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("code", { children: admin?.clusterId ?? "\u2014" })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("span", { children: [
            "Fingerprint: ",
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("code", { children: admin?.fingerprint ?? "\u2014" })
          ] })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("div", { className: "ra-settings-row", children: /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("span", { children: [
          "Loopback owner page:",
          " ",
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("code", { children: state.owner?.origin ?? admin?.origin ?? "http://localhost:47823" }),
          " (",
          state.owner?.state ?? "stopped",
          ")"
        ] }) }),
        state.owner?.error === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "ra-settings-notice error", children: [
          "Owner verification unavailable: ",
          state.owner.error.code,
          " \u2014 ",
          state.owner.error.message
        ] }),
        admin?.configured === true ? /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "ra-settings-row", children: [
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
            "button",
            {
              type: "button",
              className: "ra-btn",
              disabled: busy,
              onClick: () => {
                if (typeof window !== "undefined" && !window.confirm("Disable cluster setup on this PC?"))
                  return;
                void run(async () => {
                  await adminAction({ action: "disable" });
                  setNotice("Cluster setup disabled.");
                });
              },
              children: "Disable cluster setup"
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
            "button",
            {
              type: "button",
              className: "ra-btn ra-danger",
              disabled: busy,
              onClick: () => {
                if (typeof window !== "undefined" && !window.confirm(
                  "Reset local cluster trust? This backs up local cluster files and requires fresh bootstrap."
                ))
                  return;
                void run(async () => {
                  await adminAction({ action: "reset" });
                  setNotice("Local cluster state reset. Configure again with a fresh owner device.");
                });
              },
              children: "Reset local trust"
            }
          )
        ] }) : null,
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("h3", { children: "Workspaces integration" }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("p", { children: "Shows remote PCs, their real workspaces and sessions, and Local workspaces in a plugin-owned Workspaces region. Off by default while local Workspaces parity is being verified; disabling it returns the native Workspaces region immediately." }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("label", { className: "ra-settings-row", children: [
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
            "input",
            {
              type: "checkbox",
              checked: flag,
              disabled: !configured,
              onChange: (event) => workspacesFlag.set(event.target.checked)
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { children: "Enable Workspaces integration (experimental)" })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("h3", { children: "Owner devices" }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("p", { children: "The private key stays in the platform authenticator or hardware security key. Only the public key and credential metadata are stored." }),
        owners.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("div", { className: "ra-settings-notice", children: "No owner device is enrolled on this cluster." }) : owners.map((owner) => /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "ra-pairing-item", children: [
          /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("span", { children: [
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("code", { children: owner.label ?? owner.credentialId.slice(0, 12) }),
            " ",
            /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("span", { className: "ra-muted", children: [
              owner.credentialId === preferred ? "preferred signer \xB7 " : "",
              "added ",
              new Date(owner.addedAt).toLocaleString()
            ] })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("span", { className: "ra-settings-row", style: { margin: 0 }, children: [
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
              "button",
              {
                type: "button",
                className: "ra-btn",
                disabled: busy,
                onClick: () => setPreferredOwnerCredential(owner.credentialId),
                children: "Use for signing"
              }
            ),
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
              "button",
              {
                type: "button",
                className: "ra-btn ra-danger",
                disabled: busy || !configured || owners.length <= 1,
                title: owners.length <= 1 ? "The last owner device cannot be removed through this surface" : void 0,
                onClick: () => void run(() => removeOwner(owner)),
                children: "Revoke"
              }
            )
          ] })
        ] }, owner.credentialId)),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "ra-settings-row", children: [
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
            "input",
            {
              type: "text",
              placeholder: "Owner device label (optional)",
              "aria-label": "Owner device label",
              value: ownerLabel,
              onChange: (event) => setOwnerLabel(event.target.value)
            }
          ),
          configured ? null : /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(
            "select",
            {
              "aria-label": "This PC role",
              value: role,
              onChange: (event) => setRole(event.target.value),
              children: [
                /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("option", { value: "voter", children: "Voter" }),
                /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("option", { value: "worker", children: "Worker" }),
                /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("option", { value: "both", children: "Voter and worker" })
              ]
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
            "button",
            {
              type: "button",
              className: "ra-btn ra-primary",
              disabled: busy || state.owner?.state !== "running",
              onClick: () => void run(enrollOwner),
              children: configured ? "Enroll owner device" : "Configure cluster with this owner device"
            }
          )
        ] }),
        configured && signingCredential === void 0 ? /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("div", { className: "ra-settings-notice error", children: "Owner trust is configured but no trusted owner device is available on this PC." }) : null,
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("h3", { children: "Pairing" }),
        configured ? /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(import_jsx_runtime2.Fragment, { children: [
          /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "ra-settings-row", children: [
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
              "button",
              {
                type: "button",
                className: "ra-btn",
                disabled: busy,
                onClick: () => void run(createInvitation),
                children: "Create pairing invitation"
              }
            ),
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: "ra-muted", children: "Share the invitation JSON with the joining PC." })
          ] }),
          invitationText === "" ? null : /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
            "textarea",
            {
              readOnly: true,
              "aria-label": "Pairing invitation JSON",
              value: invitationText,
              onFocus: (event) => event.currentTarget.select()
            }
          ),
          (admin?.pendingPairings ?? []).map((pending) => /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "ra-pairing-item", children: [
            /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("span", { children: [
              "Joining PC ",
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("code", { children: pending.joinerNodeId }),
              " \xB7 invitation",
              " ",
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("code", { children: pending.invitationId.slice(0, 8) }),
              pending.code === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(import_jsx_runtime2.Fragment, { children: [
                " ",
                "\xB7 code ",
                /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("code", { children: pending.code })
              ] })
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("span", { className: "ra-settings-row", style: { margin: 0 }, children: [
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
                "input",
                {
                  type: "text",
                  "aria-label": `Confirmation code for ${pending.joinerNodeId}`,
                  placeholder: "Matching code",
                  value: pairingCode[pending.invitationId] ?? "",
                  onChange: (event) => setPairingCode((previous) => ({
                    ...previous,
                    [pending.invitationId]: event.target.value
                  }))
                }
              ),
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
                "button",
                {
                  type: "button",
                  className: "ra-btn",
                  disabled: busy,
                  onClick: () => void run(() => confirmPairing(pending.invitationId)),
                  children: "Confirm matching code"
                }
              ),
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
                "button",
                {
                  type: "button",
                  className: "ra-btn ra-danger",
                  disabled: busy,
                  onClick: () => void run(() => denyPairing(pending.invitationId, pending.joinerNodeId)),
                  children: "Deny"
                }
              )
            ] })
          ] }, pending.invitationId)),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("h4", { children: "Discovered PCs" }),
          (admin?.candidates ?? []).length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("div", { className: "ra-settings-notice", children: "No unpaired PCs discovered on the LAN. Discovery only offers candidates and never enrolls them." }) : (admin?.candidates ?? []).map((candidate) => /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("div", { className: "ra-pairing-item", children: /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("span", { children: [
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("code", { children: candidate.label ?? candidate.nodeId }),
            " ",
            /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("span", { className: "ra-muted", children: [
              candidate.nodeId,
              candidate.host === void 0 ? "" : ` \xB7 ${candidate.host}${candidate.port === void 0 ? "" : `:${String(candidate.port)}`}`,
              candidate.seenAt === void 0 ? "" : ` \xB7 last seen ${new Date(candidate.seenAt).toLocaleString()}`
            ] })
          ] }) }, candidate.nodeId))
        ] }) : /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("div", { className: "ra-settings-notice", children: "Configure this PC before creating a pairing invitation." }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("h3", { children: "Join another PC" }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("p", { children: "Paste an invitation from a trusted PC and enter the matching code." }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
          "textarea",
          {
            "aria-label": "Invitation JSON to join",
            placeholder: "Invitation JSON",
            value: joinInvitation,
            onChange: (event) => setJoinInvitation(event.target.value)
          }
        ),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "ra-settings-row", children: [
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
            "input",
            {
              type: "text",
              "aria-label": "Inviting PC node id",
              placeholder: "Inviting PC node id",
              value: joinNode,
              onChange: (event) => setJoinNode(event.target.value)
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
            "input",
            {
              type: "text",
              "aria-label": "Invitation id",
              placeholder: "Invitation id",
              value: joinId,
              onChange: (event) => setJoinId(event.target.value)
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
            "input",
            {
              type: "text",
              "aria-label": "Joining code",
              placeholder: "Matching code",
              value: joinCode,
              onChange: (event) => setJoinCode(event.target.value)
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
            "button",
            {
              type: "button",
              className: "ra-btn",
              disabled: busy || joinInvitation.trim() === "" || joinNode.trim() === "" || joinId.trim() === "" || joinCode.trim() === "",
              onClick: () => void run(joinPairing),
              children: "Join PC"
            }
          )
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("h3", { children: "Trusted PCs" }),
        (admin?.trustedNodes ?? []).length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("div", { className: "ra-settings-notice", children: "No paired PCs yet." }) : (admin?.trustedNodes ?? []).map((node) => /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "ra-pairing-item", children: [
          /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("span", { children: [
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("code", { children: node.nodeId }),
            " ",
            /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("span", { className: "ra-muted", children: [
              roleLabel(roleOfNode(admin?.voters, admin?.workers, node.nodeId)),
              " ",
              node.fingerprint === void 0 ? "" : `\xB7 ${node.fingerprint}`
            ] })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("span", { className: "ra-settings-row", style: { margin: 0 }, children: [
            /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(
              "select",
              {
                "aria-label": `Role for ${node.nodeId}`,
                value: roleTargets[node.nodeId] ?? (roleOfNode(admin?.voters, admin?.workers, node.nodeId) === "none" ? "worker" : roleOfNode(admin?.voters, admin?.workers, node.nodeId)),
                disabled: busy || admin?.configured !== true,
                onChange: (event) => setRoleTargets((previous) => ({
                  ...previous,
                  [node.nodeId]: event.target.value
                })),
                children: [
                  /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("option", { value: "voter", children: "Voter" }),
                  /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("option", { value: "worker", children: "Worker" }),
                  /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("option", { value: "both", children: "Voter and worker" })
                ]
              }
            ),
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
              "button",
              {
                type: "button",
                className: "ra-btn",
                disabled: busy || admin?.configured !== true || signingCredential === void 0 || (roleTargets[node.nodeId] ?? (roleOfNode(admin?.voters, admin?.workers, node.nodeId) === "none" ? "worker" : roleOfNode(admin?.voters, admin?.workers, node.nodeId))) === roleOfNode(admin?.voters, admin?.workers, node.nodeId),
                onClick: () => {
                  const target = roleTargets[node.nodeId] ?? (roleOfNode(admin?.voters, admin?.workers, node.nodeId) === "none" ? "worker" : roleOfNode(admin?.voters, admin?.workers, node.nodeId));
                  if (target !== "none") {
                    void run(() => changeRole(node.nodeId, target));
                  }
                },
                children: "Change role"
              }
            ),
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
              "button",
              {
                type: "button",
                className: "ra-btn ra-danger",
                disabled: busy || admin?.configured !== true,
                onClick: () => void run(() => revokeNode(node.nodeId)),
                children: "Revoke"
              }
            )
          ] })
        ] }, node.nodeId)),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("h3", { children: "Local first-owner reset limit" }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("p", { children: "Losing every trusted owner device has no remote recovery. Reset each voter locally and bootstrap again, or restore a verified pre-loss backup." })
      ] });
    }

    // packages/plugin-remote-agents/src/client/styles.ts
    var CLIENT_CSS = `
    .ra-ws{display:flex;flex-direction:column;min-height:0;height:100%;color:var(--dsw-alias-label-primary,#e7e9ee);font:13px/1.4 var(--dsw-font-sans,system-ui,sans-serif)}
    .ra-ws-collapsed{align-items:center;padding:8px 4px;gap:8px}
    .ra-ws-head{display:flex;align-items:center;justify-content:space-between;padding:8px 10px 4px;gap:6px}
    .ra-ws-title{font-size:11px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:var(--dsw-alias-label-tertiary,#8f96a6)}
    .ra-ws-actions{display:flex;gap:2px}
    .ra-icon-btn{display:inline-flex;align-items:center;justify-content:center;min-width:24px;height:24px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary,#a9afbd);font:inherit;cursor:pointer}
    .ra-icon-btn:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.08));color:var(--dsw-alias-label-primary,#fff)}
    .ra-search{margin:2px 10px 8px;box-sizing:border-box;width:calc(100% - 20px);background:var(--dsw-alias-bg-layer-1,#18191c);border:1px solid var(--dsw-alias-border-l2,#30333c);border-radius:6px;color:inherit;font:inherit;padding:5px 8px;outline:none}
    .ra-search:focus{border-color:var(--dsw-alias-border-focus,#4d7cff)}
    .ra-ws-scroll{flex:1;min-height:0;overflow:auto;padding:0 6px 12px}
    .ra-section{margin-top:6px}
    .ra-section-head{display:flex;align-items:center;justify-content:space-between;padding:4px 4px;color:var(--dsw-alias-label-tertiary,#8f96a6);font-size:10px;font-weight:600;letter-spacing:.06em;text-transform:uppercase}
    .ra-pc,.ra-local-ws{margin:1px 0}
    .ra-pc-head,.ra-folder-row{display:flex;align-items:center;gap:4px;width:100%;box-sizing:border-box;border:0;background:transparent;color:inherit;font:inherit;text-align:left;border-radius:6px;padding:4px 4px;cursor:pointer}
    .ra-pc-head:hover,.ra-folder-row:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.06))}
    .ra-pc-name{font-weight:600;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .ra-dot{display:inline-block;width:7px;height:7px;border-radius:50%;flex:none}
    .ra-dot.online{background:#35c777;box-shadow:0 0 0 2px rgba(53,199,119,.16)}
    .ra-dot.offline{background:#6b7280}
    .ra-dot.checking{background:#c9a227}
    .ra-badge{font-size:9px;line-height:1;padding:2px 4px;border-radius:4px;background:rgba(77,124,255,.16);color:#a9c1ff;text-transform:uppercase;letter-spacing:.04em}
    .ra-folder-row{padding-left:14px;color:var(--dsw-alias-label-secondary,#b6bdca);font-size:12px}
    .ra-folder-icon{opacity:.65;font-size:11px}
    .ra-folder-title{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .ra-session-row{display:flex;align-items:center;gap:6px;width:100%;box-sizing:border-box;border:0;background:transparent;color:inherit;font:inherit;text-align:left;padding:4px 6px 4px 26px;border-radius:6px;cursor:pointer}
    .ra-session-row:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.06))}
    .ra-session-row.selected{background:rgba(77,124,255,.16);color:#fff}
    .ra-session-row.local{padding:0 4px 0 0;gap:2px}
    .ra-session-open{display:flex;align-items:center;gap:6px;flex:1;min-width:0;border:0;background:transparent;color:inherit;font:inherit;text-align:left;padding:4px 6px 4px 26px;border-radius:6px;cursor:pointer}
    .ra-session-open:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.06))}
    .ra-session-row.offline{opacity:.62}
    .ra-session-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:1px}
    .ra-session-title{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px}
    .ra-session-meta{font-size:10px;color:var(--dsw-alias-label-tertiary,#8f96a6);display:flex;gap:6px;align-items:center}
    .ra-pill{font-size:9px;border-radius:4px;padding:1px 4px;white-space:nowrap}
    .ra-pill.attention{background:rgba(245,166,35,.16);color:#f5b454}
    .ra-pill.running{background:rgba(53,199,119,.14);color:#7fe0a8}
    .ra-pill.done{background:rgba(255,255,255,.06);color:#8f96a6}
    .ra-pill.offline{background:rgba(255,255,255,.04);color:#7f8797}
    .ra-row-actions{display:inline-flex;gap:1px;opacity:0}
    .ra-session-row:hover .ra-row-actions,.ra-session-row:focus-within .ra-row-actions{opacity:1}
    .ra-row-actions .ra-icon-btn{min-width:20px;height:20px;font-size:11px}
    .ra-empty{padding:5px 12px;color:var(--dsw-alias-label-tertiary,#7f8797);font-size:11px}
    .ra-error{padding:5px 12px;color:var(--dsw-alias-state-error-primary,#f0a8a8);font-size:11px}
    .ra-remote-panel{display:flex;height:100%;min-height:0;background:var(--dsw-alias-bg-layer-1,#17181b);color:var(--dsw-alias-label-primary,#e7e9ee);font:13px/1.5 var(--dsw-font-sans,system-ui,sans-serif)}
    .ra-remote-main{display:flex;flex-direction:column;flex:1;min-width:0;min-height:0}
    .ra-remote-head{display:flex;align-items:center;gap:8px;padding:10px 16px;border-bottom:1px solid var(--dsw-alias-border-l2,#2b2e36);min-height:44px;box-sizing:border-box}
    .ra-remote-head-title{font-weight:600;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .ra-remote-head-meta{font-size:11px;color:var(--dsw-alias-label-tertiary,#8f96a6);display:flex;gap:6px;align-items:center}
    .ra-banner{padding:7px 16px;font-size:12px;background:rgba(245,166,35,.10);color:#e8c27e;border-bottom:1px solid rgba(245,166,35,.18)}
    .ra-banner.error{background:rgba(240,100,100,.1);color:var(--dsw-alias-state-error-primary,#f0a8a8)}
    .ra-remote-body{display:flex;flex:1;min-height:0;min-width:0}
    .ra-thread-wrap{display:flex;flex-direction:column;flex:1;min-width:0;min-height:0}
    .ra-thread{flex:1;min-height:0;overflow:auto;padding:16px 22px;display:flex;flex-direction:column;gap:12px}
    .ra-msg{max-width:min(720px,92%);border-radius:10px;padding:8px 11px;white-space:pre-wrap;word-break:break-word}
    .ra-msg.user{align-self:flex-end;background:rgba(77,124,255,.16);border:1px solid rgba(77,124,255,.22)}
    .ra-msg.assistant{align-self:flex-start;background:var(--dsw-alias-bg-layer-2,#202227);border:1px solid var(--dsw-alias-border-l2,#2e323c)}
    .ra-msg-role{font-size:10px;text-transform:uppercase;letter-spacing:.06em;color:var(--dsw-alias-label-tertiary,#8f96a6);margin-bottom:3px}
    .ra-event{align-self:flex-start;font:11px/1.4 ui-monospace,Consolas,monospace;color:var(--dsw-alias-label-tertiary,#8f96a6);padding:3px 2px;max-width:100%;overflow-wrap:anywhere}
    .ra-event summary{cursor:pointer}
    .ra-event pre{margin:4px 0 0;white-space:pre-wrap;max-height:240px;overflow:auto;color:var(--dsw-alias-label-secondary,#b6bdca)}
    .ra-composer{border-top:1px solid var(--dsw-alias-border-l2,#2b2e36);padding:10px 16px 12px;display:flex;gap:8px;align-items:flex-end}
    .ra-textarea{flex:1;min-height:38px;max-height:180px;resize:vertical;box-sizing:border-box;background:var(--dsw-alias-bg-layer-2,#202227);border:1px solid var(--dsw-alias-border-l2,#30333c);border-radius:8px;color:inherit;font:inherit;padding:8px 10px;outline:none}
    .ra-textarea:focus{border-color:var(--dsw-alias-border-focus,#4d7cff)}
    .ra-textarea:disabled{opacity:.5}
    .ra-btn{border:1px solid var(--dsw-alias-border-l2,#343844);background:var(--dsw-alias-bg-layer-2,#22242a);color:inherit;border-radius:7px;padding:6px 10px;font:inherit;cursor:pointer}
    .ra-btn:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.08))}
    .ra-btn:disabled{opacity:.45;cursor:default}
    .ra-primary{background:#3d6df2;border-color:#3d6df2;color:#fff}
    .ra-primary:hover{background:#4d7cff}
    .ra-danger{color:var(--dsw-alias-state-error-primary,#f0a8a8);border-color:rgba(240,100,100,.3)}
    .ra-panel-side{width:280px;flex:none;border-left:1px solid var(--dsw-alias-border-l2,#2b2e36);overflow:auto;padding:10px 0}
    .ra-panel-section{margin:0 0 10px}
    .ra-panel-head{display:flex;align-items:center;gap:6px;width:100%;border:0;background:transparent;color:inherit;font:inherit;text-align:left;padding:5px 12px;font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:.05em;color:var(--dsw-alias-label-secondary,#a9afbd)}
    .ra-panel-count{margin-left:auto;color:var(--dsw-alias-label-tertiary,#8f96a6);font-weight:400}
    .ra-panel-row{display:flex;flex-direction:column;gap:1px;width:100%;box-sizing:border-box;border:0;background:transparent;color:inherit;font:inherit;text-align:left;padding:4px 12px;cursor:pointer}
    .ra-panel-row:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.06))}
    .ra-panel-row-title{font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .ra-panel-row-sub{font-size:10px;color:var(--dsw-alias-label-tertiary,#8f96a6);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .ra-panel-value{padding:4px 12px;font-size:11px;color:var(--dsw-alias-label-secondary,#b6bdca);word-break:break-word}
    .ra-card{margin:0 12px 8px;padding:9px 10px;border:1px solid rgba(245,166,35,.24);border-radius:8px;background:rgba(245,166,35,.06)}
    .ra-card.q{border-color:rgba(77,124,255,.25);background:rgba(77,124,255,.06)}
    .ra-card-title{font-weight:600;font-size:12px;margin-bottom:2px}
    .ra-card-desc{font-size:11px;color:var(--dsw-alias-label-secondary,#b6bdca);margin-bottom:7px;overflow-wrap:anywhere}
    .ra-card-actions{display:flex;gap:6px;flex-wrap:wrap}
    .ra-card-note{font-size:10px;color:var(--dsw-alias-label-tertiary,#8f96a6);margin-top:6px;overflow-wrap:anywhere}
    .ra-settings{max-width:820px;padding:18px 22px;color:var(--dsw-alias-label-primary,#e7e9ee);font:13px/1.5 var(--dsw-font-sans,system-ui,sans-serif)}
    .ra-settings h2{font-size:17px;margin:0 0 4px}
    .ra-settings h3{font-size:13px;margin:20px 0 8px}
    .ra-settings p{color:var(--dsw-alias-label-secondary,#a9afbd);margin:0 0 8px;font-size:12px}
    .ra-settings-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:6px 0}
    .ra-settings input[type=text],.ra-settings input[type=password],.ra-settings select,.ra-settings textarea{background:var(--dsw-alias-bg-layer-1,#18191c);border:1px solid var(--dsw-alias-border-l2,#30333c);border-radius:6px;color:inherit;font:inherit;padding:5px 7px}
    .ra-settings textarea{width:100%;min-height:90px;box-sizing:border-box;font:11px/1.4 ui-monospace,Consolas,monospace}
    .ra-settings code{font:11px/1.4 ui-monospace,Consolas,monospace;color:var(--dsw-alias-link,#b6c6ea)}
    .ra-settings-notice{padding:7px 9px;border-radius:6px;background:var(--dsw-alias-bg-layer-2,#202227);border:1px solid var(--dsw-alias-border-l2,#30333c);font-size:12px;margin:8px 0;overflow-wrap:anywhere}
    .ra-settings-notice.error{border-color:rgba(240,100,100,.35);color:var(--dsw-alias-state-error-primary,#f0a8a8)}
    .ra-settings-notice.ok{border-color:rgba(53,199,119,.3);color:#8fe0ae}
    .ra-pairing-item{padding:7px 9px;border:1px solid var(--dsw-alias-border-l2,#30333c);border-radius:7px;margin:5px 0;display:flex;gap:8px;align-items:center;justify-content:space-between;flex-wrap:wrap}
    .ra-muted{color:var(--dsw-alias-label-tertiary,#8f96a6);font-size:11px}
    .ra-ws button:focus-visible,.ra-ws input:focus-visible,.ra-remote-panel button:focus-visible,.ra-remote-panel textarea:focus-visible,.ra-remote-panel a:focus-visible,.ra-remote-panel summary:focus-visible,.ra-settings button:focus-visible,.ra-settings input:focus-visible,.ra-settings select:focus-visible,.ra-settings textarea:focus-visible{outline:2px solid var(--dsw-alias-border-focus,#4d7cff);outline-offset:1px}
    `;

    // packages/plugin-remote-agents/src/client/activities.ts
    function itemStatus(row) {
      if (row.attention) return "attention";
      if (row.running) return "running";
      if (row.status === "archived") return "canceled";
      return "done";
    }
    function buildSource(kind, services, host) {
      const sources = /* @__PURE__ */ new Map();
      return (sessionId) => {
        const existing = sources.get(sessionId);
        if (existing !== void 0) return existing;
        let snapshot = [];
        let signature = "";
        let timer;
        const listeners = /* @__PURE__ */ new Set();
        let inFlight = false;
        const load = async () => {
          if (inFlight) return;
          inFlight = true;
          try {
            const result = await fetchRelations(sessionId);
            const rows = result.kind === "lead" && kind === "lead" || result.kind === "helper" && kind === "helper" ? result.rows : [];
            const next = rows.map((row) => {
              let onClick = () => void 0;
              onClick = () => {
                const localNodeId = host.state.getSnapshot().localNodeId;
                if (row.nodeId === localNodeId) {
                  remoteSelection.set(null);
                  services.layout?.selectPanel(null);
                  services.uiWorkspace?.openSession(row.sessionId);
                  return;
                }
                remoteSelection.set({
                  nodeId: row.nodeId,
                  sessionId: row.sessionId,
                  title: row.title,
                  ...row.role === void 0 ? {} : { role: row.role },
                  ...row.leadSessionId === void 0 ? {} : { leadSessionId: row.leadSessionId },
                  ...row.taskId === void 0 ? {} : { taskId: row.taskId }
                });
                services.layout?.selectPanel(REMOTE_PANEL_ID);
              };
              return {
                id: `${row.nodeId}:${row.sessionId}`,
                status: itemStatus(row),
                text: `${row.title} \xB7 ${row.nodeId}`,
                ...row.updatedAt === void 0 ? {} : { time: row.updatedAt },
                action: { kind: "goto", onClick },
                details: {
                  description: [
                    `PC: ${row.nodeId}`,
                    ...row.taskId === void 0 ? [] : [`Task: ${row.taskId}`],
                    ...row.attention ? ["Waiting for owner approval or answer"] : []
                  ]
                }
              };
            });
            const nextSignature = JSON.stringify(
              next.map((item) => [item.id, item.status, item.text, item.time])
            );
            if (nextSignature !== signature) {
              signature = nextSignature;
              snapshot = next;
              for (const listener of [...listeners]) listener();
            }
          } catch {
          } finally {
            inFlight = false;
          }
        };
        const source = {
          getSnapshot: () => snapshot,
          subscribe(listener) {
            listeners.add(listener);
            if (timer === void 0) {
              void load();
              timer = setInterval(() => void load(), 5e3);
            }
            return () => {
              listeners.delete(listener);
              if (listeners.size === 0 && timer !== void 0) {
                clearInterval(timer);
                timer = void 0;
              }
            };
          }
        };
        sources.set(sessionId, source);
        return source;
      };
    }
    function createActivityDefinitions(services, host) {
      const leadSource = buildSource("lead", services, host);
      const helperSource = buildSource("helper", services, host);
      return [
        {
          id: "remote-agents",
          order: 210,
          title: () => "Remote subordinary agents",
          observe: (sessionId) => leadSource(sessionId)
        },
        {
          id: "remote-agents-lead",
          order: 211,
          title: () => "Lead agent",
          observe: (sessionId) => helperSource(sessionId)
        }
      ];
    }

    // packages/plugin-remote-agents/src/client/override.ts
    function createWorkspacesOverride(options) {
      let release;
      let failed = false;
      let stopped = false;
      const releaseRegistration = () => {
        const dispose = release;
        release = void 0;
        dispose?.();
      };
      return {
        sync() {
          if (stopped) return;
          if (!options.wanted()) {
            failed = false;
            releaseRegistration();
            return;
          }
          if (failed || release !== void 0) return;
          release = options.slots.inject(
            "sidebar.workspaces",
            () => options.slots.register({ name: "sidebar.workspaces", priority: -100 }, options.component)
          );
        },
        fail() {
          failed = true;
          releaseRegistration();
        },
        dispose() {
          stopped = true;
          releaseRegistration();
        }
      };
    }

    // packages/plugin-remote-agents/src/client/surfaces.ts
    var name = "@dsh-studio/plugin-remote-agents";
    function service(scope, name2) {
      try {
        return scope.get(name2);
      } catch {
        return void 0;
      }
    }
    function registerClientSurfaces(ctx, host, components) {
      ctx.inject(["slots", "layout", "uiWorkspace", "workspaces"], (scope) => {
        const slots = service(scope, "slots");
        const layout = service(scope, "layout");
        if (slots === void 0 || layout === void 0) return;
        const services = {
          layout,
          uiWorkspace: service(scope, "uiWorkspace"),
          workspaces: service(scope, "workspaces")
        };
        let failOverride = () => void 0;
        const WorkspacesComponent = (props) => components.workspaces(props, services, () => failOverride());
        const controller = createWorkspacesOverride({
          slots,
          component: WorkspacesComponent,
          wanted: () => workspacesFlag.getSnapshot() && host.state.getSnapshot().configured
        });
        failOverride = () => controller.fail();
        scope.effect(() => {
          const sync = () => controller.sync();
          const offFlag = workspacesFlag.subscribe(sync);
          const offState = host.state.subscribe(sync);
          sync();
          return () => {
            offFlag();
            offState();
            controller.dispose();
          };
        }, "remote agents workspaces override");
      });
      ctx.inject(["slots", "layout"], (scope) => {
        const slots = service(scope, "slots");
        const layout = service(scope, "layout");
        if (slots === void 0 || layout === void 0) return;
        const Panel = () => components.remotePanel({ layout });
        scope.effect(
          () => slots.inject(
            "main",
            () => slots.register(
              { name: "main", key: REMOTE_PANEL_ID },
              Panel
            )
          ),
          "remote agents main panel"
        );
      });
      ctx.inject(["sessionPanelActivities", "slots", "layout", "uiWorkspace"], (scope) => {
        const activities = service(scope, "sessionPanelActivities");
        if (activities === void 0) return;
        const layout = service(scope, "layout");
        const uiWorkspace = service(scope, "uiWorkspace");
        const definitions = createActivityDefinitions({ layout, uiWorkspace }, host);
        for (const definition of definitions) {
          scope.effect(() => activities.register(definition), `remote agents activity ${definition.id}`);
        }
      });
      ctx.inject(["slots"], (scope) => {
        const slots = service(scope, "slots");
        if (slots === void 0) return;
        const SettingsComponent = () => components.settings();
        scope.effect(
          () => slots.inject(
            "settings.section",
            () => slots.register(
              {
                name: "settings.section",
                id: "remote-agents",
                order: 210,
                label: () => "Remote agents"
              },
              SettingsComponent
            )
          ),
          "remote agents settings section"
        );
      });
    }

    // packages/plugin-remote-agents/src/client/workspaces.tsx
    var import_react3 = require("react");
    var import_jsx_runtime3 = require("react/jsx-runtime");
    var EMPTY_LOCAL = {
      items: [],
      pinnedSessionIds: [],
      archivedSessionIds: []
    };
    function formatContact(lastContact) {
      if (lastContact === null) return "no contact yet";
      try {
        return new Date(lastContact).toLocaleString();
      } catch {
        return new Date(lastContact).toISOString();
      }
    }
    function sessionPill(row, reachable = true) {
      if (!reachable) return { label: "Offline", tone: "offline" };
      if (row.attention) return { label: "Needs you", tone: "attention" };
      if (row.running) return { label: "Running", tone: "running" };
      if (row.archived) return { label: "Archived", tone: "done" };
      return { label: "Done", tone: "done" };
    }
    function byActivity(left, right) {
      const rank = (row) => row.attention ? 0 : row.running ? 1 : row.archived ? 3 : 2;
      return rank(left) - rank(right) || (right.updatedAt ?? 0) - (left.updatedAt ?? 0);
    }
    function useActivePanel(layout) {
      const [active, setActive] = (0, import_react3.useState)(
        () => layout?.panelInfo?.getSnapshot().activePanelId ?? null
      );
      (0, import_react3.useEffect)(() => {
        const info = layout?.panelInfo;
        if (info === void 0) return;
        setActive(info.getSnapshot().activePanelId);
        return info.subscribe(() => setActive(info.getSnapshot().activePanelId));
      }, [layout]);
      return active;
    }
    function RemotePcGroup(props) {
      const { peer, services, query } = props;
      const catalog = peer.catalog;
      const matches = (value) => query.trim() === "" || value.toLowerCase().includes(query.trim().toLowerCase());
      const workspaces = (catalog?.workspaces ?? []).filter(
        (workspace) => matches(workspace.title) || (catalog?.sessions ?? []).some(
          (session) => session.workspaceId === workspace.id && matches(session.title)
        )
      );
      const sessions = catalog?.sessions ?? [];
      const collapsed = props.collapsedPcs.has(peer.nodeId);
      const lastContact = formatContact(peer.lastContact);
      return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "ra-pc", "data-ra-pc": peer.nodeId, children: [
        /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)(
          "button",
          {
            type: "button",
            className: "ra-pc-head",
            "aria-expanded": !collapsed,
            onClick: () => props.togglePc(peer.nodeId),
            title: `${peer.reachable ? "Online" : "Offline"} \xB7 last contact ${lastContact}`,
            children: [
              /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { "aria-hidden": "true", children: collapsed ? "\u25B8" : "\u25BE" }),
              /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
                "span",
                {
                  className: `ra-dot ${peer.reachable ? "online" : "offline"}`,
                  role: "img",
                  "aria-label": peer.reachable ? "online" : "offline"
                }
              ),
              /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "ra-pc-name", children: peer.label || peer.nodeId }),
              peer.nodeId === props.leaderId ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "ra-badge", children: "leader" }) : null
            ]
          }
        ),
        collapsed ? null : /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("section", { "aria-label": `${peer.label} workspaces`, children: catalog === void 0 || catalog.workspaces.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("div", { className: "ra-empty", children: peer.reachable ? "No workspaces reported" : catalog === void 0 ? `PC offline \xB7 last contact ${lastContact}` : `Offline \xB7 last known tree \xB7 ${lastContact}` }) : workspaces.map((workspace) => {
          const key = `${peer.nodeId}:${workspace.id}`;
          const workspaceCollapsed = props.collapsedWorkspaces.has(key);
          const rows = sessions.filter((session) => session.workspaceId === workspace.id && matches(session.title)).sort(byActivity);
          return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "ra-pc-workspace", children: [
            /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)(
              "button",
              {
                type: "button",
                className: "ra-folder-row",
                "aria-expanded": !workspaceCollapsed,
                onClick: () => props.toggleWorkspace(key),
                title: workspace.path,
                children: [
                  /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { "aria-hidden": "true", children: workspaceCollapsed ? "\u25B8" : "\u25BE" }),
                  /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "ra-folder-icon", "aria-hidden": "true", children: "\u25AD" }),
                  /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "ra-folder-title", children: workspace.title })
                ]
              }
            ),
            workspaceCollapsed ? null : rows.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("div", { className: "ra-empty", children: "No sessions" }) : rows.map((row) => {
              const pill = sessionPill(row, peer.reachable);
              const selected = props.activePanel === REMOTE_PANEL_ID && props.selected?.nodeId === row.nodeId && props.selected.sessionId === row.sessionId;
              return /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
                "button",
                {
                  type: "button",
                  className: `ra-session-row${selected ? " selected" : ""}${peer.reachable ? "" : " offline"}`,
                  "aria-current": selected ? "true" : void 0,
                  onClick: () => {
                    remoteSelection.set({
                      nodeId: row.nodeId,
                      sessionId: row.sessionId,
                      title: row.title,
                      ...row.role === void 0 ? {} : { role: row.role },
                      ...row.leadSessionId === void 0 ? {} : { leadSessionId: row.leadSessionId },
                      ...row.taskId === void 0 ? {} : { taskId: row.taskId }
                    });
                    services.layout?.selectPanel(REMOTE_PANEL_ID);
                  },
                  children: /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("span", { className: "ra-session-main", children: [
                    /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "ra-session-title", children: row.title }),
                    /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("span", { className: "ra-session-meta", children: [
                      /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: `ra-pill ${pill.tone}`, children: pill.label }),
                      /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { children: peer.label || row.nodeId })
                    ] })
                  ] })
                },
                row.sessionId
              );
            })
          ] }, workspace.id);
        }) })
      ] });
    }
    function WorkspacesPanel(props) {
      const { host, services } = props;
      const state = (0, import_react3.useSyncExternalStore)(host.state.subscribe, host.state.getSnapshot);
      const catalog = (0, import_react3.useSyncExternalStore)(host.catalog.subscribe, host.catalog.getSnapshot);
      const selected = (0, import_react3.useSyncExternalStore)(remoteSelection.subscribe, remoteSelection.getSnapshot);
      const localSelected = (0, import_react3.useSyncExternalStore)(localSelection.subscribe, localSelection.getSnapshot);
      const activePanel = useActivePanel(services.layout);
      const workspaceList = services.workspaces?.list;
      const localSnapshot = (0, import_react3.useSyncExternalStore)(
        workspaceList === void 0 ? () => () => void 0 : (listener) => workspaceList.subscribe(listener),
        workspaceList === void 0 ? () => EMPTY_LOCAL : () => workspaceList.getSnapshot()
      );
      const [query, setQuery] = (0, import_react3.useState)("");
      const [collapsedPcs, setCollapsedPcs] = (0, import_react3.useState)(/* @__PURE__ */ new Set());
      const [collapsedWorkspaces, setCollapsedWorkspaces] = (0, import_react3.useState)(/* @__PURE__ */ new Set());
      const [notice, setNotice] = (0, import_react3.useState)(null);
      if (props.collapsed) {
        return /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("div", { className: "ra-ws ra-ws-collapsed", children: /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
          "button",
          {
            type: "button",
            className: "ra-icon-btn",
            title: "Expand Workspaces",
            "aria-label": "Expand Workspaces",
            onClick: props.expandSidebar,
            children: "\u25A4"
          }
        ) });
      }
      const matches = (value) => query.trim() === "" || value.toLowerCase().includes(query.trim().toLowerCase());
      const toggle = (setter, value) => {
        setter((previous) => {
          const next = new Set(previous);
          if (next.has(value)) next.delete(value);
          else next.add(value);
          return next;
        });
      };
      const localCatalog = catalog.local;
      const localWorkspaces = localCatalog?.workspaces ?? [];
      const localSessions = localCatalog?.sessions ?? [];
      const pinned = new Set(localSnapshot.pinnedSessionIds);
      const archived = new Set(localSnapshot.archivedSessionIds);
      const leaderId = state.cluster?.leaderId ?? state.admin?.leaderId ?? null;
      const run = async (action) => {
        try {
          setNotice(null);
          await action();
        } catch (error) {
          setNotice(error instanceof Error ? error.message : "local Workspaces action failed");
        }
      };
      const addWorkspace = async () => {
        const pick = services.uiWorkspace?.pickDirectory;
        const create = services.workspaces?.create;
        if (pick === void 0 || create === void 0) return;
        const path = await pick.call(services.uiWorkspace);
        if (path === null || path === "") return;
        await create.call(services.workspaces, { path });
      };
      return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "ra-ws", children: [
        /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "ra-ws-head", children: [
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "ra-ws-title", children: "Workspaces" }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "ra-ws-actions", children: [
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
              "button",
              {
                type: "button",
                className: "ra-icon-btn",
                title: "New Session",
                "aria-label": "New Session",
                onClick: () => services.uiWorkspace?.startSession?.(),
                children: "\uFF0B"
              }
            ),
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
              "button",
              {
                type: "button",
                className: "ra-icon-btn",
                title: "Add workspace",
                "aria-label": "Add workspace",
                onClick: () => void run(addWorkspace),
                children: "\uFF0B\u25AD"
              }
            )
          ] })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
          "input",
          {
            className: "ra-search",
            type: "search",
            placeholder: "Search workspaces and sessions",
            "aria-label": "Search workspaces and sessions",
            value: query,
            onChange: (event) => setQuery(event.target.value)
          }
        ),
        notice === null ? null : /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("div", { className: "ra-error", children: notice }),
        state.error === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "ra-error", children: [
          "Remote Agents: ",
          state.error,
          " \xB7 local Workspaces unavailable in the override"
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "ra-ws-scroll", children: [
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("div", { className: "ra-section", children: catalog.loaded && state.configured ? catalog.peers.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("div", { className: "ra-empty", children: "No paired PCs yet" }) : catalog.peers.map((peer) => /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
            RemotePcGroup,
            {
              host,
              services,
              peer,
              leaderId,
              activePanel,
              selected,
              query,
              collapsedPcs,
              togglePc: (nodeId) => toggle(setCollapsedPcs, nodeId),
              collapsedWorkspaces,
              toggleWorkspace: (key) => toggle(setCollapsedWorkspaces, key)
            },
            peer.nodeId
          )) : /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("div", { className: "ra-empty", children: state.configured ? "Loading PCs\u2026" : "Remote Agents is not configured" }) }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "ra-section", children: [
            /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "ra-section-head", children: [
              /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { children: "Local" }),
              localCatalog === void 0 ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "ra-muted", children: "native" }) : null
            ] }),
            localWorkspaces.length === 0 ? (localSnapshot.items.length > 0 ? localSnapshot.items : []).map((workspace) => {
              const rows = localSnapshot.items.filter(
                (item) => item.workspaceId === workspace.workspaceId
              );
              void rows;
              return null;
            }) : localWorkspaces.filter(
              (workspace) => matches(workspace.title) || localSessions.some(
                (session) => session.workspaceId === workspace.id && matches(session.title)
              )
            ).map((workspace) => {
              const key = `local:${workspace.id}`;
              const workspaceCollapsed = collapsedWorkspaces.has(key);
              const rows = localSessions.filter(
                (session) => session.workspaceId === workspace.id && matches(session.title)
              ).sort(byActivity);
              return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "ra-local-ws", children: [
                /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "ra-folder-row", title: workspace.path, children: [
                  /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
                    "button",
                    {
                      type: "button",
                      className: "ra-icon-btn",
                      "aria-label": `Toggle workspace ${workspace.title}`,
                      "aria-expanded": !workspaceCollapsed,
                      onClick: () => toggle(setCollapsedWorkspaces, key),
                      children: workspaceCollapsed ? "\u25B8" : "\u25BE"
                    }
                  ),
                  /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "ra-folder-icon", "aria-hidden": "true", children: "\u25AD" }),
                  /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "ra-folder-title", children: workspace.title }),
                  /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("span", { className: "ra-row-actions", children: [
                    /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
                      "button",
                      {
                        type: "button",
                        className: "ra-icon-btn",
                        title: "New Session in this workspace",
                        "aria-label": `New Session in ${workspace.title}`,
                        onClick: () => services.uiWorkspace?.startSession?.(workspace.id),
                        children: "\uFF0B"
                      }
                    ),
                    /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
                      "button",
                      {
                        type: "button",
                        className: "ra-icon-btn",
                        title: "Edit workspace",
                        "aria-label": `Edit workspace ${workspace.title}`,
                        onClick: () => services.uiWorkspace?.editProject?.(workspace.id),
                        children: "\u270E"
                      }
                    ),
                    /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
                      "button",
                      {
                        type: "button",
                        className: "ra-icon-btn",
                        title: "Delete workspace",
                        "aria-label": `Delete workspace ${workspace.title}`,
                        onClick: () => {
                          if (typeof window !== "undefined" && !window.confirm(`Delete workspace "${workspace.title}"?`))
                            return;
                          void run(() => services.workspaces?.delete?.(workspace.id));
                        },
                        children: "\xD7"
                      }
                    )
                  ] })
                ] }),
                workspaceCollapsed ? null : rows.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("div", { className: "ra-empty", children: "No sessions" }) : rows.map((row) => {
                  const isPinned = pinned.has(row.sessionId);
                  const isArchived = archived.has(row.sessionId) || row.archived;
                  const selectedLocal = activePanel === null && localSelected === row.sessionId;
                  const pill = sessionPill(row);
                  return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)(
                    "div",
                    {
                      className: `ra-session-row local${selectedLocal ? " selected" : ""}`,
                      children: [
                        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
                          "button",
                          {
                            type: "button",
                            className: "ra-session-open",
                            "aria-current": selectedLocal ? "true" : void 0,
                            onClick: () => {
                              localSelection.set(row.sessionId);
                              services.uiWorkspace?.openSession(row.sessionId);
                            },
                            children: /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("span", { className: "ra-session-main", children: [
                              /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "ra-session-title", children: row.title }),
                              /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("span", { className: "ra-session-meta", children: [
                                /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: `ra-pill ${pill.tone}`, children: pill.label }),
                                /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { children: "Local" })
                              ] })
                            ] })
                          }
                        ),
                        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "ra-row-actions", children: isArchived ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
                          "button",
                          {
                            type: "button",
                            className: "ra-icon-btn",
                            title: "Unarchive session",
                            "aria-label": `Unarchive ${row.title}`,
                            onClick: (event) => {
                              event.stopPropagation();
                              void run(
                                () => services.uiWorkspace?.unarchiveSession?.(row.sessionId)
                              );
                            },
                            children: "\u21A5"
                          }
                        ) : /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)(import_jsx_runtime3.Fragment, { children: [
                          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
                            "button",
                            {
                              type: "button",
                              className: "ra-icon-btn",
                              title: isPinned ? "Unpin session" : "Pin session",
                              "aria-label": `${isPinned ? "Unpin" : "Pin"} ${row.title}`,
                              onClick: (event) => {
                                event.stopPropagation();
                                void run(
                                  () => isPinned ? services.uiWorkspace?.unpinSession?.(row.sessionId) : services.uiWorkspace?.pinSession?.(row.sessionId)
                                );
                              },
                              children: isPinned ? "\u2605" : "\u2606"
                            }
                          ),
                          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
                            "button",
                            {
                              type: "button",
                              className: "ra-icon-btn",
                              title: "Archive session",
                              "aria-label": `Archive ${row.title}`,
                              onClick: (event) => {
                                event.stopPropagation();
                                void run(
                                  () => services.uiWorkspace?.archiveSession?.(row.sessionId)
                                );
                              },
                              children: "\u25A3"
                            }
                          )
                        ] }) })
                      ]
                    },
                    row.sessionId
                  );
                })
              ] }, workspace.id);
            })
          ] })
        ] })
      ] });
    }

    // packages/plugin-remote-agents/src/client/index.tsx
    var import_jsx_runtime4 = require("react/jsx-runtime");
    var WorkspacesRenderBoundary = class extends import_react4.Component {
      state = { failed: false };
      static getDerivedStateFromError() {
        return { failed: true };
      }
      componentDidCatch() {
        this.props.onFailure();
      }
      render() {
        return this.state.failed ? null : this.props.children ?? null;
      }
    };
    function installStyles(ctx) {
      if (typeof document === "undefined") return;
      ctx.effect(() => {
        const existing = document.getElementById("dsh-studio-remote-agents-style");
        if (existing !== null) return () => void 0;
        const style = document.createElement("style");
        style.id = "dsh-studio-remote-agents-style";
        style.textContent = CLIENT_CSS;
        document.head.appendChild(style);
        return () => style.remove();
      }, "remote agents styles");
    }
    function apply(ctx) {
      installStyles(ctx);
      const host = createHostRuntime();
      host.start();
      ctx.effect(
        () => () => {
          host.stop();
        },
        "remote agents host polling"
      );
      registerClientSurfaces(ctx, host, {
        workspaces: (props, services, onFailure) => /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(WorkspacesRenderBoundary, { onFailure, children: /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(
          WorkspacesPanel,
          {
            host,
            services,
            collapsed: props.collapsed,
            wide: props.wide,
            expandSidebar: props.expandSidebar
          }
        ) }),
        remotePanel: (services) => /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(RemoteSessionPanel, { host, services }),
        settings: () => /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(RemoteSettings, { host })
      });
    }
    return module.exports;
  },
});
