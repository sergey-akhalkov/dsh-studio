window.__ModuleLoader__.load({
  id: "@dsh-studio/plugin-telegram",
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

    // packages/plugin-telegram/src/client/index.tsx
    var index_exports = {};
    __export(index_exports, {
      EN: () => EN,
      NS: () => NS,
      ROW_CONFIG_KEYS: () => ROW_CONFIG_KEYS,
      RU: () => RU,
      TelegramSettingsPage: () => TelegramSettingsPage,
      apply: () => apply,
      inject: () => inject
    });
    module.exports = __toCommonJS(index_exports);
    var import_react = require("react");

    // packages/plugin-telegram/src/client/settings.ts
    function isRecord(value) {
      return typeof value === "object" && value !== null && !Array.isArray(value);
    }
    function draftFromValues(value) {
      const record = isRecord(value) ? value : {};
      return {
        token: "",
        ownerId: typeof record.ownerId === "number" && Number.isSafeInteger(record.ownerId) ? String(record.ownerId) : "",
        chatId: typeof record.chatId === "number" && Number.isSafeInteger(record.chatId) ? String(record.chatId) : "",
        instanceId: typeof record.instanceId === "string" ? record.instanceId : ""
      };
    }
    function validateTelegramSettings(draft) {
      const errors = {};
      const token = draft.token.trim();
      if (token !== "" && /\s/.test(token)) errors.token = true;
      const owner = draft.ownerId.trim();
      const ownerNumber = Number(owner);
      if (!/^[1-9]\d*$/.test(owner) || !Number.isSafeInteger(ownerNumber) || ownerNumber <= 0) {
        errors.ownerId = true;
      }
      const chat = draft.chatId.trim();
      const chatNumber = Number(chat);
      if (!/^-?\d+$/.test(chat) || !Number.isSafeInteger(chatNumber) || chatNumber === 0) {
        errors.chatId = true;
      }
      const instance = draft.instanceId.trim();
      if (instance !== "" && !/^[A-Za-z0-9._-]{1,64}$/.test(instance)) {
        errors.instanceId = true;
      }
      return errors;
    }
    function buildTelegramSettingsOps(draft) {
      const errors = validateTelegramSettings(draft);
      if (Object.keys(errors).length > 0) return { ok: false, errors };
      const ops = [];
      const token = draft.token.trim();
      if (token !== "") ops.push({ op: "set", path: ["token"], value: token });
      ops.push({ op: "set", path: ["ownerId"], value: Number(draft.ownerId.trim()) });
      ops.push({ op: "set", path: ["chatId"], value: Number(draft.chatId.trim()) });
      const instance = draft.instanceId.trim();
      if (instance === "") ops.push({ op: "unset", path: ["instanceId"] });
      else ops.push({ op: "set", path: ["instanceId"], value: instance });
      return { ok: true, ops };
    }
    function sameTelegramSettingsDraft(left, right) {
      return left.token === right.token && left.ownerId === right.ownerId && left.chatId === right.chatId && left.instanceId === right.instanceId;
    }

    // packages/plugin-telegram/src/client/index.tsx
    var import_jsx_runtime = require("react/jsx-runtime");
    var inject = ["slots", "locale"];
    var NS = "dsh-studio-telegram-settings";
    var ROW_CONFIG_KEYS = [
      "@dsh-studio/setup#dsh-studio-telegram",
      "@dsh-studio/plugin-telegram#dsh-studio-telegram"
    ];
    var EN = {
      summary: "Bot token, owner ID, chat ID, and optional instance ID for the Telegram bridge and LAN mesh.",
      intro: "These are the Telegram settings for automatic LAN mesh. Leave the token empty on a PC that should only be discovered and added from another Hub.",
      addPcHint: "To add another PC, enable this plugin there without a bot token. The configured Hub will offer that PC in the Telegram chat for approval.",
      token: "Bot token",
      tokenHint: "From @BotFather. The token is write-only here: leave it blank to keep the existing token, or enter a new one to replace it.",
      tokenPlaceholder: "Leave blank to keep the current token",
      owner: "Owner ID",
      ownerHint: "Numeric Telegram user id of the only human member of the private group.",
      chat: "Chat ID",
      chatHint: "Numeric id of the private forum group (negative for a supergroup).",
      instance: "Instance ID",
      instanceHint: 'Optional node name: letters, digits, ".", "_" or "-". Leave blank to use the computer name.',
      instancePlaceholder: "Defaults to the computer name",
      save: "Save",
      saving: "Saving\u2026",
      discard: "Discard",
      saved: "Saved. The Telegram plugin restarted with the new settings.",
      saveFailed: "The Host refused the change. Check the values and that the profile is writable.",
      unavailable: "The configuration form is not available. Reload the page and try again.",
      loading: "Loading settings\u2026",
      readOnly: "The profile is read-only; these settings cannot be changed here.",
      restartNote: "Saving restarts the Telegram plugin so the new configuration takes effect.",
      "error.token": "A bot token cannot contain spaces or line breaks.",
      "error.ownerId": "Owner ID must be a positive integer.",
      "error.chatId": "Chat ID must be a non-zero integer (negative for a supergroup).",
      "error.instanceId": 'Instance ID must be 1\u201364 letters, digits, ".", "_" or "-".'
    };
    var RU = {
      summary: "\u0422\u043E\u043A\u0435\u043D \u0431\u043E\u0442\u0430, Owner ID, Chat ID \u0438 \u043D\u0435\u043E\u0431\u044F\u0437\u0430\u0442\u0435\u043B\u044C\u043D\u044B\u0439 Instance ID \u0434\u043B\u044F Telegram \u0438 LAN mesh.",
      intro: "\u042D\u0442\u043E \u043D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0438 Telegram \u0434\u043B\u044F \u0430\u0432\u0442\u043E\u043C\u0430\u0442\u0438\u0447\u0435\u0441\u043A\u043E\u0433\u043E LAN mesh. \u041E\u0441\u0442\u0430\u0432\u044C\u0442\u0435 \u0442\u043E\u043A\u0435\u043D \u043F\u0443\u0441\u0442\u044B\u043C \u043D\u0430 \u041F\u041A, \u043A\u043E\u0442\u043E\u0440\u044B\u0439 \u0434\u043E\u043B\u0436\u0435\u043D \u0442\u043E\u043B\u044C\u043A\u043E \u043D\u0430\u0439\u0442\u0438\u0441\u044C \u0432 LAN \u0438 \u0431\u044B\u0442\u044C \u0434\u043E\u0431\u0430\u0432\u043B\u0435\u043D\u043D\u044B\u043C \u0441 \u0434\u0440\u0443\u0433\u043E\u0433\u043E Hub.",
      addPcHint: "\u0427\u0442\u043E\u0431\u044B \u0434\u043E\u0431\u0430\u0432\u0438\u0442\u044C \u0434\u0440\u0443\u0433\u043E\u0439 \u041F\u041A, \u0432\u043A\u043B\u044E\u0447\u0438\u0442\u0435 \u0442\u0430\u043C \u043F\u043B\u0430\u0433\u0438\u043D \u0431\u0435\u0437 \u0442\u043E\u043A\u0435\u043D\u0430. \u041D\u0430\u0441\u0442\u0440\u043E\u0435\u043D\u043D\u044B\u0439 Hub \u043F\u0440\u0435\u0434\u043B\u043E\u0436\u0438\u0442 \u044D\u0442\u043E\u0442 \u041F\u041A \u0432 Telegram-\u0447\u0430\u0442\u0435 \u0434\u043B\u044F \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u044F.",
      token: "\u0422\u043E\u043A\u0435\u043D \u0431\u043E\u0442\u0430",
      tokenHint: "\u0418\u0437 @BotFather. \u0422\u043E\u043A\u0435\u043D \u0434\u043E\u0441\u0442\u0443\u043F\u0435\u043D \u0442\u043E\u043B\u044C\u043A\u043E \u0434\u043B\u044F \u0437\u0430\u043F\u0438\u0441\u0438: \u043E\u0441\u0442\u0430\u0432\u044C\u0442\u0435 \u043F\u043E\u043B\u0435 \u043F\u0443\u0441\u0442\u044B\u043C, \u0447\u0442\u043E\u0431\u044B \u0441\u043E\u0445\u0440\u0430\u043D\u0438\u0442\u044C \u0442\u0435\u043A\u0443\u0449\u0438\u0439 \u0442\u043E\u043A\u0435\u043D, \u0438\u043B\u0438 \u0432\u0432\u0435\u0434\u0438\u0442\u0435 \u043D\u043E\u0432\u044B\u0439, \u0447\u0442\u043E\u0431\u044B \u0437\u0430\u043C\u0435\u043D\u0438\u0442\u044C \u0435\u0433\u043E.",
      tokenPlaceholder: "\u041E\u0441\u0442\u0430\u0432\u044C\u0442\u0435 \u043F\u0443\u0441\u0442\u044B\u043C, \u0447\u0442\u043E\u0431\u044B \u0441\u043E\u0445\u0440\u0430\u043D\u0438\u0442\u044C \u0442\u0435\u043A\u0443\u0449\u0438\u0439 \u0442\u043E\u043A\u0435\u043D",
      owner: "Owner ID",
      ownerHint: "\u0427\u0438\u0441\u043B\u043E\u0432\u043E\u0439 Telegram ID \u0432\u043B\u0430\u0434\u0435\u043B\u044C\u0446\u0430 \u2014 \u0435\u0434\u0438\u043D\u0441\u0442\u0432\u0435\u043D\u043D\u043E\u0433\u043E \u0447\u0435\u043B\u043E\u0432\u0435\u043A\u0430 \u0432 \u043F\u0440\u0438\u0432\u0430\u0442\u043D\u043E\u0439 \u0433\u0440\u0443\u043F\u043F\u0435.",
      chat: "Chat ID",
      chatHint: "\u0427\u0438\u0441\u043B\u043E\u0432\u043E\u0439 ID \u043F\u0440\u0438\u0432\u0430\u0442\u043D\u043E\u0439 forum-\u0433\u0440\u0443\u043F\u043F\u044B (\u043E\u0442\u0440\u0438\u0446\u0430\u0442\u0435\u043B\u044C\u043D\u044B\u0439 \u0434\u043B\u044F \u0441\u0443\u043F\u0435\u0440\u0433\u0440\u0443\u043F\u043F\u044B).",
      instance: "Instance ID",
      instanceHint: '\u041D\u0435\u043E\u0431\u044F\u0437\u0430\u0442\u0435\u043B\u044C\u043D\u043E\u0435 \u0438\u043C\u044F \u0443\u0437\u043B\u0430: \u0431\u0443\u043A\u0432\u044B, \u0446\u0438\u0444\u0440\u044B, ".", "_" \u0438\u043B\u0438 "-". \u041F\u0443\u0441\u0442\u043E \u2014 \u0438\u0441\u043F\u043E\u043B\u044C\u0437\u0443\u0435\u0442\u0441\u044F \u0438\u043C\u044F \u043A\u043E\u043C\u043F\u044C\u044E\u0442\u0435\u0440\u0430.',
      instancePlaceholder: "\u041F\u043E \u0443\u043C\u043E\u043B\u0447\u0430\u043D\u0438\u044E \u0438\u043C\u044F \u043A\u043E\u043C\u043F\u044C\u044E\u0442\u0435\u0440\u0430",
      save: "\u0421\u043E\u0445\u0440\u0430\u043D\u0438\u0442\u044C",
      saving: "\u0421\u043E\u0445\u0440\u0430\u043D\u0435\u043D\u0438\u0435\u2026",
      discard: "\u0421\u0431\u0440\u043E\u0441\u0438\u0442\u044C",
      saved: "\u0421\u043E\u0445\u0440\u0430\u043D\u0435\u043D\u043E. Telegram-\u043F\u043B\u0430\u0433\u0438\u043D \u043F\u0435\u0440\u0435\u0437\u0430\u043F\u0443\u0449\u0435\u043D \u0441 \u043D\u043E\u0432\u044B\u043C\u0438 \u043D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0430\u043C\u0438.",
      saveFailed: "Host \u043E\u0442\u043A\u043B\u043E\u043D\u0438\u043B \u0438\u0437\u043C\u0435\u043D\u0435\u043D\u0438\u0435. \u041F\u0440\u043E\u0432\u0435\u0440\u044C\u0442\u0435 \u0437\u043D\u0430\u0447\u0435\u043D\u0438\u044F \u0438 \u0434\u043E\u0441\u0442\u0443\u043F\u043D\u043E\u0441\u0442\u044C \u043F\u0440\u043E\u0444\u0438\u043B\u044F \u0434\u043B\u044F \u0437\u0430\u043F\u0438\u0441\u0438.",
      unavailable: "\u0424\u043E\u0440\u043C\u0430 \u043D\u0430\u0441\u0442\u0440\u043E\u0435\u043A \u043D\u0435\u0434\u043E\u0441\u0442\u0443\u043F\u043D\u0430. \u041E\u0431\u043D\u043E\u0432\u0438\u0442\u0435 \u0441\u0442\u0440\u0430\u043D\u0438\u0446\u0443 \u0438 \u043F\u043E\u043F\u0440\u043E\u0431\u0443\u0439\u0442\u0435 \u0441\u043D\u043E\u0432\u0430.",
      loading: "\u0417\u0430\u0433\u0440\u0443\u0437\u043A\u0430 \u043D\u0430\u0441\u0442\u0440\u043E\u0435\u043A\u2026",
      readOnly: "\u041F\u0440\u043E\u0444\u0438\u043B\u044C \u0434\u043E\u0441\u0442\u0443\u043F\u0435\u043D \u0442\u043E\u043B\u044C\u043A\u043E \u0434\u043B\u044F \u0447\u0442\u0435\u043D\u0438\u044F; \u0438\u0437\u043C\u0435\u043D\u0438\u0442\u044C \u043D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0438 \u0437\u0434\u0435\u0441\u044C \u043D\u0435\u043B\u044C\u0437\u044F.",
      restartNote: "\u041F\u043E\u0441\u043B\u0435 \u0441\u043E\u0445\u0440\u0430\u043D\u0435\u043D\u0438\u044F Telegram-\u043F\u043B\u0430\u0433\u0438\u043D \u043F\u0435\u0440\u0435\u0437\u0430\u043F\u0443\u0441\u0442\u0438\u0442\u0441\u044F, \u0447\u0442\u043E\u0431\u044B \u043F\u0440\u0438\u043C\u0435\u043D\u0438\u0442\u044C \u043D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0438.",
      "error.token": "\u0422\u043E\u043A\u0435\u043D \u0431\u043E\u0442\u0430 \u043D\u0435 \u043C\u043E\u0436\u0435\u0442 \u0441\u043E\u0434\u0435\u0440\u0436\u0430\u0442\u044C \u043F\u0440\u043E\u0431\u0435\u043B\u044B \u0438\u043B\u0438 \u043F\u0435\u0440\u0435\u043D\u043E\u0441\u044B \u0441\u0442\u0440\u043E\u043A.",
      "error.ownerId": "Owner ID \u0434\u043E\u043B\u0436\u0435\u043D \u0431\u044B\u0442\u044C \u043F\u043E\u043B\u043E\u0436\u0438\u0442\u0435\u043B\u044C\u043D\u044B\u043C \u0446\u0435\u043B\u044B\u043C \u0447\u0438\u0441\u043B\u043E\u043C.",
      "error.chatId": "Chat ID \u0434\u043E\u043B\u0436\u0435\u043D \u0431\u044B\u0442\u044C \u043D\u0435\u043D\u0443\u043B\u0435\u0432\u044B\u043C \u0446\u0435\u043B\u044B\u043C \u0447\u0438\u0441\u043B\u043E\u043C (\u043E\u0442\u0440\u0438\u0446\u0430\u0442\u0435\u043B\u044C\u043D\u044B\u043C \u0434\u043B\u044F \u0441\u0443\u043F\u0435\u0440\u0433\u0440\u0443\u043F\u043F\u044B).",
      "error.instanceId": 'Instance ID \u2014 \u043E\u0442 1 \u0434\u043E 64 \u0431\u0443\u043A\u0432, \u0446\u0438\u0444\u0440, ".", "_" \u0438\u043B\u0438 "-".'
    };
    var CSS = `
    .dsh-telegram-settings { display: flex; flex-direction: column; gap: 18px; max-width: 720px; color: var(--dsw-alias-label-primary); font-size: 13px; }
    .dsh-telegram-settings__intro { margin: 0; color: var(--dsw-alias-label-secondary); line-height: 1.5; }
    .dsh-telegram-settings__field { display: flex; flex-direction: column; gap: 6px; }
    .dsh-telegram-settings__label { color: var(--dsw-alias-label-primary); font-weight: 600; }
    .dsh-telegram-settings__hint { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.45; }
    .dsh-telegram-settings__input { box-sizing: border-box; width: 100%; min-height: 36px; padding: 7px 10px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font: inherit; outline: none; }
    .dsh-telegram-settings__input:focus { border-color: var(--dsw-alias-brand-primary); box-shadow: 0 0 0 1px var(--dsw-alias-brand-primary); }
    .dsh-telegram-settings__input[aria-invalid="true"] { border-color: var(--dsw-alias-state-error-primary); }
    .dsh-telegram-settings__input:disabled { opacity: .6; cursor: not-allowed; }
    .dsh-telegram-settings__error { margin: 0; color: var(--dsw-alias-state-error-primary); font-size: 12px; }
    .dsh-telegram-settings__note { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; }
    .dsh-telegram-settings__ok { margin: 0; color: var(--dsw-alias-state-success-primary); font-size: 12px; }
    .dsh-telegram-settings__actions { display: flex; align-items: center; gap: 8px; padding-top: 2px; }
    .dsh-telegram-settings__button { min-height: 32px; padding: 6px 14px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); font: inherit; cursor: pointer; }
    .dsh-telegram-settings__button:disabled { opacity: .5; cursor: not-allowed; }
    .dsh-telegram-settings__button--primary { border-color: transparent; background: var(--dsw-alias-label-primary); color: var(--dsw-alias-bg-base); }
    .dsh-telegram-settings__button:hover:not(:disabled) { filter: brightness(1.08); }
    `;
    var fallbackTranslate = (key) => EN[key] ?? key;
    function FieldError({
      field,
      errors,
      t
    }) {
      if (errors[field] !== true) return null;
      return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-telegram-settings__error", role: "alert", children: t(`error.${field}`) });
    }
    function TelegramSettingsPage(props) {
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
        return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-telegram-settings", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("style", { children: CSS }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-telegram-settings__note", role: "status", children: t("unavailable") })
        ] });
      }
      if (stableStatus === "loading") {
        return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-telegram-settings", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("style", { children: CSS }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-telegram-settings__note", role: "status", children: t("loading") })
        ] });
      }
      if (stableStatus === "unavailable") {
        return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-telegram-settings", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("style", { children: CSS }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-telegram-settings__note", role: "status", children: t("unavailable") })
        ] });
      }
      const writable = state.writable !== false;
      const initialDraft = draftFromValues(state.value);
      const dirty = !sameTelegramSettingsDraft(draft, initialDraft);
      const disabled = saving || !writable;
      const updateDraft = (field, value) => {
        setDraft((current) => ({ ...current, [field]: value }));
        setErrors((current) => {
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
        const built = buildTelegramSettingsOps(draft);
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
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-telegram-settings", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("style", { children: CSS }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-telegram-settings__intro", children: t("intro") }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-telegram-settings__hint", children: t("addPcHint") }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-telegram-settings__field", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("label", { className: "dsh-telegram-settings__label", htmlFor: fieldId("token"), children: t("token") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "input",
            {
              id: fieldId("token"),
              className: "dsh-telegram-settings__input",
              type: "password",
              autoComplete: "new-password",
              spellCheck: false,
              value: draft.token,
              placeholder: t("tokenPlaceholder"),
              disabled,
              "aria-invalid": errorField("token"),
              "aria-describedby": `${fieldId("token")}-hint`,
              onChange: (event) => updateDraft("token", event.target.value)
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { id: `${fieldId("token")}-hint`, className: "dsh-telegram-settings__hint", children: t("tokenHint") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(FieldError, { field: "token", errors, t })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-telegram-settings__field", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("label", { className: "dsh-telegram-settings__label", htmlFor: fieldId("ownerId"), children: t("owner") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "input",
            {
              id: fieldId("ownerId"),
              className: "dsh-telegram-settings__input",
              type: "text",
              inputMode: "numeric",
              spellCheck: false,
              value: draft.ownerId,
              disabled,
              "aria-invalid": errorField("ownerId"),
              "aria-describedby": `${fieldId("ownerId")}-hint`,
              onChange: (event) => updateDraft("ownerId", event.target.value)
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { id: `${fieldId("ownerId")}-hint`, className: "dsh-telegram-settings__hint", children: t("ownerHint") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(FieldError, { field: "ownerId", errors, t })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-telegram-settings__field", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("label", { className: "dsh-telegram-settings__label", htmlFor: fieldId("chatId"), children: t("chat") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "input",
            {
              id: fieldId("chatId"),
              className: "dsh-telegram-settings__input",
              type: "text",
              inputMode: "numeric",
              spellCheck: false,
              value: draft.chatId,
              disabled,
              "aria-invalid": errorField("chatId"),
              "aria-describedby": `${fieldId("chatId")}-hint`,
              onChange: (event) => updateDraft("chatId", event.target.value)
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { id: `${fieldId("chatId")}-hint`, className: "dsh-telegram-settings__hint", children: t("chatHint") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(FieldError, { field: "chatId", errors, t })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-telegram-settings__field", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("label", { className: "dsh-telegram-settings__label", htmlFor: fieldId("instanceId"), children: t("instance") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "input",
            {
              id: fieldId("instanceId"),
              className: "dsh-telegram-settings__input",
              type: "text",
              autoComplete: "off",
              spellCheck: false,
              maxLength: 64,
              value: draft.instanceId,
              placeholder: t("instancePlaceholder"),
              disabled,
              "aria-invalid": errorField("instanceId"),
              "aria-describedby": `${fieldId("instanceId")}-hint`,
              onChange: (event) => updateDraft("instanceId", event.target.value)
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { id: `${fieldId("instanceId")}-hint`, className: "dsh-telegram-settings__hint", children: t("instanceHint") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(FieldError, { field: "instanceId", errors, t })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-telegram-settings__note", children: t("restartNote") }),
        !writable ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-telegram-settings__note", role: "status", children: t("readOnly") }) : null,
        saved ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-telegram-settings__ok", role: "status", children: t("saved") }) : null,
        failed ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-telegram-settings__error", role: "alert", children: t("saveFailed") }) : null,
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-telegram-settings__actions", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "button",
            {
              type: "button",
              className: "dsh-telegram-settings__button dsh-telegram-settings__button--primary",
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
              className: "dsh-telegram-settings__button",
              disabled: disabled || !dirty,
              onClick: discard,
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
              (props) => TelegramSettingsPage(props)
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
