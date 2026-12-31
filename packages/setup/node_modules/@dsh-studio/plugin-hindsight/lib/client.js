window.__ModuleLoader__.load({
  id: "@dsh-studio/plugin-hindsight",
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

    // packages/plugin-hindsight/src/client/index.tsx
    var index_exports = {};
    __export(index_exports, {
      CLIENT_ROUTES: () => CLIENT_ROUTES,
      CSS: () => CSS,
      EN: () => EN,
      HindsightSettingsPage: () => HindsightSettingsPage,
      HindsightSettingsView: () => HindsightSettingsView,
      NS: () => NS,
      RU: () => RU,
      activate: () => activate,
      apply: () => apply,
      credentialLabel: () => credentialLabel,
      credentialsComplete: () => credentialsComplete,
      inject: () => inject,
      isHindsightApiError: () => isHindsightApiError,
      name: () => name,
      sameSettingsDraft: () => sameSettingsDraft,
      settingsDraftFromSaved: () => settingsDraftFromSaved,
      settingsFromDraft: () => settingsFromDraft,
      validateDraftAsSettings: () => validateDraftAsSettings,
      validateSettingsDraft: () => validateSettingsDraft
    });
    module.exports = __toCommonJS(index_exports);

    // packages/plugin-hindsight/src/client/api.ts
    var CLIENT_API_BASE = "/plugins/dsh-studio-hindsight";
    var CLIENT_ROUTES = Object.freeze({
      status: `${CLIENT_API_BASE}/status`,
      credentials: `${CLIENT_API_BASE}/credentials`,
      settings: `${CLIENT_API_BASE}/settings`,
      initialize: `${CLIENT_API_BASE}/initialize`,
      verifyRepository: `${CLIENT_API_BASE}/repository/verify`,
      backupLocal: `${CLIENT_API_BASE}/backup/now`,
      checkRemote: `${CLIENT_API_BASE}/check-remote`,
      retryRestore: `${CLIENT_API_BASE}/restore/retry`,
      ownerBegin: `${CLIENT_API_BASE}/owner/begin`,
      ownerStatus: `${CLIENT_API_BASE}/owner/status`,
      ownerCancel: `${CLIENT_API_BASE}/owner/cancel`,
      ownerConsume: `${CLIENT_API_BASE}/owner/consume`,
      ownerBrowserUnavailable: `${CLIENT_API_BASE}/owner/browser-unavailable`
    });
    var HindsightApiError = class extends Error {
      code;
      status;
      details;
      constructor(code, message, status, details) {
        super(message);
        this.name = "HindsightApiError";
        this.code = code;
        this.status = status;
        if (details !== void 0) this.details = details;
      }
    };
    function isRecord(value) {
      return typeof value === "object" && value !== null && !Array.isArray(value);
    }
    function createHindsightHostApi(fetchImpl = fetch) {
      const request = async (url, init) => {
        let response;
        try {
          response = await fetchImpl(url, {
            credentials: "same-origin",
            ...init,
            headers: {
              accept: "application/json",
              ...init?.body === void 0 ? {} : { "content-type": "application/json" },
              ...init?.headers ?? {}
            }
          });
        } catch {
          throw new HindsightApiError(
            "host-unreachable",
            "The Hindsight Host is unreachable. Check that the plugin is enabled and retry.",
            0
          );
        }
        let parsed;
        try {
          parsed = await response.json();
        } catch {
          parsed = void 0;
        }
        if (!response.ok || isRecord(parsed) && parsed.ok === false) {
          const error = isRecord(parsed) && isRecord(parsed.error) ? parsed.error : void 0;
          throw new HindsightApiError(
            typeof error?.code === "string" ? error.code : "host-error",
            typeof error?.message === "string" ? error.message : `Hindsight Host answered HTTP ${response.status}.`,
            response.status,
            isRecord(error?.details) ? error.details : void 0
          );
        }
        if (!isRecord(parsed)) {
          throw new HindsightApiError(
            "host-error",
            "Hindsight Host returned an invalid response.",
            response.status
          );
        }
        return parsed;
      };
      const bodyJson = (body) => ({
        method: "POST",
        body: JSON.stringify(body)
      });
      return {
        async getStatus() {
          return await request(CLIENT_ROUTES.status);
        },
        async getCredentials(input) {
          const query = input === void 0 ? "" : `?${new URLSearchParams({ url: input.url, branch: input.branch }).toString()}`;
          return await request(
            `${CLIENT_ROUTES.credentials}${query}`
          );
        },
        async verifyRepository(input) {
          return await request(CLIENT_ROUTES.verifyRepository, bodyJson(input));
        },
        async saveStandaloneSettings(input) {
          return await request(CLIENT_ROUTES.settings, bodyJson(input));
        },
        async writeStandaloneCredential(kind, value) {
          return await request(CLIENT_ROUTES.credentials, bodyJson({ kind, value }));
        },
        async beginOwner(input) {
          return await request(
            CLIENT_ROUTES.ownerBegin,
            bodyJson(input)
          );
        },
        async getOwnerStatus(requestId) {
          return await request(
            `${CLIENT_ROUTES.ownerStatus}?requestId=${encodeURIComponent(requestId)}`
          );
        },
        async cancelOwner(requestId) {
          return await request(
            CLIENT_ROUTES.ownerCancel,
            bodyJson({ requestId })
          );
        },
        async browserUnavailable(requestId, message) {
          return await request(
            CLIENT_ROUTES.ownerBrowserUnavailable,
            bodyJson({ requestId, ...message === void 0 ? {} : { message } })
          );
        },
        async consumeOwner(requestId, options = {}) {
          return await request(
            CLIENT_ROUTES.ownerConsume,
            bodyJson({
              requestId,
              ...options.value === void 0 ? {} : { value: options.value },
              ...options.operation === void 0 ? {} : { operation: options.operation }
            })
          );
        },
        async saveSettingsWithOwner(requestId) {
          return await request(CLIENT_ROUTES.settings, bodyJson({ requestId }));
        },
        async initializeWithOwner(requestId) {
          return await request(CLIENT_ROUTES.initialize, bodyJson({ requestId }));
        },
        async writeCredentialWithOwner(input) {
          return await request(
            CLIENT_ROUTES.credentials,
            bodyJson({ requestId: input.requestId, kind: input.kind, value: input.value })
          );
        },
        async recovery(action) {
          const path = action === "backup-local" ? CLIENT_ROUTES.backupLocal : action === "check-remote" ? CLIENT_ROUTES.checkRemote : CLIENT_ROUTES.retryRestore;
          const response = await request(path, bodyJson({}));
          const result = response.result;
          return isRecord(result) ? result : { ok: response.ok === true };
        }
      };
    }

    // packages/plugin-hindsight/src/client/locale.ts
    var NS = "dsh-studio-hindsight";
    var EN = {
      "Hindsight memory": "Hindsight memory",
      "Hindsight memory settings": "Hindsight memory settings",
      "Checking memory status\u2026": "Checking memory status\u2026",
      "Memory status is unavailable": "Memory status is unavailable",
      Retry: "Retry",
      "Local memory": "Local memory",
      "Local memory is ready": "Local memory is ready",
      "Standalone memory runs on this PC without a backup remote.": "Standalone memory runs on this PC without a backup remote.",
      "Not set up": "Not set up",
      "Cluster memory is ready": "Cluster memory is ready",
      "Set up cluster memory": "Set up cluster memory",
      "Open credentials": "Open credentials",
      "Back up now": "Back up now",
      Reconfigure: "Reconfigure",
      "Backup delayed": "Backup delayed",
      "PC-1 keeps serving memory": "PC-1 keeps serving memory",
      "Check remote now": "Check remote now",
      "Back up locally now": "Back up locally now",
      "Restore blocked": "Restore blocked",
      "Memory is not available": "Memory is not available",
      "No empty database was opened.": "No empty database was opened.",
      "Retry restore": "Retry restore",
      "Review settings": "Review settings",
      "Read-only": "Read-only",
      "Only the owner can change cluster memory settings.": "Only the owner can change cluster memory settings.",
      "Full backup contents": "Full backup contents",
      "Two-voter failover note": "Two-voter failover note",
      Repository: "Repository",
      "Repository URL": "Repository URL",
      "Repository URL must be a valid https://, ssh://git@ or git@host:path remote without credentials, query or fragment.": "Repository URL must be a valid https://, ssh://git@ or git@host:path remote without credentials, query or fragment.",
      "Repository branch": "Repository branch",
      "Branch name is invalid.": "Branch name is invalid.",
      "Backup schedule": "Backup schedule",
      "Every 5 minutes": "Every 5 minutes",
      "Every 15 minutes": "Every 15 minutes",
      "Every 60 minutes": "Every 60 minutes",
      Continue: "Continue",
      Back: "Back",
      Cancel: "Cancel",
      Credentials: "Credentials",
      "DeepSeek API key": "DeepSeek API key",
      "Git access": "Git access",
      Configured: "Configured",
      "Not configured": "Not configured",
      Unreadable: "Unreadable",
      Configure: "Configure",
      Replace: "Replace",
      Save: "Save",
      Close: "Close",
      "Continue is disabled until both credentials are configured.": "Continue is disabled until both credentials are configured.",
      Initialize: "Initialize",
      "Initialize memory": "Initialize memory",
      "Save changes": "Save changes",
      "Owner confirmation": "Owner confirmation",
      "Waiting for owner approval\u2026": "Waiting for owner approval\u2026",
      Approved: "Approved",
      "Owner confirmed. Starting memory\u2026": "Owner confirmed. Starting memory\u2026",
      "First start can take several minutes while the runtime is prepared and backed-up memory is restored. Keep this window open.": "First start can take several minutes while the runtime is prepared and backed-up memory is restored. Keep this window open.",
      "Open verification page": "Open verification page",
      "This request expires after two minutes.": "This request expires after two minutes.",
      "Cancel approval": "Cancel approval",
      "Try again": "Try again",
      "Owner denied this request. Nothing was changed.": "Owner denied this request. Nothing was changed.",
      "Owner confirmation was cancelled. Nothing was changed.": "Owner confirmation was cancelled. Nothing was changed.",
      "Owner confirmation expired. Start a new confirmation to try again.": "Owner confirmation expired. Start a new confirmation to try again.",
      "Credential value is required.": "Credential value is required.",
      "The credential was saved.": "The credential was saved.",
      "The credential store could not save the value. Request a new confirmation and try again.": "The credential store could not save the value. Request a new confirmation and try again.",
      "Settings saved.": "Settings saved.",
      "Memory initialized and verified.": "Memory initialized and verified.",
      "Memory was not initialized. Your draft was kept; review the cause and request a new confirmation.": "Memory was not initialized. Your draft was kept; review the cause and request a new confirmation.",
      "Local backup queued. It will publish when the remote is available.": "Local backup queued. It will publish when the remote is available.",
      "Remote check completed.": "Remote check completed.",
      "Restore retry completed.": "Restore retry completed.",
      "Remote check is running\u2026": "Remote check is running\u2026",
      "Local backup is queued\u2026": "Local backup is queued\u2026",
      "Restore retry is running\u2026": "Restore retry is running\u2026",
      "Settings could not be saved. Your draft was kept.": "Settings could not be saved. Your draft was kept.",
      "The repository is not reachable yet. Check the remote and try again.": "The repository is not reachable yet. Check the remote and try again.",
      "Existing memory on other PCs is not merged automatically.": "Existing memory on other PCs is not merged automatically.",
      "Target PC": "Target PC",
      "Settings revision": "Settings revision",
      "Credential kind": "Credential kind",
      "Credential mode": "Credential mode",
      "Write-only credential": "Write-only credential",
      "Enter a credential": "Enter a credential",
      "Masked input is never shown after saving.": "Masked input is never shown after saving.",
      "Standalone local settings do not require owner approval.": "Standalone local settings do not require owner approval.",
      "Saving or replacing a cluster credential requires owner approval.": "Saving or replacing a cluster credential requires owner approval.",
      Unavailable: "Unavailable",
      Checking: "Checking",
      Ready: "Ready",
      Writer: "Writer",
      "Last complete backup": "Last complete backup",
      Mirror: "Mirror",
      "Up to date": "Up to date",
      "Waiting for publication": "Waiting for publication",
      "Local changes waiting": "Local changes waiting",
      Runtime: "Runtime",
      Health: "Health",
      Ownership: "Ownership"
    };
    var RU = {
      "Hindsight memory": "\u041F\u0430\u043C\u044F\u0442\u044C Hindsight",
      "Hindsight memory settings": "\u041D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0438 \u043F\u0430\u043C\u044F\u0442\u0438 Hindsight",
      "Checking memory status\u2026": "\u041F\u0440\u043E\u0432\u0435\u0440\u043A\u0430 \u0441\u043E\u0441\u0442\u043E\u044F\u043D\u0438\u044F \u043F\u0430\u043C\u044F\u0442\u0438\u2026",
      "Memory status is unavailable": "\u0421\u043E\u0441\u0442\u043E\u044F\u043D\u0438\u0435 \u043F\u0430\u043C\u044F\u0442\u0438 \u043D\u0435\u0434\u043E\u0441\u0442\u0443\u043F\u043D\u043E",
      Retry: "\u041F\u043E\u0432\u0442\u043E\u0440\u0438\u0442\u044C",
      "Local memory": "\u041B\u043E\u043A\u0430\u043B\u044C\u043D\u0430\u044F \u043F\u0430\u043C\u044F\u0442\u044C",
      "Local memory is ready": "\u041B\u043E\u043A\u0430\u043B\u044C\u043D\u0430\u044F \u043F\u0430\u043C\u044F\u0442\u044C \u0433\u043E\u0442\u043E\u0432\u0430",
      "Standalone memory runs on this PC without a backup remote.": "\u0410\u0432\u0442\u043E\u043D\u043E\u043C\u043D\u0430\u044F \u043F\u0430\u043C\u044F\u0442\u044C \u0440\u0430\u0431\u043E\u0442\u0430\u0435\u0442 \u043D\u0430 \u044D\u0442\u043E\u043C \u041F\u041A \u0431\u0435\u0437 \u0440\u0435\u0437\u0435\u0440\u0432\u043D\u043E\u0433\u043E remote.",
      "Not set up": "\u041D\u0435 \u043D\u0430\u0441\u0442\u0440\u043E\u0435\u043D\u043E",
      "Cluster memory is ready": "\u041A\u043B\u0430\u0441\u0442\u0435\u0440\u043D\u0430\u044F \u043F\u0430\u043C\u044F\u0442\u044C \u0433\u043E\u0442\u043E\u0432\u0430",
      "Set up cluster memory": "\u041D\u0430\u0441\u0442\u0440\u043E\u0438\u0442\u044C \u043A\u043B\u0430\u0441\u0442\u0435\u0440\u043D\u0443\u044E \u043F\u0430\u043C\u044F\u0442\u044C",
      "Open credentials": "\u041E\u0442\u043A\u0440\u044B\u0442\u044C \u0443\u0447\u0451\u0442\u043D\u044B\u0435 \u0434\u0430\u043D\u043D\u044B\u0435",
      "Back up now": "\u0421\u043E\u0437\u0434\u0430\u0442\u044C \u0440\u0435\u0437\u0435\u0440\u0432\u043D\u0443\u044E \u043A\u043E\u043F\u0438\u044E",
      Reconfigure: "\u041D\u0430\u0441\u0442\u0440\u043E\u0438\u0442\u044C \u0437\u0430\u043D\u043E\u0432\u043E",
      "Backup delayed": "\u0420\u0435\u0437\u0435\u0440\u0432\u043D\u0430\u044F \u043A\u043E\u043F\u0438\u044F \u0437\u0430\u0434\u0435\u0440\u0436\u0430\u043D\u0430",
      "PC-1 keeps serving memory": "PC-1 \u043F\u0440\u043E\u0434\u043E\u043B\u0436\u0430\u0435\u0442 \u043E\u0431\u0441\u043B\u0443\u0436\u0438\u0432\u0430\u0442\u044C \u043F\u0430\u043C\u044F\u0442\u044C",
      "Check remote now": "\u041F\u0440\u043E\u0432\u0435\u0440\u0438\u0442\u044C remote",
      "Back up locally now": "\u0421\u043E\u0445\u0440\u0430\u043D\u0438\u0442\u044C \u043B\u043E\u043A\u0430\u043B\u044C\u043D\u043E \u0441\u0435\u0439\u0447\u0430\u0441",
      "Restore blocked": "\u0412\u043E\u0441\u0441\u0442\u0430\u043D\u043E\u0432\u043B\u0435\u043D\u0438\u0435 \u0437\u0430\u0431\u043B\u043E\u043A\u0438\u0440\u043E\u0432\u0430\u043D\u043E",
      "Memory is not available": "\u041F\u0430\u043C\u044F\u0442\u044C \u043D\u0435\u0434\u043E\u0441\u0442\u0443\u043F\u043D\u0430",
      "No empty database was opened.": "\u041F\u0443\u0441\u0442\u0430\u044F \u0431\u0430\u0437\u0430 \u0434\u0430\u043D\u043D\u044B\u0445 \u043D\u0435 \u043E\u0442\u043A\u0440\u044B\u0432\u0430\u043B\u0430\u0441\u044C.",
      "Retry restore": "\u041F\u043E\u0432\u0442\u043E\u0440\u0438\u0442\u044C \u0432\u043E\u0441\u0441\u0442\u0430\u043D\u043E\u0432\u043B\u0435\u043D\u0438\u0435",
      "Review settings": "\u041F\u0440\u043E\u0432\u0435\u0440\u0438\u0442\u044C \u043D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0438",
      "Read-only": "\u0422\u043E\u043B\u044C\u043A\u043E \u0447\u0442\u0435\u043D\u0438\u0435",
      "Only the owner can change cluster memory settings.": "\u0422\u043E\u043B\u044C\u043A\u043E \u0432\u043B\u0430\u0434\u0435\u043B\u0435\u0446 \u043C\u043E\u0436\u0435\u0442 \u0438\u0437\u043C\u0435\u043D\u044F\u0442\u044C \u043D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0438 \u043A\u043B\u0430\u0441\u0442\u0435\u0440\u043D\u043E\u0439 \u043F\u0430\u043C\u044F\u0442\u0438.",
      "Full backup contents": "\u0421\u043E\u0441\u0442\u0430\u0432 \u043F\u043E\u043B\u043D\u043E\u0439 \u0440\u0435\u0437\u0435\u0440\u0432\u043D\u043E\u0439 \u043A\u043E\u043F\u0438\u0438",
      "Two-voter failover note": "\u041F\u0440\u0438\u043C\u0435\u0447\u0430\u043D\u0438\u0435 \u043E \u043F\u0435\u0440\u0435\u043A\u043B\u044E\u0447\u0435\u043D\u0438\u0438 \u0434\u0432\u0443\u0445 \u0433\u043E\u043B\u043E\u0441\u0443\u044E\u0449\u0438\u0445",
      Repository: "\u0420\u0435\u043F\u043E\u0437\u0438\u0442\u043E\u0440\u0438\u0439",
      "Repository URL": "URL \u0440\u0435\u043F\u043E\u0437\u0438\u0442\u043E\u0440\u0438\u044F",
      "Repository URL must be a valid https://, ssh://git@ or git@host:path remote without credentials, query or fragment.": "URL \u0440\u0435\u043F\u043E\u0437\u0438\u0442\u043E\u0440\u0438\u044F \u0434\u043E\u043B\u0436\u0435\u043D \u0431\u044B\u0442\u044C \u043A\u043E\u0440\u0440\u0435\u043A\u0442\u043D\u044B\u043C https://, ssh://git@ \u0438\u043B\u0438 git@host:path \u0431\u0435\u0437 \u0443\u0447\u0451\u0442\u043D\u044B\u0445 \u0434\u0430\u043D\u043D\u044B\u0445, query \u0438 fragment.",
      "Repository branch": "\u0412\u0435\u0442\u043A\u0430 \u0440\u0435\u043F\u043E\u0437\u0438\u0442\u043E\u0440\u0438\u044F",
      "Branch name is invalid.": "\u041D\u0435\u0434\u043E\u043F\u0443\u0441\u0442\u0438\u043C\u043E\u0435 \u0438\u043C\u044F \u0432\u0435\u0442\u043A\u0438.",
      "Backup schedule": "\u0420\u0430\u0441\u043F\u0438\u0441\u0430\u043D\u0438\u0435 \u0440\u0435\u0437\u0435\u0440\u0432\u043D\u044B\u0445 \u043A\u043E\u043F\u0438\u0439",
      "Every 5 minutes": "\u041A\u0430\u0436\u0434\u044B\u0435 5 \u043C\u0438\u043D\u0443\u0442",
      "Every 15 minutes": "\u041A\u0430\u0436\u0434\u044B\u0435 15 \u043C\u0438\u043D\u0443\u0442",
      "Every 60 minutes": "\u041A\u0430\u0436\u0434\u044B\u0435 60 \u043C\u0438\u043D\u0443\u0442",
      Continue: "\u041F\u0440\u043E\u0434\u043E\u043B\u0436\u0438\u0442\u044C",
      Back: "\u041D\u0430\u0437\u0430\u0434",
      Cancel: "\u041E\u0442\u043C\u0435\u043D\u0430",
      Credentials: "\u0423\u0447\u0451\u0442\u043D\u044B\u0435 \u0434\u0430\u043D\u043D\u044B\u0435",
      "DeepSeek API key": "API-\u043A\u043B\u044E\u0447 DeepSeek",
      "Git access": "\u0414\u043E\u0441\u0442\u0443\u043F \u043A Git",
      Configured: "\u041D\u0430\u0441\u0442\u0440\u043E\u0435\u043D\u043E",
      "Not configured": "\u041D\u0435 \u043D\u0430\u0441\u0442\u0440\u043E\u0435\u043D\u043E",
      Unreadable: "\u041D\u0435 \u0447\u0438\u0442\u0430\u0435\u0442\u0441\u044F",
      Configure: "\u041D\u0430\u0441\u0442\u0440\u043E\u0438\u0442\u044C",
      Replace: "\u0417\u0430\u043C\u0435\u043D\u0438\u0442\u044C",
      Save: "\u0421\u043E\u0445\u0440\u0430\u043D\u0438\u0442\u044C",
      Close: "\u0417\u0430\u043A\u0440\u044B\u0442\u044C",
      "Continue is disabled until both credentials are configured.": "\u041F\u0440\u043E\u0434\u043E\u043B\u0436\u0438\u0442\u044C \u043C\u043E\u0436\u043D\u043E \u043F\u043E\u0441\u043B\u0435 \u043D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0438 \u043E\u0431\u043E\u0438\u0445 \u043F\u0430\u0440\u0430\u043C\u0435\u0442\u0440\u043E\u0432 \u0443\u0447\u0451\u0442\u043D\u044B\u0445 \u0434\u0430\u043D\u043D\u044B\u0445.",
      Initialize: "\u0418\u043D\u0438\u0446\u0438\u0430\u043B\u0438\u0437\u0430\u0446\u0438\u044F",
      "Initialize memory": "\u0418\u043D\u0438\u0446\u0438\u0430\u043B\u0438\u0437\u0438\u0440\u043E\u0432\u0430\u0442\u044C \u043F\u0430\u043C\u044F\u0442\u044C",
      "Save changes": "\u0421\u043E\u0445\u0440\u0430\u043D\u0438\u0442\u044C \u0438\u0437\u043C\u0435\u043D\u0435\u043D\u0438\u044F",
      "Owner confirmation": "\u041F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u0435 \u0432\u043B\u0430\u0434\u0435\u043B\u044C\u0446\u0430",
      "Waiting for owner approval\u2026": "\u041E\u0436\u0438\u0434\u0430\u043D\u0438\u0435 \u043E\u0434\u043E\u0431\u0440\u0435\u043D\u0438\u044F \u0432\u043B\u0430\u0434\u0435\u043B\u044C\u0446\u0430\u2026",
      Approved: "\u041F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u043E",
      "Owner confirmed. Starting memory\u2026": "\u0412\u043B\u0430\u0434\u0435\u043B\u0435\u0446 \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0434\u0438\u043B. \u0417\u0430\u043F\u0443\u0441\u043A\u0430\u044E \u043F\u0430\u043C\u044F\u0442\u044C\u2026",
      "First start can take several minutes while the runtime is prepared and backed-up memory is restored. Keep this window open.": "\u041F\u0435\u0440\u0432\u044B\u0439 \u0437\u0430\u043F\u0443\u0441\u043A \u043C\u043E\u0436\u0435\u0442 \u0437\u0430\u043D\u044F\u0442\u044C \u043D\u0435\u0441\u043A\u043E\u043B\u044C\u043A\u043E \u043C\u0438\u043D\u0443\u0442: \u0433\u043E\u0442\u043E\u0432\u0438\u0442\u0441\u044F runtime \u0438 \u0432\u043E\u0441\u0441\u0442\u0430\u043D\u0430\u0432\u043B\u0438\u0432\u0430\u0435\u0442\u0441\u044F \u0440\u0435\u0437\u0435\u0440\u0432\u043D\u0430\u044F \u043A\u043E\u043F\u0438\u044F. \u041D\u0435 \u0437\u0430\u043A\u0440\u044B\u0432\u0430\u0439\u0442\u0435 \u044D\u0442\u043E \u043E\u043A\u043D\u043E.",
      "Open verification page": "\u041E\u0442\u043A\u0440\u044B\u0442\u044C \u0441\u0442\u0440\u0430\u043D\u0438\u0446\u0443 \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u044F",
      "This request expires after two minutes.": "\u0417\u0430\u043F\u0440\u043E\u0441 \u0434\u0435\u0439\u0441\u0442\u0432\u0443\u0435\u0442 \u0434\u0432\u0435 \u043C\u0438\u043D\u0443\u0442\u044B.",
      "Cancel approval": "\u041E\u0442\u043C\u0435\u043D\u0438\u0442\u044C \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u0435",
      "Try again": "\u041F\u043E\u043F\u0440\u043E\u0431\u043E\u0432\u0430\u0442\u044C \u0441\u043D\u043E\u0432\u0430",
      "Owner denied this request. Nothing was changed.": "\u0412\u043B\u0430\u0434\u0435\u043B\u0435\u0446 \u043E\u0442\u043A\u043B\u043E\u043D\u0438\u043B \u0437\u0430\u043F\u0440\u043E\u0441. \u041D\u0438\u0447\u0435\u0433\u043E \u043D\u0435 \u0438\u0437\u043C\u0435\u043D\u0435\u043D\u043E.",
      "Owner confirmation was cancelled. Nothing was changed.": "\u041F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u0435 \u043E\u0442\u043C\u0435\u043D\u0435\u043D\u043E. \u041D\u0438\u0447\u0435\u0433\u043E \u043D\u0435 \u0438\u0437\u043C\u0435\u043D\u0435\u043D\u043E.",
      "Owner confirmation expired. Start a new confirmation to try again.": "\u0421\u0440\u043E\u043A \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u044F \u0438\u0441\u0442\u0451\u043A. \u041D\u0430\u0447\u043D\u0438\u0442\u0435 \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u0435 \u0437\u0430\u043D\u043E\u0432\u043E.",
      "Credential value is required.": "\u0412\u0432\u0435\u0434\u0438\u0442\u0435 \u0437\u043D\u0430\u0447\u0435\u043D\u0438\u0435 \u0443\u0447\u0451\u0442\u043D\u044B\u0445 \u0434\u0430\u043D\u043D\u044B\u0445.",
      "The credential was saved.": "\u0423\u0447\u0451\u0442\u043D\u044B\u0435 \u0434\u0430\u043D\u043D\u044B\u0435 \u0441\u043E\u0445\u0440\u0430\u043D\u0435\u043D\u044B.",
      "The credential store could not save the value. Request a new confirmation and try again.": "\u0425\u0440\u0430\u043D\u0438\u043B\u0438\u0449\u0435 \u043D\u0435 \u0441\u043E\u0445\u0440\u0430\u043D\u0438\u043B\u043E \u0437\u043D\u0430\u0447\u0435\u043D\u0438\u0435. \u0417\u0430\u043F\u0440\u043E\u0441\u0438\u0442\u0435 \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u0435 \u0437\u0430\u043D\u043E\u0432\u043E.",
      "Settings saved.": "\u041D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0438 \u0441\u043E\u0445\u0440\u0430\u043D\u0435\u043D\u044B.",
      "Memory initialized and verified.": "\u041F\u0430\u043C\u044F\u0442\u044C \u0438\u043D\u0438\u0446\u0438\u0430\u043B\u0438\u0437\u0438\u0440\u043E\u0432\u0430\u043D\u0430 \u0438 \u043F\u0440\u043E\u0432\u0435\u0440\u0435\u043D\u0430.",
      "Memory was not initialized. Your draft was kept; review the cause and request a new confirmation.": "\u041F\u0430\u043C\u044F\u0442\u044C \u043D\u0435 \u0438\u043D\u0438\u0446\u0438\u0430\u043B\u0438\u0437\u0438\u0440\u043E\u0432\u0430\u043D\u0430. \u0427\u0435\u0440\u043D\u043E\u0432\u0438\u043A \u0441\u043E\u0445\u0440\u0430\u043D\u0451\u043D; \u043F\u0440\u043E\u0432\u0435\u0440\u044C\u0442\u0435 \u043F\u0440\u0438\u0447\u0438\u043D\u0443 \u0438 \u0437\u0430\u043F\u0440\u043E\u0441\u0438\u0442\u0435 \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u0435 \u0437\u0430\u043D\u043E\u0432\u043E.",
      "Local backup queued. It will publish when the remote is available.": "\u041B\u043E\u043A\u0430\u043B\u044C\u043D\u0430\u044F \u043A\u043E\u043F\u0438\u044F \u043F\u043E\u0441\u0442\u0430\u0432\u043B\u0435\u043D\u0430 \u0432 \u043E\u0447\u0435\u0440\u0435\u0434\u044C \u0438 \u043E\u043F\u0443\u0431\u043B\u0438\u043A\u0443\u0435\u0442\u0441\u044F, \u043A\u043E\u0433\u0434\u0430 remote \u0441\u0442\u0430\u043D\u0435\u0442 \u0434\u043E\u0441\u0442\u0443\u043F\u0435\u043D.",
      "Remote check completed.": "\u041F\u0440\u043E\u0432\u0435\u0440\u043A\u0430 remote \u0437\u0430\u0432\u0435\u0440\u0448\u0435\u043D\u0430.",
      "Restore retry completed.": "\u041F\u043E\u0432\u0442\u043E\u0440\u043D\u043E\u0435 \u0432\u043E\u0441\u0441\u0442\u0430\u043D\u043E\u0432\u043B\u0435\u043D\u0438\u0435 \u0437\u0430\u0432\u0435\u0440\u0448\u0435\u043D\u043E.",
      "Remote check is running\u2026": "\u041F\u0440\u043E\u0432\u0435\u0440\u043A\u0430 remote \u0432\u044B\u043F\u043E\u043B\u043D\u044F\u0435\u0442\u0441\u044F\u2026",
      "Local backup is queued\u2026": "\u041B\u043E\u043A\u0430\u043B\u044C\u043D\u0430\u044F \u043A\u043E\u043F\u0438\u044F \u0441\u0442\u0430\u0432\u0438\u0442\u0441\u044F \u0432 \u043E\u0447\u0435\u0440\u0435\u0434\u044C\u2026",
      "Restore retry is running\u2026": "\u041F\u043E\u0432\u0442\u043E\u0440\u043D\u043E\u0435 \u0432\u043E\u0441\u0441\u0442\u0430\u043D\u043E\u0432\u043B\u0435\u043D\u0438\u0435 \u0432\u044B\u043F\u043E\u043B\u043D\u044F\u0435\u0442\u0441\u044F\u2026",
      "Settings could not be saved. Your draft was kept.": "\u041D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0438 \u043D\u0435 \u0441\u043E\u0445\u0440\u0430\u043D\u0435\u043D\u044B. \u0427\u0435\u0440\u043D\u043E\u0432\u0438\u043A \u0441\u043E\u0445\u0440\u0430\u043D\u0451\u043D.",
      "The repository is not reachable yet. Check the remote and try again.": "\u0420\u0435\u043F\u043E\u0437\u0438\u0442\u043E\u0440\u0438\u0439 \u043F\u043E\u043A\u0430 \u043D\u0435\u0434\u043E\u0441\u0442\u0443\u043F\u0435\u043D. \u041F\u0440\u043E\u0432\u0435\u0440\u044C\u0442\u0435 remote \u0438 \u043F\u043E\u0432\u0442\u043E\u0440\u0438\u0442\u0435.",
      "Existing memory on other PCs is not merged automatically.": "\u0421\u0443\u0449\u0435\u0441\u0442\u0432\u0443\u044E\u0449\u0430\u044F \u043F\u0430\u043C\u044F\u0442\u044C \u0434\u0440\u0443\u0433\u0438\u0445 \u041F\u041A \u043D\u0435 \u043E\u0431\u044A\u0435\u0434\u0438\u043D\u044F\u0435\u0442\u0441\u044F \u0430\u0432\u0442\u043E\u043C\u0430\u0442\u0438\u0447\u0435\u0441\u043A\u0438.",
      "Target PC": "\u0426\u0435\u043B\u0435\u0432\u043E\u0439 \u041F\u041A",
      "Settings revision": "\u0420\u0435\u0432\u0438\u0437\u0438\u044F \u043D\u0430\u0441\u0442\u0440\u043E\u0435\u043A",
      "Credential kind": "\u0422\u0438\u043F \u0443\u0447\u0451\u0442\u043D\u044B\u0445 \u0434\u0430\u043D\u043D\u044B\u0445",
      "Credential mode": "\u0420\u0435\u0436\u0438\u043C \u0443\u0447\u0451\u0442\u043D\u044B\u0445 \u0434\u0430\u043D\u043D\u044B\u0445",
      "Write-only credential": "\u0423\u0447\u0451\u0442\u043D\u044B\u0435 \u0434\u0430\u043D\u043D\u044B\u0435 \u0442\u043E\u043B\u044C\u043A\u043E \u0434\u043B\u044F \u0437\u0430\u043F\u0438\u0441\u0438",
      "Enter a credential": "\u0412\u0432\u0435\u0434\u0438\u0442\u0435 \u0443\u0447\u0451\u0442\u043D\u044B\u0435 \u0434\u0430\u043D\u043D\u044B\u0435",
      "Masked input is never shown after saving.": "\u0412\u0432\u0435\u0434\u0451\u043D\u043D\u043E\u0435 \u0437\u043D\u0430\u0447\u0435\u043D\u0438\u0435 \u043D\u0435 \u043F\u043E\u043A\u0430\u0437\u044B\u0432\u0430\u0435\u0442\u0441\u044F \u043F\u043E\u0441\u043B\u0435 \u0441\u043E\u0445\u0440\u0430\u043D\u0435\u043D\u0438\u044F.",
      "Standalone local settings do not require owner approval.": "\u041B\u043E\u043A\u0430\u043B\u044C\u043D\u044B\u043C \u043D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0430\u043C \u043D\u0435 \u0442\u0440\u0435\u0431\u0443\u0435\u0442\u0441\u044F \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u0435 \u0432\u043B\u0430\u0434\u0435\u043B\u044C\u0446\u0430.",
      "Saving or replacing a cluster credential requires owner approval.": "\u0421\u043E\u0445\u0440\u0430\u043D\u0435\u043D\u0438\u0435 \u0438\u043B\u0438 \u0437\u0430\u043C\u0435\u043D\u0430 \u043A\u043B\u0430\u0441\u0442\u0435\u0440\u043D\u044B\u0445 \u0443\u0447\u0451\u0442\u043D\u044B\u0445 \u0434\u0430\u043D\u043D\u044B\u0445 \u0442\u0440\u0435\u0431\u0443\u0435\u0442 \u043E\u0434\u043E\u0431\u0440\u0435\u043D\u0438\u044F \u0432\u043B\u0430\u0434\u0435\u043B\u044C\u0446\u0430.",
      Unavailable: "\u041D\u0435\u0434\u043E\u0441\u0442\u0443\u043F\u043D\u043E",
      Checking: "\u041F\u0440\u043E\u0432\u0435\u0440\u043A\u0430",
      Ready: "\u0413\u043E\u0442\u043E\u0432\u043E"
    };
    function format(template, params) {
      if (params === void 0) return template;
      return template.replace(
        /\{(\w+)\}/gu,
        (match, key) => key in params ? String(params[key]) : match
      );
    }
    function registerLocale(ctx, locale) {
      const dictionaries = { en: { ...EN }, ru: { ...RU } };
      if (locale !== void 0) {
        ctx.effect(() => locale.register(NS, "en", dictionaries.en ?? {}));
        ctx.effect(() => locale.register(NS, "ru", dictionaries.ru ?? {}));
      }
      return (key, params) => {
        const template = dictionaries.en?.[key] ?? key;
        return format(template, params);
      };
    }

    // packages/plugin-hindsight/src/client/settings.tsx
    var import_react = require("react");

    // packages/plugin-hindsight/src/client/browser.ts
    function openHindsightOwnerPage(url, windowImpl = typeof window === "undefined" ? void 0 : window) {
      if (windowImpl === void 0 || typeof windowImpl.open !== "function") {
        return {
          opened: false,
          reason: "The system browser is unavailable. Open the verification link manually or retry."
        };
      }
      try {
        const opened = windowImpl.open(url, "_blank", "noopener,noreferrer");
        if (opened === null) {
          const desktop = globalThis.dshDesktop;
          if (desktop === void 0) {
            return {
              opened: false,
              reason: "The system browser could not be opened. Open the verification link manually or retry."
            };
          }
          return { opened: true };
        }
        try {
          opened.opener = null;
        } catch {
        }
        return { opened: true };
      } catch {
        return {
          opened: false,
          reason: "The system browser could not be opened. Open the verification link manually or retry."
        };
      }
    }
    function captureFocusRestorer(documentImpl = typeof document === "undefined" ? void 0 : document) {
      const active = documentImpl?.activeElement;
      return {
        restore() {
          try {
            active?.focus?.();
          } catch {
          }
        }
      };
    }
    var FOCUSABLE_SELECTOR = "a[href],button,input,select,textarea,[tabindex]";
    function modalFocusables(container) {
      return Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR)).filter((element) => {
        if (element.disabled === true || element.hidden === true || element.hidden === "until-found")
          return false;
        const attribute = element.getAttribute?.bind(element);
        if (attribute?.("aria-hidden") === "true" || attribute?.("hidden") !== null) return false;
        const tabIndex = attribute?.("tabindex");
        if (tabIndex !== null && tabIndex !== void 0 && Number(tabIndex) < 0) return false;
        return typeof element.focus === "function";
      });
    }
    function trapModalKeyDown(event, container, dialog, active) {
      if (event.key !== "Tab") return false;
      const focusables = modalFocusables(container);
      if (focusables.length === 0) {
        event.preventDefault?.();
        dialog.focus?.({ preventScroll: true });
        return true;
      }
      const index = active === null ? -1 : focusables.indexOf(active);
      let next;
      if (event.shiftKey === true) {
        next = index <= 0 ? focusables[focusables.length - 1] : void 0;
      } else {
        next = index === -1 || index === focusables.length - 1 ? focusables[0] : void 0;
      }
      if (next === void 0) return false;
      event.preventDefault?.();
      next.focus?.({ preventScroll: true });
      return true;
    }

    // packages/plugin-hindsight/src/host/settings-rules.ts
    var HINDSIGHT_SETTINGS_SCHEMA_VERSION = 1;
    var DEFAULT_HINDSIGHT_SETTINGS = Object.freeze({
      schemaVersion: 1,
      enabled: true,
      remote: { url: null, branch: null },
      backup: { scheduleMinutes: 5 },
      llm: { provider: "deepseek", model: "deepseek-chat" },
      failover: { absenceTimeoutMs: 3e5 },
      outage: { escalationThresholdMs: 108e5 }
    });
    function hasForbiddenControlOrWhitespace(value) {
      for (const character of value) {
        const code = character.codePointAt(0);
        if (code !== void 0 && (code <= 31 || code === 127 || /\s/u.test(character))) return true;
      }
      return false;
    }
    function validHostname(hostname) {
      if (hostname === "" || hostname.includes("..")) return false;
      if (hostname.startsWith(".") || hostname.endsWith(".")) return false;
      return !/[\\/?#@\s]/u.test(hostname);
    }
    function parseHindsightRemoteUrl(value) {
      if (typeof value !== "string" || value.trim() === "") {
        return { ok: false, reason: "remote URL is required" };
      }
      if (value !== value.trim()) {
        return { ok: false, reason: "remote URL must not contain surrounding whitespace" };
      }
      if (hasForbiddenControlOrWhitespace(value)) {
        return { ok: false, reason: "remote URL must not contain whitespace or control characters" };
      }
      if (value.includes("\\")) {
        return { ok: false, reason: "remote URL must not contain backslashes or local paths" };
      }
      if (/^[A-Za-z]:[\\/]/u.test(value) || value.startsWith("/") || value.startsWith("./") || value.startsWith("../")) {
        return { ok: false, reason: "local paths are not remote URLs" };
      }
      if (value.includes("?") || value.includes("#")) {
        return { ok: false, reason: "remote URL must not contain a query or fragment" };
      }
      const scp = /^git@([^:/@]+):([^@]+)$/u.exec(value);
      if (scp !== null && !value.includes("://")) {
        const host = scp[1] ?? "";
        const path = scp[2] ?? "";
        if (!validHostname(host)) return { ok: false, reason: "remote host is invalid" };
        if (path === "" || path.startsWith("/") || path.includes(":")) {
          return { ok: false, reason: "scp-style remote path is invalid" };
        }
        if (path.split("/").some((segment) => segment === "" || segment === "." || segment === "..")) {
          return { ok: false, reason: "scp-style remote path is invalid" };
        }
        return { ok: true, value: `git@${host}:${path}` };
      }
      let url;
      try {
        url = new URL(value);
      } catch {
        return { ok: false, reason: "remote URL is not valid" };
      }
      if (url.protocol !== "https:" && url.protocol !== "ssh:") {
        return { ok: false, reason: "only https:// and ssh://git@ remotes are supported" };
      }
      if (url.search !== "" || url.hash !== "") {
        return { ok: false, reason: "remote URL must not contain a query or fragment" };
      }
      if (url.password !== "") return { ok: false, reason: "remote URL must not embed a password" };
      if (url.protocol === "https:") {
        if (url.username !== "") return { ok: false, reason: "remote URL must not embed userinfo" };
      } else if (url.username !== "git") {
        return { ok: false, reason: "ssh remote URL must use literal git@ username" };
      }
      if (!validHostname(url.hostname)) return { ok: false, reason: "remote host is invalid" };
      if (url.pathname === "" || url.pathname === "/") {
        return { ok: false, reason: "remote URL requires a repository path" };
      }
      const segments = url.pathname.split("/").slice(1);
      if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
        return { ok: false, reason: "remote repository path is invalid" };
      }
      return { ok: true, value: url.toString().replace(/\/$/u, "") };
    }
    function isValidHindsightBranch(value) {
      if (typeof value !== "string" || value === "") return false;
      if (value === "@" || value.startsWith("-") || value.startsWith(".") || value.startsWith("/"))
        return false;
      if (value.endsWith("/") || value.endsWith(".") || value.endsWith(".lock")) return false;
      if (hasForbiddenControlOrWhitespace(value)) return false;
      if (/[~^:?*[\\]/u.test(value)) return false;
      if (value.includes("..") || value.includes("@{") || value.includes("//")) return false;
      if (value.split("/").some(
        (component) => component === "" || component.startsWith(".") || component.endsWith(".lock")
      )) {
        return false;
      }
      return /^[A-Za-z0-9._/-]+$/u.test(value);
    }
    function isHindsightScheduleMinutes(value) {
      return value === 5 || value === 15 || value === 60;
    }
    function isRecord2(value) {
      return typeof value === "object" && value !== null && !Array.isArray(value);
    }
    function exactKeys(record, keys) {
      const actual = Object.keys(record);
      if (actual.length !== keys.length) {
        const extra = actual.find((key) => !keys.includes(key));
        const missing = keys.find((key) => !(key in record));
        return extra === void 0 ? `missing field ${missing ?? "unknown"}` : `unknown field ${extra}`;
      }
      for (const key of keys) if (!(key in record)) return `missing field ${key}`;
      return void 0;
    }
    var SECRET_KEY_PATTERN = /(secret|token|password|passwd|api[_-]?key|credential|private[_-]?key|authorization)/iu;
    function secretFieldPath(value, path = "") {
      if (Array.isArray(value)) {
        for (let index = 0; index < value.length; index += 1) {
          const hit = secretFieldPath(value[index], `${path}[${index}]`);
          if (hit !== void 0) return hit;
        }
        return void 0;
      }
      if (!isRecord2(value)) return void 0;
      for (const [key, entry] of Object.entries(value)) {
        const child = path === "" ? key : `${path}.${key}`;
        if (SECRET_KEY_PATTERN.test(key)) return child;
        const hit = secretFieldPath(entry, child);
        if (hit !== void 0) return hit;
      }
      return void 0;
    }
    function validateHindsightSettings(input) {
      if (!isRecord2(input))
        return { ok: false, field: "settings", reason: "settings must be a complete object" };
      const secretHit = secretFieldPath(input);
      if (secretHit !== void 0) {
        return {
          ok: false,
          field: secretHit,
          reason: "secret-bearing fields are not allowed in Hindsight settings"
        };
      }
      const topKeys = ["schemaVersion", "enabled", "remote", "backup", "llm", "failover", "outage"];
      const topError = exactKeys(input, topKeys);
      if (topError !== void 0) return { ok: false, field: "settings", reason: topError };
      if (input.schemaVersion !== HINDSIGHT_SETTINGS_SCHEMA_VERSION) {
        return { ok: false, field: "schemaVersion", reason: "schemaVersion must be exactly 1" };
      }
      if (typeof input.enabled !== "boolean") {
        return { ok: false, field: "enabled", reason: "enabled must be a boolean" };
      }
      if (!isRecord2(input.remote))
        return { ok: false, field: "remote", reason: "remote must be an object" };
      const remoteError = exactKeys(input.remote, ["url", "branch"]);
      if (remoteError !== void 0) return { ok: false, field: "remote", reason: remoteError };
      const url = input.remote.url;
      const branch = input.remote.branch;
      if (url !== null && typeof url !== "string") {
        return { ok: false, field: "remote.url", reason: "remote.url must be a string or null" };
      }
      if (branch !== null && typeof branch !== "string") {
        return { ok: false, field: "remote.branch", reason: "remote.branch must be a string or null" };
      }
      if (url === null !== (branch === null)) {
        return {
          ok: false,
          field: "remote",
          reason: "remote.url and remote.branch must both be set or both be null"
        };
      }
      if (url !== null) {
        const parsed = parseHindsightRemoteUrl(url);
        if (!parsed.ok) return { ok: false, field: "remote.url", reason: parsed.reason };
      }
      if (branch !== null && !isValidHindsightBranch(branch)) {
        return {
          ok: false,
          field: "remote.branch",
          reason: "remote.branch is not a valid Git branch name"
        };
      }
      if (!isRecord2(input.backup))
        return { ok: false, field: "backup", reason: "backup must be an object" };
      const backupError = exactKeys(input.backup, ["scheduleMinutes"]);
      if (backupError !== void 0) return { ok: false, field: "backup", reason: backupError };
      if (!isHindsightScheduleMinutes(input.backup.scheduleMinutes)) {
        return {
          ok: false,
          field: "backup.scheduleMinutes",
          reason: "scheduleMinutes must be 5, 15 or 60"
        };
      }
      if (!isRecord2(input.llm)) return { ok: false, field: "llm", reason: "llm must be an object" };
      const llmError = exactKeys(input.llm, ["provider", "model"]);
      if (llmError !== void 0) return { ok: false, field: "llm", reason: llmError };
      if (typeof input.llm.provider !== "string" || input.llm.provider.trim() === "") {
        return { ok: false, field: "llm.provider", reason: "llm.provider must be a nonempty string" };
      }
      if (typeof input.llm.model !== "string" || input.llm.model.trim() === "") {
        return { ok: false, field: "llm.model", reason: "llm.model must be a nonempty string" };
      }
      if (!isRecord2(input.failover))
        return { ok: false, field: "failover", reason: "failover must be an object" };
      const failoverError = exactKeys(input.failover, ["absenceTimeoutMs"]);
      if (failoverError !== void 0) return { ok: false, field: "failover", reason: failoverError };
      if (typeof input.failover.absenceTimeoutMs !== "number" || !Number.isInteger(input.failover.absenceTimeoutMs) || input.failover.absenceTimeoutMs <= 0) {
        return {
          ok: false,
          field: "failover.absenceTimeoutMs",
          reason: "absenceTimeoutMs must be a positive integer"
        };
      }
      if (!isRecord2(input.outage))
        return { ok: false, field: "outage", reason: "outage must be an object" };
      const outageError = exactKeys(input.outage, ["escalationThresholdMs"]);
      if (outageError !== void 0) return { ok: false, field: "outage", reason: outageError };
      if (typeof input.outage.escalationThresholdMs !== "number" || !Number.isInteger(input.outage.escalationThresholdMs) || input.outage.escalationThresholdMs <= 0) {
        return {
          ok: false,
          field: "outage.escalationThresholdMs",
          reason: "escalationThresholdMs must be a positive integer"
        };
      }
      const urlValue = url === null ? null : parseHindsightRemoteUrl(url).value;
      return {
        ok: true,
        settings: {
          schemaVersion: 1,
          enabled: input.enabled,
          remote: { url: urlValue, branch },
          backup: { scheduleMinutes: input.backup.scheduleMinutes },
          llm: { provider: input.llm.provider, model: input.llm.model },
          failover: { absenceTimeoutMs: input.failover.absenceTimeoutMs },
          outage: { escalationThresholdMs: input.outage.escalationThresholdMs }
        }
      };
    }

    // packages/plugin-hindsight/src/client/settings-model.ts
    function settingsDraftFromSaved(settings) {
      return {
        repository: settings.remote.url ?? "",
        branch: settings.remote.branch ?? "main",
        scheduleMinutes: settings.backup.scheduleMinutes
      };
    }
    function validateSettingsDraft(draft) {
      const errors = {};
      if (draft.repository.trim() === "") {
        errors.repository = "Repository URL is required.";
      } else if (!parseHindsightRemoteUrl(draft.repository).ok) {
        errors.repository = "Repository URL must be a valid https://, ssh://git@ or git@host:path remote without credentials, query or fragment.";
      }
      if (!isValidHindsightBranch(draft.branch)) {
        errors.branch = "Branch name is invalid.";
      }
      if (!isHindsightScheduleMinutes(draft.scheduleMinutes)) {
        errors.schedule = "Schedule must be 5, 15 or 60 minutes.";
      }
      return errors;
    }
    function settingsFromDraft(draft, base = DEFAULT_HINDSIGHT_SETTINGS) {
      const parsed = parseHindsightRemoteUrl(draft.repository);
      return {
        ...base,
        schemaVersion: 1,
        remote: {
          url: parsed.ok ? parsed.value : null,
          branch: isValidHindsightBranch(draft.branch) ? draft.branch : null
        },
        backup: {
          scheduleMinutes: isHindsightScheduleMinutes(draft.scheduleMinutes) ? draft.scheduleMinutes : base.backup.scheduleMinutes
        }
      };
    }
    function validateDraftAsSettings(draft, base = DEFAULT_HINDSIGHT_SETTINGS) {
      const errors = validateSettingsDraft(draft);
      if (Object.keys(errors).length > 0) return { ok: false, errors };
      const candidate = settingsFromDraft(draft, base);
      const validated = validateHindsightSettings(candidate);
      if (!validated.ok) {
        return { ok: false, errors: { repository: validated.reason } };
      }
      return { ok: true, errors: {}, settings: validated.settings };
    }
    function credentialsComplete(credentials) {
      return credentials !== void 0 && credentials.llm.configured === true && credentials.git.configured === true;
    }
    function credentialLabel(kind) {
      return kind === "llm" ? "DeepSeek API key" : "Git access";
    }
    function sameSettingsDraft(left, right) {
      return left.repository === right.repository && left.branch === right.branch && left.scheduleMinutes === right.scheduleMinutes;
    }
    function isHindsightApiError(value) {
      return typeof value === "object" && value !== null && typeof value.code === "string" && typeof value.message === "string";
    }

    // packages/plugin-hindsight/src/client/settings.tsx
    var import_jsx_runtime = require("react/jsx-runtime");
    var CSS = `
    .hs-settings { display: flex; flex-direction: column; gap: 16px; max-width: 860px; color: var(--dsw-alias-label-primary); font-family: var(--dsw-font-sans, system-ui, sans-serif); font-size: 13px; line-height: 1.5; }
    .hs-sr { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0,0,0,0); white-space: nowrap; border: 0; }
    .hs-card { border: 1px solid var(--dsw-alias-border-l2, #d0d5dd); border-radius: var(--dsw-radius-lg, 12px); background: var(--dsw-alias-bg-layer-2, #fff); padding: 16px; display: flex; flex-direction: column; gap: 10px; }
    .hs-card-head { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
    .hs-card h2, .hs-card h3 { margin: 0; font-size: 15px; font-weight: 650; }
    .hs-muted { color: var(--dsw-alias-label-secondary, #667085); font-size: 12.5px; }
    .hs-row { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; }
    .hs-meta { display: flex; flex-wrap: wrap; gap: 8px 16px; font-size: 12px; color: var(--dsw-alias-label-secondary, #667085); }
    .hs-meta b { color: var(--dsw-alias-label-primary, #101828); font-weight: 600; }
    .hs-pill { display: inline-flex; align-items: center; gap: 6px; border: 1px solid var(--dsw-alias-border-l2, #d0d5dd); border-radius: 999px; padding: 2px 9px; font-size: 11.5px; font-weight: 600; color: var(--dsw-alias-label-primary, #101828); }
    .hs-pill .hs-dot { width: 6px; height: 6px; border-radius: 999px; background: var(--dsw-alias-label-tertiary, #98a2b3); }
    .hs-pill.ok { color: var(--dsw-alias-state-success-primary, #067647); border-color: currentColor; }
    .hs-pill.warn { color: var(--dsw-alias-state-warn-primary, #b54708); border-color: currentColor; }
    .hs-pill.err { color: var(--dsw-alias-state-error-primary, #b42318); border-color: currentColor; }
    .hs-btn { min-height: 32px; padding: 6px 12px; border: 1px solid var(--dsw-alias-border-l2, #d0d5dd); border-radius: var(--dsw-radius-md, 8px); background: var(--dsw-alias-bg-layer-2, #fff); color: var(--dsw-alias-label-primary, #101828); font: inherit; cursor: pointer; }
    .hs-btn.primary { border-color: transparent; background: var(--dsw-alias-button-primary-fill, #101828); color: var(--dsw-alias-label-primary-foreground, #fff); }
    .hs-btn.ghost { background: transparent; }
    .hs-btn.link { border: 0; background: transparent; padding: 4px 2px; text-decoration: underline; }
    .hs-btn:disabled { opacity: .5; cursor: not-allowed; }
    .hs-btn:focus-visible, .hs-input:focus-visible, .hs-select:focus-visible, .hs-link:focus-visible { outline: 2px solid var(--dsw-alias-border-focus, #4d7cff); outline-offset: 2px; }
    .hs-field { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
    .hs-field label, .hs-label { font-weight: 600; font-size: 12.5px; }
    .hs-input, .hs-select { box-sizing: border-box; width: 100%; min-width: 0; min-height: 34px; padding: 6px 10px; border: 1px solid var(--dsw-alias-border-l2, #d0d5dd); border-radius: var(--dsw-radius-md, 8px); background: var(--dsw-alias-bg-layer-1, #fff); color: var(--dsw-alias-label-primary, #101828); font: inherit; }
    .hs-input[aria-invalid="true"] { border-color: var(--dsw-alias-state-error-primary, #b42318); }
    .hs-error { margin: 0; color: var(--dsw-alias-state-error-primary, #b42318); font-size: 12px; }
    .hs-ok { margin: 0; color: var(--dsw-alias-state-success-primary, #067647); font-size: 12px; }
    .hs-wizard { border: 1px solid var(--dsw-alias-border-l2, #d0d5dd); border-radius: var(--dsw-radius-lg, 12px); background: var(--dsw-alias-bg-layer-2, #fff); padding: 16px; display: flex; flex-direction: column; gap: 14px; }
    .hs-steps { display: flex; flex-wrap: wrap; gap: 8px; padding: 0; margin: 0; list-style: none; }
    .hs-step { display: flex; align-items: center; gap: 6px; padding: 4px 8px; border: 1px solid var(--dsw-alias-border-l2, #d0d5dd); border-radius: 999px; font-size: 12px; color: var(--dsw-alias-label-secondary, #667085); }
    .hs-step[aria-current="step"] { color: var(--dsw-alias-label-primary, #101828); border-color: currentColor; font-weight: 650; }
    .hs-summary { border: 1px solid var(--dsw-alias-border-l2, #d0d5dd); border-radius: var(--dsw-radius-md, 8px); background: var(--dsw-alias-bg-layer-1, #fff); padding: 12px; display: flex; flex-direction: column; gap: 8px; }
    .hs-kv { display: grid; grid-template-columns: minmax(120px, 180px) 1fr; gap: 4px 10px; margin: 0; font-size: 12.5px; }
    .hs-kv dt { color: var(--dsw-alias-label-secondary, #667085); }
    .hs-kv dd { margin: 0; overflow-wrap: anywhere; }
    .hs-li { margin: 0; padding-left: 18px; font-size: 12.5px; }
    .hs-dialog-layer { position: fixed; inset: 0; z-index: 60; background: var(--dsw-alias-bg-mask-1, rgba(16,24,40,.35)); display: flex; align-items: center; justify-content: center; padding: 16px; }
    .hs-dialog { box-sizing: border-box; width: min(560px, 100%); max-height: calc(100vh - 32px); overflow: auto; border: 1px solid var(--dsw-alias-border-l2, #d0d5dd); border-radius: var(--dsw-radius-lg, 12px); background: var(--dsw-alias-bg-layer-2, #fff); box-shadow: var(--dsw-elevation-prominent, 0 12px 32px rgba(0,0,0,.2)); padding: 16px; display: flex; flex-direction: column; gap: 12px; }
    .hs-dialog:focus { outline: none; }
    .hs-dialog-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
    .hs-dialog-head h2 { margin: 0; font-size: 15px; }
    .hs-cred-row { border: 1px solid var(--dsw-alias-border-l2, #d0d5dd); border-radius: var(--dsw-radius-md, 8px); padding: 10px; display: flex; flex-direction: column; gap: 8px; }
    .hs-cred-top { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; justify-content: space-between; }
    .hs-cred-edit { display: flex; flex-wrap: wrap; align-items: end; gap: 8px; }
    .hs-cred-edit .hs-field { flex: 1 1 180px; }
    .hs-spinner { width: 14px; height: 14px; border: 2px solid var(--dsw-alias-border-l2, #d0d5dd); border-top-color: var(--dsw-alias-label-primary, #101828); border-radius: 999px; animation: hs-spin .8s linear infinite; display: inline-block; }
    @keyframes hs-spin { to { transform: rotate(360deg); } }
    .hs-notice { padding: 8px 10px; border: 1px solid var(--dsw-alias-border-l2, #d0d5dd); border-radius: var(--dsw-radius-md, 8px); font-size: 12.5px; }
    .hs-notice.error { color: var(--dsw-alias-state-error-primary, #b42318); border-color: currentColor; }
    .hs-notice.ok { color: var(--dsw-alias-state-success-primary, #067647); border-color: currentColor; }
    .hs-link { color: var(--dsw-alias-state-business-primary, #155eef); }
    @media (max-width: 720px) {
      .hs-settings { max-width: 100%; }
      .hs-card, .hs-wizard { padding: 12px; }
      .hs-row, .hs-cred-edit { flex-direction: column; align-items: stretch; }
      .hs-row .hs-btn, .hs-cred-edit .hs-btn { width: 100%; }
      .hs-kv { grid-template-columns: 1fr; }
      .hs-steps { flex-wrap: wrap; }
      .hs-dialog-layer { padding: 8px; }
      .hs-dialog { max-height: calc(100vh - 16px); }
    }
    @media (prefers-reduced-motion: reduce) {
      .hs-spinner { animation: none; }
      .hs-settings *, .hs-dialog * { transition: none !important; animation-duration: 0s !important; }
    }
    `;
    var identity = (key) => key;
    function noop() {
    }
    function defaultActions(actions) {
      return {
        retry: actions?.retry ?? noop,
        openWizard: actions?.openWizard ?? noop,
        editDraft: actions?.editDraft ?? noop,
        nextStep: actions?.nextStep ?? noop,
        backStep: actions?.backStep ?? noop,
        cancelWizard: actions?.cancelWizard ?? noop,
        saveOrBegin: actions?.saveOrBegin ?? noop,
        retryOwner: actions?.retryOwner ?? noop,
        cancelOwner: actions?.cancelOwner ?? noop,
        cancelOwnerApproval: actions?.cancelOwnerApproval ?? noop,
        openCredentials: actions?.openCredentials ?? noop,
        closeCredentials: actions?.closeCredentials ?? noop,
        beginCredentialEdit: actions?.beginCredentialEdit ?? noop,
        cancelCredentialEdit: actions?.cancelCredentialEdit ?? noop,
        setCredentialValue: actions?.setCredentialValue ?? noop,
        submitCredential: actions?.submitCredential ?? noop,
        runRecovery: actions?.runRecovery ?? noop
      };
    }
    function StatusPill(props) {
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: `hs-pill ${props.kind === "neutral" ? "" : props.kind}`, children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "hs-dot", "aria-hidden": "true" }),
        props.text
      ] });
    }
    function CredentialRow(props) {
      const { kind, status, t, actions } = props;
      const configured = status?.configured === true;
      const label = t(credentialLabel(kind));
      const errorId = `hs-credential-error-${kind}`;
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "hs-cred-row", "data-credential": kind, children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "hs-cred-top", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "hs-row", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("strong", { children: label }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
              StatusPill,
              {
                kind: configured ? "ok" : "neutral",
                text: configured ? t("Configured") : t("Not configured")
              }
            ),
            status?.cause !== void 0 && !configured ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "hs-muted", children: status.cause }) : null
          ] }),
          !props.editing ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "button",
            {
              type: "button",
              className: "hs-btn ghost",
              disabled: props.busy || props.readOnly || status?.writable === false,
              onClick: () => actions.beginCredentialEdit(kind),
              children: configured ? t("Replace") : t("Save")
            }
          ) : null
        ] }),
        props.editing ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "hs-cred-edit", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "hs-field", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("label", { htmlFor: `hs-credential-${kind}`, children: t("Enter a credential") }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
              "input",
              {
                id: `hs-credential-${kind}`,
                className: "hs-input",
                type: "password",
                autoComplete: "new-password",
                value: props.value,
                "aria-label": `${label} ${t("Write-only credential")}`,
                "aria-invalid": props.error !== void 0,
                "aria-describedby": props.error === void 0 ? void 0 : errorId,
                disabled: props.busy || props.readOnly,
                onChange: (event) => actions.setCredentialValue(event.target.value),
                onKeyDown: (event) => {
                  if (event.key === "Enter") {
                    event.preventDefault?.();
                    actions.submitCredential();
                  }
                }
              }
            )
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "button",
            {
              type: "button",
              className: "hs-btn primary",
              disabled: props.busy || props.readOnly,
              onClick: () => actions.submitCredential(),
              children: props.mode === "replace" ? t("Replace") : t("Save")
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "button",
            {
              type: "button",
              className: "hs-btn ghost",
              disabled: props.busy,
              onClick: () => actions.cancelCredentialEdit(),
              children: t("Cancel")
            }
          ),
          props.error !== void 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { id: errorId, className: "hs-error", role: "alert", children: props.error.message }) : null
        ] }) : null
      ] });
    }
    var openDialogs = [];
    function ModalSurface(props) {
      const dialog = (0, import_react.useRef)(null);
      (0, import_react.useEffect)(() => {
        const element = dialog.current;
        if (element === null || typeof document === "undefined") return;
        const active = document.activeElement;
        const opener = active !== null && active !== document.body && active !== document.documentElement ? active : openDialogs.at(-1) ?? null;
        openDialogs.push(element);
        element.focus?.({ preventScroll: true });
        return () => {
          const index = openDialogs.lastIndexOf(element);
          if (index >= 0) openDialogs.splice(index, 1);
          const top = openDialogs.at(-1);
          if (top !== void 0) {
            top.focus?.({ preventScroll: true });
          } else if (opener !== null && opener.isConnected !== false) {
            try {
              opener.focus?.({ preventScroll: true });
            } catch {
            }
          }
        };
      }, []);
      return /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
        "div",
        {
          className: "hs-dialog-layer",
          style: props.zIndex === void 0 ? void 0 : { zIndex: props.zIndex },
          ...props.inactive === true ? { inert: true, "aria-hidden": true } : {},
          children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "section",
            {
              ref: dialog,
              className: "hs-dialog",
              role: "dialog",
              "aria-modal": "true",
              "aria-labelledby": props.labelledBy,
              ...props.describedBy === void 0 ? {} : { "aria-describedby": props.describedBy },
              tabIndex: -1,
              onKeyDown: (event) => {
                if (event.key === "Escape") {
                  if (props.onEscape !== void 0) {
                    event.preventDefault?.();
                    props.onEscape();
                  }
                  return;
                }
                const element = dialog.current;
                if (element === null) return;
                const active = typeof document === "undefined" ? null : document.activeElement;
                trapModalKeyDown(event, element, element, active);
              },
              children: props.children
            }
          )
        }
      );
    }
    function CredentialDialog(props) {
      const { state, credentials, t, actions } = props;
      const readOnly = state.status?.readOnly === true;
      const busy = state.credentialBusy || state.owner !== void 0 && state.owner.operation === "credential.write" && state.owner.state !== "failed" && state.owner.state !== "denied" && state.owner.state !== "cancelled" && state.owner.state !== "expired";
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
        ModalSurface,
        {
          labelledBy: "hs-credentials-title",
          inactive: props.inactive,
          onEscape: busy ? void 0 : () => actions.closeCredentials(),
          children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "hs-dialog-head", children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h2", { id: "hs-credentials-title", children: t("Open credentials") }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
                "button",
                {
                  type: "button",
                  className: "hs-btn ghost",
                  disabled: busy,
                  onClick: () => actions.closeCredentials(),
                  children: t("Close")
                }
              )
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("p", { className: "hs-muted", children: [
              t("Write-only credential"),
              " \u2014 ",
              t("Masked input is never shown after saving.")
            ] }),
            state.credentialsError !== void 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "hs-error", role: "alert", children: state.credentialsError.message }) : null,
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
              CredentialRow,
              {
                kind: "llm",
                status: credentials?.llm,
                editing: state.credentialEditKind === "llm",
                mode: state.credentialEditMode,
                value: state.credentialValue,
                error: state.credentialEditKind === "llm" ? state.credentialError : void 0,
                busy,
                readOnly,
                t,
                actions
              }
            ),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
              CredentialRow,
              {
                kind: "git",
                status: credentials?.git,
                editing: state.credentialEditKind === "git",
                mode: state.credentialEditMode,
                value: state.credentialValue,
                error: state.credentialEditKind === "git" ? state.credentialError : void 0,
                busy,
                readOnly,
                t,
                actions
              }
            ),
            state.status?.readOnly === true ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("p", { className: "hs-muted", children: [
              t("Read-only"),
              ":",
              " ",
              state.status.readOnlyReason ?? t("Only the owner can change cluster memory settings.")
            ] }) : state.status?.policy === "standalone" ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "hs-muted", children: t("Standalone local settings do not require owner approval.") }) : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "hs-muted", children: t("Saving or replacing a cluster credential requires owner approval.") })
          ]
        }
      );
    }
    function OwnerDialog(props) {
      const { owner, t, actions } = props;
      const applying = owner.state === "applying";
      const waiting = owner.state === "waiting" || owner.state === "approved" || owner.state === "applying";
      const summary = owner.summary;
      const isCredential = owner.operation === "credential.write";
      const terminal = !waiting;
      const errorMessage = owner.error?.message ?? (owner.state === "denied" ? t("Owner denied this request. Nothing was changed.") : owner.state === "cancelled" ? t("Owner confirmation was cancelled. Nothing was changed.") : owner.state === "expired" ? t("Owner confirmation expired. Start a new confirmation to try again.") : void 0);
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
        ModalSurface,
        {
          labelledBy: "hs-owner-title",
          describedBy: "hs-owner-summary",
          zIndex: 70,
          onEscape: waiting && !applying ? () => actions.cancelOwnerApproval() : void 0,
          children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "hs-dialog-head", children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h2", { id: "hs-owner-title", children: t("Owner confirmation") }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
                StatusPill,
                {
                  kind: applying ? "ok" : owner.state === "failed" || owner.state === "denied" ? "err" : waiting ? "warn" : "neutral",
                  text: applying ? t("Approved") : owner.state === "denied" ? t("Deny") : owner.state === "expired" ? t("Expired") : waiting ? t("Waiting") : t("Unavailable")
                }
              )
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { id: "hs-owner-summary", className: "hs-summary", children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("dl", { className: "hs-kv", children: [
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: t("Target PC") }),
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dd", { children: owner.targetNode }),
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: t("Settings revision") }),
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dd", { children: summary?.revision ?? "" }),
                isCredential ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
                  /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: t("Credential kind") }),
                  /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dd", { children: summary?.credentialKind === "git" ? t("Git access") : t("DeepSeek API key") }),
                  /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: t("Credential mode") }),
                  /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dd", { children: summary?.credentialMode === "replace" ? t("Replace") : t("Save") })
                ] }) : /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
                  /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: t("Repository") }),
                  /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dd", { children: summary?.repository ?? t("Not configured") }),
                  /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: t("Repository branch") }),
                  /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dd", { children: summary?.branch ?? "" }),
                  /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: t("Backup schedule") }),
                  /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dd", { children: summary?.scheduleMinutes === 60 ? t("Every 60 minutes") : summary?.scheduleMinutes === 15 ? t("Every 15 minutes") : t("Every 5 minutes") })
                ] })
              ] }),
              summary?.note !== void 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "hs-muted", children: summary.note }) : null
            ] }),
            waiting ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "hs-row", role: "status", "aria-live": "polite", children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "hs-spinner", "aria-hidden": "true" }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: applying ? t("Owner confirmed. Starting memory\u2026") : t("Waiting for owner approval\u2026") })
            ] }) : null,
            waiting && !applying ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "hs-muted", children: t("This request expires after two minutes.") }) : null,
            applying ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "hs-muted", children: t(
              "First start can take several minutes while the runtime is prepared and backed-up memory is restored. Keep this window open."
            ) }) : null,
            !terminal && !applying ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("a", { className: "hs-link", href: owner.url, target: "_blank", rel: "noreferrer", children: t("Open verification page") }) : null,
            errorMessage !== void 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "hs-error", role: "alert", children: errorMessage }) : null,
            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "hs-row", children: [
              waiting ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
                "button",
                {
                  type: "button",
                  className: "hs-btn",
                  disabled: applying,
                  onClick: () => actions.cancelOwnerApproval(),
                  children: t("Cancel approval")
                }
              ) : null,
              terminal ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", className: "hs-btn primary", onClick: () => actions.retryOwner(), children: t("Try again") }),
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", className: "hs-btn ghost", onClick: () => actions.cancelOwner(), children: t("Close") })
              ] }) : null
            ] })
          ]
        }
      );
    }
    function StatusCardView(props) {
      const { status, state, t, actions } = props;
      const readOnly = status.readOnly === true;
      const recoveryBusy = state.recoveryBusy !== void 0;
      if (status.state === "first-run") {
        return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: "hs-card", "data-state": "first-run", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "hs-card-head", children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(StatusPill, { kind: "neutral", text: t("Not set up") }) }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h3", { children: t("Set up cluster memory") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("p", { className: "hs-muted", children: [
            t("Repository"),
            " \u2192 ",
            t("Credentials"),
            " \u2192 ",
            t("Initialize"),
            ".",
            " ",
            t("Existing memory on other PCs is not merged automatically.")
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "hs-row", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
              "button",
              {
                type: "button",
                className: "hs-btn primary",
                disabled: readOnly,
                onClick: () => actions.openWizard("setup"),
                children: t("Set up cluster memory")
              }
            ),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", className: "hs-btn ghost", onClick: () => actions.openCredentials(), children: t("Open credentials") })
          ] }),
          readOnly ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("p", { className: "hs-muted", children: [
            t("Read-only"),
            ":",
            " ",
            status.readOnlyReason ?? t("Only the owner can change cluster memory settings.")
          ] }) : null
        ] });
      }
      if (status.state === "ready") {
        return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: "hs-card", "data-state": "ready", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "hs-card-head", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)(StatusPill, { kind: "ok", text: t("Ready") }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h3", { children: t("Cluster memory is ready") })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "hs-meta", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { children: [
              t("Writer"),
              " ",
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("b", { children: status.writer?.nodeId ?? "\u2014" })
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { children: [
              t("Last complete backup"),
              " ",
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("b", { children: status.lastCompleteRemoteGeneration?.ageMs === void 0 ? "\u2014" : `${Math.round(status.lastCompleteRemoteGeneration.ageMs / 6e4)} min` })
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { children: [
              t("Mirror"),
              " ",
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("b", { children: status.mirror?.inSync === true ? t("Up to date") : t("Waiting for publication") })
            ] })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "hs-row", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
              "button",
              {
                type: "button",
                className: "hs-btn",
                disabled: readOnly || recoveryBusy,
                onClick: () => actions.runRecovery("backup-local"),
                children: recoveryBusy ? t("Local backup is queued\u2026") : t("Back up now")
              }
            ),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
              "button",
              {
                type: "button",
                className: "hs-btn ghost",
                disabled: readOnly,
                onClick: () => actions.openWizard("edit"),
                children: t("Reconfigure")
              }
            ),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", className: "hs-btn ghost", onClick: () => actions.openCredentials(), children: t("Open credentials") })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h3", { children: t("Full backup contents") }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("ul", { className: "hs-li", children: (status.fullBackupContents ?? []).map((item) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)("li", { children: item }, item)) })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("p", { className: "hs-muted", children: [
            t("Two-voter failover note"),
            ": ",
            status.failoverNote ?? ""
          ] }),
          readOnly ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("p", { className: "hs-muted", children: [
            t("Read-only"),
            ":",
            " ",
            status.readOnlyReason ?? t("Only the owner can change cluster memory settings.")
          ] }) : null
        ] });
      }
      if (status.state === "outage") {
        return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: "hs-card", "data-state": "outage", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "hs-card-head", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)(StatusPill, { kind: "warn", text: t("Backup delayed") }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h3", { children: t("PC-1 keeps serving memory") })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "hs-meta", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { children: [
              t("Last complete backup"),
              " ",
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("b", { children: status.lastCompleteRemoteGeneration?.ageMs === void 0 ? "\u2014" : `${Math.round(status.lastCompleteRemoteGeneration.ageMs / 6e4)} min` })
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { children: [
              t("Local changes waiting"),
              " ",
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("b", { children: status.unpushedCount ?? 0 })
            ] })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "hs-row", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
              "button",
              {
                type: "button",
                className: "hs-btn primary",
                disabled: readOnly || recoveryBusy,
                onClick: () => actions.runRecovery("check-remote"),
                children: state.recoveryBusy === "check-remote" ? t("Remote check is running\u2026") : t("Check remote now")
              }
            ),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
              "button",
              {
                type: "button",
                className: "hs-btn",
                disabled: readOnly || recoveryBusy,
                onClick: () => actions.runRecovery("backup-local"),
                children: state.recoveryBusy === "backup-local" ? t("Local backup is queued\u2026") : t("Back up locally now")
              }
            ),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", className: "hs-btn ghost", onClick: () => actions.openCredentials(), children: t("Open credentials") })
          ] }),
          readOnly ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("p", { className: "hs-muted", children: [
            t("Read-only"),
            ":",
            " ",
            status.readOnlyReason ?? t("Only the owner can change cluster memory settings.")
          ] }) : null
        ] });
      }
      if (status.state === "restore-blocked") {
        return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: "hs-card", "data-state": "restore-blocked", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "hs-card-head", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)(StatusPill, { kind: "err", text: t("Restore blocked") }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h3", { children: t("Memory is not available") })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "hs-muted", children: t("No empty database was opened.") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "hs-meta", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { children: [
              t("Writer"),
              " ",
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("b", { children: status.writer?.nodeId ?? "\u2014" })
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { children: [
              t("Repository"),
              " ",
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("b", { children: status.settings.remote.url ?? "\u2014" })
            ] })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "hs-row", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
              "button",
              {
                type: "button",
                className: "hs-btn primary",
                disabled: readOnly || recoveryBusy,
                onClick: () => actions.runRecovery("retry-restore"),
                children: state.recoveryBusy === "retry-restore" ? t("Restore retry is running\u2026") : t("Retry restore")
              }
            ),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
              "button",
              {
                type: "button",
                className: "hs-btn",
                disabled: readOnly,
                onClick: () => actions.openWizard("edit"),
                children: t("Review settings")
              }
            ),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", className: "hs-btn ghost", onClick: () => actions.openCredentials(), children: t("Open credentials") })
          ] }),
          status.stateReason !== void 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "hs-muted", children: status.stateReason }) : null,
          readOnly ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("p", { className: "hs-muted", children: [
            t("Read-only"),
            ":",
            " ",
            status.readOnlyReason ?? t("Only the owner can change cluster memory settings.")
          ] }) : null
        ] });
      }
      if (status.state === "standalone") {
        return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: "hs-card", "data-state": "standalone", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "hs-card-head", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)(StatusPill, { kind: status.ready ? "ok" : "err", text: t("Local memory") }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h3", { children: status.ready ? t("Local memory is ready") : t("Memory is not available") })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "hs-muted", children: t("Standalone memory runs on this PC without a backup remote.") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "hs-row", children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "button",
            {
              type: "button",
              className: "hs-btn primary",
              onClick: () => actions.openCredentials(),
              children: t("Open credentials")
            }
          ) })
        ] });
      }
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: "hs-card", "data-state": "unavailable", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "hs-card-head", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(StatusPill, { kind: "err", text: t("Unavailable") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h3", { children: t("Memory is not available") })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "hs-muted", children: status.stateReason ?? t("No empty database was opened.") }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "hs-row", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", className: "hs-btn", onClick: () => actions.retry(), children: t("Retry") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", className: "hs-btn ghost", onClick: () => actions.openCredentials(), children: t("Open credentials") })
        ] })
      ] });
    }
    function WizardView(props) {
      const { state, status, credentials, t, actions } = props;
      const readOnly = status.readOnly === true;
      const ownerBusy = state.owner !== void 0 && state.owner.state !== "denied" && state.owner.state !== "cancelled" && state.owner.state !== "expired" && state.owner.state !== "failed";
      const busy = state.wizardBusy || ownerBusy;
      const draft = state.draft;
      const step = state.step;
      const continueDisabled = step === "credentials" && !credentialsComplete(credentials);
      const primaryLabel = state.wizardMode === "setup" ? t("Initialize memory") : t("Save changes");
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: "hs-wizard", "aria-label": t("Cluster memory setup"), children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("ol", { className: "hs-steps", "aria-label": t("Steps"), children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("li", { className: "hs-step", "aria-current": step === "repository" ? "step" : void 0, children: [
            "1 \xB7 ",
            t("Repository")
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("li", { className: "hs-step", "aria-current": step === "credentials" ? "step" : void 0, children: [
            "2 \xB7 ",
            t("Credentials")
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("li", { className: "hs-step", "aria-current": step === "summary" ? "step" : void 0, children: [
            "3 \xB7 ",
            state.wizardMode === "setup" ? t("Initialize") : t("Save changes")
          ] })
        ] }),
        state.wizardError !== void 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "hs-error", role: "alert", children: state.wizardError.message }) : null,
        step === "repository" ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "hs-field", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h3", { children: t("Repository") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "hs-field", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("label", { htmlFor: "hs-repository", children: t("Repository URL") }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
              "input",
              {
                id: "hs-repository",
                className: "hs-input",
                type: "text",
                autoComplete: "off",
                spellCheck: false,
                value: draft.repository,
                disabled: busy || readOnly,
                "aria-invalid": state.draftErrors.repository !== void 0,
                "aria-describedby": state.draftErrors.repository === void 0 ? void 0 : "hs-repository-error",
                onChange: (event) => actions.editDraft("repository", event.target.value)
              }
            ),
            state.draftErrors.repository !== void 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { id: "hs-repository-error", className: "hs-error", role: "alert", children: t(state.draftErrors.repository) }) : null
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "hs-field", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("label", { htmlFor: "hs-branch", children: t("Repository branch") }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
              "input",
              {
                id: "hs-branch",
                className: "hs-input",
                type: "text",
                autoComplete: "off",
                spellCheck: false,
                value: draft.branch,
                disabled: busy || readOnly,
                "aria-invalid": state.draftErrors.branch !== void 0,
                "aria-describedby": state.draftErrors.branch === void 0 ? void 0 : "hs-branch-error",
                onChange: (event) => actions.editDraft("branch", event.target.value)
              }
            ),
            state.draftErrors.branch !== void 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { id: "hs-branch-error", className: "hs-error", role: "alert", children: t(state.draftErrors.branch) }) : null
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "hs-field", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("label", { htmlFor: "hs-schedule", children: t("Backup schedule") }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
              "select",
              {
                id: "hs-schedule",
                className: "hs-select",
                value: String(draft.scheduleMinutes),
                disabled: busy || readOnly,
                onChange: (event) => actions.editDraft("scheduleMinutes", Number(event.target.value)),
                children: [
                  /* @__PURE__ */ (0, import_jsx_runtime.jsx)("option", { value: "5", children: t("Every 5 minutes") }),
                  /* @__PURE__ */ (0, import_jsx_runtime.jsx)("option", { value: "15", children: t("Every 15 minutes") }),
                  /* @__PURE__ */ (0, import_jsx_runtime.jsx)("option", { value: "60", children: t("Every 60 minutes") })
                ]
              }
            ),
            state.draftErrors.schedule !== void 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "hs-error", role: "alert", children: t(state.draftErrors.schedule) }) : null
          ] })
        ] }) : null,
        step === "credentials" ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "hs-field", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h3", { children: t("Credentials") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "hs-row", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
              StatusPill,
              {
                kind: credentials?.llm.configured ? "ok" : "err",
                text: `${t("DeepSeek API key")}: ${credentials?.llm.configured ? t("Configured") : t("Not configured")}`
              }
            ),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
              StatusPill,
              {
                kind: credentials?.git.configured ? "ok" : "err",
                text: `${t("Git access")}: ${credentials?.git.configured ? t("Configured") : t("Not configured")}`
              }
            )
          ] }),
          !credentialsComplete(credentials) ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "hs-muted", children: t("Continue is disabled until both credentials are configured.") }) : null,
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "hs-row", children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "button",
            {
              type: "button",
              className: "hs-btn",
              disabled: busy || readOnly,
              onClick: () => actions.openCredentials(),
              children: t("Open credentials")
            }
          ) })
        ] }) : null,
        step === "summary" ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "hs-field", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h3", { children: state.wizardMode === "setup" ? t("Initialize memory") : t("Save changes") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "hs-summary", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("dl", { className: "hs-kv", children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: t("Repository") }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dd", { children: draft.repository }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: t("Repository branch") }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dd", { children: draft.branch }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: t("Backup schedule") }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dd", { children: draft.scheduleMinutes === 60 ? t("Every 60 minutes") : draft.scheduleMinutes === 15 ? t("Every 15 minutes") : t("Every 5 minutes") }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: t("Credentials") }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("dd", { children: [
                t("Configured"),
                ":",
                " ",
                credentialsComplete(credentials) ? "LLM, Git" : t("Not configured")
              ] })
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("strong", { children: t("Full backup contents") }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("ul", { className: "hs-li", children: (status.fullBackupContents ?? []).map((item) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)("li", { children: item }, item)) })
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "hs-muted", children: state.wizardMode === "setup" ? t("Existing memory on other PCs is not merged automatically.") : t("Memory stays available while new settings are verified.") })
          ] })
        ] }) : null,
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "hs-row", children: [
          step !== "repository" ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "button",
            {
              type: "button",
              className: "hs-btn",
              disabled: busy,
              onClick: () => actions.backStep(),
              children: t("Back")
            }
          ) : null,
          step !== "summary" ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "button",
            {
              type: "button",
              className: "hs-btn primary",
              disabled: busy || readOnly || continueDisabled,
              onClick: () => actions.nextStep(),
              children: t("Continue")
            }
          ) : /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "button",
            {
              type: "button",
              className: "hs-btn primary",
              disabled: busy || readOnly,
              onClick: () => actions.saveOrBegin(),
              children: primaryLabel
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "button",
            {
              type: "button",
              className: "hs-btn ghost",
              disabled: busy && state.owner === void 0,
              onClick: () => actions.cancelWizard(),
              children: t("Cancel")
            }
          )
        ] })
      ] });
    }
    function HindsightSettingsView(props) {
      const { state, t = identity } = props;
      const actions = defaultActions(props.actions);
      const credentials = state.credentials ?? state.status?.credentials;
      const busy = state.wizardBusy || state.recoveryBusy !== void 0;
      const modalOpen = state.credentialDialogOpen || state.owner !== void 0;
      const notice = state.wizardOpen && state.notice?.kind === "error" && state.wizardError?.message === state.notice.text ? void 0 : state.notice;
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "hs-settings", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("style", { children: CSS }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
          "div",
          {
            className: "hs-settings-main",
            ...modalOpen ? { inert: true, "aria-hidden": true } : {},
            children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "hs-sr", role: "status", "aria-live": "polite", children: notice?.text ?? "" }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h2", { children: t("Hindsight memory settings") }),
              notice !== void 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
                "div",
                {
                  className: `hs-notice ${notice.kind === "ok" ? "ok" : notice.kind === "error" ? "error" : ""}`,
                  role: notice.kind === "error" ? "alert" : void 0,
                  children: notice.text
                }
              ) : null,
              state.status === void 0 ? state.statusLoading || state.statusError === void 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: "hs-card", role: "status", "aria-live": "polite", children: [
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "hs-spinner", "aria-hidden": "true" }),
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { children: t("Checking memory status\u2026") })
              ] }) : /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: "hs-card", "data-state": "unavailable", children: [
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)(StatusPill, { kind: "err", text: t("Unavailable") }),
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h3", { children: t("Memory status is unavailable") }),
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "hs-error", role: "alert", children: state.statusError.message }),
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "hs-row", children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", className: "hs-btn", onClick: () => actions.retry(), children: t("Retry") }) })
              ] }) : state.wizardOpen ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
                WizardView,
                {
                  state,
                  status: state.status,
                  credentials,
                  t,
                  actions
                }
              ) : /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)(StatusCardView, { status: state.status, state, t, actions }),
                /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("p", { className: "hs-muted", children: [
                  t("Runtime"),
                  ": ",
                  state.status.runtimeVersion ?? "\u2014",
                  " \xB7 ",
                  t("Health"),
                  ":",
                  " ",
                  state.status.health ?? "\u2014"
                ] })
              ] }),
              busy && !state.owner ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "hs-muted", role: "status", children: t("Working\u2026") }) : null
            ]
          }
        ),
        state.credentialDialogOpen ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          CredentialDialog,
          {
            state,
            credentials,
            t,
            actions,
            inactive: state.owner !== void 0
          }
        ) : null,
        state.owner !== void 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)(OwnerDialog, { owner: state.owner, t, actions }) : null
      ] });
    }
    function HindsightSettingsPage(props) {
      const { store, t = identity } = props;
      const state = (0, import_react.useSyncExternalStore)(store.subscribe, store.getSnapshot, store.getSnapshot);
      const restorer = (0, import_react.useRef)(void 0);
      (0, import_react.useEffect)(() => {
        store.start();
        return () => store.stop();
      }, [store]);
      const rememberFocus = () => {
        restorer.current = captureFocusRestorer();
      };
      const restoreFocus = () => {
        restorer.current?.restore();
        restorer.current = void 0;
      };
      const actions = {
        retry: () => void store.refresh(),
        openWizard: (mode) => {
          rememberFocus();
          store.openWizard(mode);
        },
        editDraft: (field, value) => store.editDraft(field, value),
        nextStep: () => void store.nextWizardStep(),
        backStep: () => store.backWizardStep(),
        cancelWizard: () => {
          store.closeWizard();
          restoreFocus();
        },
        saveOrBegin: () => void store.saveLocalOrBegin(),
        retryOwner: () => void store.retryOwner(),
        cancelOwner: () => {
          store.setOwnerDismissed();
        },
        cancelOwnerApproval: () => void store.cancelOwnerApproval(),
        openCredentials: () => {
          store.openCredentialDialog();
        },
        closeCredentials: () => {
          void store.closeCredentialDialog();
        },
        beginCredentialEdit: (kind) => store.beginCredentialEdit(kind),
        cancelCredentialEdit: () => store.cancelCredentialEdit(),
        setCredentialValue: (value) => store.setCredentialValue(value),
        submitCredential: () => void store.submitCredential(),
        runRecovery: (action) => void store.runRecovery(action)
      };
      return /* @__PURE__ */ (0, import_jsx_runtime.jsx)(HindsightSettingsView, { state, t, actions });
    }

    // packages/plugin-hindsight/src/client/store.ts
    var EMPTY_DRAFT = { repository: "", branch: "", scheduleMinutes: 5 };
    function errorView(error, secretValue) {
      let code = "operation-failed";
      let message = "The operation failed. Try again.";
      let details;
      if (error instanceof HindsightApiError || isHindsightApiError(error)) {
        code = error.code;
        message = error.message;
        details = error.details;
      } else if (error instanceof Error) {
        message = error.message;
      }
      if (secretValue !== void 0 && secretValue !== "" && message.includes(secretValue)) {
        message = "The operation failed. Check the cause and try again.";
      }
      return { code, message, ...details === void 0 ? {} : { details } };
    }
    function summaryFromHandle(handle) {
      if (handle.summary !== void 0) return handle.summary;
      return void 0;
    }
    var HindsightSettingsStore = class {
      api;
      options;
      state = {
        statusLoading: true,
        credentialsLoading: false,
        wizardOpen: false,
        wizardMode: "setup",
        step: "repository",
        savedDraft: EMPTY_DRAFT,
        draft: EMPTY_DRAFT,
        draftErrors: {},
        wizardBusy: false,
        credentialDialogOpen: false,
        credentialValue: "",
        credentialBusy: false
      };
      listeners = /* @__PURE__ */ new Set();
      started = false;
      pollTimer;
      ownerApplying = false;
      pollIntervalMs;
      schedule;
      cancelSchedule;
      constructor(api, options = {}) {
        this.api = api;
        this.options = options;
        this.pollIntervalMs = options.pollIntervalMs ?? 900;
        this.schedule = options.schedule ?? ((callback, ms) => setTimeout(callback, ms));
        this.cancelSchedule = options.cancelSchedule ?? ((timer) => clearTimeout(timer));
      }
      getSnapshot = () => this.state;
      subscribe = (listener) => {
        this.listeners.add(listener);
        return () => {
          this.listeners.delete(listener);
        };
      };
      set(patch) {
        this.state = { ...this.state, ...patch };
        for (const listener of [...this.listeners]) listener();
      }
      setNotice(kind, text) {
        this.set({ notice: { kind, text } });
      }
      start() {
        if (this.started) return;
        this.started = true;
        void this.refresh();
      }
      stop() {
        this.started = false;
        this.stopOwnerPolling();
      }
      async refresh() {
        await Promise.all([this.refreshStatus(), this.refreshCredentials()]);
      }
      async refreshStatus() {
        if (this.state.status === void 0) this.set({ statusLoading: true, statusError: void 0 });
        try {
          const status = await this.api.getStatus();
          const savedDraft = settingsDraftFromSaved(status.settings);
          const patch = {
            status,
            statusLoading: false,
            statusError: void 0,
            ...this.state.wizardOpen && this.state.step !== "repository" ? {} : { credentials: status.credentials },
            savedDraft,
            ...!this.state.wizardOpen ? { draft: savedDraft, draftErrors: {} } : {}
          };
          this.set(patch);
          return status;
        } catch (error) {
          this.set({
            statusLoading: false,
            statusError: errorView(error)
          });
          return void 0;
        }
      }
      async refreshCredentials() {
        this.set({ credentialsLoading: true, credentialsError: void 0 });
        try {
          const credentials = await this.api.getCredentials(
            this.state.wizardOpen && this.state.step !== "repository" ? { url: this.state.draft.repository, branch: this.state.draft.branch } : void 0
          );
          this.set({ credentials, credentialsLoading: false });
        } catch (error) {
          this.set({
            credentialsLoading: false,
            credentialsError: errorView(error)
          });
        }
      }
      openWizard(mode = "setup") {
        const status = this.state.status;
        if (status === void 0) return;
        if (status.readOnly) return;
        const savedDraft = settingsDraftFromSaved(status.settings);
        this.set({
          wizardOpen: true,
          wizardMode: mode,
          step: "repository",
          savedDraft,
          draft: savedDraft,
          draftErrors: {},
          wizardError: void 0,
          wizardBusy: false,
          notice: void 0
        });
        void this.refreshCredentials();
      }
      closeWizard() {
        const owner = this.state.owner;
        if (owner !== void 0) void this.cancelOwnerApproval();
        this.set({
          wizardOpen: false,
          draft: this.state.savedDraft,
          draftErrors: {},
          wizardError: void 0,
          wizardBusy: false
        });
      }
      editDraft(field, value) {
        const draft = field === "repository" ? { ...this.state.draft, repository: String(value) } : field === "branch" ? { ...this.state.draft, branch: String(value) } : { ...this.state.draft, scheduleMinutes: Number(value) };
        const errors = {
          ...this.state.draftErrors
        };
        if (field === "repository") delete errors.repository;
        if (field === "branch") delete errors.branch;
        if (field === "scheduleMinutes") delete errors.schedule;
        this.set({ draft, draftErrors: errors, wizardError: void 0 });
      }
      async nextWizardStep() {
        if (this.state.wizardBusy) return false;
        if (this.state.step === "repository") {
          const errors = validateSettingsDraft(this.state.draft);
          if (Object.keys(errors).length > 0) {
            this.set({ draftErrors: errors, step: "repository" });
            return false;
          }
          this.set({ wizardBusy: true, wizardError: void 0 });
          try {
            const verification = await this.api.verifyRepository({
              url: this.state.draft.repository,
              branch: this.state.draft.branch
            });
            if (!verification.ok) {
              this.set({
                wizardBusy: false,
                step: "repository",
                draftErrors: {
                  repository: verification.reason ?? "The repository is not reachable yet. Check the remote and try again."
                }
              });
              return false;
            }
          } catch (error) {
            const view = errorView(error);
            if (view.code === "invalid-request") {
              this.set({
                wizardBusy: false,
                step: "repository",
                draftErrors: {
                  repository: this.state.draft.repository.trim() === "" ? "Repository URL is required." : "Repository URL must be a valid https://, ssh://git@ or git@host:path remote without credentials, query or fragment."
                }
              });
            } else {
              this.set({
                wizardBusy: false,
                step: "repository",
                draftErrors: {
                  repository: "The repository is not reachable yet. Check the remote and try again."
                }
              });
            }
            return false;
          }
          this.set({ wizardBusy: false, step: "credentials", draftErrors: {} });
          await this.refreshCredentials();
          return true;
        }
        if (this.state.step === "credentials") {
          const credentials = this.effectiveCredentials();
          if (!credentialsComplete(credentials)) {
            this.set({
              wizardError: {
                code: "credentials-required",
                message: "Continue is disabled until both credentials are configured."
              }
            });
            return false;
          }
          this.set({ step: "summary", wizardError: void 0 });
          return true;
        }
        return false;
      }
      backWizardStep() {
        if (this.state.wizardBusy) return;
        if (this.state.step === "summary") this.set({ step: "credentials", wizardError: void 0 });
        else if (this.state.step === "credentials")
          this.set({ step: "repository", wizardError: void 0 });
      }
      async saveLocalOrBegin() {
        if (this.state.wizardBusy || this.isOwnerActive()) return;
        const status = this.state.status;
        if (status === void 0) return;
        const validation = validateDraftAsSettings(this.state.draft, status.settings);
        if (!validation.ok) {
          this.set({
            draftErrors: validation.errors,
            step: "repository",
            wizardError: {
              code: "invalid-request",
              message: validation.errors.repository ?? validation.errors.branch ?? validation.errors.schedule ?? "Review the repository values."
            }
          });
          return;
        }
        const credentials = this.effectiveCredentials();
        if (!credentialsComplete(credentials)) {
          this.set({
            step: "credentials",
            wizardError: {
              code: "credentials-required",
              message: "Continue is disabled until both credentials are configured."
            }
          });
          return;
        }
        const settings = validation.settings ?? settingsFromDraft(this.state.draft, status.settings);
        if (status.policy === "standalone") {
          this.set({ wizardBusy: true, wizardError: void 0 });
          try {
            const saved = await this.api.saveStandaloneSettings({
              settings,
              expectedRevision: status.settingsRevision
            });
            this.set({
              wizardBusy: false,
              wizardOpen: false,
              savedDraft: settingsDraftFromSaved(saved.settings),
              draft: settingsDraftFromSaved(saved.settings),
              draftErrors: {}
            });
            this.setNotice("ok", "Settings saved.");
            await this.refreshStatus();
          } catch (error) {
            this.set({
              wizardBusy: false,
              wizardError: {
                ...errorView(error),
                message: "Settings could not be saved. Your draft was kept."
              }
            });
            if (isHindsightApiError(error) && error.code === "conflict") {
              void this.refreshStatus();
            }
          }
          return;
        }
        const operation = this.state.wizardMode === "setup" ? "initialize" : "settings.save";
        this.set({ wizardBusy: true, wizardError: void 0 });
        try {
          const handle = await this.api.beginOwner({
            operation,
            settings,
            expectedRevision: status.settingsRevision
          });
          this.set({ wizardBusy: false });
          await this.activateOwner(handle, operation);
        } catch (error) {
          this.set({
            wizardBusy: false,
            wizardError: errorView(error)
          });
        }
      }
      effectiveCredentials() {
        return this.state.credentials ?? this.state.status?.credentials;
      }
      openCredentialDialog() {
        this.set({
          credentialDialogOpen: true,
          credentialEditKind: void 0,
          credentialEditMode: void 0,
          credentialValue: "",
          credentialError: void 0,
          credentialBusy: false
        });
        void this.refreshCredentials();
      }
      async closeCredentialDialog() {
        const owner = this.state.owner;
        if (owner !== void 0 && owner.operation === "credential.write") {
          if (this.isOwnerActive()) await this.cancelOwnerApproval();
          else this.setOwnerDismissed();
        }
        this.set({
          credentialDialogOpen: false,
          credentialEditKind: void 0,
          credentialEditMode: void 0,
          credentialValue: "",
          credentialError: void 0,
          credentialBusy: false
        });
      }
      beginCredentialEdit(kind) {
        if (this.state.status?.readOnly === true) return;
        const credentials = this.effectiveCredentials();
        const mode = credentials?.[kind]?.configured === true ? "replace" : "set";
        this.set({
          credentialEditKind: kind,
          credentialEditMode: mode,
          credentialValue: "",
          credentialError: void 0
        });
      }
      cancelCredentialEdit() {
        this.set({
          credentialEditKind: void 0,
          credentialEditMode: void 0,
          credentialValue: "",
          credentialError: void 0
        });
      }
      setCredentialValue(value) {
        this.set({
          credentialValue: value,
          ...this.state.credentialError?.code === "invalid-request" ? { credentialError: void 0 } : {}
        });
      }
      async submitCredential() {
        if (this.state.credentialBusy || this.isOwnerActive()) return;
        const kind = this.state.credentialEditKind;
        if (kind === void 0) return;
        const value = this.state.credentialValue;
        if (value.trim() === "") {
          this.set({
            credentialError: { code: "invalid-request", message: "Credential value is required." }
          });
          return;
        }
        const status = this.state.status;
        if (status === void 0) return;
        if (status.readOnly) return;
        if (status.policy === "standalone") {
          this.set({ credentialBusy: true, credentialError: void 0 });
          try {
            await this.api.writeStandaloneCredential(kind, value);
            this.set({
              credentialBusy: false,
              credentialEditKind: void 0,
              credentialEditMode: void 0,
              credentialValue: "",
              credentialError: void 0
            });
            this.setNotice("ok", "The credential was saved.");
            await this.refreshCredentials();
            await this.refreshStatus();
          } catch (error) {
            this.set({
              credentialBusy: false,
              credentialError: {
                ...errorView(error, value),
                message: "The credential store could not save the value. Request a new confirmation and try again."
              }
            });
          }
          return;
        }
        const mode = this.state.credentialEditMode ?? "set";
        this.set({ credentialBusy: true, credentialError: void 0 });
        try {
          const handle = await this.api.beginOwner({
            operation: "credential.write",
            credentialKind: kind,
            credentialMode: mode,
            revision: status.settingsRevision
          });
          this.set({ credentialBusy: false });
          await this.activateOwner(handle, "credential.write");
        } catch (error) {
          this.set({
            credentialBusy: false,
            credentialError: errorView(error, value)
          });
        }
      }
      isOwnerActive() {
        return this.state.owner !== void 0 && this.state.owner.state !== "denied" && this.state.owner.state !== "cancelled" && this.state.owner.state !== "expired" && this.state.owner.state !== "failed";
      }
      async activateOwner(handle, operation) {
        const owner = {
          requestId: handle.requestId,
          url: handle.url,
          expiresAt: handle.expiresAt,
          label: handle.label,
          action: handle.action,
          targetNode: handle.targetNode,
          operation,
          ...summaryFromHandle(handle) === void 0 ? {} : { summary: summaryFromHandle(handle) },
          state: "waiting"
        };
        this.ownerApplying = false;
        this.set({ owner });
        this.startOwnerPolling();
        const opened = (this.options.openPage ?? ((url) => openHindsightOwnerPage(url)))(handle.url);
        if (!opened.opened) {
          try {
            const status = await this.api.browserUnavailable(
              handle.requestId,
              opened.reason ?? "system browser is not available"
            );
            this.handleOwnerTerminal(status, "failed");
          } catch (error) {
            this.setOwnerFailure(errorView(error, this.state.credentialValue));
          }
        }
      }
      startOwnerPolling() {
        if (this.pollIntervalMs <= 0) return;
        this.stopOwnerPolling();
        this.pollTimer = this.schedule(() => {
          this.pollTimer = void 0;
          void this.refreshOwner().then(() => {
            if (this.isOwnerActive() && this.started) this.startOwnerPolling();
          });
        }, this.pollIntervalMs);
      }
      stopOwnerPolling() {
        if (this.pollTimer !== void 0) {
          this.cancelSchedule(this.pollTimer);
          this.pollTimer = void 0;
        }
      }
      async refreshOwner() {
        const owner = this.state.owner;
        if (owner === void 0) return;
        if (owner.state === "applying") return;
        try {
          const status = await this.api.getOwnerStatus(owner.requestId);
          if (status.state === "pending") {
            this.set({ owner: { ...owner, state: "waiting" } });
            return;
          }
          if (status.state === "approved") {
            await this.applyApprovedOwner(owner, status);
            return;
          }
          this.handleOwnerTerminal(status, status.state);
        } catch (error) {
          this.setOwnerFailure(errorView(error, this.state.credentialValue));
        }
      }
      handleOwnerTerminal(status, state) {
        const owner = this.state.owner;
        if (owner === void 0) return;
        const error = status.error;
        const message = state === "denied" ? "Owner denied this request. Nothing was changed." : state === "cancelled" ? "Owner confirmation was cancelled. Nothing was changed." : state === "expired" ? "Owner confirmation expired. Start a new confirmation to try again." : error?.message ?? "Owner operation failed. Nothing was changed.";
        const view = {
          code: error?.code ?? (state === "denied" ? "owner-denied" : state === "cancelled" ? "owner-approval-cancelled" : state === "expired" ? "owner-approval-expired" : "owner-verification-failed"),
          message
        };
        const credentialOperation = owner.operation === "credential.write";
        const clearSecret = credentialOperation && (state === "denied" || state === "cancelled" || state === "expired");
        this.stopOwnerPolling();
        this.set({
          owner: { ...owner, state, error: view },
          wizardBusy: false,
          credentialBusy: false,
          ...credentialOperation ? {
            credentialError: view,
            ...clearSecret ? { credentialValue: "" } : {}
          } : { wizardError: view }
        });
        if (!credentialOperation) {
          this.setNotice("error", message);
        }
      }
      setOwnerFailure(error) {
        const owner = this.state.owner;
        this.stopOwnerPolling();
        if (owner === void 0) return;
        const credentialOperation = owner.operation === "credential.write";
        this.set({
          owner: { ...owner, state: "failed", error },
          wizardBusy: false,
          credentialBusy: false,
          ...credentialOperation ? { credentialError: error } : { wizardError: error },
          notice: { kind: "error", text: error.message }
        });
      }
      async applyApprovedOwner(owner, status) {
        if (this.ownerApplying) return;
        this.ownerApplying = true;
        this.stopOwnerPolling();
        this.set({ owner: { ...owner, state: "applying" } });
        try {
          if (owner.operation === "credential.write") {
            const kind = owner.summary?.credentialKind ?? this.state.credentialEditKind;
            const value = this.state.credentialValue;
            if (kind === void 0 || value.trim() === "") {
              this.setOwnerFailure({
                code: "invalid-request",
                message: "Credential value is required."
              });
              this.ownerApplying = false;
              return;
            }
            try {
              await this.api.writeCredentialWithOwner({
                requestId: owner.requestId,
                kind,
                value
              });
              this.set({
                owner: void 0,
                credentialValue: "",
                credentialError: void 0,
                credentialEditKind: void 0,
                credentialEditMode: void 0,
                credentialBusy: false
              });
              this.setNotice("ok", "The credential was saved.");
              await this.refreshCredentials();
              await this.refreshStatus();
            } catch (error) {
              const view = errorView(error, value);
              const message = view.code === "credential-store-failed" ? "The credential store could not save the value. Request a new confirmation and try again." : view.message;
              this.set({
                owner: { ...owner, state: "failed", error: { ...view, message } },
                credentialError: { ...view, message },
                credentialBusy: false
              });
              this.setNotice("error", message);
            }
            this.ownerApplying = false;
            return;
          }
          if (owner.operation === "initialize") {
            try {
              await this.api.initializeWithOwner(owner.requestId);
              this.set({
                owner: void 0,
                wizardOpen: false,
                wizardBusy: false,
                wizardError: void 0
              });
              this.setNotice("ok", "Memory initialized and verified.");
              await this.refreshStatus();
            } catch (error) {
              const view = errorView(error);
              this.set({
                owner: { ...owner, state: "failed", error: view },
                wizardBusy: false,
                wizardError: {
                  ...view,
                  message: "Memory was not initialized. Your draft was kept; review the cause and request a new confirmation."
                }
              });
              this.setNotice(
                "error",
                "Memory was not initialized. Your draft was kept; review the cause and request a new confirmation."
              );
              void this.refreshStatus();
            }
            this.ownerApplying = false;
            return;
          }
          try {
            const result = await this.api.saveSettingsWithOwner(owner.requestId);
            const savedSettings = result.settings;
            const revision = typeof result.revision === "number" ? result.revision : void 0;
            if (savedSettings !== void 0) {
              const nextDraft = settingsDraftFromSaved(savedSettings);
              this.set({
                owner: void 0,
                wizardOpen: false,
                wizardBusy: false,
                wizardError: void 0,
                savedDraft: nextDraft,
                draft: nextDraft,
                status: this.state.status === void 0 ? void 0 : {
                  ...this.state.status,
                  settings: savedSettings,
                  settingsRevision: revision ?? this.state.status.settingsRevision
                }
              });
            } else {
              this.set({
                owner: void 0,
                wizardOpen: false,
                wizardBusy: false,
                wizardError: void 0
              });
            }
            this.setNotice("ok", "Settings saved.");
            await this.refreshStatus();
          } catch (error) {
            const view = errorView(error);
            const message = "Settings could not be saved. Your draft was kept.";
            this.set({
              owner: {
                ...owner,
                state: "failed",
                error: { ...view, message: `${view.message} ${message}` }
              },
              wizardBusy: false,
              wizardError: { ...view, message }
            });
            this.setNotice("error", message);
            if (view.code === "conflict") void this.refreshStatus();
          }
        } finally {
          this.ownerApplying = false;
          void status;
        }
      }
      async cancelOwnerApproval() {
        const owner = this.state.owner;
        if (owner === void 0 || owner.state === "applying" || owner.state === "failed" || owner.state === "denied" || owner.state === "cancelled" || owner.state === "expired") {
          return;
        }
        try {
          await this.api.cancelOwner(owner.requestId);
          const credential = owner.operation === "credential.write";
          this.set({
            owner: void 0,
            wizardBusy: false,
            credentialBusy: false,
            ...credential ? { credentialValue: "", credentialEditKind: void 0, credentialEditMode: void 0 } : {}
          });
          this.stopOwnerPolling();
          this.setNotice("info", "Owner confirmation was cancelled. Nothing was changed.");
        } catch (error) {
          this.setOwnerFailure(errorView(error, this.state.credentialValue));
        }
      }
      async retryOwner() {
        const owner = this.state.owner;
        if (owner === void 0) return;
        if (owner.operation === "credential.write") {
          await this.submitCredential();
          return;
        }
        await this.saveLocalOrBegin();
      }
      setOwnerDismissed() {
        const owner = this.state.owner;
        if (owner === void 0 || owner.state === "applying") return;
        this.stopOwnerPolling();
        this.set({ owner: void 0 });
      }
      async runRecovery(action) {
        if (this.state.recoveryBusy !== void 0) return;
        if (this.state.status?.readOnly === true) return;
        this.set({ recoveryBusy: action });
        try {
          const result = await this.api.recovery(action);
          if (!result.ok) {
            this.setNotice("error", result.message ?? "The recovery action failed.");
          } else if (action === "backup-local" && result.queued === true) {
            this.setNotice("info", "Local backup queued. It will publish when the remote is available.");
          } else if (action === "backup-local") {
            this.setNotice("ok", "Back up now completed.");
          } else if (action === "check-remote") {
            this.setNotice("ok", "Remote check completed.");
          } else {
            this.setNotice("ok", "Restore retry completed.");
          }
        } catch (error) {
          this.setNotice("error", errorView(error).message);
        } finally {
          this.set({ recoveryBusy: void 0 });
          await this.refreshStatus();
        }
      }
    };
    function createHindsightSettingsStore(api, options = {}) {
      return new HindsightSettingsStore(api, options);
    }

    // packages/plugin-hindsight/src/client/index.tsx
    var import_jsx_runtime2 = require("react/jsx-runtime");
    var name = "@dsh-studio/plugin-hindsight";
    var inject = ["slots", "locale"];
    function HindsightMemoryIcon(props) {
      const size = props.size ?? 16;
      return /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("svg", { width: size, height: size, viewBox: "0 0 16 16", fill: "none", "aria-hidden": "true", children: [
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
          "path",
          {
            d: "M8 1.5 13.5 4v4.2c0 3-2.2 5.1-5.5 6.3-3.3-1.2-5.5-3.3-5.5-6.3V4L8 1.5Z",
            stroke: "currentColor",
            strokeWidth: "1.2",
            strokeLinejoin: "round"
          }
        ),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
          "path",
          {
            d: "M5.4 7.7 7.2 9.5l3.4-3.4",
            stroke: "currentColor",
            strokeWidth: "1.2",
            strokeLinecap: "round"
          }
        )
      ] });
    }
    function activate(ctx, options = {}) {
      const slots = ctx.get("slots");
      if (slots === void 0 || typeof slots.inject !== "function" || typeof slots.register !== "function") {
        return void 0;
      }
      const locale = ctx.get("locale");
      const t = registerLocale({ effect: (callback) => ctx.effect?.(callback) }, locale);
      const store = createHindsightSettingsStore(
        options.api ?? createHindsightHostApi(),
        options.storeOptions
      );
      const effect = (callback, label) => {
        if (typeof ctx.effect === "function") ctx.effect(callback, label);
        else callback();
      };
      const Section = () => /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(HindsightSettingsPage, { store, t });
      effect(
        () => slots.inject(
          "settings.section",
          () => slots.register(
            {
              name: "settings.section",
              id: "hindsight-memory",
              order: 220,
              label: () => t("Hindsight memory"),
              locale: NS
            },
            Section
          )
        ),
        "hindsight memory settings section"
      );
      effect(
        () => slots.inject(
          "settings.section.icon",
          () => slots.register(
            {
              name: "settings.section.icon",
              id: "hindsight-memory",
              order: 220
            },
            HindsightMemoryIcon
          )
        ),
        "hindsight memory settings icon"
      );
      effect(() => () => store.stop(), "hindsight settings store");
      return store;
    }
    function apply(ctx) {
      activate(ctx);
    }
    return module.exports;
  },
});
