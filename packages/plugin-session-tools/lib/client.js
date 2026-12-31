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
      ownerAccessSessionEntries: () => ownerAccessSessionEntries,
      ownerAccessUrl: () => ownerAccessUrl,
      ownerConsentCardProps: () => ownerConsentCardProps,
      selectOwnerConsent: () => selectOwnerConsent,
      shouldAutoExpandOwnerAccess: () => shouldAutoExpandOwnerAccess,
      shouldCloseOwnerAccessOnEscape: () => shouldCloseOwnerAccessOnEscape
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
      "details.expand": "Details",
      "details.collapse": "Collapse",
      "details.used": "Used",
      "details.sessions": "Spawned sessions",
      "details.sessionUntitled": "New session",
      "details.openSession": "Open session",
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
      "details.expand": "\u041F\u043E\u0434\u0440\u043E\u0431\u043D\u0435\u0435",
      "details.collapse": "\u0421\u0432\u0435\u0440\u043D\u0443\u0442\u044C",
      "details.used": "\u0418\u0441\u043F\u043E\u043B\u044C\u0437\u043E\u0432\u0430\u043D\u043E",
      "details.sessions": "\u0417\u0430\u0441\u043F\u0430\u0432\u043D\u0435\u043D\u043D\u044B\u0435 \u0441\u0435\u0441\u0441\u0438\u0438",
      "details.sessionUntitled": "\u041D\u043E\u0432\u0430\u044F \u0441\u0435\u0441\u0441\u0438\u044F",
      "details.openSession": "\u041E\u0442\u043A\u0440\u044B\u0442\u044C \u0441\u0435\u0441\u0441\u0438\u044E",
      "details.nodeLocal": "\u042D\u0442\u043E\u0442 \u043A\u043E\u043C\u043F\u044C\u044E\u0442\u0435\u0440",
      "status.pollError": "\u041D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u043F\u0440\u043E\u0432\u0435\u0440\u0438\u0442\u044C \u0441\u0442\u0430\u0442\u0443\u0441 \u0434\u043E\u0441\u0442\u0443\u043F\u0430.",
      "status.revokeError": "\u041D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u043E\u0442\u043E\u0437\u0432\u0430\u0442\u044C \u0434\u043E\u0441\u0442\u0443\u043F.",
      "status.retry": "\u041F\u043E\u0432\u0442\u043E\u0440\u0438\u0442\u044C"
    };
    var inject = ["slots", "locale", "remote", "sessions", "uiSession"];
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
    var OWNER_CONSENT_DELEGATED = /* @__PURE__ */ Symbol("owner consent delegated");
    var nextOwnerConsentKey = 0;
    function questionError(code) {
      return Object.assign(new Error(code), { name: "UserQuestionError", code });
    }
    function deferred() {
      let resolve;
      let reject;
      const promise = new Promise((onResolve, onReject) => {
        resolve = onResolve;
        reject = onReject;
      });
      return { promise, resolve, reject };
    }
    function createOwnerConsentPending(sessionId, questions, signal) {
      const key = `question:owner-consent:${sessionId}:${++nextOwnerConsentKey}`;
      const completion = deferred();
      const listeners = /* @__PURE__ */ new Set();
      let settled = false;
      let snapshot = {
        state: "open",
        waitState: "counting",
        channel: "waterfall",
        closed: false
      };
      function notify() {
        for (const listener of [...listeners]) listener();
      }
      function finish(settle2) {
        if (settled) throw new Error(`pending owner consent ${key} is already settled`);
        settled = true;
        signal?.removeEventListener("abort", abort);
        snapshot = { ...snapshot, channel: "none" };
        notify();
        settle2();
      }
      function abort() {
        if (settled) return;
        finish(() => completion.reject(questionError("ASK_ABORTED")));
      }
      function settle(action) {
        try {
          finish(action);
          return Promise.resolve();
        } catch (error) {
          return Promise.reject(error);
        }
      }
      const pending = {
        kind: "question",
        key,
        sessionId,
        questions,
        dismissal: "cancel",
        snapshot: () => snapshot,
        getSnapshot: () => snapshot,
        subscribe(listener) {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
        liveKeys: () => [key],
        answer: (answer) => settle(() => completion.resolve(answer)),
        dismiss: () => settle(() => completion.reject(questionError("ASK_CANCELLED")))
      };
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted === true) abort();
      return {
        pending,
        result: completion.promise,
        delegate() {
          if (!settled) finish(() => completion.reject(OWNER_CONSENT_DELEGATED));
        },
        isDelegation: (error) => error === OWNER_CONSENT_DELEGATED
      };
    }
    function isOwnerConsentRequest(request) {
      if (!Array.isArray(request.questions) || request.questions.length !== 1) return false;
      const item = request.questions[0];
      return item !== void 0 && item.id === QUESTION_ID && item.intent?.kind === "approval";
    }
    async function answerOwnerConsent(sessions, owner, request, next, publish) {
      const sessionId = sessions.scopeOf(owner);
      if (sessionId === void 0 || !isOwnerConsentRequest(request)) return await next();
      const pending = createOwnerConsentPending(sessionId, request.questions, request.signal);
      const completed = deferred();
      const remove = publish(pending.pending, async () => {
        pending.delegate();
        await completed.promise;
      });
      try {
        try {
          return await pending.result;
        } catch (error) {
          if (pending.isDelegation(error)) return await next();
          throw error;
        }
      } finally {
        remove();
        completed.resolve(void 0);
      }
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
    function ownerAccessSessionEntries(sessions, options = {}) {
      const translate = options.t ?? fallbackTranslate;
      return sessions.map((session) => {
        const title = options.resolveTitle?.(session.sessionId)?.trim();
        const label = title !== void 0 && title !== "" ? title : `${translate("details.sessionUntitled")} \xB7 ${session.sessionId.slice(-4)}`;
        if (session.nodeId !== "local") {
          return {
            sessionId: session.sessionId,
            label,
            local: false,
            nodeLabel: options.nodeLabel?.(session.nodeId) ?? session.nodeId
          };
        }
        return {
          sessionId: session.sessionId,
          label,
          local: true,
          ...options.openSession === void 0 ? {} : { open: () => options.openSession?.(session.sessionId) }
        };
      });
    }
    function shouldAutoExpandOwnerAccess(previousError, previousRevoking, error, revoking) {
      return revoking && !previousRevoking || error !== null && error !== previousError;
    }
    function shouldCloseOwnerAccessOnEscape(key, open, revoking) {
      return key === "Escape" && open && !revoking;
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
      const rawSessions = value.spawnedSessions === void 0 ? [] : value.spawnedSessions;
      if (!Array.isArray(rawSessions)) return null;
      const spawnedSessions = [];
      for (const raw of rawSessions) {
        if (!isRecord(raw) || typeof raw.sessionId !== "string" || typeof raw.nodeId !== "string" || typeof raw.workspaceId !== "string" || typeof raw.createdAt !== "number") {
          return null;
        }
        spawnedSessions.push({
          sessionId: raw.sessionId,
          nodeId: raw.nodeId,
          workspaceId: raw.workspaceId,
          createdAt: raw.createdAt
        });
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
        ...typeof value.workspaceTitle === "string" ? { workspaceTitle: value.workspaceTitle } : {},
        spawnedSessions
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
      isolation: isolate;
      box-sizing: border-box;
      display: flex;
      flex-direction: column;
      flex: none;
      width: calc(
        100% -
        var(--dsh-composer-side-clearance) -
        var(--dsh-composer-side-clearance) -
        var(--dsh-composer-dock-inset) -
        var(--dsh-composer-dock-inset) -
        var(--dsh-composer-dock-inset) -
        var(--dsh-composer-dock-inset)
      );
      max-width: calc(var(--dsh-composer-card-max-width) - 4 * var(--dsh-composer-dock-inset));
      margin: 0 auto;
      border: 0;
      --dsw-elevation-stroke-color: var(--dsw-alias-border-l1);
      border-radius: var(--dsw-radius-md, 10px);
      box-shadow: var(--dsw-elevation-panel);
      color: var(--dsw-alias-label-primary);
      font-size: 13px;
      line-height: 20px;
    }
    .dsh-owner-access-dock::before {
      position: absolute;
      z-index: -1;
      inset: 0;
      border-radius: inherit;
      background: var(--dsw-specific-menu);
      backdrop-filter: var(--dsw-menu-backdrop-filter);
      content: '';
      pointer-events: none;
    }
    .dsh-owner-access-head {
      box-sizing: border-box;
      display: flex;
      align-items: center;
      gap: 8px;
      min-height: 36px;
      min-width: 0;
      padding: 4px 5px 4px 12px;
    }
    .dsh-owner-access-dot {
      width: 7px;
      height: 7px;
      flex: none;
      border-radius: 50%;
      background: var(--dsw-alias-state-success-primary, #3fb950);
      box-shadow: 0 0 0 2px rgba(63, 185, 80, 0.14);
    }
    .dsh-owner-access-dock[data-stale="true"] .dsh-owner-access-dot {
      background: var(--dsw-alias-state-warn-label, #d29922);
      box-shadow: 0 0 0 2px rgba(210, 153, 34, 0.14);
    }
    .dsh-owner-access-title {
      flex: none;
      font-size: 13px;
      line-height: 24px;
      font-weight: 500;
      color: var(--dsw-alias-label-primary);
    }
    .dsh-owner-access-meta {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
      color: var(--dsw-alias-label-secondary);
      font-size: 12.5px;
      line-height: 20px;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }
    .dsh-owner-access-sep {
      color: var(--dsw-alias-label-tertiary);
    }
    .dsh-owner-access-spacer {
      flex: 1;
      min-width: 0;
    }
    .dsh-owner-access-toggle {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      flex: none;
      height: 28px;
      min-height: 28px;
      padding: 0 8px;
      border: 0;
      border-radius: 8px;
      background: transparent;
      color: var(--dsw-alias-label-secondary);
      cursor: pointer;
      font: inherit;
      font-size: 12px;
      font-weight: 500;
      white-space: nowrap;
    }
    .dsh-owner-access-toggle:hover:not(:disabled) {
      background: var(--dsw-alias-interactive-bg-hover);
      color: var(--dsw-alias-label-primary);
    }
    .dsh-owner-access-toggle:disabled {
      opacity: 0.55;
      cursor: default;
    }
    .dsh-owner-access-chevron {
      width: 13px;
      height: 13px;
      flex: none;
      transition: transform 140ms ease;
    }
    .dsh-owner-access-toggle[aria-expanded="true"] .dsh-owner-access-chevron {
      transform: rotate(180deg);
    }
    .dsh-owner-access-alert {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 6px;
      padding: 0 12px 8px;
      color: var(--dsw-alias-state-warn-label, #d29922);
      font-size: 12px;
      line-height: 18px;
    }
    .dsh-owner-access-alert.is-danger {
      color: var(--dsw-alias-state-error-primary, #f08f8f);
    }
    .dsh-owner-access-link {
      border: 0;
      padding: 0;
      background: none;
      color: var(--dsw-alias-state-business-primary, var(--dsw-alias-link));
      cursor: pointer;
      font: inherit;
      text-decoration: underline;
      text-underline-offset: 2px;
    }
    .dsh-owner-access-body {
      display: flex;
      flex-direction: column;
      gap: 8px;
      padding: 8px 12px 10px;
      border-top: 1px solid var(--dsw-alias-border-l2);
    }
    .dsh-owner-access-details {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 4px 18px;
      margin: 0;
    }
    .dsh-owner-access-row {
      display: flex;
      align-items: baseline;
      gap: 8px;
      min-width: 0;
      margin: 0;
      font-size: 12px;
      line-height: 18px;
    }
    .dsh-owner-access-label {
      flex: none;
      width: 96px;
      color: var(--dsw-alias-label-tertiary);
    }
    .dsh-owner-access-value {
      min-width: 0;
      color: var(--dsw-alias-label-secondary);
      overflow-wrap: anywhere;
    }
    .dsh-owner-access-sessions {
      display: flex;
      flex-direction: column;
      gap: 2px;
      padding-top: 8px;
      border-top: 1px solid var(--dsw-alias-border-l2);
    }
    .dsh-owner-access-sessions-label {
      color: var(--dsw-alias-label-tertiary);
      font-size: 12px;
      line-height: 18px;
    }
    .dsh-owner-access-session-link {
      align-self: flex-start;
      border: 0;
      border-radius: 6px;
      margin-left: -6px;
      padding: 2px 6px;
      background: none;
      color: var(--dsw-alias-state-business-primary, var(--dsw-alias-link));
      cursor: pointer;
      font: inherit;
      font-size: 12px;
      line-height: 20px;
      text-align: left;
      text-decoration: underline;
      text-underline-offset: 2px;
    }
    .dsh-owner-access-session-link:hover {
      background: var(--dsw-alias-interactive-bg-hover);
    }
    .dsh-owner-access-session-remote {
      color: var(--dsw-alias-label-secondary);
      font-size: 12px;
      line-height: 20px;
    }
    .dsh-owner-access-note {
      margin: 0;
      color: var(--dsw-alias-label-tertiary);
      font-size: 12px;
      line-height: 18px;
    }
    .dsh-owner-access-foot {
      display: flex;
      align-items: center;
      justify-content: flex-end;
      min-width: 0;
    }
    .dsh-owner-access-revoke {
      height: 28px;
      min-height: 28px;
      padding: 0 10px;
      border: 1px solid var(--dsw-alias-border-l2);
      border-radius: 8px;
      background: transparent;
      color: var(--dsw-alias-state-error-primary, #f08f8f);
      cursor: pointer;
      font: inherit;
      font-size: 12px;
      font-weight: 500;
      white-space: nowrap;
    }
    .dsh-owner-access-revoke:hover:not(:disabled) {
      background: var(--dsw-alias-interactive-bg-hover);
    }
    .dsh-owner-access-revoke:disabled {
      opacity: 0.6;
      cursor: default;
    }
    .dsh-owner-access-toggle:focus-visible,
    .dsh-owner-access-revoke:focus-visible,
    .dsh-owner-access-session-link:focus-visible,
    .dsh-owner-access-link:focus-visible {
      outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
      outline-offset: 2px;
    }
    @media (max-width: 720px) {
      .dsh-owner-access-details {
        grid-template-columns: 1fr;
      }
    }
    @media (max-width: 560px) {
      .dsh-owner-access-head {
        flex-wrap: wrap;
        row-gap: 4px;
      }
      .dsh-owner-access-head .dsh-owner-access-spacer {
        display: none;
      }
      .dsh-owner-access-head .dsh-owner-access-toggle {
        margin-left: auto;
      }
    }
    `;
    function OwnerAccessDock({
      sessionId,
      t,
      openSession,
      resolveSessionTitle
    }) {
      const translate = t ?? fallbackTranslate;
      const [view, setView] = (0, import_react.useState)({
        sessionId: sessionId ?? "",
        state: EMPTY_STATE
      });
      const [open, setOpen] = (0, import_react.useState)(false);
      const pollerRef = (0, import_react.useRef)(null);
      const toggleRef = (0, import_react.useRef)(null);
      const previousRef = (0, import_react.useRef)(void 0);
      const bodyId = (0, import_react.useId)();
      const state = sessionId !== void 0 && view.sessionId === sessionId ? view.state : EMPTY_STATE;
      const hasGrant = state.grant !== null;
      (0, import_react.useEffect)(() => {
        if (sessionId === void 0) return;
        setOpen(false);
        previousRef.current = void 0;
        setView({ sessionId, state: EMPTY_STATE });
        const poller = createOwnerAccessPoller({
          sessionId,
          onChange: (next) => {
            if (next.grant === null) setOpen(false);
            setView({ sessionId, state: next });
          }
        });
        pollerRef.current = poller;
        poller.start();
        return () => {
          poller.dispose();
          if (pollerRef.current === poller) pollerRef.current = null;
        };
      }, [sessionId]);
      (0, import_react.useEffect)(() => {
        if (sessionId === void 0) {
          previousRef.current = void 0;
          return;
        }
        const previous = previousRef.current;
        if (previous === void 0 || previous.sessionId !== sessionId) {
          previousRef.current = { sessionId, error: state.error, revoking: state.revoking };
          return;
        }
        if (hasGrant && shouldAutoExpandOwnerAccess(previous.error, previous.revoking, state.error, state.revoking)) {
          setOpen(true);
        }
        previousRef.current = { sessionId, error: state.error, revoking: state.revoking };
      }, [sessionId, state.error, state.revoking, hasGrant]);
      (0, import_react.useEffect)(() => {
        if (!open || state.revoking || !hasGrant || typeof document === "undefined") return;
        const onKeyDown = (event) => {
          if (!shouldCloseOwnerAccessOnEscape(event.key, open, state.revoking)) return;
          event.stopPropagation();
          setOpen(false);
          toggleRef.current?.focus();
        };
        document.addEventListener("keydown", onKeyDown);
        return () => document.removeEventListener("keydown", onKeyDown);
      }, [open, state.revoking, hasGrant]);
      if (sessionId === void 0) return null;
      const { grant, remainingMs, error, revoking } = state;
      if (grant === null) return null;
      const nodeLabel = (nodeId) => nodeId === "local" ? translate("details.nodeLocal") : grant.allowedNodeIds.length === 1 && grant.allowedNodeIds[0] === nodeId && grant.nodeLabel !== void 0 ? grant.nodeLabel : nodeId;
      const targetNodeLabel = grant.allowedNodeIds.length === 1 && grant.allowedNodeIds[0] === "local" ? translate("details.nodeLocal") : grant.nodeLabel ?? grant.allowedNodeIds.join(", ");
      const workspaceLabel = grant.workspaceTitle ?? grant.allowedWorkspaceIds.join(", ");
      const remainingText = formatRemaining(remainingMs);
      const stale = error !== null;
      const expanded = open || revoking;
      const sessionEntries = expanded ? ownerAccessSessionEntries(grant.spawnedSessions, {
        ...openSession === void 0 ? {} : { openSession },
        ...resolveSessionTitle === void 0 ? {} : { resolveTitle: resolveSessionTitle },
        nodeLabel,
        t: translate
      }) : [];
      const retry = () => {
        void pollerRef.current?.retry();
      };
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-owner-access-dock", "data-stale": stale ? "true" : "false", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("style", { children: CSS }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-owner-access-head", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-owner-access-dot", "aria-hidden": "true" }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-owner-access-title", children: translate("chip.title") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-owner-access-meta", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: remainingText }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-owner-access-sep", "aria-hidden": "true", children: "\xB7" }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { children: [
              translate("chip.usage"),
              " ",
              grant.totalSpawns,
              "/",
              grant.maxTotalSpawns
            ] })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-owner-access-spacer" }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
            "button",
            {
              ref: toggleRef,
              type: "button",
              className: "dsh-owner-access-toggle",
              "aria-expanded": expanded,
              "aria-controls": bodyId,
              disabled: revoking,
              onClick: () => setOpen((value) => !value),
              children: [
                translate(expanded ? "details.collapse" : "details.expand"),
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
                  "svg",
                  {
                    className: "dsh-owner-access-chevron",
                    viewBox: "0 0 20 20",
                    fill: "none",
                    stroke: "currentColor",
                    strokeWidth: "1.4",
                    strokeLinecap: "round",
                    strokeLinejoin: "round",
                    "aria-hidden": "true",
                    children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "m6.4 8.2 3.6 3.6 3.6-3.6" })
                  }
                )
              ]
            }
          )
        ] }),
        error !== null && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
          "div",
          {
            className: `dsh-owner-access-alert${error === "revoke" ? " is-danger" : ""}`,
            role: "alert",
            children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: translate(error === "revoke" ? "status.revokeError" : "status.pollError") }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", className: "dsh-owner-access-link", onClick: retry, children: translate("status.retry") })
            ]
          }
        ),
        expanded && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { id: bodyId, className: "dsh-owner-access-body", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("dl", { className: "dsh-owner-access-details", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-owner-access-row", children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { className: "dsh-owner-access-label", children: translate("details.target") }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("dd", { className: "dsh-owner-access-value", children: [
                workspaceLabel,
                " \xB7 ",
                targetNodeLabel
              ] })
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-owner-access-row", children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { className: "dsh-owner-access-label", children: translate("details.expires") }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dd", { className: "dsh-owner-access-value", children: remainingText })
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-owner-access-row", children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { className: "dsh-owner-access-label", children: translate("details.used") }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("dd", { className: "dsh-owner-access-value", children: [
                grant.totalSpawns,
                " / ",
                grant.maxTotalSpawns
              ] })
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-owner-access-row", children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { className: "dsh-owner-access-label", children: translate("details.limits") }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("dd", { className: "dsh-owner-access-value", children: [
                translate("details.limitTotal"),
                " \xB7 ",
                translate("details.limitActive"),
                " \xB7",
                " ",
                translate("details.limitDuration")
              ] })
            ] })
          ] }),
          sessionEntries.length > 0 && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-owner-access-sessions", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-owner-access-sessions-label", children: translate("details.sessions") }),
            sessionEntries.map(
              (entry) => entry.open === void 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-owner-access-session-remote", children: entry.nodeLabel === void 0 ? entry.label : `${entry.label} \xB7 ${entry.nodeLabel}` }, entry.sessionId) : /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
                "button",
                {
                  type: "button",
                  className: "dsh-owner-access-session-link",
                  title: translate("details.openSession"),
                  onClick: entry.open,
                  children: entry.label
                },
                entry.sessionId
              )
            )
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-owner-access-note", children: translate("details.descendants") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dsh-owner-access-foot", children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "button",
            {
              type: "button",
              className: "dsh-owner-access-revoke",
              disabled: revoking,
              onClick: () => {
                void pollerRef.current?.revoke();
              },
              children: revoking ? translate("details.revoking") : translate("details.revoke")
            }
          ) })
        ] })
      ] });
    }
    function apply(ctx) {
      ctx.effect?.(() => ctx.locale.register(NS, { en: EN, ru: RU }), "session tools: dictionaries");
      const registerOwnerConsent = (scope) => {
        const remote = scope.get?.("remote");
        const sessions = scope.get?.("sessions");
        const uiSession = scope.get?.("uiSession");
        if (typeof remote?.$on === "function" && typeof sessions?.scopeOf === "function" && typeof uiSession?.registerPendingInteraction === "function") {
          const publish = uiSession.registerPendingInteraction(() => 1);
          remote.$on("user-questions/request", function(request, next) {
            return answerOwnerConsent(sessions, this, request, next, publish);
          });
        }
      };
      if (typeof ctx.inject === "function")
        ctx.inject(["remote", "sessions", "uiSession"], registerOwnerConsent);
      else registerOwnerConsent(ctx);
      const resolveWorkspaceNavigation = () => {
        const workspace = typeof ctx.get === "function" ? ctx.get("uiWorkspace") : void 0;
        if (typeof workspace !== "object" || workspace === null) return void 0;
        const open = workspace.openSession;
        if (typeof open !== "function") return void 0;
        const callOpen = open;
        return {
          openSession: (targetSessionId) => {
            callOpen.call(workspace, targetSessionId);
          }
        };
      };
      const resolveSessionTitle = (targetSessionId) => {
        const sessions = typeof ctx.get === "function" ? ctx.get("sessions") : void 0;
        const list = sessions?.list;
        const title = list?.getSnapshot?.()?.byId?.[targetSessionId]?.title;
        return typeof title === "string" && title.trim() !== "" ? title : void 0;
      };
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
          inject: (sessionId) => {
            const navigation = resolveWorkspaceNavigation();
            return {
              sessionId,
              ...navigation === void 0 ? {} : { openSession: navigation.openSession },
              resolveSessionTitle
            };
          }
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
