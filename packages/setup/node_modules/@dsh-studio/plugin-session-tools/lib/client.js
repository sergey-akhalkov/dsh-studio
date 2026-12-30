window.__ModuleLoader__.load({
  id: "@dsh-studio/plugin-session-tools",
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

    // packages/plugin-session-tools/src/client/index.tsx
    var index_exports = {};
    __export(index_exports, {
      OwnerAccessDock: () => OwnerAccessDock,
      OwnerConsentApproval: () => OwnerConsentApproval,
      apply: () => apply,
      createOwnerAccessPoller: () => createOwnerAccessPoller,
      formatRemaining: () => formatRemaining,
      inject: () => inject,
      ownerAccessRevokeUrl: () => ownerAccessRevokeUrl,
      ownerAccessUrl: () => ownerAccessUrl,
      ownerConsentCardProps: () => ownerConsentCardProps,
      selectOwnerConsent: () => selectOwnerConsent
    });
    module.exports = __toCommonJS(index_exports);
    var import_react = require("react");
    var import_jsx_runtime = require("react/jsx-runtime");
    var NS = "dsh-studio-session-tools";
    var QUESTION_ID = "root-session-spawn-consent";
    var OWNER_ACCESS_API = "/api/plugins/dsh-studio-session-tools/owner-access";
    var OWNER_ACCESS_REVOKE_API = `${OWNER_ACCESS_API}/revoke`;
    var EN = {
      "warning.label": "Risks",
      "warning.title": "Starting new sessions",
      "warning.detail": "Approving lets this session start up to 3 new sessions in the selected workspace on the selected PC within 10 minutes, with at most 2 active at once. New sessions inherit no spawn access and cannot ask for it. You can revoke access at any time; existing sessions keep running.",
      "chip.title": "Spawn access",
      "chip.remaining": "Remaining",
      "chip.usage": "Launches",
      "details.target": "Target",
      "details.expires": "Expires in",
      "details.limits": "Limits",
      "details.limitTotal": "Up to 3 launches",
      "details.limitActive": "Up to 2 active sessions",
      "details.limitDuration": "10 minutes",
      "details.descendants": "New sessions get no spawn access and cannot delegate.",
      "details.revoke": "Revoke access",
      "details.revoking": "Revoking\u2026",
      "details.close": "Close",
      "details.nodeLocal": "This PC",
      "status.pollError": "Access status is unavailable.",
      "status.revokeError": "Could not revoke access.",
      "status.retry": "Retry"
    };
    var RU = {
      "warning.label": "\u0420\u0438\u0441\u043A\u0438",
      "warning.title": "\u0417\u0430\u043F\u0443\u0441\u043A \u043D\u043E\u0432\u044B\u0445 \u0441\u0435\u0441\u0441\u0438\u0439",
      "warning.detail": "\u0420\u0430\u0437\u0440\u0435\u0448\u0430\u044F \u0434\u043E\u0441\u0442\u0443\u043F, \u0432\u044B \u043F\u043E\u0437\u0432\u043E\u043B\u044F\u0435\u0442\u0435 \u044D\u0442\u043E\u0439 \u0441\u0435\u0441\u0441\u0438\u0438 \u0437\u0430\u043F\u0443\u0441\u043A\u0430\u0442\u044C \u0434\u043E 3 \u043D\u043E\u0432\u044B\u0445 \u0441\u0435\u0441\u0441\u0438\u0439 \u0432 \u0432\u044B\u0431\u0440\u0430\u043D\u043D\u043E\u0439 \u0440\u0430\u0431\u043E\u0447\u0435\u0439 \u043E\u0431\u043B\u0430\u0441\u0442\u0438 \u043D\u0430 \u0432\u044B\u0431\u0440\u0430\u043D\u043D\u043E\u043C \u041F\u041A \u0432 \u0442\u0435\u0447\u0435\u043D\u0438\u0435 10 \u043C\u0438\u043D\u0443\u0442, \u043D\u0435 \u0431\u043E\u043B\u0435\u0435 2 \u0430\u043A\u0442\u0438\u0432\u043D\u044B\u0445 \u043E\u0434\u043D\u043E\u0432\u0440\u0435\u043C\u0435\u043D\u043D\u043E. \u041D\u043E\u0432\u044B\u0435 \u0441\u0435\u0441\u0441\u0438\u0438 \u043D\u0435 \u043F\u043E\u043B\u0443\u0447\u0430\u044E\u0442 \u0434\u043E\u0441\u0442\u0443\u043F \u043A \u0437\u0430\u043F\u0443\u0441\u043A\u0443 \u0438 \u043D\u0435 \u043C\u043E\u0433\u0443\u0442 \u0435\u0433\u043E \u0437\u0430\u043F\u0440\u0430\u0448\u0438\u0432\u0430\u0442\u044C. \u0414\u043E\u0441\u0442\u0443\u043F \u043C\u043E\u0436\u043D\u043E \u043E\u0442\u043E\u0437\u0432\u0430\u0442\u044C \u0432 \u043B\u044E\u0431\u043E\u0439 \u043C\u043E\u043C\u0435\u043D\u0442; \u0443\u0436\u0435 \u0437\u0430\u043F\u0443\u0449\u0435\u043D\u043D\u044B\u0435 \u0441\u0435\u0441\u0441\u0438\u0438 \u043F\u0440\u043E\u0434\u043E\u043B\u0436\u0430\u0442 \u0440\u0430\u0431\u043E\u0442\u0443.",
      "chip.title": "\u0414\u043E\u0441\u0442\u0443\u043F \u043A \u0437\u0430\u043F\u0443\u0441\u043A\u0443",
      "chip.remaining": "\u041E\u0441\u0442\u0430\u043B\u043E\u0441\u044C",
      "chip.usage": "\u0417\u0430\u043F\u0443\u0441\u043A\u0438",
      "details.target": "\u0426\u0435\u043B\u044C",
      "details.expires": "\u0418\u0441\u0442\u0435\u043A\u0430\u0435\u0442 \u0447\u0435\u0440\u0435\u0437",
      "details.limits": "\u041B\u0438\u043C\u0438\u0442\u044B",
      "details.limitTotal": "\u0414\u043E 3 \u0437\u0430\u043F\u0443\u0441\u043A\u043E\u0432",
      "details.limitActive": "\u0414\u043E 2 \u0430\u043A\u0442\u0438\u0432\u043D\u044B\u0445 \u0441\u0435\u0441\u0441\u0438\u0439",
      "details.limitDuration": "10 \u043C\u0438\u043D\u0443\u0442",
      "details.descendants": "\u041D\u043E\u0432\u044B\u0435 \u0441\u0435\u0441\u0441\u0438\u0438 \u043D\u0435 \u043F\u043E\u043B\u0443\u0447\u0430\u044E\u0442 \u0434\u043E\u0441\u0442\u0443\u043F \u043A \u0437\u0430\u043F\u0443\u0441\u043A\u0443 \u0438 \u043D\u0435 \u043C\u043E\u0433\u0443\u0442 \u043F\u0435\u0440\u0435\u0434\u0430\u0432\u0430\u0442\u044C \u0435\u0433\u043E \u0434\u0430\u043B\u044C\u0448\u0435.",
      "details.revoke": "\u041E\u0442\u043E\u0437\u0432\u0430\u0442\u044C \u0434\u043E\u0441\u0442\u0443\u043F",
      "details.revoking": "\u041E\u0442\u0437\u044B\u0432\u2026",
      "details.close": "\u0417\u0430\u043A\u0440\u044B\u0442\u044C",
      "details.nodeLocal": "\u042D\u0442\u043E\u0442 \u043A\u043E\u043C\u043F\u044C\u044E\u0442\u0435\u0440",
      "status.pollError": "\u041D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u043F\u0440\u043E\u0432\u0435\u0440\u0438\u0442\u044C \u0441\u0442\u0430\u0442\u0443\u0441 \u0434\u043E\u0441\u0442\u0443\u043F\u0430.",
      "status.revokeError": "\u041D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u043E\u0442\u043E\u0437\u0432\u0430\u0442\u044C \u0434\u043E\u0441\u0442\u0443\u043F.",
      "status.retry": "\u041F\u043E\u0432\u0442\u043E\u0440\u0438\u0442\u044C"
    };
    var inject = ["slots", "locale"];
    function selectOwnerConsent(pendingInteraction) {
      if (typeof pendingInteraction !== "object" || pendingInteraction === null) return null;
      const pending = pendingInteraction;
      if (pending.kind !== "question" || !Array.isArray(pending.questions) || pending.questions.length !== 1) {
        return null;
      }
      const item = pending.questions[0];
      if (item === void 0 || item.id !== QUESTION_ID || item.intent?.kind !== "approval") return null;
      return { pending, item, intent: item.intent };
    }
    function fallbackTranslate(key) {
      return EN[key] ?? key;
    }
    function answerQuestion(pending, item, label) {
      if (typeof pending.answer !== "function") {
        return Promise.reject(new Error("owner consent question is not answerable"));
      }
      return pending.answer({ answers: [{ id: item.id, selected: [label] }] });
    }
    function ownerConsentCardProps(input) {
      const { matched, resolveText } = input;
      const t = input.t ?? fallbackTranslate;
      const { pending, item, intent } = matched;
      const display = intent.display;
      const title = display?.question === void 0 ? item.question : resolveText?.(display.question) ?? display.question.en;
      const description = item.detail === void 0 ? void 0 : display?.detail === void 0 ? item.detail : resolveText?.(display.detail) ?? display.detail.en;
      const allowLabel = display?.approve === void 0 ? intent.approve : resolveText?.(display.approve) ?? display.approve.en;
      return {
        requestKey: pending.key,
        warning: {
          label: t("warning.label"),
          title: t("warning.title"),
          detail: t("warning.detail")
        },
        title,
        ...description === void 0 ? {} : { description },
        allowLabel,
        canAnswer: () => {
          const snapshot = pending.snapshot?.();
          return snapshot !== void 0 && snapshot.channel !== "none" && !snapshot.closed;
        },
        onAllow: () => answerQuestion(pending, item, intent.approve),
        onReject: () => answerQuestion(pending, item, intent.reject)
      };
    }
    function OwnerConsentApproval({
      matched,
      resolveText,
      renderFactorySlot,
      t
    }) {
      if (typeof renderFactorySlot !== "function") return null;
      return renderFactorySlot(
        "conversation.approval.card",
        ownerConsentCardProps({
          matched,
          ...resolveText === void 0 ? {} : { resolveText },
          ...t === void 0 ? {} : { t }
        })
      );
    }
    function isRecord(value) {
      return typeof value === "object" && value !== null && !Array.isArray(value);
    }
    function isStringArray(value) {
      return Array.isArray(value) && value.every((entry) => typeof entry === "string");
    }
    function parseOwnerAccessGrant(value) {
      if (!isRecord(value)) return null;
      if (typeof value.sessionId !== "string" || typeof value.expiresAt !== "number" || typeof value.remainingMs !== "number" || typeof value.totalSpawns !== "number" || typeof value.reservedSpawns !== "number" || typeof value.maxTotalSpawns !== "number" || typeof value.maxActiveChildren !== "number" || typeof value.remainingDepth !== "number" || !isStringArray(value.allowedNodeIds) || !isStringArray(value.allowedWorkspaceIds)) {
        return null;
      }
      return {
        sessionId: value.sessionId,
        expiresAt: value.expiresAt,
        remainingMs: Math.max(0, value.remainingMs),
        totalSpawns: value.totalSpawns,
        reservedSpawns: value.reservedSpawns,
        maxTotalSpawns: value.maxTotalSpawns,
        maxActiveChildren: value.maxActiveChildren,
        allowedNodeIds: [...value.allowedNodeIds],
        allowedWorkspaceIds: [...value.allowedWorkspaceIds],
        remainingDepth: value.remainingDepth,
        ...typeof value.nodeLabel === "string" ? { nodeLabel: value.nodeLabel } : {},
        ...typeof value.workspaceTitle === "string" ? { workspaceTitle: value.workspaceTitle } : {}
      };
    }
    function ownerAccessUrl(sessionId) {
      return `${OWNER_ACCESS_API}?sessionId=${encodeURIComponent(sessionId)}`;
    }
    function ownerAccessRevokeUrl() {
      return OWNER_ACCESS_REVOKE_API;
    }
    function formatRemaining(remainingMs) {
      const totalSeconds = Math.max(0, Math.ceil(remainingMs / 1e3));
      const minutes = Math.floor(totalSeconds / 60);
      const seconds = totalSeconds % 60;
      return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
    }
    var EMPTY_STATE = {
      grant: null,
      remainingMs: 0,
      error: null,
      revoking: false
    };
    function createOwnerAccessPoller(options) {
      const fetcher = options.fetcher ?? ((input, init) => {
        const globalFetch = globalThis.fetch;
        if (typeof globalFetch !== "function") {
          return Promise.reject(new Error("fetch is unavailable"));
        }
        return globalFetch(input, init);
      });
      const now = options.now ?? Date.now;
      const intervalMs = options.intervalMs ?? 2e3;
      const tickMs = options.tickMs ?? 1e3;
      const isHidden = options.isHidden ?? (() => typeof document !== "undefined" && (document.visibilityState === "hidden" || document.hidden === true));
      const subscribeVisibility = options.subscribeVisibility ?? ((listener) => {
        if (typeof document === "undefined" || typeof document.addEventListener !== "function") {
          return () => void 0;
        }
        document.addEventListener("visibilitychange", listener);
        return () => document.removeEventListener("visibilitychange", listener);
      });
      let active = false;
      let timer;
      let unsubscribe;
      let grant = null;
      let receivedAt = 0;
      let remainingAtReceive = 0;
      let pollError = false;
      let revokeError = false;
      let revoking = false;
      let requestSeq = 0;
      let lastPollAt = 0;
      let inFlight;
      const buildState = () => {
        let remainingMs = 0;
        if (grant !== null) {
          remainingMs = Math.max(0, remainingAtReceive - Math.max(0, now() - receivedAt));
          if (remainingMs <= 0) {
            grant = null;
            pollError = false;
            revokeError = false;
          }
        }
        return {
          grant: grant === null ? null : { ...grant },
          remainingMs,
          error: revokeError ? "revoke" : pollError ? "poll" : null,
          revoking
        };
      };
      const emit = () => {
        options.onChange?.(buildState());
      };
      const refresh = async () => {
        if (!active) return;
        if (inFlight !== void 0) return await inFlight;
        requestSeq += 1;
        const seq = requestSeq;
        lastPollAt = now();
        const run = (async () => {
          try {
            const response = await fetcher(ownerAccessUrl(options.sessionId), {
              method: "GET",
              credentials: "same-origin",
              headers: { accept: "application/json" }
            });
            const body = await response.json().catch(() => void 0);
            if (!active || seq !== requestSeq) return;
            if (!response.ok || !isRecord(body) || body.ok !== true) {
              throw new Error("owner access request failed");
            }
            pollError = false;
            if (body.grant === null || body.grant === void 0) {
              grant = null;
              revokeError = false;
            } else {
              const parsed = parseOwnerAccessGrant(body.grant);
              if (parsed === null) throw new Error("owner access response is invalid");
              grant = parsed;
              receivedAt = now();
              remainingAtReceive = parsed.remainingMs;
            }
            emit();
          } catch {
            if (!active || seq !== requestSeq) return;
            pollError = true;
            emit();
          }
        })();
        inFlight = run;
        try {
          await run;
        } finally {
          if (inFlight === run) inFlight = void 0;
        }
      };
      const revoke = async () => {
        if (!active || grant === null || revoking) return;
        revoking = true;
        emit();
        try {
          const response = await fetcher(ownerAccessRevokeUrl(), {
            method: "POST",
            credentials: "same-origin",
            headers: { accept: "application/json", "content-type": "application/json" },
            body: JSON.stringify({ sessionId: options.sessionId })
          });
          const body = await response.json().catch(() => void 0);
          if (!active) return;
          if (!response.ok || !isRecord(body) || body.ok !== true) {
            throw new Error("owner access revoke failed");
          }
          revoking = false;
          if (body.revoked === true) {
            requestSeq += 1;
            inFlight = void 0;
            grant = null;
            pollError = false;
            revokeError = false;
            emit();
          } else {
            revokeError = false;
            emit();
            await refresh();
          }
        } catch {
          if (!active) return;
          revoking = false;
          revokeError = true;
          emit();
        }
      };
      const tick = () => {
        if (!active || isHidden()) return;
        emit();
        if (now() - lastPollAt >= intervalMs) void refresh();
      };
      const visibilityListener = () => {
        if (!active || isHidden()) return;
        void refresh();
      };
      return {
        start() {
          if (active) return;
          active = true;
          lastPollAt = now();
          unsubscribe = subscribeVisibility(visibilityListener);
          timer = setInterval(tick, tickMs);
          if (!isHidden()) void refresh();
        },
        refresh,
        revoke,
        async retry() {
          if (revokeError) return await revoke();
          return await refresh();
        },
        dispose() {
          if (!active) return;
          active = false;
          requestSeq += 1;
          inFlight = void 0;
          if (timer !== void 0) {
            clearInterval(timer);
            timer = void 0;
          }
          unsubscribe?.();
          unsubscribe = void 0;
        },
        snapshot: buildState
      };
    }
    var CSS = `
    .dsh-owner-access-dock {
      position: relative;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 12px;
      line-height: 18px;
      color: var(--dsw-alias-label-secondary);
    }
    .dsh-owner-access-chip {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      height: 28px;
      padding: 0 10px;
      border: 1px solid var(--dsw-alias-border-l2);
      border-radius: 999px;
      background: var(--dsw-alias-bg-layer-1);
      color: var(--dsw-alias-label-primary);
      cursor: pointer;
      font: inherit;
    }
    .dsh-owner-access-chip:hover {
      background: var(--dsw-alias-interactive-bg-hover);
    }
    .dsh-owner-access-chip:focus-visible,
    .dsh-owner-access-popover button:focus-visible {
      outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
      outline-offset: 2px;
    }
    .dsh-owner-access-dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: var(--dsw-alias-state-success-primary, #3fb950);
      flex: none;
    }
    .dsh-owner-access-chip[data-stale="true"] .dsh-owner-access-dot {
      background: var(--dsw-alias-state-warn-label, #d29922);
    }
    .dsh-owner-access-sep {
      color: var(--dsw-alias-label-tertiary);
    }
    .dsh-owner-access-popover {
      position: absolute;
      right: 0;
      bottom: calc(100% + 8px);
      z-index: 30;
      width: 280px;
      padding: 12px;
      border: 1px solid var(--dsw-alias-border-l2);
      border-radius: var(--dsw-radius-md, 10px);
      background: var(--dsw-alias-bg-layer-1);
      color: var(--dsw-alias-label-primary);
      box-shadow: var(--dsw-shadow-popover, 0 8px 24px rgba(0, 0, 0, 0.28));
      font-size: 12px;
      line-height: 18px;
    }
    .dsh-owner-access-popover-title {
      font-weight: 600;
      font-size: 13px;
      margin: 0;
    }
    .dsh-owner-access-popover-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      margin-bottom: 8px;
    }
    .dsh-owner-access-close {
      border: 0;
      padding: 0;
      background: none;
      color: var(--dsw-alias-label-secondary);
      cursor: pointer;
      font: inherit;
    }
    .dsh-owner-access-chip-label {
      font-weight: 500;
    }
    .dsh-owner-access-row {
      display: flex;
      justify-content: space-between;
      gap: 12px;
      margin: 4px 0;
    }
    .dsh-owner-access-label {
      color: var(--dsw-alias-label-secondary);
    }
    .dsh-owner-access-note {
      margin: 8px 0;
      color: var(--dsw-alias-label-secondary);
    }
    .dsh-owner-access-error {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      color: var(--dsw-alias-state-warn-label, #d29922);
    }
    .dsh-owner-access-link {
      border: 0;
      padding: 0;
      background: none;
      color: var(--dsw-alias-state-business-primary);
      cursor: pointer;
      font: inherit;
      text-decoration: underline;
    }
    .dsh-owner-access-revoke {
      width: 100%;
      margin-top: 8px;
      height: 30px;
      border: 1px solid var(--dsw-alias-border-l2);
      border-radius: var(--dsw-radius-sm, 6px);
      background: var(--dsw-alias-bg-module-platform, transparent);
      color: var(--dsw-alias-state-warn-label, #d29922);
      cursor: pointer;
      font: inherit;
    }
    .dsh-owner-access-revoke:hover:not(:disabled) {
      background: var(--dsw-alias-interactive-bg-hover);
    }
    .dsh-owner-access-revoke:disabled {
      opacity: 0.6;
      cursor: default;
    }
    `;
    function OwnerAccessDock({
      sessionId,
      t
    }) {
      const translate = t ?? fallbackTranslate;
      const [view, setView] = (0, import_react.useState)({
        sessionId: sessionId ?? "",
        state: EMPTY_STATE
      });
      const [open, setOpen] = (0, import_react.useState)(false);
      const pollerRef = (0, import_react.useRef)(null);
      const popoverId = (0, import_react.useId)();
      (0, import_react.useEffect)(() => {
        if (sessionId === void 0) return;
        setOpen(false);
        setView({ sessionId, state: EMPTY_STATE });
        const poller = createOwnerAccessPoller({
          sessionId,
          onChange: (state2) => {
            if (state2.grant === null) setOpen(false);
            setView({ sessionId, state: state2 });
          }
        });
        pollerRef.current = poller;
        poller.start();
        return () => {
          poller.dispose();
          if (pollerRef.current === poller) pollerRef.current = null;
        };
      }, [sessionId]);
      if (sessionId === void 0) return null;
      const state = view.sessionId === sessionId ? view.state : EMPTY_STATE;
      const { grant, remainingMs, error, revoking } = state;
      if (grant === null) return null;
      const nodeLabel = grant.allowedNodeIds.length === 1 && grant.allowedNodeIds[0] === "local" ? translate("details.nodeLocal") : grant.nodeLabel ?? grant.allowedNodeIds.join(", ");
      const workspaceLabel = grant.workspaceTitle ?? grant.allowedWorkspaceIds.join(", ");
      const remainingText = formatRemaining(remainingMs);
      const stale = error !== null;
      const retry = () => {
        void pollerRef.current?.retry();
      };
      const dismissOnEscape = (event) => {
        if (event.key === "Escape" && open) {
          event.stopPropagation();
          setOpen(false);
        }
      };
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-owner-access-dock", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("style", { children: CSS }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
          "button",
          {
            type: "button",
            className: "dsh-owner-access-chip",
            "data-stale": stale ? "true" : "false",
            "aria-label": `${translate("chip.title")}: ${remainingText}`,
            "aria-expanded": open,
            "aria-haspopup": "dialog",
            "aria-controls": open ? popoverId : void 0,
            onClick: () => setOpen((value) => !value),
            onKeyDown: dismissOnEscape,
            children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-owner-access-dot", "aria-hidden": "true" }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-owner-access-chip-label", children: translate("chip.title") }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-owner-access-sep", "aria-hidden": "true", children: "\xB7" }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: remainingText }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-owner-access-sep", "aria-hidden": "true", children: "\xB7" }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { children: [
                translate("chip.usage"),
                " ",
                grant.totalSpawns,
                "/",
                grant.maxTotalSpawns
              ] })
            ]
          }
        ),
        error !== null && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-owner-access-error", role: "alert", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: translate(error === "revoke" ? "status.revokeError" : "status.pollError") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", className: "dsh-owner-access-link", onClick: retry, children: translate("status.retry") })
        ] }),
        open && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
          "div",
          {
            id: popoverId,
            className: "dsh-owner-access-popover",
            role: "dialog",
            "aria-label": translate("chip.title"),
            children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-owner-access-popover-header", children: [
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dsh-owner-access-popover-title", children: translate("chip.title") }),
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
                  "button",
                  {
                    type: "button",
                    className: "dsh-owner-access-close",
                    onClick: () => setOpen(false),
                    onKeyDown: dismissOnEscape,
                    children: translate("details.close")
                  }
                )
              ] }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-owner-access-row", children: [
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-owner-access-label", children: translate("details.target") }),
                /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { children: [
                  workspaceLabel,
                  " \xB7 ",
                  nodeLabel
                ] })
              ] }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-owner-access-row", children: [
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-owner-access-label", children: translate("details.expires") }),
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: remainingText })
              ] }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-owner-access-row", children: [
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-owner-access-label", children: translate("details.limits") }),
                /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { children: [
                  translate("details.limitTotal"),
                  " \xB7 ",
                  translate("details.limitActive"),
                  " \xB7",
                  " ",
                  translate("details.limitDuration")
                ] })
              ] }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-owner-access-note", children: translate("details.descendants") }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
                "button",
                {
                  type: "button",
                  className: "dsh-owner-access-revoke",
                  disabled: revoking,
                  onClick: () => {
                    void pollerRef.current?.revoke();
                  },
                  onKeyDown: dismissOnEscape,
                  children: revoking ? translate("details.revoking") : translate("details.revoke")
                }
              )
            ]
          }
        )
      ] });
    }
    function apply(ctx) {
      ctx.effect?.(() => ctx.locale.register(NS, { en: EN, ru: RU }), "session tools: dictionaries");
      const registerComposer = () => ctx.slots.register(
        {
          name: "conversation.composer",
          priority: -1,
          locale: NS,
          select: ({ pendingInteraction }) => selectOwnerConsent(pendingInteraction),
          inject: () => ({
            resolveText: (text) => ctx.locale.resolveText(text)
          })
        },
        OwnerConsentApproval
      );
      const registerDock = () => ctx.slots.register(
        {
          name: "conversation.input.dock",
          id: "dsh-studio-session-tools-owner-access",
          order: 40,
          locale: NS,
          inject: (sessionId) => ({ sessionId })
        },
        OwnerAccessDock
      );
      if (typeof ctx.slots.inject === "function") {
        ctx.slots.inject("conversation.composer", registerComposer);
        ctx.slots.inject("conversation.input.dock", registerDock);
      } else {
        registerComposer();
        registerDock();
      }
    }
    return module.exports;
  },
});
