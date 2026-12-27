window.__ModuleLoader__.load({
  id: "@dsh-studio/plugin-dependencies",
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

    // packages/plugin-dependencies/src/client/index.tsx
    var index_exports = {};
    __export(index_exports, {
      DEPENDENCIES_ID: () => DEPENDENCIES_ID,
      DEPENDENCIES_KIND: () => DEPENDENCIES_KIND,
      EN: () => EN,
      PANEL_COMMAND_ID: () => PANEL_COMMAND_ID,
      ROOT_ADDRESS: () => ROOT_ADDRESS,
      activate: () => activate,
      apply: () => apply,
      createTabBody: () => createTabBody,
      inject: () => inject,
      runningRuntimeVersion: () => runningRuntimeVersion
    });
    module.exports = __toCommonJS(index_exports);
    var import_react2 = require("react");

    // packages/plugin-dependencies/src/host/version.ts
    var VERSION_TEXT = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/u;
    function canonicalNumber(text) {
      return text === "0" || !text.startsWith("0");
    }
    function parseVersion(text) {
      const match = VERSION_TEXT.exec(text);
      if (match === null) return void 0;
      for (const numeric of [match[1] ?? "", match[2] ?? "", match[3] ?? ""]) {
        if (!canonicalNumber(numeric)) return void 0;
      }
      const major = Number(match[1]);
      const minor = Number(match[2]);
      const patch = Number(match[3]);
      if (![major, minor, patch].every(Number.isSafeInteger)) return void 0;
      const prerelease = match[4] === void 0 ? [] : match[4].split(".");
      for (const identifier of prerelease) {
        if (/^\d+$/u.test(identifier) && !canonicalNumber(identifier)) return void 0;
      }
      return { major, minor, patch, prerelease };
    }
    function validVersionText(text) {
      return parseVersion(text) !== void 0;
    }
    function validTagText(text) {
      return text.length > 0 && text.length <= 100 && /^[A-Za-z0-9._+/-]+$/u.test(text);
    }
    function validHttpsUrl(text) {
      if (/\s/u.test(text)) return false;
      for (const character of text) {
        const code = character.codePointAt(0) ?? 0;
        if (code < 32 || code === 127) return false;
      }
      try {
        const url = new URL(text);
        return url.protocol === "https:" && url.hostname !== "" && url.username === "" && url.password === "";
      } catch {
        return false;
      }
    }

    // packages/plugin-dependencies/src/client/handoff.ts
    function contextOf(ctx) {
      return {
        sessions: ctx.get("sessions"),
        uiSession: ctx.get("uiSession"),
        conversation: ctx.get("conversation")
      };
    }
    function currentSessionId(services) {
      const current = services.uiSession?.adapter?.current?.getSnapshot().key;
      if (typeof current === "string") return current;
      const sessions = services.sessions;
      if (sessions === void 0) return void 0;
      const byId = sessions.list.getSnapshot().byId;
      const main = Object.entries(byId).find(([, session]) => (session.retainedBy?.mainView ?? 0) > 0);
      return main?.[0];
    }
    function resolve(services) {
      const id = currentSessionId(services);
      if (id === void 0) {
        return { reason: "No live session is open. Open a session, then hand the plan to it." };
      }
      const sessions = services.sessions;
      const conversation = services.conversation;
      if (sessions === void 0 || conversation === void 0) {
        return { reason: "The session composer is not available in this host." };
      }
      const actx = sessions.scope(id);
      const binding = sessions.binding?.(id);
      if (actx === void 0 || binding === void 0) {
        return { reason: "The session is no longer live. Reopen it and retry." };
      }
      const input = conversation.input.for(actx);
      const raw = input.state?.getSnapshot().draft;
      return { conversation, binding, draft: typeof raw === "string" ? raw : "" };
    }
    function appendPrompt(existing, plan) {
      return existing !== "" && !existing.endsWith("\n") ? `
    ${plan}` : plan;
    }
    function createHandoff(ctx) {
      const services = contextOf(ctx);
      const tokens = /* @__PURE__ */ new WeakMap();
      const listeners = /* @__PURE__ */ new Set();
      let pending;
      const notify = () => {
        for (const listener of listeners) listener();
      };
      const availability = () => {
        const resolved = resolve(services);
        if ("reason" in resolved) return { available: false, reason: resolved.reason };
        if (pending !== void 0 && tokens.get(pending) !== resolved.binding) {
          return {
            available: false,
            reason: "The current session changed after confirmation opened; reopen it to retry."
          };
        }
        return { available: true, reason: "" };
      };
      return {
        availability,
        begin() {
          const resolved = resolve(services);
          if ("reason" in resolved) return { ok: false, reason: resolved.reason };
          const token = { sessionId: resolved.binding.sessionId };
          tokens.set(token, resolved.binding);
          pending = token;
          notify();
          return { ok: true, existingDraft: resolved.draft, token };
        },
        cancel(token) {
          if (pending !== token) return;
          pending = void 0;
          notify();
        },
        subscribe(listener) {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
        write(text, token) {
          const binding = tokens.get(token);
          if (binding === void 0) {
            return { ok: false, reason: "This confirmation is no longer bound to a session." };
          }
          const resolved = resolve(services);
          if ("reason" in resolved) return { ok: false, reason: resolved.reason };
          if (resolved.binding !== binding) {
            return {
              ok: false,
              reason: "The current session changed after confirmation opened; reopen it to retry."
            };
          }
          const append = resolved.conversation.input.requestDraftInitialization;
          if (append === void 0) {
            return { ok: false, reason: "This host cannot append to the composer draft." };
          }
          try {
            const outcome = append.call(resolved.conversation.input, binding, {
              prompt: appendPrompt(resolved.draft, text),
              whenDraftExists: "append"
            });
            if (outcome === "blocked") {
              return {
                ok: false,
                reason: "The composer is busy with a submission; retry when it is idle."
              };
            }
            if (outcome !== "applied") {
              return { ok: false, reason: "The composer did not accept the plan." };
            }
          } catch (error) {
            return {
              ok: false,
              reason: error instanceof Error ? error.message : "The draft could not be written."
            };
          }
          tokens.delete(token);
          if (pending === token) {
            pending = void 0;
            notify();
          }
          return { ok: true, appended: resolved.draft !== "" };
        }
      };
    }
    function createHandoffSource(ctx, handoff) {
      const services = contextOf(ctx);
      const listeners = /* @__PURE__ */ new Set();
      let current = handoff.availability();
      const publish = () => {
        const next = handoff.availability();
        if (next.available === current.available && next.reason === current.reason) return;
        current = next;
        for (const listener of listeners) listener();
      };
      const unsubscribers = [];
      const currentSource = services.uiSession?.adapter?.current;
      if (currentSource !== void 0) unsubscribers.push(currentSource.subscribe(publish));
      if (services.sessions !== void 0) unsubscribers.push(services.sessions.list.subscribe(publish));
      if (handoff.subscribe !== void 0) unsubscribers.push(handoff.subscribe(publish));
      return {
        getSnapshot: () => current,
        subscribe(listener) {
          listeners.add(listener);
          publish();
          return () => {
            listeners.delete(listener);
          };
        },
        dispose() {
          for (const unsubscribe of unsubscribers.splice(0)) unsubscribe();
          listeners.clear();
        }
      };
    }

    // packages/plugin-dependencies/src/client/page.tsx
    var import_dsh_client_ui_primitives = require("@deepseek-ai/dsh-client-ui-primitives");
    var import_react = require("react");

    // packages/plugin-dependencies/src/client/plan.ts
    var GROUPS = ["updates", "current", "attention", "unchecked"];
    var GROUP_LABEL = {
      updates: "group.updatesReady",
      current: "group.upToDate",
      attention: "group.needsAttention",
      unchecked: "group.couldNotCheck"
    };
    function decisionGroup(row) {
      switch (row.state) {
        case "update":
          return "updates";
        case "current":
        case "installed":
          return "current";
        case "decision":
        case "needs-attention":
        case "unpinned":
        case "not-installed":
          return "attention";
        case "could-not-check":
          return "unchecked";
      }
    }
    var STATE_LABEL = {
      current: "state.current",
      update: "state.update",
      decision: "state.decision",
      unpinned: "state.unpinned",
      installed: "state.installed",
      "not-installed": "state.notInstalled",
      "needs-attention": "state.needsAttention",
      "could-not-check": "state.couldNotCheck"
    };
    function isTableRow(row) {
      return row.shape !== "range" && row.shape !== "presence";
    }
    function tableRows(rows) {
      return rows.filter(isTableRow);
    }
    function environmentRows(rows) {
      return rows.filter((row) => row.shape === "range" || row.shape === "presence");
    }
    function groupedRows(rows) {
      return GROUPS.map((group) => ({
        group,
        rows: rows.filter((row) => decisionGroup(row) === group)
      })).filter((entry) => entry.rows.length > 0);
    }
    function valuesValid(row) {
      if (row.current === null || row.target === null) return false;
      if (row.shape === "commit") {
        return /^[0-9a-f]{40}$/u.test(row.current) && /^[0-9a-f]{40}$/u.test(row.target);
      }
      return validVersionText(row.current) && validVersionText(row.target);
    }
    function isSelectable(row) {
      return isTableRow(row) && row.state === "update" && valuesValid(row);
    }
    function defaultSelection(rows) {
      return new Set(rows.filter(isSelectable).map((row) => row.id));
    }
    function toggleSelection(rows, selection, id, checked) {
      const row = rows.find((candidate) => candidate.id === id);
      if (row === void 0 || !isSelectable(row)) return selection;
      const next = new Set(selection);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    }
    function exploreLabel(count) {
      if (count === 0) return "Explore updates";
      return `Explore ${String(count)} ${count === 1 ? "update" : "updates"}`;
    }
    function shortCommit(value) {
      return value.slice(0, 7);
    }
    function refreshCommand(row) {
      if (row.update.command.includes("{target}") && row.target === null) return void 0;
      if (row.update.command.includes("{range}") && row.range === null) return void 0;
      return row.update.command.replaceAll("{target}", row.target ?? "").replaceAll("{range}", row.range ?? "");
    }
    function refreshStep(row, step) {
      return step.replaceAll("{target}", row.target ?? "").replaceAll("{range}", row.range ?? "");
    }
    function followUpsFor(row) {
      return row.update.followUp.filter(
        (step) => !(step.includes("{target}") && row.target === null || step.includes("{range}") && row.range === null)
      );
    }
    function promptValue(row, value) {
      return row.shape === "commit" ? `commit ${shortCommit(value)}` : value;
    }
    function explorePrompt(rows, selection) {
      const selected = rows.filter((row) => selection.has(row.id) && isSelectable(row));
      const lines = selected.map((row) => {
        const latest = row.latest !== null && row.latest !== row.target ? ` (latest ${row.latest})` : "";
        const current = promptValue(row, row.current ?? "");
        const target = promptValue(row, row.target ?? "");
        return `- ${row.name} ${current} -> ${target}${latest} \u2014 used by ${row.usedBy}`;
      });
      const text = [
        "/openspec-explore Review these dependency updates for dsh-studio before any change:",
        ...lines,
        "",
        "For each: what changed, compatibility and risk, the files to touch, and the checks to run. Discuss the plan with me first; do not edit files or create a change yet."
      ].join("\n");
      return { text, count: selected.length };
    }
    function decisionDraft(row) {
      if (row.state !== "decision" || row.latest === null || !validVersionText(row.latest))
        return void 0;
      const range = row.range === null ? "the same major series" : row.range;
      return [
        `Assess the newer release ${row.latest} of ${row.name}.`,
        `It is outside the declared range (${range}); decide whether to widen the range or stay pinned.`,
        "If it is safe, update the owning document and the dependency inventory, then re-run the check. Do not install or change anything yet."
      ].join(" ");
    }

    // packages/plugin-dependencies/src/client/wire.ts
    var STATES = /* @__PURE__ */ new Set([
      "current",
      "update",
      "decision",
      "unpinned",
      "installed",
      "not-installed",
      "needs-attention",
      "could-not-check"
    ]);
    var GROUPS2 = /* @__PURE__ */ new Set(["bundled", "runtime", "engine"]);
    var SHAPES = /* @__PURE__ */ new Set(["release", "commit", "fork", "range", "presence"]);
    var CLASSES = /* @__PURE__ */ new Set(["script", "edit", "machine"]);
    var COMMIT = /^[0-9a-f]{40}$/u;
    function isRecord(value) {
      return typeof value === "object" && value !== null && !Array.isArray(value);
    }
    function stringValue(value) {
      return typeof value === "string" ? value : void 0;
    }
    function nullableString(value) {
      if (value === null) return null;
      return stringValue(value);
    }
    function versionOrNull(value, shape, field) {
      if (value === null) return null;
      if (typeof value !== "string" || value.length > 100) return void 0;
      if (shape === "commit") {
        if (COMMIT.test(value)) return value;
        return field === "target" && validTagText(value) ? value : void 0;
      }
      if (shape === "presence") return void 0;
      return /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(value) ? value : void 0;
    }
    function decodeLatest(value, shape) {
      if (value === void 0 || value === null) return null;
      if (typeof value !== "string" || value.length > 100) return void 0;
      if (shape === "presence") return void 0;
      if (shape === "commit") return COMMIT.test(value) || validTagText(value) ? value : void 0;
      return /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(value) ? value : void 0;
    }
    function decodePresence(value) {
      if (value === null || value === void 0) return null;
      if (!isRecord(value)) return void 0;
      const state = value.state;
      if (state !== "installed" && state !== "not-installed" && state !== "could-not-check")
        return void 0;
      const path = value.path === void 0 ? void 0 : stringValue(value.path);
      if (value.path !== void 0 && path === void 0) return void 0;
      const version = value.version === void 0 ? void 0 : stringValue(value.version);
      if (value.version !== void 0 && version === void 0) return void 0;
      const source = value.source === void 0 ? void 0 : stringValue(value.source);
      if (value.source !== void 0 && source === void 0) return void 0;
      const detail = value.detail === void 0 ? void 0 : stringValue(value.detail);
      if (value.detail !== void 0 && detail === void 0) return void 0;
      return {
        state,
        ...path === void 0 ? {} : { path },
        ...version === void 0 ? {} : { version },
        ...source === void 0 ? {} : { source },
        ...detail === void 0 ? {} : { detail }
      };
    }
    function decodeRow(value) {
      if (!isRecord(value)) return void 0;
      const id = stringValue(value.id);
      const name = stringValue(value.name);
      const group = stringValue(value.group);
      const shape = stringValue(value.shape);
      const state = stringValue(value.state);
      if (id === void 0 || name === void 0 || group === void 0 || shape === void 0 || state === void 0 || !GROUPS2.has(group) || !SHAPES.has(shape) || !STATES.has(state)) {
        return void 0;
      }
      const rowShape = shape;
      const current = versionOrNull(value.current, rowShape, "current");
      const target = versionOrNull(value.target, rowShape, "target");
      const latest = decodeLatest(value.latest, rowShape);
      const releaseUrl = nullableString(value.releaseUrl);
      if (current === void 0 || target === void 0 || latest === void 0 || releaseUrl === void 0) {
        return void 0;
      }
      const usedBy = stringValue(value.usedBy);
      const sourceLabel = stringValue(value.sourceLabel);
      if (usedBy === void 0 || usedBy.trim() === "" || sourceLabel === void 0 || sourceLabel.trim() === "" || typeof value.latestPrerelease !== "boolean") {
        return void 0;
      }
      if (releaseUrl !== null && !validHttpsUrl(releaseUrl)) return void 0;
      const detail = stringValue(value.detail);
      const risk = stringValue(value.risk);
      const range = nullableString(value.range);
      if (detail === void 0 || risk === void 0 || range === void 0) return void 0;
      if (typeof value.releaseAvailable !== "boolean") return void 0;
      if (!isRecord(value.owner) || typeof value.owner.document !== "string") return void 0;
      if (!isRecord(value.update)) return void 0;
      const updateClass = stringValue(value.update.class);
      const command = stringValue(value.update.command);
      if (updateClass === void 0 || !CLASSES.has(updateClass) || command === void 0)
        return void 0;
      if (!Array.isArray(value.update.followUp) || !value.update.followUp.every((entry) => typeof entry === "string")) {
        return void 0;
      }
      const presence = decodePresence(value.presence);
      if (presence === void 0) return void 0;
      return {
        id,
        name,
        usedBy,
        sourceLabel,
        group,
        shape: rowShape,
        state,
        current,
        target,
        latest,
        latestPrerelease: value.latestPrerelease,
        detail,
        releaseAvailable: value.releaseAvailable,
        releaseUrl,
        ...typeof value.tag === "string" ? { tag: value.tag } : {},
        presence,
        range,
        owner: {
          document: value.owner.document,
          ...typeof value.owner.field === "string" ? { field: value.owner.field } : {}
        },
        update: {
          class: updateClass,
          command,
          followUp: value.update.followUp
        },
        risk
      };
    }
    function decodePrevious(value) {
      if (value === null || value === void 0) return null;
      if (!isRecord(value) || typeof value.checkedAt !== "string" || !Array.isArray(value.rows)) {
        return void 0;
      }
      const rows = [];
      for (const entry of value.rows) {
        const row = decodeRow(entry);
        if (row === void 0) return void 0;
        rows.push(row);
      }
      return { checkedAt: value.checkedAt, rows };
    }
    function decodeSnapshot(value) {
      if (!isRecord(value)) return void 0;
      const checkedAt = nullableString(value.checkedAt);
      const lastAttemptAt = nullableString(value.lastAttemptAt);
      if (checkedAt === void 0 || lastAttemptAt === void 0) return void 0;
      if (typeof value.lastAttemptFailed !== "boolean" || typeof value.degraded !== "boolean")
        return void 0;
      if (!Array.isArray(value.rows)) return void 0;
      const rows = [];
      for (const entry of value.rows) {
        const row = decodeRow(entry);
        if (row === void 0) return void 0;
        rows.push(row);
      }
      const previous = decodePrevious(value.previous);
      if (previous === void 0) return void 0;
      return {
        checkedAt,
        lastAttemptAt,
        lastAttemptFailed: value.lastAttemptFailed,
        degraded: value.degraded,
        rows,
        previous
      };
    }
    function timestampText(iso) {
      const parsed = new Date(iso);
      if (Number.isNaN(parsed.getTime())) return "unknown time";
      return parsed.toLocaleString(void 0, {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit"
      });
    }

    // packages/plugin-dependencies/src/client/page.tsx
    var import_jsx_runtime = require("react/jsx-runtime");
    function presenceText(presence, t) {
      if (presence.detail !== void 0) return presence.detail;
      if (presence.state === "installed" && presence.version !== void 0) {
        const source = presence.source === "external" ? t("env.runtimeExternal") : t("env.runtimeManaged");
        return t("env.runtime", { version: presence.version, source });
      }
      if (presence.state === "installed") {
        return presence.path === void 0 ? t("presence.installed") : t("presence.installedAt", { path: presence.path });
      }
      if (presence.state === "not-installed") return t("presence.notInstalled");
      return t("presence.unknown");
    }
    function nonSelectableReason(row, t) {
      switch (row.state) {
        case "current":
          return t("reason.current");
        case "decision":
          return t("reason.decision");
        case "could-not-check":
          return t("reason.unknown");
        case "unpinned":
          return t("reason.unpinned");
        case "not-installed":
          return t("reason.notInstalled");
        case "needs-attention":
          return t("reason.needsAttention");
        default:
          return t("reason.notSelectable");
      }
    }
    function displayCurrent(row) {
      if (row.current === null) return "";
      return row.shape === "commit" ? shortCommit(row.current) : row.current;
    }
    function envSubline(row, t) {
      if (row.shape === "range") {
        return `${t("env.running", { version: row.current ?? "" })} \xB7 ${t("env.window", {
          range: row.range ?? ""
        })}`;
      }
      const presence = row.presence;
      if (presence?.detail !== void 0) {
        if (presence.state === "installed" && presence.version !== void 0) {
          const source = presence.source === "external" ? t("env.runtimeExternal") : t("env.runtimeManaged");
          const warning = presence.detail.includes("Update warning:") ? ` \xB7 ${t("env.runtimeWarning")}` : "";
          return `${t("env.runtime", { version: presence.version, source })}${warning}`;
        }
        return presence.detail;
      }
      if (presence?.state === "installed" && presence.version !== void 0) {
        const source = presence.source === "external" ? t("env.runtimeExternal") : t("env.runtimeManaged");
        return t("env.runtime", { version: presence.version, source });
      }
      if (presence?.state === "installed") {
        return presence.path === void 0 ? t("env.presenceFound") : t("env.presencePath", { path: presence.path });
      }
      const state = presence?.state ?? row.state;
      if (state === "not-installed") return t("env.presenceAbsent");
      if (state === "could-not-check") return t("env.presenceUnknown");
      return t("env.presenceFound");
    }
    function StateWord(props) {
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: `dsh-deps-stateword dsh-deps-stateword-${props.row.state}`, children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("i", { className: "dsh-deps-dot", "aria-hidden": "true" }),
        props.t(STATE_LABEL[props.row.state])
      ] });
    }
    function RowDetail(props) {
      const { row, t } = props;
      const command = refreshCommand(row);
      const followUps = followUpsFor(row);
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-deps-detail", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("dl", { children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: t("detail.result") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dd", { children: row.detail }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: t("detail.usedBy") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dd", { children: row.usedBy }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: t("detail.owner") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("dd", { children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("code", { children: row.owner.document }),
            row.owner.field === void 0 ? null : ` \u2014 ${row.owner.field}`
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: t("detail.package") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dd", { children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("code", { children: row.sourceLabel }) }),
          row.presence === null ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: t("detail.presence") }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dd", { children: presenceText(row.presence, t) })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: t("detail.refresh") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("dd", { children: [
            command === void 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: t("detail.refreshUnavailable") }) : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("code", { children: command }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-deps-updateclass", children: [
              " (",
              t(`class.${row.update.class}`),
              ")"
            ] })
          ] }),
          followUps.length === 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: t("detail.followUp") }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dd", { children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("ul", { children: followUps.map((step) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)("li", { children: refreshStep(row, step) }, step)) }) })
          ] }),
          row.releaseUrl !== null && validHttpsUrl(row.releaseUrl) ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: t("detail.release") }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dd", { children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("a", { href: row.releaseUrl, target: "_blank", rel: "noreferrer noopener", children: row.releaseUrl }) })
          ] }) : null,
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: t("detail.risk") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dd", { children: row.risk })
        ] }),
        row.latestPrerelease ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-deps-detailnote", children: t("row.preTitle") }) : null,
        isTableRow(row) && !isSelectable(row) ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-deps-detailreason", children: nonSelectableReason(row, t) }) : null,
        row.state === "decision" && row.shape === "release" ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-deps-assess", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            import_dsh_client_ui_primitives.Button,
            {
              type: "button",
              variant: "outline",
              size: "sm",
              disabled: !props.availability.available,
              onClick: (event) => {
                props.onAssess(event.currentTarget);
              },
              children: t("row.assess")
            }
          ),
          props.availability.available ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { role: "status", children: props.availability.reason })
        ] }) : null
      ] });
    }
    function TableRow(props) {
      const { row, t } = props;
      const selectable = isSelectable(row);
      const detailsId = `dsh-deps-expand-${row.id}`;
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
          "tr",
          {
            className: "dsh-deps-row",
            "data-state": row.state,
            "data-selected": props.selected,
            "data-id": row.id,
            children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("td", { className: "dsh-deps-cell dsh-deps-cell-check", children: selectable ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
                import_dsh_client_ui_primitives.Checkbox,
                {
                  checked: props.selected,
                  className: "dsh-deps-check",
                  label: t("row.select", { name: row.name }),
                  onChange: props.onSelect
                }
              ) : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-deps-na", "aria-hidden": "true", children: "\u2014" }) }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("td", { className: "dsh-deps-cell dsh-deps-cell-name", children: /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
                "button",
                {
                  type: "button",
                  className: "dsh-deps-rowtoggle",
                  title: row.sourceLabel,
                  "aria-expanded": props.expanded,
                  "aria-controls": detailsId,
                  onClick: props.onExpand,
                  children: [
                    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-deps-chev", "aria-hidden": "true", children: "\u203A" }),
                    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-deps-nametext", children: [
                      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-deps-name", title: row.name, children: row.name }),
                      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("code", { className: "dsh-deps-pkg", title: row.sourceLabel, children: row.sourceLabel }),
                      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-deps-sr", children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(StateWord, { row, t }) })
                    ] }),
                    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-deps-rowmeta", children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
                      import_dsh_client_ui_primitives.Pill,
                      {
                        className: "dsh-deps-usedby",
                        title: `${t("detail.owner")}: ${row.owner.document}`,
                        children: row.usedBy
                      }
                    ) })
                  ]
                }
              ) }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("td", { className: "dsh-deps-cell dsh-deps-cell-used", children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(import_dsh_client_ui_primitives.Pill, { className: "dsh-deps-usedby", title: `${t("detail.owner")}: ${row.owner.document}`, children: row.usedBy }) }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("td", { className: "dsh-deps-cell dsh-deps-cell-version", children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("code", { className: "dsh-deps-current", title: row.current ?? "", children: displayCurrent(row) }) }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("td", { className: "dsh-deps-cell dsh-deps-cell-version", children: row.latest === null ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-deps-muted", children: t("row.latestUnavailable") }) : /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-deps-latest", children: [
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("code", { title: row.latest, children: row.latest }),
                row.latestPrerelease ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-deps-pre", title: t("row.preTitle"), children: t("row.pre") }) : null
              ] }) })
            ]
          }
        ),
        props.expanded ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("tr", { className: "dsh-deps-detailrow", id: detailsId, children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("td", { colSpan: 5, children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          RowDetail,
          {
            row,
            t,
            availability: props.availability,
            onAssess: props.onAssess
          }
        ) }) }) : null
      ] });
    }
    function EnvironmentItem(props) {
      const { row, t } = props;
      const detailsId = `dsh-deps-env-detail-${row.id}`;
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-deps-envitem", "data-state": row.state, children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
          "button",
          {
            type: "button",
            className: "dsh-deps-envtoggle",
            "aria-expanded": props.expanded,
            "aria-controls": detailsId,
            onClick: props.onExpand,
            children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-deps-envmain", children: [
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-deps-name", title: row.name, children: row.name }),
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)(import_dsh_client_ui_primitives.Pill, { className: "dsh-deps-usedby", children: row.usedBy })
              ] }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)(StateWord, { row, t }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-deps-envsub", children: envSubline(row, t) })
            ]
          }
        ),
        props.expanded ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dsh-deps-envdetail", id: detailsId, children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(RowDetail, { row, t, availability: props.availability, onAssess: props.onAssess }) }) : null
      ] });
    }
    function DependenciesView(props) {
      const { t, snapshot } = props;
      const rows = snapshot.data?.rows ?? [];
      const [selectionState, setSelectionState] = (0, import_react.useState)(null);
      const [expanded, setExpanded] = (0, import_react.useState)(() => /* @__PURE__ */ new Set());
      const [previewOpen, setPreviewOpen] = (0, import_react.useState)(false);
      const [handedOff, setHandedOff] = (0, import_react.useState)(null);
      const [notice, setNotice] = (0, import_react.useState)(null);
      const promptRef = (0, import_react.useRef)(null);
      const copyRef = (0, import_react.useRef)(null);
      (0, import_react.useEffect)(() => {
        if (previewOpen) copyRef.current?.focus();
      }, [previewOpen]);
      const chosen = selectionState ?? defaultSelection(rows);
      const selected = new Set(
        [...chosen].filter((id) => rows.some((row) => row.id === id && isSelectable(row)))
      );
      const count = selected.size;
      const selectableRows = rows.filter(isSelectable);
      const allSelected = selectableRows.length > 0 && count === selectableRows.length;
      const mixed = count > 0 && !allSelected;
      const updates = defaultSelection(rows).size;
      const unchecked = rows.filter((row) => row.state === "could-not-check").length;
      const prompt = count === 0 ? null : explorePrompt(rows, selected);
      const versioned = tableRows(rows);
      const environment = environmentRows(rows);
      const missing = environment.filter((row) => row.state === "not-installed").length;
      const toggleRow = (id, checked) => {
        setSelectionState(
          (previous) => toggleSelection(rows, previous ?? defaultSelection(rows), id, checked)
        );
      };
      const toggleExpanded = (id) => {
        setExpanded((previous) => {
          const next = new Set(previous);
          if (next.has(id)) next.delete(id);
          else next.add(id);
          return next;
        });
      };
      const deliver = () => {
        if (prompt === null) {
          setNotice(t("reason.noSelection"));
          return;
        }
        if (!props.availability.available) {
          setNotice(props.availability.reason);
          return;
        }
        const begun = props.handoff.begin();
        if (!begun.ok) {
          setNotice(begun.reason);
          return;
        }
        const result = props.handoff.write(prompt.text, begun.token);
        if (!result.ok) {
          props.handoff.cancel(begun.token);
          setNotice(result.reason);
          return;
        }
        setHandedOff(prompt.count);
        setNotice(null);
      };
      const assess = (row) => {
        const text = decisionDraft(row);
        if (text === void 0) {
          setNotice(t("notice.assessUnavailable"));
          return;
        }
        if (!props.availability.available) {
          setNotice(props.availability.reason);
          return;
        }
        const begun = props.handoff.begin();
        if (!begun.ok) {
          setNotice(begun.reason);
          return;
        }
        const result = props.handoff.write(text, begun.token);
        if (!result.ok) {
          props.handoff.cancel(begun.token);
          setNotice(result.reason);
          return;
        }
        setNotice(t("notice.assessWritten"));
      };
      const copyPrompt = () => {
        if (prompt === null) return;
        const clipboard = globalThis.navigator?.clipboard;
        const fallback = () => {
          const node = promptRef.current;
          if (node !== null && typeof document !== "undefined" && typeof getSelection === "function") {
            const range = document.createRange();
            range.selectNodeContents(node);
            const selection = getSelection();
            if (selection !== null) {
              selection.removeAllRanges();
              selection.addRange(range);
            }
          }
          node?.focus?.();
          setNotice(t("notice.copyUnavailable"));
        };
        if (clipboard === void 0) {
          fallback();
          return;
        }
        void clipboard.writeText(prompt.text).then(
          () => {
            setNotice(t("notice.copied"));
          },
          () => {
            fallback();
          }
        );
      };
      const checkedAt = snapshot.data?.checkedAt ?? null;
      const meta = snapshot.data === null || checkedAt === null ? t("meta.noCheck") : [
        t("meta.checked", { time: timestampText(checkedAt) }),
        t(updates === 1 ? "meta.updateOne" : "meta.updates", { count: updates }),
        t(unchecked === 1 ? "meta.uncheckedOne" : "meta.unchecked", { count: unchecked })
      ].join(" \xB7 ");
      let body;
      if (snapshot.phase === "loading" && snapshot.data === null) {
        body = /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-deps-state", role: "status", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-deps-state-title", children: t("state.loading") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-deps-state-hint", children: t("state.loadingNext") })
        ] });
      } else if (snapshot.data === null) {
        body = /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-deps-state", role: "alert", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-deps-state-title", children: t("state.error") }),
          snapshot.error === null ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-deps-state-hint", children: snapshot.error }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(import_dsh_client_ui_primitives.Button, { type: "button", variant: "outline", size: "sm", onClick: props.onCheck, children: t("action.retry") })
        ] });
      } else if (rows.length === 0) {
        body = /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-deps-state", role: "status", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-deps-state-title", children: t("state.empty") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-deps-state-hint", children: t("state.emptyNext") })
        ] });
      } else {
        body = /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
          versioned.length === 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dsh-deps-tablewrap", children: /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("table", { className: "dsh-deps-table", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("thead", { children: /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("tr", { children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("th", { className: "dsh-deps-cell dsh-deps-cell-check", scope: "col", children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
                "span",
                {
                  className: "dsh-deps-selectall",
                  "data-mixed": mixed,
                  ref: (node) => {
                    if (node === null) return;
                    const input = node.querySelector?.('input[type="checkbox"]');
                    if (input !== void 0 && input !== null) {
                      ;
                      input.indeterminate = mixed;
                    }
                  },
                  children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
                    import_dsh_client_ui_primitives.Checkbox,
                    {
                      checked: allSelected,
                      disabled: selectableRows.length === 0,
                      label: t("table.selectAll"),
                      onChange: (checked) => {
                        setSelectionState(checked ? defaultSelection(rows) : /* @__PURE__ */ new Set());
                      }
                    }
                  )
                }
              ) }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("th", { className: "dsh-deps-cell dsh-deps-cell-name", scope: "col", children: t("table.name") }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("th", { className: "dsh-deps-cell dsh-deps-cell-used", scope: "col", children: t("table.usedBy") }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("th", { className: "dsh-deps-cell dsh-deps-cell-version", scope: "col", children: t("table.current") }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("th", { className: "dsh-deps-cell dsh-deps-cell-version", scope: "col", children: t("table.latest") })
            ] }) }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("tbody", { children: groupedRows(versioned).map((group) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
              GroupRows,
              {
                group,
                selected,
                expanded,
                availability: props.availability,
                t,
                onSelect: toggleRow,
                onExpand: toggleExpanded,
                onAssess: assess
              },
              group.group
            )) })
          ] }) }),
          environment.length === 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: "dsh-deps-env", "aria-label": t("env.title"), children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-deps-envhead", children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h3", { children: t("env.title") }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: t("env.note", { count: missing }) })
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dsh-deps-envgrid", children: environment.map((row) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
              EnvironmentItem,
              {
                row,
                expanded: expanded.has(row.id),
                availability: props.availability,
                t,
                onExpand: () => {
                  toggleExpanded(row.id);
                },
                onAssess: () => {
                  assess(row);
                }
              },
              row.id
            )) })
          ] })
        ] });
      }
      const reason = !props.availability.available ? props.availability.reason : snapshot.data === null ? t(snapshot.checking ? "reason.checking" : "reason.noCheck") : count === 0 ? t("reason.noSelection") : "";
      const note = reason !== "" ? null : handedOff === null ? t("footer.note") : t("handoff.added", { count: handedOff });
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-deps", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("style", { children: PAGE_CSS }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("header", { className: "dsh-deps-head", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-deps-heading", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-deps-purpose", children: t("purpose") }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-deps-meta", role: "status", children: meta })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            import_dsh_client_ui_primitives.Button,
            {
              type: "button",
              variant: "outline",
              size: "sm",
              onClick: props.onCheck,
              disabled: snapshot.checking,
              children: snapshot.checking ? t("action.checking") : t("action.check")
            }
          )
        ] }),
        snapshot.data?.lastAttemptFailed === true ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-deps-banner", role: "status", children: t("state.attemptFailed") }) : null,
        snapshot.data?.previous === null || snapshot.data?.previous === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-deps-meta", role: "status", children: t("meta.previous", { time: timestampText(snapshot.data.previous.checkedAt) }) }),
        snapshot.checking && snapshot.data !== null ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-deps-banner dsh-deps-banner-quiet", role: "status", children: t("state.rechecking") }) : null,
        snapshot.data?.degraded === true ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-deps-banner dsh-deps-banner-alert", role: "status", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { children: t("state.degraded") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            import_dsh_client_ui_primitives.Button,
            {
              type: "button",
              variant: "outline",
              size: "sm",
              onClick: props.onCheck,
              disabled: snapshot.checking,
              children: t("action.retry")
            }
          )
        ] }) : null,
        unchecked > 0 && snapshot.data !== null && snapshot.data.degraded === false ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-deps-banner dsh-deps-banner-quiet", role: "status", children: t(unchecked === 1 ? "state.partialOne" : "state.partial", { count: unchecked }) }) : null,
        snapshot.error !== null && snapshot.data !== null ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-deps-banner dsh-deps-banner-alert", role: "alert", children: snapshot.error }) : null,
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dsh-deps-scroll", children: body }),
        previewOpen ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: "dsh-deps-prompt", id: "dsh-deps-prompt", "aria-label": t("prompt.title"), children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-deps-prompthead", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h3", { children: t("prompt.title") }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
              import_dsh_client_ui_primitives.Button,
              {
                type: "button",
                variant: "ghost",
                size: "sm",
                ref: copyRef,
                disabled: prompt === null,
                onClick: copyPrompt,
                children: t("prompt.copy")
              }
            )
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("pre", { className: "dsh-deps-prompttext", tabIndex: -1, ref: promptRef, children: prompt?.text ?? t("prompt.empty") })
        ] }) : null,
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("footer", { className: "dsh-deps-footer", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-deps-footermeta", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-deps-footercount", role: "status", children: t("footer.selected", { selected: count, total: selectableRows.length }) }),
            reason === "" ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { role: "status", className: "dsh-deps-footerreason", children: reason }),
            note === null ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { role: "status", className: "dsh-deps-footernote", children: note }),
            notice === null ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { role: "status", className: "dsh-deps-notice", children: notice })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-deps-footeractions", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
              import_dsh_client_ui_primitives.Button,
              {
                type: "button",
                variant: "ghost",
                size: "sm",
                "aria-expanded": previewOpen,
                "aria-controls": "dsh-deps-prompt",
                onClick: () => {
                  setPreviewOpen((open) => !open);
                },
                children: previewOpen ? t("prompt.hide") : t("prompt.preview")
              }
            ),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
              import_dsh_client_ui_primitives.Button,
              {
                type: "button",
                variant: "primary",
                className: "dsh-deps-primary",
                disabled: count === 0 || !props.availability.available || snapshot.data === null,
                onClick: deliver,
                children: exploreLabel(count)
              }
            )
          ] })
        ] })
      ] });
    }
    function GroupRows(props) {
      const { group, t } = props;
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("tr", { className: "dsh-deps-grouprow", "data-group": group.group, children: /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("th", { className: "dsh-deps-cell", colSpan: 5, scope: "colgroup", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: t(GROUP_LABEL[group.group]) }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-deps-count", children: group.rows.length })
        ] }) }),
        group.rows.map((row) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          TableRow,
          {
            row,
            selected: props.selected.has(row.id),
            expanded: props.expanded.has(row.id),
            availability: props.availability,
            t,
            onSelect: (checked) => {
              props.onSelect(row.id, checked);
            },
            onExpand: () => {
              props.onExpand(row.id);
            },
            onAssess: () => {
              props.onAssess(row);
            }
          },
          row.id
        ))
      ] });
    }
    var PAGE_CSS = `
    .dsh-deps {
      display: flex;
      flex-direction: column;
      flex: 1 1 auto;
      min-height: 0;
      width: 100%;
      container-type: inline-size;
      color: var(--dsw-alias-label-primary);
    }
    .dsh-deps :is(button, a, input, pre):focus-visible {
      outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
      outline-offset: 2px;
    }
    .dsh-deps-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; padding: 10px 12px 8px; }
    .dsh-deps-heading { min-width: 0; }
    .dsh-deps-purpose { margin: 0; max-width: 72ch; color: var(--dsw-alias-label-secondary); font-size: 13px; line-height: 19px; }
    .dsh-deps-meta { margin: 4px 0 0; color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 18px; }
    .dsh-deps-scroll { flex: 1 1 auto; overflow: auto; min-height: 0; padding: 0 12px; }
    .dsh-deps-tablewrap { border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-lg); overflow: auto; max-height: 100%; }
    .dsh-deps-table { width: 100%; border-collapse: separate; border-spacing: 0; font-size: 12px; }
    .dsh-deps-table thead th { position: sticky; top: 0; z-index: 1; padding: 7px 8px; border-bottom: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-tertiary); font-size: 11px; font-weight: 600; letter-spacing: 0.03em; text-align: left; text-transform: uppercase; }
    .dsh-deps-cell { padding: 7px 8px; vertical-align: middle; }
    .dsh-deps-cell-check { width: 32px; padding: 0; text-align: center; }
    .dsh-deps-table thead th.dsh-deps-cell-check { padding: 7px 0; text-align: center; }
    .dsh-deps-cell-check label { position: relative; }
    /* Checkbox renders its label as visible text; the column shows the box only, so hide the name from layout but keep it for screen readers. */
    .dsh-deps-cell-check label > span, .dsh-deps-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
    .dsh-deps-cell-name { min-width: 0; }
    .dsh-deps-cell-used { width: 112px; }
    .dsh-deps-cell-version { width: 104px; }
    .dsh-deps-grouprow th { padding: 9px 8px 5px; border-bottom: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-secondary); font-size: 11px; font-weight: 600; letter-spacing: 0.04em; text-align: left; text-transform: uppercase; }
    .dsh-deps-grouprow .dsh-deps-count { margin-left: 8px; color: var(--dsw-alias-label-tertiary); letter-spacing: 0; }
    .dsh-deps-row > td { border-bottom: 1px solid var(--dsw-alias-border-l2); }
    .dsh-deps-row[data-selected="true"] > td { background: var(--dsw-alias-bg-layer-2); }
    .dsh-deps-rowtoggle { display: grid; grid-template-columns: 14px minmax(0, 1fr); grid-template-rows: auto auto; align-items: center; column-gap: 6px; width: 100%; padding: 0; border: 0; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; }
    .dsh-deps-chev { grid-column: 1; grid-row: 1; color: var(--dsw-alias-label-tertiary); font-size: 14px; line-height: 1; transition: transform 120ms ease; }
    .dsh-deps-rowtoggle[aria-expanded="true"] .dsh-deps-chev { transform: rotate(90deg); }
    .dsh-deps-nametext { grid-column: 2; grid-row: 1; display: flex; align-items: baseline; gap: 8px; min-width: 0; }
    .dsh-deps-name { flex: 0 1 auto; min-width: 0; overflow: hidden; font-size: 13px; font-weight: 600; line-height: 18px; text-overflow: ellipsis; white-space: nowrap; }
    /* The package collapses before the name does, so the dependency name is what a narrow row keeps. */
    .dsh-deps-pkg { flex: 0 1000 auto; min-width: 0; overflow: hidden; color: var(--dsw-alias-label-tertiary); font-family: var(--dsw-font-markdown-code-font-family, ui-monospace, SFMono-Regular, Consolas, monospace); font-size: 11px; line-height: 16px; text-overflow: ellipsis; white-space: nowrap; }
    .dsh-deps-rowmeta { display: none; }
    .dsh-deps-usedby { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11px; }
    .dsh-deps-cell-version code, .dsh-deps-latest code { font-family: var(--dsw-font-markdown-code-font-family, ui-monospace, SFMono-Regular, Consolas, monospace); font-size: 11px; }
    .dsh-deps-latest { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 4px; min-width: 0; }
    /* The installed version is the state cue: red when a newer release exists, green when current, orange when a decision is needed. */
    .dsh-deps-row[data-state="update"] .dsh-deps-current { color: var(--dsw-alias-state-error-primary); }
    .dsh-deps-row[data-state="current"] .dsh-deps-current, .dsh-deps-row[data-state="installed"] .dsh-deps-current { color: var(--dsw-alias-state-success-primary); }
    .dsh-deps-row[data-state="decision"] .dsh-deps-current, .dsh-deps-row[data-state="needs-attention"] .dsh-deps-current, .dsh-deps-row[data-state="unpinned"] .dsh-deps-current, .dsh-deps-row[data-state="not-installed"] .dsh-deps-current { color: var(--dsw-alias-state-warn-primary); }
    .dsh-deps-latest code { white-space: nowrap; }
    .dsh-deps-pre { padding: 0 4px; border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-sm); color: var(--dsw-alias-label-secondary); font-size: 10px; font-weight: 600; text-transform: uppercase; }
    .dsh-deps-muted, .dsh-deps-na { color: var(--dsw-alias-label-tertiary); }
    .dsh-deps-stateword { display: inline-flex; align-items: center; gap: 5px; font-size: 11px; line-height: 16px; }
    .dsh-deps-dot { display: block; flex: none; width: 5px; height: 5px; border-radius: 50%; background: currentColor; }
    .dsh-deps-stateword-update { color: var(--dsw-alias-state-error-primary); }
    .dsh-deps-stateword-current, .dsh-deps-stateword-installed { color: var(--dsw-alias-state-success-primary); }
    .dsh-deps-stateword-decision, .dsh-deps-stateword-needs-attention, .dsh-deps-stateword-unpinned, .dsh-deps-stateword-not-installed { color: var(--dsw-alias-state-warn-primary); }
    .dsh-deps-stateword-could-not-check { color: var(--dsw-alias-label-tertiary); }
    .dsh-deps-detailrow > td { padding: 0; border-bottom: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-base); }
    .dsh-deps-detail { padding: 10px 12px; font-size: 12px; line-height: 18px; }
    .dsh-deps-detail dl { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 4px 14px; margin: 0; }
    .dsh-deps-detail dt { color: var(--dsw-alias-label-tertiary); }
    .dsh-deps-detail dd { margin: 0; min-width: 0; }
    .dsh-deps-detail code { overflow-wrap: anywhere; font-family: var(--dsw-font-markdown-code-font-family, ui-monospace, SFMono-Regular, Consolas, monospace); }
    .dsh-deps-detail ul { margin: 0; padding-left: 18px; }
    .dsh-deps-detail a { color: var(--dsw-alias-link); overflow-wrap: anywhere; }
    .dsh-deps-updateclass { color: var(--dsw-alias-label-tertiary); }
    .dsh-deps-detailnote, .dsh-deps-detailreason { margin: 6px 0 0; color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 18px; }
    .dsh-deps-assess { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-top: 10px; }
    .dsh-deps-assess p { margin: 0; color: var(--dsw-alias-label-tertiary); }
    .dsh-deps-env { margin: 16px 0; }
    .dsh-deps-envhead { display: flex; align-items: baseline; gap: 8px; margin-bottom: 8px; }
    .dsh-deps-envhead h3 { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; }
    .dsh-deps-envhead span { color: var(--dsw-alias-label-tertiary); font-size: 11px; }
    .dsh-deps-envgrid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 6px; }
    .dsh-deps-envitem { border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-layer-1); }
    .dsh-deps-envtoggle { display: grid; grid-template-columns: minmax(0, 1fr) auto; grid-template-rows: auto auto; align-items: center; gap: 2px 8px; width: 100%; padding: 7px 9px; border: 0; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; }
    .dsh-deps-envmain { display: flex; align-items: center; gap: 6px; min-width: 0; }
    .dsh-deps-envsub { grid-column: 1 / -1; color: var(--dsw-alias-label-tertiary); font-size: 11px; line-height: 16px; overflow-wrap: anywhere; }
    .dsh-deps-envsub code { font-family: var(--dsw-font-markdown-code-font-family, ui-monospace, SFMono-Regular, Consolas, monospace); }
    .dsh-deps-envdetail { border-top: 1px solid var(--dsw-alias-border-l2); }
    .dsh-deps-state { display: flex; flex-direction: column; align-items: flex-start; gap: 8px; padding: 32px 0; }
    .dsh-deps-state p { margin: 0; }
    .dsh-deps-state-title { font-size: 14px; font-weight: 600; }
    .dsh-deps-state-hint { color: var(--dsw-alias-label-secondary); font-size: 13px; }
    .dsh-deps-banner { margin: 0 12px 8px; padding: 7px 9px; border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; }
    .dsh-deps-banner p { margin: 0 0 6px; }
    .dsh-deps-banner-quiet { color: var(--dsw-alias-label-tertiary); }
    .dsh-deps-banner-alert { border-color: var(--dsw-alias-state-warn-primary); color: var(--dsw-alias-state-warn-label); }
    .dsh-deps-prompt { margin: 0 12px 8px; border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-lg); background: var(--dsw-alias-bg-layer-1); padding: 8px 10px; }
    .dsh-deps-prompthead { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    .dsh-deps-prompthead h3 { margin: 0; font-size: 13px; }
    .dsh-deps-prompttext { margin: 8px 0 0; padding: 10px; border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font-family: var(--dsw-font-markdown-code-font-family, ui-monospace, SFMono-Regular, Consolas, monospace); font-size: 12px; line-height: 18px; overflow: auto; white-space: pre-wrap; }
    .dsh-deps-footer { position: sticky; bottom: 0; z-index: 1; display: flex; align-items: flex-end; justify-content: space-between; gap: 12px; padding: 10px 12px; border-top: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-1); }
    .dsh-deps-footermeta { min-width: 0; }
    .dsh-deps-footermeta p { margin: 0; }
    .dsh-deps-footercount { font-size: 13px; font-weight: 600; line-height: 20px; }
    .dsh-deps-footerreason, .dsh-deps-notice, .dsh-deps-footernote { margin-top: 2px; color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 18px; }
    .dsh-deps-footeractions { display: flex; align-items: center; gap: 8px; flex: none; }
    @container (width <= 560px) {
      .dsh-deps-head { flex-direction: column; }
      .dsh-deps-scroll { padding: 0 8px; }
      .dsh-deps-cell-used { display: none; }
      .dsh-deps-cell-version { width: 86px; }
      .dsh-deps-rowmeta { display: flex; grid-column: 2; grid-row: 2; align-items: center; gap: 6px; min-width: 0; margin-top: 2px; }
      .dsh-deps-pkg { display: none; }
      .dsh-deps-envgrid { grid-template-columns: minmax(0, 1fr); }
      .dsh-deps-footer { flex-direction: column; align-items: stretch; }
      .dsh-deps-footeractions { justify-content: flex-end; }
      .dsh-deps-banner, .dsh-deps-prompt { margin-left: 8px; margin-right: 8px; }
    }
    `;

    // packages/plugin-dependencies/src/client/store.ts
    function createDependenciesStore(request) {
      let state = { phase: "loading", data: null, error: null, checking: false };
      const listeners = /* @__PURE__ */ new Set();
      let inflight;
      let loaded = false;
      const update = (next) => {
        if (next.phase === state.phase && next.data === state.data && next.error === state.error && next.checking === state.checking) {
          return;
        }
        state = next;
        for (const listener of listeners) listener();
      };
      const run = (refresh) => {
        if (inflight !== void 0 && !refresh) return inflight;
        const before = state;
        if (before.data === null && before.phase !== "ready") {
          update({ ...before, phase: "loading", checking: true });
        } else {
          update({ ...before, checking: true, error: null });
        }
        const attempt = request(refresh).then((value) => {
          const decoded = decodeSnapshot(value);
          if (decoded === void 0) {
            update({
              phase: state.data === null ? "error" : "ready",
              data: state.data,
              error: "The check returned an unreadable result.",
              checking: false
            });
            return;
          }
          update({ phase: "ready", data: decoded, error: null, checking: false });
        }).catch((error) => {
          const message = error instanceof Error ? error.message : String(error);
          update({
            phase: state.data === null ? "error" : "ready",
            data: state.data,
            error: message,
            checking: false
          });
        }).finally(() => {
          inflight = void 0;
        });
        inflight = attempt;
        return attempt;
      };
      return {
        getSnapshot: () => state,
        subscribe(listener) {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
        load() {
          if (loaded) return Promise.resolve();
          loaded = true;
          return run(false);
        },
        refresh() {
          loaded = true;
          return run(true);
        }
      };
    }

    // packages/plugin-dependencies/src/client/index.tsx
    var import_jsx_runtime2 = require("react/jsx-runtime");
    var inject = ["sidebarRightTabs", "slots", "locale"];
    var DEPENDENCIES_ID = "@dsh-studio/plugin-dependencies/panel";
    var DEPENDENCIES_KIND = "dependencies";
    var ROOT_ADDRESS = "sidebar://dependencies";
    var LIST_PATH = "api/plugins/dsh-studio-dependencies/list";
    var NS = "dsh-studio-dependencies";
    var EN = {
      title: "Dependencies",
      purpose: "Every third-party upstream this setup pins, and the newest release upstream publishes.",
      "guide.title": "Dependencies",
      "guide.description": "Upstream pins, the newest release, and the Environment that runs this setup.",
      "meta.noCheck": "No check has run in this application run.",
      "meta.checked": "Checked {time}",
      "meta.updateOne": "1 update",
      "meta.updates": "{count} updates",
      "meta.uncheckedOne": "1 couldn't be checked",
      "meta.unchecked": "{count} couldn't be checked",
      "meta.previous": "Previous successful check: {time}",
      "action.check": "Check now",
      "action.checking": "Checking\u2026",
      "action.retry": "Retry check",
      "table.selectAll": "Select all updates",
      "table.name": "Dependency",
      "table.usedBy": "Used by",
      "table.current": "Current",
      "table.latest": "Latest",
      "group.updatesReady": "Updates available",
      "group.upToDate": "Up to date",
      "group.needsAttention": "Needs attention",
      "group.couldNotCheck": "Could not check",
      "state.current": "Current",
      "state.update": "Update",
      "state.decision": "Needs decision",
      "state.unpinned": "Not pinned",
      "state.installed": "Installed",
      "state.notInstalled": "Not installed",
      "state.needsAttention": "Needs attention",
      "state.couldNotCheck": "Couldn't check",
      "state.loading": "Checking the declared source for each row.",
      "state.loadingNext": "The first check runs automatically; no action is needed.",
      "state.rechecking": "Checking now. The rows below are from the last completed check; each row updates as the check finishes.",
      "state.partialOne": "Could not check 1 row. Retry when its source is reachable.",
      "state.partial": "Could not check {count} rows. Retry when their sources are reachable.",
      "state.error": "The dependency check could not run.",
      "state.empty": "No dependencies are recorded in this bundle.",
      "state.emptyNext": "The inventory is validated at release time; if this is unexpected, reinstall the bundle.",
      "state.degraded": "Every source could not be reached. The affected rows are unknown; retry the check.",
      "state.attemptFailed": "The latest attempt did not complete; affected rows report could not check.",
      "row.select": "Select {name} for the update prompt",
      "row.latestUnavailable": "Unavailable",
      "row.pre": "Pre",
      "row.preTitle": "The newest release is a prerelease because no stable release exists.",
      "row.assess": "Ask about the newer release",
      "presence.installed": "installed",
      "presence.installedAt": "installed at {path}",
      "presence.notInstalled": "not installed",
      "presence.unknown": "could not check",
      "reason.range": "reported in the Environment, not updated here",
      "reason.presence": "reported in the Environment, not selected",
      "reason.current": "it has no target",
      "reason.decision": "a decision is required before it can be selected",
      "reason.unknown": "the row could not be checked",
      "reason.unpinned": "no version is pinned",
      "reason.notInstalled": "the command is not installed",
      "reason.needsAttention": "the running runtime is outside the supported window",
      "reason.notSelectable": "its shape or state does not enter the prompt",
      "reason.noCheck": "Run the check first.",
      "reason.checking": "Wait for the check to finish.",
      "reason.noSelection": "Select at least one update.",
      "detail.result": "Check result",
      "detail.usedBy": "Used by",
      "detail.owner": "Pin owner",
      "detail.package": "Package or repository",
      "detail.presence": "Machine",
      "detail.refresh": "Refresh",
      "detail.refreshUnavailable": "No concrete command: the check produced no target.",
      "detail.followUp": "Then",
      "detail.release": "Release",
      "detail.risk": "Risk",
      "class.script": "script",
      "class.edit": "edit",
      "class.machine": "machine",
      "env.title": "Environment",
      "env.note": "reported, not updated \xB7 {count} missing",
      "env.running": "running {version}",
      "env.window": "window {range}",
      "env.presencePath": "presence \xB7 found at {path}",
      "env.presenceFound": "presence \xB7 found on this machine",
      "env.presenceAbsent": "presence \xB7 not found at the declared locations",
      "env.presenceUnknown": "presence \xB7 could not check the declared locations",
      "env.runtime": "runtime {version} \xB7 {source}",
      "env.runtimeManaged": "plugin-managed",
      "env.runtimeExternal": "external override",
      "env.runtimeWarning": "update warning",
      "prompt.title": "Prompt",
      "prompt.preview": "Preview prompt",
      "prompt.hide": "Hide prompt",
      "prompt.copy": "Copy",
      "prompt.empty": "Select at least one update to generate the prompt.",
      "footer.selected": "{selected} of {total} selected",
      "footer.note": "Nothing is installed from here.",
      "notice.copied": "The prompt was copied to the clipboard.",
      "notice.copyUnavailable": "The clipboard is not available in this host; select the prompt text and copy it.",
      "notice.assessUnavailable": "This release cannot be assessed: its version is not display-safe.",
      "notice.assessWritten": "The assessment request was added to the composer.",
      "handoff.added": "Prompt added to the composer \u2014 review and send it. Nothing was installed; the release still has to be installed before a row turns current."
    };
    function runningRuntimeVersion(ctx) {
      const modules = ctx.get("modules");
      const version = modules?.manifest?.release?.version;
      return typeof version === "string" && validVersionText(version) ? version : void 0;
    }
    function defaultRequest(ctx) {
      return async (refresh) => {
        const query = new URLSearchParams();
        if (refresh) query.set("refresh", "1");
        const runtime = runningRuntimeVersion(ctx);
        if (runtime !== void 0) query.set("dsh", runtime);
        const search = query.toString();
        const suffix = search === "" ? "" : `?${search}`;
        const response = await fetch(`${LIST_PATH}${suffix}`, {
          headers: { accept: "application/json" }
        });
        if (!response.ok) {
          throw new Error(`The dependency check failed (HTTP ${String(response.status)}).`);
        }
        return await response.json();
      };
    }
    function createTabBody(store, handoff, source, locale) {
      return function DependenciesTab(props) {
        const snapshot = (0, import_react2.useSyncExternalStore)(store.subscribe, store.getSnapshot);
        const availability = (0, import_react2.useSyncExternalStore)(source.subscribe, source.getSnapshot);
        const t = props.t ?? locale.bind(NS);
        return /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
          DependenciesView,
          {
            t,
            snapshot,
            availability,
            handoff,
            onCheck: () => {
              void store.refresh();
            }
          }
        );
      };
    }
    var PANEL_COMMAND_ID = "dependencies.panel";
    var PANEL_SERVICES = ["sidebarRightTabs", "slots", "locale", "sidebarRight", "shortcuts"];
    function activate(ctx, options = {}) {
      const store = createDependenciesStore(options.request ?? defaultRequest(ctx));
      void store.load();
      const registerPanel = (scope) => {
        const tabs = scope.get("sidebarRightTabs");
        const slots = scope.get("slots");
        const locale = scope.get("locale");
        const sidebarRight = scope.get("sidebarRight");
        const shortcuts = scope.get("shortcuts");
        if (tabs === void 0 || slots === void 0 || locale === void 0) return;
        scope.effect(() => locale.register(NS, "en", EN));
        const handoff = createHandoff(scope);
        const handoffSource = createHandoffSource(scope, handoff);
        scope.effect(() => () => {
          handoffSource.dispose();
        });
        const t = locale.bind(NS);
        if (sidebarRight !== void 0 && shortcuts !== void 0) {
          scope.effect(
            () => shortcuts.register({
              id: PANEL_COMMAND_ID,
              label: () => t("guide.title"),
              aliases: [t("title")],
              defaults: {},
              regions: ["page", "editable", "terminal"],
              modals: [],
              resolve: () => ({
                status: "handled",
                run: () => {
                  sidebarRight.openResource(ROOT_ADDRESS);
                }
              })
            })
          );
        }
        scope.effect(
          () => tabs.register({
            id: DEPENDENCIES_ID,
            kind: DEPENDENCIES_KIND,
            patterns: [ROOT_ADDRESS],
            priority: "extension",
            canOpen: (address) => address === ROOT_ADDRESS,
            title: () => t("title"),
            guide: [
              {
                id: "open",
                commandId: PANEL_COMMAND_ID,
                order: 10,
                title: () => t("guide.title"),
                description: () => t("guide.description")
              }
            ]
          })
        );
        const Body = createTabBody(store, handoff, handoffSource, locale);
        scope.effect(
          () => slots.inject(
            "sidebar.right.pane.tab",
            () => slots.register({ name: "sidebar.right.pane.tab", key: DEPENDENCIES_ID, locale: NS }, Body)
          )
        );
      };
      const ready = PANEL_SERVICES.every((service) => ctx.get(service) !== void 0);
      if (ready) {
        registerPanel(ctx);
        return;
      }
      if (typeof ctx.inject === "function") ctx.inject(PANEL_SERVICES, registerPanel);
    }
    function apply(ctx) {
      activate(ctx);
    }
    return module.exports;
  },
});
