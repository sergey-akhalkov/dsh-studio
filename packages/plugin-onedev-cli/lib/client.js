window.__ModuleLoader__.load({
  id: "@dsh-studio/plugin-onedev-cli",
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

    // packages/plugin-onedev-cli/src/client/index.tsx
    var index_exports = {};
    __export(index_exports, {
      EN: () => EN,
      NS: () => NS,
      ROW_CONFIG_KEYS: () => ROW_CONFIG_KEYS,
      RU: () => RU,
      TodSettingsPage: () => TodSettingsPage,
      apply: () => apply,
      inject: () => inject
    });
    module.exports = __toCommonJS(index_exports);
    var import_react = require("react");

    // packages/plugin-onedev-cli/src/host/shared.ts
    var ONEDEV_TOKEN_PATH = "/plugins/dsh-studio-onedev-cli/token";
    function isValidTodAccessToken(value) {
      return value !== "" && !/[\s\0]/u.test(value);
    }

    // packages/plugin-onedev-cli/src/client/settings.ts
    function isRecord(value) {
      return typeof value === "object" && value !== null && !Array.isArray(value);
    }
    function draftFromValues(value) {
      const record = isRecord(value) ? value : {};
      return {
        serverUrl: typeof record.serverUrl === "string" ? record.serverUrl : "",
        accessToken: "",
        trustCertsFile: typeof record.trustCertsFile === "string" ? record.trustCertsFile : ""
      };
    }
    function validServerOrigin(value) {
      try {
        const url = new URL(value);
        if (url.protocol !== "http:" && url.protocol !== "https:") return false;
        if (url.username !== "" || url.password !== "") return false;
        return (url.pathname === "" || url.pathname === "/") && url.search === "" && url.hash === "";
      } catch {
        return false;
      }
    }
    function validateTodSettings(draft) {
      const errors = {};
      const serverUrl = draft.serverUrl.trim();
      if (serverUrl !== "" && !validServerOrigin(serverUrl)) errors.serverUrl = true;
      if (draft.accessToken !== "" && !isValidTodAccessToken(draft.accessToken))
        errors.accessToken = true;
      const trustCertsFile = draft.trustCertsFile.trim();
      if (trustCertsFile !== "" && /[\0\r\n]/u.test(trustCertsFile)) errors.trustCertsFile = true;
      return errors;
    }
    function buildTodSettingsOps(draft, initial = draftFromValues({})) {
      const errors = validateTodSettings(draft);
      if (Object.keys(errors).length > 0) return { ok: false, errors };
      const ops = [];
      const serverUrl = draft.serverUrl.trim();
      if (serverUrl !== initial.serverUrl.trim()) {
        if (serverUrl === "") ops.push({ op: "unset", path: ["serverUrl"] });
        else ops.push({ op: "set", path: ["serverUrl"], value: serverUrl });
      }
      const trustCertsFile = draft.trustCertsFile.trim();
      if (trustCertsFile !== initial.trustCertsFile.trim()) {
        if (trustCertsFile === "") ops.push({ op: "unset", path: ["trustCertsFile"] });
        else ops.push({ op: "set", path: ["trustCertsFile"], value: trustCertsFile });
      }
      return { ok: true, ops };
    }
    function sameTodSettingsDraft(left, right) {
      return left.serverUrl.trim() === right.serverUrl.trim() && left.accessToken === right.accessToken && left.trustCertsFile.trim() === right.trustCertsFile.trim();
    }

    // packages/plugin-onedev-cli/src/client/index.tsx
    var import_jsx_runtime = require("react/jsx-runtime");
    var inject = ["slots", "locale"];
    var NS = "dsh-studio-onedev-cli-settings";
    var ROW_CONFIG_KEYS = [
      "@dsh-studio/setup#dsh-studio-onedev-cli",
      "@dsh-studio/plugin-onedev-cli#dsh-studio-onedev-cli"
    ];
    var EN = {
      summary: "OneDev server URL, personal access token, and optional trust-certs file path.",
      intro: "Connection settings for OneDev CLI tools. Saved values apply to subsequent tod calls without restarting the plugin.",
      precedence: "Blank fields fall back to the tod config file at ~/.config/tod/config. Saved fields override it; ambient ONEDEV_* variables are still ignored.",
      server: "OneDev server URL",
      serverHint: "An http:// or https:// origin, for example https://onedev.example.com. Leave blank to use the tod config file.",
      serverPlaceholder: "https://onedev.example.com",
      token: "Personal access token",
      tokenHint: "Write-only: leave blank to keep the current token, or enter a new one to replace it. It is stored in the DSH credentials store.",
      tokenPlaceholder: "Leave blank to keep the current token",
      tokenStatusLoading: "Checking the DSH credentials store\u2026",
      tokenStored: "A token is stored in the DSH credentials store.",
      tokenMissing: "No token is stored in the DSH credentials store yet.",
      tokenStatusUnavailable: "Token storage status is unavailable.",
      trustCerts: "Trust certificates file",
      trustCertsHint: "Optional path on the Host to a PEM file for a private CA or self-signed server certificate. Leave blank to use the tod config file.",
      trustCertsPlaceholder: "Optional PEM certificate file path",
      save: "Save",
      saving: "Saving\u2026",
      discard: "Discard",
      saved: "Saved. Subsequent OneDev CLI calls use the new settings.",
      saveFailed: "The Host refused the change or the settings changed elsewhere. Review the values and try again.",
      tokenSaveFailed: "The server settings were saved if changed, but the DSH credentials store did not save the token. Try Save again.",
      unavailable: "The configuration form is not available. Reload the page and try again.",
      loading: "Loading settings\u2026",
      readOnly: "The profile is read-only; these settings cannot be changed here.",
      note: "Saving applies the new settings to later OneDev CLI calls. The token is stored in the DSH credentials store; server URL and trust-certs path stay in profile settings. An invalid saved token must be replaced here; terminal configuration updates only the fallback file.",
      "error.serverUrl": "Enter an http(s) origin without credentials, a path, query, or fragment.",
      "error.accessToken": "A token cannot contain spaces, line breaks, or control characters.",
      "error.trustCertsFile": "The trust-certs path cannot contain line breaks or NUL characters."
    };
    var RU = {
      summary: "URL \u0441\u0435\u0440\u0432\u0435\u0440\u0430 OneDev, \u043F\u0435\u0440\u0441\u043E\u043D\u0430\u043B\u044C\u043D\u044B\u0439 \u0442\u043E\u043A\u0435\u043D \u0434\u043E\u0441\u0442\u0443\u043F\u0430 \u0438 \u043D\u0435\u043E\u0431\u044F\u0437\u0430\u0442\u0435\u043B\u044C\u043D\u044B\u0439 \u043F\u0443\u0442\u044C \u043A trust-certs \u0444\u0430\u0439\u043B\u0443.",
      intro: "\u041D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0438 \u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u0438\u044F \u0434\u043B\u044F \u0438\u043D\u0441\u0442\u0440\u0443\u043C\u0435\u043D\u0442\u043E\u0432 OneDev CLI. \u0421\u043E\u0445\u0440\u0430\u043D\u0451\u043D\u043D\u044B\u0435 \u0437\u043D\u0430\u0447\u0435\u043D\u0438\u044F \u043F\u0440\u0438\u043C\u0435\u043D\u044F\u044E\u0442\u0441\u044F \u043A \u0441\u043B\u0435\u0434\u0443\u044E\u0449\u0438\u043C \u0432\u044B\u0437\u043E\u0432\u0430\u043C tod \u0431\u0435\u0437 \u043F\u0435\u0440\u0435\u0437\u0430\u043F\u0443\u0441\u043A\u0430 \u043F\u043B\u0430\u0433\u0438\u043D\u0430.",
      precedence: "\u041F\u0443\u0441\u0442\u044B\u0435 \u043F\u043E\u043B\u044F \u0438\u0441\u043F\u043E\u043B\u044C\u0437\u0443\u044E\u0442 fallback \u0438\u0437 \u0444\u0430\u0439\u043B\u0430 ~/.config/tod/config. \u0421\u043E\u0445\u0440\u0430\u043D\u0451\u043D\u043D\u044B\u0435 \u043F\u043E\u043B\u044F \u043F\u0435\u0440\u0435\u043A\u0440\u044B\u0432\u0430\u044E\u0442 \u0435\u0433\u043E; \u043F\u0435\u0440\u0435\u043C\u0435\u043D\u043D\u044B\u0435 ONEDEV_* \u0438\u0437 \u043E\u043A\u0440\u0443\u0436\u0435\u043D\u0438\u044F \u043F\u043E-\u043F\u0440\u0435\u0436\u043D\u0435\u043C\u0443 \u0438\u0433\u043D\u043E\u0440\u0438\u0440\u0443\u044E\u0442\u0441\u044F.",
      server: "URL \u0441\u0435\u0440\u0432\u0435\u0440\u0430 OneDev",
      serverHint: "Origin \u0441 http:// \u0438\u043B\u0438 https://, \u043D\u0430\u043F\u0440\u0438\u043C\u0435\u0440 https://onedev.example.com. \u041E\u0441\u0442\u0430\u0432\u044C\u0442\u0435 \u043F\u0443\u0441\u0442\u044B\u043C, \u0447\u0442\u043E\u0431\u044B \u0438\u0441\u043F\u043E\u043B\u044C\u0437\u043E\u0432\u0430\u0442\u044C \u0444\u0430\u0439\u043B \u043A\u043E\u043D\u0444\u0438\u0433\u0443\u0440\u0430\u0446\u0438\u0438 tod.",
      serverPlaceholder: "https://onedev.example.com",
      token: "\u041F\u0435\u0440\u0441\u043E\u043D\u0430\u043B\u044C\u043D\u044B\u0439 \u0442\u043E\u043A\u0435\u043D \u0434\u043E\u0441\u0442\u0443\u043F\u0430",
      tokenHint: "\u0422\u043E\u043B\u044C\u043A\u043E \u0434\u043B\u044F \u0437\u0430\u043F\u0438\u0441\u0438: \u043E\u0441\u0442\u0430\u0432\u044C\u0442\u0435 \u043F\u0443\u0441\u0442\u044B\u043C, \u0447\u0442\u043E\u0431\u044B \u0441\u043E\u0445\u0440\u0430\u043D\u0438\u0442\u044C \u0442\u0435\u043A\u0443\u0449\u0438\u0439 \u0442\u043E\u043A\u0435\u043D, \u0438\u043B\u0438 \u0432\u0432\u0435\u0434\u0438\u0442\u0435 \u043D\u043E\u0432\u044B\u0439, \u0447\u0442\u043E\u0431\u044B \u0437\u0430\u043C\u0435\u043D\u0438\u0442\u044C \u0435\u0433\u043E. \u0425\u0440\u0430\u043D\u0438\u0442\u0441\u044F \u0432 \u0445\u0440\u0430\u043D\u0438\u043B\u0438\u0449\u0435 \u0443\u0447\u0451\u0442\u043D\u044B\u0445 \u0434\u0430\u043D\u043D\u044B\u0445 DSH.",
      tokenPlaceholder: "\u041E\u0441\u0442\u0430\u0432\u044C\u0442\u0435 \u043F\u0443\u0441\u0442\u044B\u043C, \u0447\u0442\u043E\u0431\u044B \u0441\u043E\u0445\u0440\u0430\u043D\u0438\u0442\u044C \u0442\u0435\u043A\u0443\u0449\u0438\u0439 \u0442\u043E\u043A\u0435\u043D",
      tokenStatusLoading: "\u041F\u0440\u043E\u0432\u0435\u0440\u043A\u0430 \u0445\u0440\u0430\u043D\u0438\u043B\u0438\u0449\u0430 \u0443\u0447\u0451\u0442\u043D\u044B\u0445 \u0434\u0430\u043D\u043D\u044B\u0445 DSH\u2026",
      tokenStored: "\u0422\u043E\u043A\u0435\u043D \u0441\u043E\u0445\u0440\u0430\u043D\u0451\u043D \u0432 \u0445\u0440\u0430\u043D\u0438\u043B\u0438\u0449\u0435 \u0443\u0447\u0451\u0442\u043D\u044B\u0445 \u0434\u0430\u043D\u043D\u044B\u0445 DSH.",
      tokenMissing: "\u0412 \u0445\u0440\u0430\u043D\u0438\u043B\u0438\u0449\u0435 \u0443\u0447\u0451\u0442\u043D\u044B\u0445 \u0434\u0430\u043D\u043D\u044B\u0445 DSH \u0442\u043E\u043A\u0435\u043D\u0430 \u043F\u043E\u043A\u0430 \u043D\u0435\u0442.",
      tokenStatusUnavailable: "\u0421\u0442\u0430\u0442\u0443\u0441 \u0445\u0440\u0430\u043D\u0438\u043B\u0438\u0449\u0430 \u0442\u043E\u043A\u0435\u043D\u0430 \u043D\u0435\u0434\u043E\u0441\u0442\u0443\u043F\u0435\u043D.",
      trustCerts: "\u0424\u0430\u0439\u043B \u0434\u043E\u0432\u0435\u0440\u0435\u043D\u043D\u044B\u0445 \u0441\u0435\u0440\u0442\u0438\u0444\u0438\u043A\u0430\u0442\u043E\u0432",
      trustCertsHint: "\u041D\u0435\u043E\u0431\u044F\u0437\u0430\u0442\u0435\u043B\u044C\u043D\u044B\u0439 \u043F\u0443\u0442\u044C \u043D\u0430 Host \u043A PEM-\u0444\u0430\u0439\u043B\u0443 \u0434\u043B\u044F \u043F\u0440\u0438\u0432\u0430\u0442\u043D\u043E\u0433\u043E CA \u0438\u043B\u0438 \u0441\u0430\u043C\u043E\u043F\u043E\u0434\u043F\u0438\u0441\u0430\u043D\u043D\u043E\u0433\u043E \u0441\u0435\u0440\u0442\u0438\u0444\u0438\u043A\u0430\u0442\u0430 \u0441\u0435\u0440\u0432\u0435\u0440\u0430. \u041E\u0441\u0442\u0430\u0432\u044C\u0442\u0435 \u043F\u0443\u0441\u0442\u044B\u043C, \u0447\u0442\u043E\u0431\u044B \u0438\u0441\u043F\u043E\u043B\u044C\u0437\u043E\u0432\u0430\u0442\u044C \u0444\u0430\u0439\u043B \u043A\u043E\u043D\u0444\u0438\u0433\u0443\u0440\u0430\u0446\u0438\u0438 tod.",
      trustCertsPlaceholder: "\u041D\u0435\u043E\u0431\u044F\u0437\u0430\u0442\u0435\u043B\u044C\u043D\u044B\u0439 \u043F\u0443\u0442\u044C \u043A PEM-\u0444\u0430\u0439\u043B\u0443",
      save: "\u0421\u043E\u0445\u0440\u0430\u043D\u0438\u0442\u044C",
      saving: "\u0421\u043E\u0445\u0440\u0430\u043D\u0435\u043D\u0438\u0435\u2026",
      discard: "\u0421\u0431\u0440\u043E\u0441\u0438\u0442\u044C",
      saved: "\u0421\u043E\u0445\u0440\u0430\u043D\u0435\u043D\u043E. \u0421\u043B\u0435\u0434\u0443\u044E\u0449\u0438\u0435 \u0432\u044B\u0437\u043E\u0432\u044B OneDev CLI \u0438\u0441\u043F\u043E\u043B\u044C\u0437\u0443\u044E\u0442 \u043D\u043E\u0432\u044B\u0435 \u043D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0438.",
      saveFailed: "Host \u043E\u0442\u043A\u043B\u043E\u043D\u0438\u043B \u0438\u0437\u043C\u0435\u043D\u0435\u043D\u0438\u0435 \u0438\u043B\u0438 \u043D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0438 \u0438\u0437\u043C\u0435\u043D\u0438\u043B\u0438\u0441\u044C \u0432 \u0434\u0440\u0443\u0433\u043E\u043C \u043C\u0435\u0441\u0442\u0435. \u041F\u0440\u043E\u0432\u0435\u0440\u044C\u0442\u0435 \u0437\u043D\u0430\u0447\u0435\u043D\u0438\u044F \u0438 \u043F\u043E\u043F\u0440\u043E\u0431\u0443\u0439\u0442\u0435 \u0441\u043D\u043E\u0432\u0430.",
      tokenSaveFailed: "\u041D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0438 \u0441\u0435\u0440\u0432\u0435\u0440\u0430 \u0441\u043E\u0445\u0440\u0430\u043D\u0435\u043D\u044B (\u0435\u0441\u043B\u0438 \u043C\u0435\u043D\u044F\u043B\u0438\u0441\u044C), \u043D\u043E \u0445\u0440\u0430\u043D\u0438\u043B\u0438\u0449\u0435 \u0443\u0447\u0451\u0442\u043D\u044B\u0445 \u0434\u0430\u043D\u043D\u044B\u0445 DSH \u043D\u0435 \u0441\u043E\u0445\u0440\u0430\u043D\u0438\u043B\u043E \u0442\u043E\u043A\u0435\u043D. \u041D\u0430\u0436\u043C\u0438\u0442\u0435 \xAB\u0421\u043E\u0445\u0440\u0430\u043D\u0438\u0442\u044C\xBB \u0435\u0449\u0451 \u0440\u0430\u0437.",
      unavailable: "\u0424\u043E\u0440\u043C\u0430 \u043D\u0430\u0441\u0442\u0440\u043E\u0435\u043A \u043D\u0435\u0434\u043E\u0441\u0442\u0443\u043F\u043D\u0430. \u041E\u0431\u043D\u043E\u0432\u0438\u0442\u0435 \u0441\u0442\u0440\u0430\u043D\u0438\u0446\u0443 \u0438 \u043F\u043E\u043F\u0440\u043E\u0431\u0443\u0439\u0442\u0435 \u0441\u043D\u043E\u0432\u0430.",
      loading: "\u0417\u0430\u0433\u0440\u0443\u0437\u043A\u0430 \u043D\u0430\u0441\u0442\u0440\u043E\u0435\u043A\u2026",
      readOnly: "\u041F\u0440\u043E\u0444\u0438\u043B\u044C \u0434\u043E\u0441\u0442\u0443\u043F\u0435\u043D \u0442\u043E\u043B\u044C\u043A\u043E \u0434\u043B\u044F \u0447\u0442\u0435\u043D\u0438\u044F; \u0438\u0437\u043C\u0435\u043D\u0438\u0442\u044C \u043D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0438 \u0437\u0434\u0435\u0441\u044C \u043D\u0435\u043B\u044C\u0437\u044F.",
      note: "\u0421\u043E\u0445\u0440\u0430\u043D\u0435\u043D\u0438\u0435 \u043F\u0440\u0438\u043C\u0435\u043D\u044F\u0435\u0442 \u043D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0438 \u043A \u043F\u043E\u0441\u043B\u0435\u0434\u0443\u044E\u0449\u0438\u043C \u0432\u044B\u0437\u043E\u0432\u0430\u043C OneDev CLI. \u0422\u043E\u043A\u0435\u043D \u0445\u0440\u0430\u043D\u0438\u0442\u0441\u044F \u0432 \u0445\u0440\u0430\u043D\u0438\u043B\u0438\u0449\u0435 \u0443\u0447\u0451\u0442\u043D\u044B\u0445 \u0434\u0430\u043D\u043D\u044B\u0445 DSH; URL \u0441\u0435\u0440\u0432\u0435\u0440\u0430 \u0438 \u043F\u0443\u0442\u044C trust-certs \u043E\u0441\u0442\u0430\u044E\u0442\u0441\u044F \u0432 \u043D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0430\u0445 \u043F\u0440\u043E\u0444\u0438\u043B\u044F. \u041D\u0435\u0432\u0435\u0440\u043D\u044B\u0439 \u0441\u043E\u0445\u0440\u0430\u043D\u0451\u043D\u043D\u044B\u0439 \u0442\u043E\u043A\u0435\u043D \u043D\u0443\u0436\u043D\u043E \u0437\u0430\u043C\u0435\u043D\u0438\u0442\u044C \u0437\u0434\u0435\u0441\u044C; \u043D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0430 \u0432 \u0442\u0435\u0440\u043C\u0438\u043D\u0430\u043B\u0435 \u043E\u0431\u043D\u043E\u0432\u043B\u044F\u0435\u0442 \u0442\u043E\u043B\u044C\u043A\u043E fallback-\u0444\u0430\u0439\u043B.",
      "error.serverUrl": "\u0423\u043A\u0430\u0436\u0438\u0442\u0435 origin http(s) \u0431\u0435\u0437 \u0443\u0447\u0451\u0442\u043D\u044B\u0445 \u0434\u0430\u043D\u043D\u044B\u0445, \u043F\u0443\u0442\u0438, query \u0438 fragment.",
      "error.accessToken": "\u0422\u043E\u043A\u0435\u043D \u043D\u0435 \u043C\u043E\u0436\u0435\u0442 \u0441\u043E\u0434\u0435\u0440\u0436\u0430\u0442\u044C \u043F\u0440\u043E\u0431\u0435\u043B\u044B, \u043F\u0435\u0440\u0435\u043D\u043E\u0441\u044B \u0441\u0442\u0440\u043E\u043A \u0438\u043B\u0438 \u0443\u043F\u0440\u0430\u0432\u043B\u044F\u044E\u0449\u0438\u0435 \u0441\u0438\u043C\u0432\u043E\u043B\u044B.",
      "error.trustCertsFile": "\u041F\u0443\u0442\u044C \u043A trust-certs \u043D\u0435 \u043C\u043E\u0436\u0435\u0442 \u0441\u043E\u0434\u0435\u0440\u0436\u0430\u0442\u044C \u043F\u0435\u0440\u0435\u043D\u043E\u0441\u044B \u0441\u0442\u0440\u043E\u043A \u0438\u043B\u0438 NUL-\u0441\u0438\u043C\u0432\u043E\u043B\u044B."
    };
    var CSS = `
    .dsh-onedev-settings { display: flex; flex-direction: column; gap: 18px; max-width: 720px; color: var(--dsw-alias-label-primary); font-size: 13px; }
    .dsh-onedev-settings__intro { margin: 0; color: var(--dsw-alias-label-secondary); line-height: 1.5; }
    .dsh-onedev-settings__field { display: flex; flex-direction: column; gap: 6px; }
    .dsh-onedev-settings__label { color: var(--dsw-alias-label-primary); font-weight: 600; }
    .dsh-onedev-settings__hint { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.45; }
    .dsh-onedev-settings__input { box-sizing: border-box; width: 100%; min-height: 36px; padding: 7px 10px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font: inherit; outline: none; }
    .dsh-onedev-settings__input:focus { border-color: var(--dsw-alias-brand-primary); box-shadow: 0 0 0 1px var(--dsw-alias-brand-primary); }
    .dsh-onedev-settings__input[aria-invalid="true"] { border-color: var(--dsw-alias-state-error-primary); }
    .dsh-onedev-settings__input:disabled { opacity: .6; cursor: not-allowed; }
    .dsh-onedev-settings__error { margin: 0; color: var(--dsw-alias-state-error-primary); font-size: 12px; }
    .dsh-onedev-settings__note { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; }
    .dsh-onedev-settings__ok { margin: 0; color: var(--dsw-alias-state-success-primary); font-size: 12px; }
    .dsh-onedev-settings__actions { display: flex; align-items: center; gap: 8px; padding-top: 2px; }
    .dsh-onedev-settings__button { min-height: 32px; padding: 6px 14px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); font: inherit; cursor: pointer; }
    .dsh-onedev-settings__button:disabled { opacity: .5; cursor: not-allowed; }
    .dsh-onedev-settings__button--primary { border-color: transparent; background: var(--dsw-alias-label-primary); color: var(--dsw-alias-bg-base); }
    .dsh-onedev-settings__button:hover:not(:disabled) { filter: brightness(1.08); }
    `;
    var fallbackTranslate = (key) => EN[key] ?? key;
    function FieldError({
      field,
      errors,
      t
    }) {
      if (errors[field] !== true) return null;
      return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-onedev-settings__error", role: "alert", children: t(`error.${field}`) });
    }
    function TodSettingsPage(props) {
      const t = props.t ?? fallbackTranslate;
      const form = props.form;
      const state = form?.state;
      const stableRevision = state?.revision;
      const stableStatus = state?.status;
      const [formState, setFormState] = (0, import_react.useState)(() => {
        const initial = draftFromValues(state?.value);
        return {
          draft: initial,
          base: initial,
          ...state?.revision === void 0 ? {} : { revision: state.revision }
        };
      });
      const [errors, setErrors] = (0, import_react.useState)({});
      const [saving, setSaving] = (0, import_react.useState)(false);
      const [saved, setSaved] = (0, import_react.useState)(false);
      const [failed, setFailed] = (0, import_react.useState)(false);
      const [tokenFailed, setTokenFailed] = (0, import_react.useState)(false);
      const [tokenStatus, setTokenStatus] = (0, import_react.useState)("loading");
      const id = (0, import_react.useId)();
      const latestRevision = (0, import_react.useRef)(stableRevision);
      latestRevision.current = stableRevision;
      (0, import_react.useEffect)(() => {
        setFormState((previous) => {
          if (stableRevision === previous.revision) return previous;
          const nextBase = draftFromValues(state?.value);
          if (sameTodSettingsDraft(previous.draft, previous.base)) {
            return {
              draft: nextBase,
              base: nextBase,
              ...stableRevision === void 0 ? {} : { revision: stableRevision }
            };
          }
          return { ...previous, base: nextBase };
        });
      }, [stableRevision, stableStatus]);
      (0, import_react.useEffect)(() => {
        let active = true;
        fetch(ONEDEV_TOKEN_PATH, {
          headers: { accept: "application/json" },
          credentials: "same-origin"
        }).then(async (response) => {
          if (!response.ok) throw new Error("token status unavailable");
          const body = await response.json();
          if (!active) return;
          setTokenStatus(
            body.configured === true ? "configured" : body.writable === false ? "unavailable" : "missing"
          );
        }).catch(() => {
          if (active) setTokenStatus("unavailable");
        });
        return () => {
          active = false;
        };
      }, []);
      if (props.view === "summary") return t("summary");
      if (form === void 0 || state === void 0 || form.mutate === void 0) {
        return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-onedev-settings", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("style", { children: CSS }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-onedev-settings__note", role: "status", children: t("unavailable") })
        ] });
      }
      if (stableStatus === "loading") {
        return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-onedev-settings", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("style", { children: CSS }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-onedev-settings__note", role: "status", children: t("loading") })
        ] });
      }
      if (stableStatus === "unavailable") {
        return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-onedev-settings", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("style", { children: CSS }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-onedev-settings__note", role: "status", children: t("unavailable") })
        ] });
      }
      const writable = state.writable !== false;
      const dirty = !sameTodSettingsDraft(formState.draft, formState.base);
      const built = buildTodSettingsOps(formState.draft, formState.base);
      const shownErrors = built.ok ? errors : built.errors;
      const disabled = saving || !writable;
      const updateDraft = (field, value) => {
        setFormState((previous) => ({ ...previous, draft: { ...previous.draft, [field]: value } }));
        setErrors((current) => {
          if (current[field] === void 0) return current;
          const next = { ...current };
          delete next[field];
          return next;
        });
        setSaved(false);
        setFailed(false);
        setTokenFailed(false);
      };
      const discard = () => {
        const base = draftFromValues(state.value);
        setFormState({
          draft: base,
          base,
          ...stableRevision === void 0 ? {} : { revision: stableRevision }
        });
        setErrors({});
        setSaved(false);
        setFailed(false);
        setTokenFailed(false);
      };
      const save = async () => {
        const tokenDraft = formState.draft.accessToken;
        if (!built.ok || built.ops.length === 0 && tokenDraft === "") return;
        setErrors({});
        setSaving(true);
        setSaved(false);
        setFailed(false);
        setTokenFailed(false);
        let tokenPhase = false;
        try {
          if (built.ops.length > 0) {
            const accepted = await form.mutate?.(built.ops, formState.revision);
            if (accepted !== true) {
              setFailed(true);
              return;
            }
            setFormState((previous) => {
              const base = { ...previous.draft, accessToken: "" };
              const revision = latestRevision.current ?? previous.revision;
              return {
                ...previous,
                base,
                ...revision === void 0 ? {} : { revision }
              };
            });
          }
          if (tokenDraft !== "") {
            tokenPhase = true;
            const response = await fetch(ONEDEV_TOKEN_PATH, {
              method: "POST",
              credentials: "same-origin",
              headers: { "content-type": "application/json", accept: "application/json" },
              body: JSON.stringify({ token: tokenDraft })
            });
            if (!response.ok) {
              setFailed(true);
              setTokenFailed(true);
              return;
            }
            setTokenStatus("configured");
            setFormState((previous) => {
              const committed = { ...previous.draft, accessToken: "" };
              const revision = latestRevision.current ?? previous.revision;
              return {
                draft: committed,
                base: committed,
                ...revision === void 0 ? {} : { revision }
              };
            });
          }
          setSaved(true);
        } catch {
          setFailed(true);
          setTokenFailed(tokenPhase);
        } finally {
          setSaving(false);
        }
      };
      const fieldId = (field) => `${id}-${field}`;
      const errorField = (field) => shownErrors[field] === true;
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-onedev-settings", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("style", { children: CSS }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-onedev-settings__intro", children: t("intro") }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-onedev-settings__hint", children: t("precedence") }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-onedev-settings__field", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("label", { className: "dsh-onedev-settings__label", htmlFor: fieldId("serverUrl"), children: t("server") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "input",
            {
              id: fieldId("serverUrl"),
              className: "dsh-onedev-settings__input",
              type: "url",
              autoComplete: "off",
              spellCheck: false,
              value: formState.draft.serverUrl,
              placeholder: t("serverPlaceholder"),
              disabled,
              "aria-invalid": errorField("serverUrl"),
              "aria-describedby": `${fieldId("serverUrl")}-hint`,
              onChange: (event) => updateDraft("serverUrl", event.target.value)
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { id: `${fieldId("serverUrl")}-hint`, className: "dsh-onedev-settings__hint", children: t("serverHint") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(FieldError, { field: "serverUrl", errors: shownErrors, t })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-onedev-settings__field", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("label", { className: "dsh-onedev-settings__label", htmlFor: fieldId("accessToken"), children: t("token") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "input",
            {
              id: fieldId("accessToken"),
              className: "dsh-onedev-settings__input",
              type: "password",
              autoComplete: "new-password",
              spellCheck: false,
              value: formState.draft.accessToken,
              placeholder: t("tokenPlaceholder"),
              disabled,
              "aria-invalid": errorField("accessToken"),
              "aria-describedby": `${fieldId("accessToken")}-hint`,
              onChange: (event) => updateDraft("accessToken", event.target.value)
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { id: `${fieldId("accessToken")}-hint`, className: "dsh-onedev-settings__hint", children: t("tokenHint") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-onedev-settings__note", role: "status", children: tokenStatus === "loading" ? t("tokenStatusLoading") : tokenStatus === "configured" ? t("tokenStored") : tokenStatus === "missing" ? t("tokenMissing") : t("tokenStatusUnavailable") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(FieldError, { field: "accessToken", errors: shownErrors, t })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-onedev-settings__field", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("label", { className: "dsh-onedev-settings__label", htmlFor: fieldId("trustCertsFile"), children: t("trustCerts") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "input",
            {
              id: fieldId("trustCertsFile"),
              className: "dsh-onedev-settings__input",
              type: "text",
              autoComplete: "off",
              spellCheck: false,
              value: formState.draft.trustCertsFile,
              placeholder: t("trustCertsPlaceholder"),
              disabled,
              "aria-invalid": errorField("trustCertsFile"),
              "aria-describedby": `${fieldId("trustCertsFile")}-hint`,
              onChange: (event) => updateDraft("trustCertsFile", event.target.value)
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { id: `${fieldId("trustCertsFile")}-hint`, className: "dsh-onedev-settings__hint", children: t("trustCertsHint") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(FieldError, { field: "trustCertsFile", errors: shownErrors, t })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-onedev-settings__note", children: t("note") }),
        !writable ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-onedev-settings__note", role: "status", children: t("readOnly") }) : null,
        saved ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-onedev-settings__ok", role: "status", children: t("saved") }) : null,
        failed ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-onedev-settings__error", role: "alert", children: tokenFailed ? t("tokenSaveFailed") : t("saveFailed") }) : null,
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-onedev-settings__actions", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "button",
            {
              type: "button",
              className: "dsh-onedev-settings__button dsh-onedev-settings__button--primary",
              disabled: disabled || !dirty || !built.ok,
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
              className: "dsh-onedev-settings__button",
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
              (props) => TodSettingsPage(props)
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
