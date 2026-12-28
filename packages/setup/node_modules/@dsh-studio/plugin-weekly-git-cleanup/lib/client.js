window.__ModuleLoader__.load({
  id: "@dsh-studio/plugin-weekly-git-cleanup",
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

    // packages/plugin-weekly-git-cleanup/src/client/index.tsx
    var index_exports = {};
    __export(index_exports, {
      EN: () => EN,
      NS: () => NS,
      ROW_CONFIG_KEYS: () => ROW_CONFIG_KEYS,
      RU: () => RU,
      WorktreeSettingsPage: () => WorktreeSettingsPage,
      apply: () => apply,
      inject: () => inject
    });
    module.exports = __toCommonJS(index_exports);
    var import_react = require("react");

    // packages/plugin-weekly-git-cleanup/src/client/settings.ts
    var DEFAULT_FORCE_WORKTREE_DAYS = 28;
    var MIN_FORCE_WORKTREE_DAYS = 1;
    var MAX_FORCE_WORKTREE_DAYS = 365;
    function isRecord(value) {
      return typeof value === "object" && value !== null && !Array.isArray(value);
    }
    function draftFromValues(value) {
      const record = isRecord(value) ? value : {};
      const days = record.forceWorktreeDays;
      return {
        forceWorktreeDays: typeof days === "number" && Number.isInteger(days) ? String(days) : String(DEFAULT_FORCE_WORKTREE_DAYS)
      };
    }
    function parseForceWorktreeDays(draft) {
      const text = draft.forceWorktreeDays.trim();
      if (!/^\d+$/.test(text)) return void 0;
      const value = Number(text);
      return Number.isSafeInteger(value) && value >= MIN_FORCE_WORKTREE_DAYS && value <= MAX_FORCE_WORKTREE_DAYS ? value : void 0;
    }
    function buildWorktreeSettingsOps(draft) {
      const value = parseForceWorktreeDays(draft);
      if (value === void 0) return { ok: false };
      return { ok: true, ops: [{ op: "set", path: ["forceWorktreeDays"], value }] };
    }
    function sameWorktreeSettingsDraft(left, right) {
      return left.forceWorktreeDays === right.forceWorktreeDays;
    }

    // packages/plugin-weekly-git-cleanup/src/client/index.tsx
    var import_jsx_runtime = require("react/jsx-runtime");
    var inject = ["slots", "locale"];
    var NS = "dsh-studio-weekly-git-cleanup-settings";
    var ROW_CONFIG_KEYS = [
      "@dsh-studio/setup#dsh-studio-weekly-git-cleanup",
      "@dsh-studio/plugin-weekly-git-cleanup#dsh-studio-weekly-git-cleanup"
    ];
    var EN = {
      summary: "Force-delete old linked worktrees after a configurable number of idle days.",
      intro: "Stale ordinary linked worktrees older than this threshold are force-removed by the weekly Git cleanup task, including dirty or ignored files and unmerged checkouts. Their branches are handled separately and unmerged branches stay for your review.",
      days: "Force-delete worktrees after (days)",
      daysHint: `Whole days from ${MIN_FORCE_WORKTREE_DAYS} to ${MAX_FORCE_WORKTREE_DAYS}. Default 28 days (4 weeks).`,
      save: "Save",
      saving: "Saving\u2026",
      discard: "Discard",
      saved: "Saved. The weekly task prompt now uses this threshold.",
      saveFailed: "The Host refused the change. Check the value and try again.",
      unavailable: "The configuration form is not available. Reload the page and try again.",
      loading: "Loading settings\u2026",
      readOnly: "The profile is read-only; this setting cannot be changed here.",
      note: "Protected checkouts (primary, locked, active, nested, `.agents/worktrees/`) remain protected.",
      errorDays: `Enter a whole number from ${MIN_FORCE_WORKTREE_DAYS} to ${MAX_FORCE_WORKTREE_DAYS}.`
    };
    var RU = {
      summary: "\u041F\u0440\u0438\u043D\u0443\u0434\u0438\u0442\u0435\u043B\u044C\u043D\u043E \u0443\u0434\u0430\u043B\u044F\u0442\u044C \u0441\u0442\u0430\u0440\u044B\u0435 linked worktrees \u043F\u043E\u0441\u043B\u0435 \u043D\u0430\u0441\u0442\u0440\u0430\u0438\u0432\u0430\u0435\u043C\u043E\u0433\u043E \u0447\u0438\u0441\u043B\u0430 \u0434\u043D\u0435\u0439 \u0431\u0435\u0437 \u0430\u043A\u0442\u0438\u0432\u043D\u043E\u0441\u0442\u0438.",
      intro: "\u041E\u0431\u044B\u0447\u043D\u044B\u0435 linked worktrees \u0441\u0442\u0430\u0440\u0448\u0435 \u044D\u0442\u043E\u0433\u043E \u043F\u043E\u0440\u043E\u0433\u0430 \u0435\u0436\u0435\u043D\u0435\u0434\u0435\u043B\u044C\u043D\u0430\u044F \u0437\u0430\u0434\u0430\u0447\u0430 \u043F\u0440\u0438\u043D\u0443\u0434\u0438\u0442\u0435\u043B\u044C\u043D\u043E \u0443\u0434\u0430\u043B\u044F\u0435\u0442, \u0432\u043A\u043B\u044E\u0447\u0430\u044F \u0433\u0440\u044F\u0437\u043D\u044B\u0435 \u0438\u043B\u0438 ignored-\u0444\u0430\u0439\u043B\u044B \u0438 \u043D\u0435\u0437\u0430\u043C\u0435\u0440\u0436\u0435\u043D\u043D\u044B\u0435 checkout. \u0412\u0435\u0442\u043A\u0438 \u043E\u0431\u0440\u0430\u0431\u0430\u0442\u044B\u0432\u0430\u044E\u0442\u0441\u044F \u043E\u0442\u0434\u0435\u043B\u044C\u043D\u043E, \u043D\u0435\u0437\u0430\u043C\u0435\u0440\u0436\u0435\u043D\u043D\u044B\u0435 \u0432\u0435\u0442\u043A\u0438 \u043E\u0441\u0442\u0430\u044E\u0442\u0441\u044F \u0432\u0430\u043C \u043D\u0430 \u0440\u0435\u0448\u0435\u043D\u0438\u0435.",
      days: "\u041F\u0440\u0438\u043D\u0443\u0434\u0438\u0442\u0435\u043B\u044C\u043D\u043E \u0443\u0434\u0430\u043B\u044F\u0442\u044C worktrees \u0441\u0442\u0430\u0440\u0448\u0435 (\u0434\u043D\u0435\u0439)",
      daysHint: `\u0426\u0435\u043B\u043E\u0435 \u0447\u0438\u0441\u043B\u043E \u0434\u043D\u0435\u0439 \u043E\u0442 ${MIN_FORCE_WORKTREE_DAYS} \u0434\u043E ${MAX_FORCE_WORKTREE_DAYS}. \u041F\u043E \u0443\u043C\u043E\u043B\u0447\u0430\u043D\u0438\u044E 28 \u0434\u043D\u0435\u0439 (4 \u043D\u0435\u0434\u0435\u043B\u0438).`,
      save: "\u0421\u043E\u0445\u0440\u0430\u043D\u0438\u0442\u044C",
      saving: "\u0421\u043E\u0445\u0440\u0430\u043D\u0435\u043D\u0438\u0435\u2026",
      discard: "\u0421\u0431\u0440\u043E\u0441\u0438\u0442\u044C",
      saved: "\u0421\u043E\u0445\u0440\u0430\u043D\u0435\u043D\u043E. \u041F\u0440\u043E\u043C\u043F\u0442 \u0435\u0436\u0435\u043D\u0435\u0434\u0435\u043B\u044C\u043D\u043E\u0439 \u0437\u0430\u0434\u0430\u0447\u0438 \u0442\u0435\u043F\u0435\u0440\u044C \u0438\u0441\u043F\u043E\u043B\u044C\u0437\u0443\u0435\u0442 \u044D\u0442\u043E\u0442 \u043F\u043E\u0440\u043E\u0433.",
      saveFailed: "Host \u043E\u0442\u043A\u043B\u043E\u043D\u0438\u043B \u0438\u0437\u043C\u0435\u043D\u0435\u043D\u0438\u0435. \u041F\u0440\u043E\u0432\u0435\u0440\u044C\u0442\u0435 \u0437\u043D\u0430\u0447\u0435\u043D\u0438\u0435 \u0438 \u043F\u043E\u043F\u0440\u043E\u0431\u0443\u0439\u0442\u0435 \u0441\u043D\u043E\u0432\u0430.",
      unavailable: "\u0424\u043E\u0440\u043C\u0430 \u043D\u0430\u0441\u0442\u0440\u043E\u0435\u043A \u043D\u0435\u0434\u043E\u0441\u0442\u0443\u043F\u043D\u0430. \u041E\u0431\u043D\u043E\u0432\u0438\u0442\u0435 \u0441\u0442\u0440\u0430\u043D\u0438\u0446\u0443 \u0438 \u043F\u043E\u043F\u0440\u043E\u0431\u0443\u0439\u0442\u0435 \u0441\u043D\u043E\u0432\u0430.",
      loading: "\u0417\u0430\u0433\u0440\u0443\u0437\u043A\u0430 \u043D\u0430\u0441\u0442\u0440\u043E\u0435\u043A\u2026",
      readOnly: "\u041F\u0440\u043E\u0444\u0438\u043B\u044C \u0434\u043E\u0441\u0442\u0443\u043F\u0435\u043D \u0442\u043E\u043B\u044C\u043A\u043E \u0434\u043B\u044F \u0447\u0442\u0435\u043D\u0438\u044F; \u0438\u0437\u043C\u0435\u043D\u0438\u0442\u044C \u043D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0443 \u0437\u0434\u0435\u0441\u044C \u043D\u0435\u043B\u044C\u0437\u044F.",
      note: "\u0417\u0430\u0449\u0438\u0449\u0451\u043D\u043D\u044B\u0435 checkout (\u043E\u0441\u043D\u043E\u0432\u043D\u043E\u0439, locked, \u0430\u043A\u0442\u0438\u0432\u043D\u044B\u0439, \u0432\u043B\u043E\u0436\u0435\u043D\u043D\u044B\u0439, `.agents/worktrees/`) \u043E\u0441\u0442\u0430\u044E\u0442\u0441\u044F \u0437\u0430\u0449\u0438\u0449\u0451\u043D\u043D\u044B\u043C\u0438.",
      errorDays: `\u0412\u0432\u0435\u0434\u0438\u0442\u0435 \u0446\u0435\u043B\u043E\u0435 \u0447\u0438\u0441\u043B\u043E \u043E\u0442 ${MIN_FORCE_WORKTREE_DAYS} \u0434\u043E ${MAX_FORCE_WORKTREE_DAYS}.`
    };
    var CSS = `
    .dsh-weekly-git-cleanup-settings { display: flex; flex-direction: column; gap: 18px; max-width: 720px; color: var(--dsw-alias-label-primary); font-size: 13px; }
    .dsh-weekly-git-cleanup-settings__intro { margin: 0; color: var(--dsw-alias-label-secondary); line-height: 1.5; }
    .dsh-weekly-git-cleanup-settings__field { display: flex; flex-direction: column; gap: 6px; }
    .dsh-weekly-git-cleanup-settings__label { color: var(--dsw-alias-label-primary); font-weight: 600; }
    .dsh-weekly-git-cleanup-settings__hint { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.45; }
    .dsh-weekly-git-cleanup-settings__input { box-sizing: border-box; width: 100%; min-height: 36px; padding: 7px 10px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font: inherit; outline: none; }
    .dsh-weekly-git-cleanup-settings__input:focus { border-color: var(--dsw-alias-brand-primary); box-shadow: 0 0 0 1px var(--dsw-alias-brand-primary); }
    .dsh-weekly-git-cleanup-settings__input[aria-invalid="true"] { border-color: var(--dsw-alias-state-error-primary); }
    .dsh-weekly-git-cleanup-settings__input:disabled { opacity: .6; cursor: not-allowed; }
    .dsh-weekly-git-cleanup-settings__error { margin: 0; color: var(--dsw-alias-state-error-primary); font-size: 12px; }
    .dsh-weekly-git-cleanup-settings__note { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; }
    .dsh-weekly-git-cleanup-settings__ok { margin: 0; color: var(--dsw-alias-state-success-primary); font-size: 12px; }
    .dsh-weekly-git-cleanup-settings__actions { display: flex; align-items: center; gap: 8px; padding-top: 2px; }
    .dsh-weekly-git-cleanup-settings__button { min-height: 32px; padding: 6px 14px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); font: inherit; cursor: pointer; }
    .dsh-weekly-git-cleanup-settings__button:disabled { opacity: .5; cursor: not-allowed; }
    .dsh-weekly-git-cleanup-settings__button--primary { border-color: transparent; background: var(--dsw-alias-label-primary); color: var(--dsw-alias-bg-base); }
    .dsh-weekly-git-cleanup-settings__button:hover:not(:disabled) { filter: brightness(1.08); }
    `;
    var fallbackTranslate = (key) => EN[key] ?? key;
    function WorktreeSettingsPage(props) {
      const t = props.t ?? fallbackTranslate;
      const form = props.form;
      const state = form?.state;
      const stableRevision = state?.revision;
      const stableStatus = state?.status;
      const [draft, setDraft] = (0, import_react.useState)(() => draftFromValues(state?.value));
      const [invalid, setInvalid] = (0, import_react.useState)(false);
      const [saving, setSaving] = (0, import_react.useState)(false);
      const [saved, setSaved] = (0, import_react.useState)(false);
      const [failed, setFailed] = (0, import_react.useState)(false);
      const lastRevision = (0, import_react.useRef)(/* @__PURE__ */ Symbol("initial"));
      const id = (0, import_react.useId)();
      (0, import_react.useEffect)(() => {
        if (lastRevision.current === stableRevision) return;
        lastRevision.current = stableRevision;
        setDraft(draftFromValues(state?.value));
        setInvalid(false);
      }, [stableRevision, stableStatus]);
      if (props.view === "summary") return t("summary");
      if (form === void 0 || state === void 0 || form.mutate === void 0) {
        return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-weekly-git-cleanup-settings", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("style", { children: CSS }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-weekly-git-cleanup-settings__note", role: "status", children: t("unavailable") })
        ] });
      }
      if (stableStatus === "loading") {
        return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-weekly-git-cleanup-settings", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("style", { children: CSS }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-weekly-git-cleanup-settings__note", role: "status", children: t("loading") })
        ] });
      }
      if (stableStatus === "unavailable") {
        return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-weekly-git-cleanup-settings", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("style", { children: CSS }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-weekly-git-cleanup-settings__note", role: "status", children: t("unavailable") })
        ] });
      }
      const writable = state.writable !== false;
      const initialDraft = draftFromValues(state.value);
      const dirty = !sameWorktreeSettingsDraft(draft, initialDraft);
      const disabled = saving || !writable;
      const inputId = `${id}-forceWorktreeDays`;
      const save = async () => {
        const built = buildWorktreeSettingsOps(draft);
        if (!built.ok) {
          setInvalid(true);
          setSaved(false);
          setFailed(false);
          return;
        }
        setInvalid(false);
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
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-weekly-git-cleanup-settings", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("style", { children: CSS }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-weekly-git-cleanup-settings__intro", children: t("intro") }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-weekly-git-cleanup-settings__field", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("label", { className: "dsh-weekly-git-cleanup-settings__label", htmlFor: inputId, children: t("days") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "input",
            {
              id: inputId,
              className: "dsh-weekly-git-cleanup-settings__input",
              type: "text",
              inputMode: "numeric",
              spellCheck: false,
              value: draft.forceWorktreeDays,
              disabled,
              "aria-invalid": invalid,
              "aria-describedby": `${inputId}-hint`,
              onChange: (event) => {
                setDraft({ forceWorktreeDays: event.target.value });
                setInvalid(false);
                setSaved(false);
                setFailed(false);
              }
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { id: `${inputId}-hint`, className: "dsh-weekly-git-cleanup-settings__hint", children: t("daysHint") }),
          invalid ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-weekly-git-cleanup-settings__error", role: "alert", children: t("errorDays") }) : null
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-weekly-git-cleanup-settings__note", children: t("note") }),
        !writable ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-weekly-git-cleanup-settings__note", role: "status", children: t("readOnly") }) : null,
        saved ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-weekly-git-cleanup-settings__ok", role: "status", children: t("saved") }) : null,
        failed ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-weekly-git-cleanup-settings__error", role: "alert", children: t("saveFailed") }) : null,
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-weekly-git-cleanup-settings__actions", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "button",
            {
              type: "button",
              className: "dsh-weekly-git-cleanup-settings__button dsh-weekly-git-cleanup-settings__button--primary",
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
              className: "dsh-weekly-git-cleanup-settings__button",
              disabled: disabled || !dirty,
              onClick: () => {
                setDraft(initialDraft);
                setInvalid(false);
                setSaved(false);
                setFailed(false);
              },
              children: t("discard")
            }
          )
        ] })
      ] });
    }
    function apply(ctx) {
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
              (props) => WorktreeSettingsPage(props)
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
