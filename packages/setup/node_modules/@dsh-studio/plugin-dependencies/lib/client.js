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
      DependenciesSettingsPage: () => DependenciesSettingsPage,
      EN: () => EN,
      NS: () => NS,
      ROW_CONFIG_KEYS: () => ROW_CONFIG_KEYS,
      RU: () => RU,
      apply: () => apply,
      inject: () => inject
    });
    module.exports = __toCommonJS(index_exports);

    // packages/plugin-dependencies/src/client/page.tsx
    var import_react = require("react");

    // packages/plugin-dependencies/src/client/settings.ts
    var FREQUENCIES = ["weekly", "biweekly", "monthly"];
    function isRecord(value) {
      return typeof value === "object" && value !== null && !Array.isArray(value);
    }
    function isFrequency(value) {
      return value === "weekly" || value === "biweekly" || value === "monthly";
    }
    function readSettings(value) {
      const record2 = isRecord(value) ? value : {};
      const rawFrequency = record2.frequency;
      const valid = isFrequency(rawFrequency);
      const repositories = Array.isArray(record2.repositories) ? record2.repositories.filter((id) => typeof id === "string") : void 0;
      const standaloneConfirmedFor = typeof record2.standaloneConfirmedFor === "string" && record2.standaloneConfirmedFor !== "" ? record2.standaloneConfirmedFor : void 0;
      return {
        frequency: valid ? rawFrequency : "weekly",
        repositories,
        standaloneConfirmedFor,
        invalidFrequency: rawFrequency !== void 0 && !valid
      };
    }
    function gitRepositoryIds(repositories) {
      return repositories.filter((repository) => repository.isGit).map((repository) => repository.id);
    }
    function initialSelection(repositories, configured) {
      const gitIds = gitRepositoryIds(repositories);
      if (configured === void 0) return gitIds;
      const allowed = new Set(configured);
      return gitIds.filter((id) => allowed.has(id));
    }
    function effectiveSelection(draft, repositories, configured) {
      const gitIds = gitRepositoryIds(repositories);
      if (draft.selected === null) return initialSelection(repositories, configured);
      const allowed = new Set(draft.selected);
      return gitIds.filter((id) => allowed.has(id));
    }
    function draftFromValues(value) {
      return { frequency: readSettings(value).frequency, selected: null };
    }
    function toggleRepository(draft, value, repositories, id, checked) {
      if (!repositories.some((repository) => repository.isGit && repository.id === id)) return draft;
      const settings = readSettings(value);
      const current = new Set(effectiveSelection(draft, repositories, settings.repositories));
      if (checked) current.add(id);
      else current.delete(id);
      return {
        ...draft,
        selected: gitRepositoryIds(repositories).filter((repoId) => current.has(repoId))
      };
    }
    function clearSelection(draft) {
      return { ...draft, selected: [] };
    }
    function sameIds(left, right) {
      return left.length === right.length && left.every((id, index) => id === right[index]);
    }
    function sameSettings(draft, value, repositories) {
      const settings = readSettings(value);
      if (settings.invalidFrequency || draft.frequency !== settings.frequency) return false;
      return sameIds(
        effectiveSelection(draft, repositories, settings.repositories),
        initialSelection(repositories, settings.repositories)
      );
    }
    function buildSettingsOps(draft, value, repositories) {
      const settings = readSettings(value);
      const initial = initialSelection(repositories, settings.repositories);
      const selection = effectiveSelection(draft, repositories, settings.repositories);
      const ops = [];
      if (settings.repositories === void 0 || !sameIds(selection, initial)) {
        ops.push({ op: "set", path: ["repositories"], value: selection });
      }
      if (settings.invalidFrequency || draft.frequency !== settings.frequency) {
        ops.push({ op: "set", path: ["frequency"], value: draft.frequency });
      }
      return ops;
    }
    function confirmStandaloneOps(confirmationId) {
      return [{ op: "set", path: ["standaloneConfirmedFor"], value: confirmationId }];
    }
    function repositoryCountForm(count) {
      const mod10 = count % 10;
      const mod100 = count % 100;
      if (mod10 === 1 && mod100 !== 11) return "one";
      if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return "few";
      return "many";
    }
    function formatLocalDateTime(value) {
      if (typeof value !== "string" || value.trim() === "") return null;
      const date = new Date(value);
      if (Number.isNaN(date.getTime())) return null;
      return new Intl.DateTimeFormat(void 0, {
        weekday: "long",
        day: "numeric",
        month: "long",
        hour: "2-digit",
        minute: "2-digit"
      }).format(date);
    }

    // packages/plugin-dependencies/src/client/status.ts
    var STATUS_PATH = "api/plugins/dsh-studio-dependencies/status";
    function record(value, label) {
      if (typeof value !== "object" || value === null || Array.isArray(value)) {
        throw new Error(`Invalid dependencies status: ${label} must be an object.`);
      }
      return value;
    }
    function text(value, label) {
      if (typeof value !== "string") {
        throw new Error(`Invalid dependencies status: ${label} must be a string.`);
      }
      return value;
    }
    function nullableText(value, label) {
      return value === null ? null : text(value, label);
    }
    function flag(value, label) {
      if (typeof value !== "boolean") {
        throw new Error(`Invalid dependencies status: ${label} must be a boolean.`);
      }
      return value;
    }
    function oneOf(value, allowed, label) {
      if (typeof value !== "string" || !allowed.includes(value)) {
        throw new Error(`Invalid dependencies status: ${label} has an unsupported value.`);
      }
      return value;
    }
    var PLACEMENT_STATUSES = ["configured", "unconfigured", "unknown"];
    var PLACEMENT_MODES = ["cluster", "standalone", "blocked"];
    var FREQUENCY_VALUES = ["weekly", "biweekly", "monthly"];
    var ESCALATION_STATUSES = ["pending", "published", "blocked", "dismissed"];
    function decodePlacement(value) {
      const placement = record(value, "placement");
      return {
        status: oneOf(placement.status, PLACEMENT_STATUSES, "placement.status"),
        mode: oneOf(placement.mode, PLACEMENT_MODES, "placement.mode"),
        previouslyConfigured: flag(placement.previouslyConfigured, "placement.previouslyConfigured"),
        confirmationRequired: flag(placement.confirmationRequired, "placement.confirmationRequired"),
        confirmationId: nullableText(placement.confirmationId, "placement.confirmationId"),
        providerAvailable: flag(placement.providerAvailable, "placement.providerAvailable"),
        reason: nullableText(placement.reason, "placement.reason")
      };
    }
    function decodeRepository(value, index) {
      const prefix = `repositories[${String(index)}]`;
      const repository = record(value, prefix);
      return {
        id: text(repository.id, `${prefix}.id`),
        workspaceId: text(repository.workspaceId, `${prefix}.workspaceId`),
        title: text(repository.title, `${prefix}.title`),
        path: text(repository.path, `${prefix}.path`),
        isGit: flag(repository.isGit, `${prefix}.isGit`),
        selected: flag(repository.selected, `${prefix}.selected`)
      };
    }
    function decodeEscalation(value, index) {
      const prefix = `escalations[${String(index)}]`;
      const escalation = record(value, prefix);
      return {
        key: text(escalation.key, `${prefix}.key`),
        occurrenceAt: text(escalation.occurrenceAt, `${prefix}.occurrenceAt`),
        repository: text(escalation.repository, `${prefix}.repository`),
        cause: text(escalation.cause, `${prefix}.cause`),
        status: oneOf(escalation.status, ESCALATION_STATUSES, `${prefix}.status`),
        url: nullableText(escalation.url, `${prefix}.url`)
      };
    }
    function decodeStatusPayload(value) {
      const payload = record(value, "payload");
      if (!Array.isArray(payload.repositories)) {
        throw new Error("Invalid dependencies status: repositories must be an array.");
      }
      if (!Array.isArray(payload.escalations)) {
        throw new Error("Invalid dependencies status: escalations must be an array.");
      }
      return {
        placement: decodePlacement(payload.placement),
        frequency: oneOf(payload.frequency, FREQUENCY_VALUES, "frequency"),
        nextRunAt: nullableText(payload.nextRunAt, "nextRunAt"),
        repositories: payload.repositories.map(decodeRepository),
        escalations: payload.escalations.map(decodeEscalation)
      };
    }
    async function fetchStatus(requester = fetch) {
      const response = await requester(STATUS_PATH, { headers: { accept: "application/json" } });
      if (!response.ok) {
        throw new Error(`Dependencies status request failed (HTTP ${String(response.status)}).`);
      }
      return decodeStatusPayload(await response.json());
    }

    // packages/plugin-dependencies/src/client/page.tsx
    var import_jsx_runtime = require("react/jsx-runtime");
    var EN = {
      title: "Dependencies",
      lead: "Weekly checks of the selected repositories: prepares dependency updates with code adaptation, and suggests replacing bespoke implementations with maintained libraries.",
      summary: "Choose local repositories and how often Dependencies prepares update PRs and replacement ideas.",
      loading: "Loading settings\u2026",
      unavailable: "The configuration form is not available. Reload the page and try again.",
      readOnly: "The profile is read-only; these settings cannot be changed here.",
      statusLoading: "Loading repository and placement status\u2026",
      statusError: "Could not load the Dependencies status.",
      retry: "Retry",
      repositories: "Repositories",
      clearAll: "Clear all",
      "repos.empty": "No local repositories were found in the current Host.",
      "repos.noGitGroup": "No Git",
      "repo.git": "Git",
      "repo.selected": "selected",
      "repo.notSelected": "not selected",
      "repo.notGit": "Not a Git repository \u2014 not included",
      "repositoryCount.one": "{count} repository",
      "repositoryCount.few": "{count} repositories",
      "repositoryCount.many": "{count} repositories",
      frequency: "Frequency",
      frequencyHint: "Settings are configured separately on each PC. Every PC that can become leader has its own local copy of the task; after a trigger only the active leader receives the reminder.",
      "frequency.weekly": "Weekly",
      "frequency.biweekly": "Every two weeks",
      "frequency.monthly": "Monthly",
      "error.frequency": "The stored frequency is not valid. Choose a value and save.",
      note: "Sessions run in the selected local Workspaces. Dependencies prepares update PRs with code adaptation itself; existing Renovate or Dependabot are reused if already configured.",
      save: "Save",
      saving: "Saving\u2026",
      cancel: "Cancel",
      saved: "Saved.",
      saveFailed: "The Host refused the change. Check the values and try again.",
      confirmFailed: "The Host refused the standalone confirmation. Try again.",
      nextRun: "Next run: {time} (local PC time)",
      "placement.clusterTitle": "Cluster",
      "placement.clusterText": "The task is marked \u201Cleader only\u201D. The Remote agents service filters its reminder on follower PCs.",
      "placement.standaloneTitle": "Standalone mode",
      "placement.standaloneText": "The task runs locally on this PC. Settings and the task are stored separately on each PC.",
      "placement.removedTitle": "Cluster setup removed",
      "placement.removedText": "This PC was previously configured for a cluster, but the cluster setup has been removed. Dependencies tasks stay paused. Confirm standalone mode to run them locally again.",
      "placement.confirm": "Confirm standalone mode",
      "placement.confirming": "Confirming\u2026",
      "placement.unknownTitle": "Placement status is unknown",
      "placement.unknownText": "The cluster state could not be read. Dependencies tasks are paused until the state is readable.",
      "placement.unavailableTitle": "Remote agents service unavailable",
      "placement.unavailableText": "The cluster is configured but leader-only protection is unavailable. Dependencies tasks stay paused and no local fallback is created.",
      "placement.blockedTitle": "Dependencies tasks are blocked",
      "placement.blockedText": "Dependencies cannot schedule tasks in the current placement state.",
      "placement.reason": "Reason: {reason}",
      "placement.reason.providerUnavailable": "The automation placement service is unavailable while a cluster is configured.",
      "placement.reason.removed": "The cluster setup was removed; confirm standalone mode for this removal.",
      "placement.reason.unknown": "The cluster setup status is unknown.",
      "escalations.title": "Escalations",
      "escalations.status.pending": "Pending publication",
      "escalations.status.blocked": "Publication blocked",
      "escalations.status.published": "Published",
      "escalations.status.dismissed": "Dismissed",
      "escalations.occurrence": "Missed occurrence: {time}",
      "escalations.key": "Incident: {key}"
    };
    var RU = {
      title: "Dependencies",
      lead: "\u0415\u0436\u0435\u043D\u0435\u0434\u0435\u043B\u044C\u043D\u043E \u043F\u0440\u043E\u0432\u0435\u0440\u044F\u0435\u0442 \u0432\u044B\u0431\u0440\u0430\u043D\u043D\u044B\u0435 \u0440\u0435\u043F\u043E\u0437\u0438\u0442\u043E\u0440\u0438\u0438: \u0433\u043E\u0442\u043E\u0432\u0438\u0442 \u043E\u0431\u043D\u043E\u0432\u043B\u0435\u043D\u0438\u044F \u0438 \u0430\u0434\u0430\u043F\u0442\u0438\u0440\u0443\u0435\u0442 \u043A\u043E\u0434, \u0430 \u0442\u0430\u043A\u0436\u0435 \u043F\u0440\u0435\u0434\u043B\u0430\u0433\u0430\u0435\u0442 \u0437\u0430\u043C\u0435\u043D\u0438\u0442\u044C \u0441\u0430\u043C\u043E\u043F\u0438\u0441\u043D\u044B\u0435 \u0440\u0435\u0448\u0435\u043D\u0438\u044F \u0433\u043E\u0442\u043E\u0432\u044B\u043C\u0438 \u0431\u0438\u0431\u043B\u0438\u043E\u0442\u0435\u043A\u0430\u043C\u0438.",
      summary: "\u0412\u044B\u0431\u0435\u0440\u0438\u0442\u0435 \u043B\u043E\u043A\u0430\u043B\u044C\u043D\u044B\u0435 \u0440\u0435\u043F\u043E\u0437\u0438\u0442\u043E\u0440\u0438\u0438 \u0438 \u0447\u0430\u0441\u0442\u043E\u0442\u0443, \u0441 \u043A\u043E\u0442\u043E\u0440\u043E\u0439 Dependencies \u0433\u043E\u0442\u043E\u0432\u0438\u0442 PR \u0441 \u043E\u0431\u043D\u043E\u0432\u043B\u0435\u043D\u0438\u044F\u043C\u0438 \u0438 \u0438\u0434\u0435\u0438 \u0437\u0430\u043C\u0435\u043D.",
      loading: "\u0417\u0430\u0433\u0440\u0443\u0437\u043A\u0430 \u043D\u0430\u0441\u0442\u0440\u043E\u0435\u043A\u2026",
      unavailable: "\u0424\u043E\u0440\u043C\u0430 \u043D\u0430\u0441\u0442\u0440\u043E\u0435\u043A \u043D\u0435\u0434\u043E\u0441\u0442\u0443\u043F\u043D\u0430. \u041E\u0431\u043D\u043E\u0432\u0438\u0442\u0435 \u0441\u0442\u0440\u0430\u043D\u0438\u0446\u0443 \u0438 \u043F\u043E\u043F\u0440\u043E\u0431\u0443\u0439\u0442\u0435 \u0441\u043D\u043E\u0432\u0430.",
      readOnly: "\u041F\u0440\u043E\u0444\u0438\u043B\u044C \u0434\u043E\u0441\u0442\u0443\u043F\u0435\u043D \u0442\u043E\u043B\u044C\u043A\u043E \u0434\u043B\u044F \u0447\u0442\u0435\u043D\u0438\u044F; \u0438\u0437\u043C\u0435\u043D\u0438\u0442\u044C \u043D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0438 \u0437\u0434\u0435\u0441\u044C \u043D\u0435\u043B\u044C\u0437\u044F.",
      statusLoading: "\u0417\u0430\u0433\u0440\u0443\u0437\u043A\u0430 \u0441\u043E\u0441\u0442\u043E\u044F\u043D\u0438\u044F \u0440\u0435\u043F\u043E\u0437\u0438\u0442\u043E\u0440\u0438\u0435\u0432 \u0438 \u0440\u0430\u0437\u043C\u0435\u0449\u0435\u043D\u0438\u044F\u2026",
      statusError: "\u041D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u0437\u0430\u0433\u0440\u0443\u0437\u0438\u0442\u044C \u0441\u043E\u0441\u0442\u043E\u044F\u043D\u0438\u0435 Dependencies.",
      retry: "\u041F\u043E\u0432\u0442\u043E\u0440\u0438\u0442\u044C",
      repositories: "\u0420\u0435\u043F\u043E\u0437\u0438\u0442\u043E\u0440\u0438\u0438",
      clearAll: "\u0421\u043D\u044F\u0442\u044C \u0432\u0441\u0435",
      "repos.empty": "\u041B\u043E\u043A\u0430\u043B\u044C\u043D\u044B\u0435 \u0440\u0435\u043F\u043E\u0437\u0438\u0442\u043E\u0440\u0438\u0438 \u0432 \u0442\u0435\u043A\u0443\u0449\u0435\u043C Host \u043D\u0435 \u043D\u0430\u0439\u0434\u0435\u043D\u044B.",
      "repos.noGitGroup": "\u0411\u0435\u0437 Git",
      "repo.git": "Git",
      "repo.selected": "\u0432\u044B\u0431\u0440\u0430\u043D",
      "repo.notSelected": "\u043D\u0435 \u0432\u044B\u0431\u0440\u0430\u043D",
      "repo.notGit": "\u041D\u0435 Git-\u0440\u0435\u043F\u043E\u0437\u0438\u0442\u043E\u0440\u0438\u0439 \u2014 \u043D\u0435 \u0443\u0447\u0430\u0441\u0442\u0432\u0443\u0435\u0442",
      "repositoryCount.one": "{count} \u0440\u0435\u043F\u043E\u0437\u0438\u0442\u043E\u0440\u0438\u0439",
      "repositoryCount.few": "{count} \u0440\u0435\u043F\u043E\u0437\u0438\u0442\u043E\u0440\u0438\u044F",
      "repositoryCount.many": "{count} \u0440\u0435\u043F\u043E\u0437\u0438\u0442\u043E\u0440\u0438\u0435\u0432",
      frequency: "\u0427\u0430\u0441\u0442\u043E\u0442\u0430",
      frequencyHint: "\u041D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0430 \u0432\u044B\u043F\u043E\u043B\u043D\u044F\u0435\u0442\u0441\u044F \u043E\u0442\u0434\u0435\u043B\u044C\u043D\u043E \u043D\u0430 \u043A\u0430\u0436\u0434\u043E\u043C \u041F\u041A. \u041D\u0430 \u043A\u0430\u0436\u0434\u043E\u043C \u041F\u041A, \u043A\u043E\u0442\u043E\u0440\u044B\u0439 \u043C\u043E\u0436\u0435\u0442 \u0441\u0442\u0430\u0442\u044C \u043B\u0438\u0434\u0435\u0440\u043E\u043C, \u0441\u043E\u0437\u0434\u0430\u0451\u0442\u0441\u044F \u0441\u0432\u043E\u044F \u043B\u043E\u043A\u0430\u043B\u044C\u043D\u0430\u044F \u043A\u043E\u043F\u0438\u044F \u0437\u0430\u0434\u0430\u0447\u0438; \u043F\u043E\u0441\u043B\u0435 \u0441\u0440\u0430\u0431\u0430\u0442\u044B\u0432\u0430\u043D\u0438\u044F \u043D\u0430\u043F\u043E\u043C\u0438\u043D\u0430\u043D\u0438\u0435 \u043F\u043E\u043B\u0443\u0447\u0430\u0435\u0442 \u0442\u043E\u043B\u044C\u043A\u043E \u0434\u0435\u0439\u0441\u0442\u0432\u0443\u044E\u0449\u0438\u0439 \u043B\u0438\u0434\u0435\u0440.",
      "frequency.weekly": "\u0420\u0430\u0437 \u0432 \u043D\u0435\u0434\u0435\u043B\u044E",
      "frequency.biweekly": "\u0420\u0430\u0437 \u0432 \u0434\u0432\u0435 \u043D\u0435\u0434\u0435\u043B\u0438",
      "frequency.monthly": "\u0420\u0430\u0437 \u0432 \u043C\u0435\u0441\u044F\u0446",
      "error.frequency": "\u0421\u043E\u0445\u0440\u0430\u043D\u0451\u043D\u043D\u0430\u044F \u0447\u0430\u0441\u0442\u043E\u0442\u0430 \u043D\u0435\u043A\u043E\u0440\u0440\u0435\u043A\u0442\u043D\u0430. \u0412\u044B\u0431\u0435\u0440\u0438\u0442\u0435 \u0437\u043D\u0430\u0447\u0435\u043D\u0438\u0435 \u0438 \u0441\u043E\u0445\u0440\u0430\u043D\u0438\u0442\u0435.",
      note: "\u0421\u0435\u0441\u0441\u0438\u0438 \u0437\u0430\u043F\u0443\u0441\u043A\u0430\u044E\u0442\u0441\u044F \u0432 \u0432\u044B\u0431\u0440\u0430\u043D\u043D\u044B\u0445 \u043B\u043E\u043A\u0430\u043B\u044C\u043D\u044B\u0445 Workspace. Dependencies \u0441\u0430\u043C \u0433\u043E\u0442\u043E\u0432\u0438\u0442 PR \u0441 \u043E\u0431\u043D\u043E\u0432\u043B\u0435\u043D\u0438\u044F\u043C\u0438 \u0438 \u0430\u0434\u0430\u043F\u0442\u0430\u0446\u0438\u0435\u0439 \u043A\u043E\u0434\u0430; \u0441\u0443\u0449\u0435\u0441\u0442\u0432\u0443\u044E\u0449\u0438\u0435 Renovate \u0438\u043B\u0438 Dependabot \u0438\u0441\u043F\u043E\u043B\u044C\u0437\u0443\u044E\u0442\u0441\u044F, \u0435\u0441\u043B\u0438 \u0443\u0436\u0435 \u043D\u0430\u0441\u0442\u0440\u043E\u0435\u043D\u044B.",
      save: "\u0421\u043E\u0445\u0440\u0430\u043D\u0438\u0442\u044C",
      saving: "\u0421\u043E\u0445\u0440\u0430\u043D\u0435\u043D\u0438\u0435\u2026",
      cancel: "\u041E\u0442\u043C\u0435\u043D\u0430",
      saved: "\u0421\u043E\u0445\u0440\u0430\u043D\u0435\u043D\u043E.",
      saveFailed: "Host \u043E\u0442\u043A\u043B\u043E\u043D\u0438\u043B \u0438\u0437\u043C\u0435\u043D\u0435\u043D\u0438\u0435. \u041F\u0440\u043E\u0432\u0435\u0440\u044C\u0442\u0435 \u0437\u043D\u0430\u0447\u0435\u043D\u0438\u044F \u0438 \u043F\u043E\u043F\u0440\u043E\u0431\u0443\u0439\u0442\u0435 \u0441\u043D\u043E\u0432\u0430.",
      confirmFailed: "Host \u043E\u0442\u043A\u043B\u043E\u043D\u0438\u043B \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u0435 \u0430\u0432\u0442\u043E\u043D\u043E\u043C\u043D\u043E\u0433\u043E \u0440\u0435\u0436\u0438\u043C\u0430. \u041F\u043E\u043F\u0440\u043E\u0431\u0443\u0439\u0442\u0435 \u0441\u043D\u043E\u0432\u0430.",
      nextRun: "\u0421\u043B\u0435\u0434\u0443\u044E\u0449\u0438\u0439 \u0437\u0430\u043F\u0443\u0441\u043A: {time} (\u043B\u043E\u043A\u0430\u043B\u044C\u043D\u043E\u0435 \u0432\u0440\u0435\u043C\u044F \u041F\u041A)",
      "placement.clusterTitle": "\u041A\u043B\u0430\u0441\u0442\u0435\u0440",
      "placement.clusterText": "\u0417\u0430\u0434\u0430\u0447\u0430 \u043F\u043E\u043C\u0435\u0447\u0435\u043D\u0430 \xAB\u0442\u043E\u043B\u044C\u043A\u043E \u043D\u0430 \u043B\u0438\u0434\u0435\u0440\u0435\xBB. \u0421\u0435\u0440\u0432\u0438\u0441 Remote agents \u043E\u0442\u0444\u0438\u043B\u044C\u0442\u0440\u0443\u0435\u0442 \u0435\u0451 \u043D\u0430\u043F\u043E\u043C\u0438\u043D\u0430\u043D\u0438\u0435 \u043D\u0430 \u0432\u0435\u0434\u043E\u043C\u044B\u0445 \u041F\u041A.",
      "placement.standaloneTitle": "\u0410\u0432\u0442\u043E\u043D\u043E\u043C\u043D\u044B\u0439 \u0440\u0435\u0436\u0438\u043C",
      "placement.standaloneText": "\u0417\u0430\u0434\u0430\u0447\u0430 \u0432\u044B\u043F\u043E\u043B\u043D\u044F\u0435\u0442\u0441\u044F \u043B\u043E\u043A\u0430\u043B\u044C\u043D\u043E \u043D\u0430 \u044D\u0442\u043E\u043C \u041F\u041A. \u041D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0438 \u0438 \u0437\u0430\u0434\u0430\u0447\u0430 \u0445\u0440\u0430\u043D\u044F\u0442\u0441\u044F \u043E\u0442\u0434\u0435\u043B\u044C\u043D\u043E \u043D\u0430 \u043A\u0430\u0436\u0434\u043E\u043C \u041F\u041A.",
      "placement.removedTitle": "\u041D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0430 \u043A\u043B\u0430\u0441\u0442\u0435\u0440\u0430 \u0443\u0434\u0430\u043B\u0435\u043D\u0430",
      "placement.removedText": "\u041D\u0430 \u044D\u0442\u043E\u043C \u041F\u041A \u0440\u0430\u043D\u0435\u0435 \u0431\u044B\u043B \u043D\u0430\u0441\u0442\u0440\u043E\u0435\u043D \u043A\u043B\u0430\u0441\u0442\u0435\u0440, \u043D\u043E \u0435\u0433\u043E \u043D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0430 \u0443\u0434\u0430\u043B\u0435\u043D\u0430. \u0417\u0430\u0434\u0430\u0447\u0438 Dependencies \u043F\u0440\u0438\u043E\u0441\u0442\u0430\u043D\u043E\u0432\u043B\u0435\u043D\u044B. \u041F\u043E\u0434\u0442\u0432\u0435\u0440\u0434\u0438\u0442\u0435 \u0430\u0432\u0442\u043E\u043D\u043E\u043C\u043D\u044B\u0439 \u0440\u0435\u0436\u0438\u043C, \u0447\u0442\u043E\u0431\u044B \u0441\u043D\u043E\u0432\u0430 \u0437\u0430\u043F\u0443\u0441\u043A\u0430\u0442\u044C \u0438\u0445 \u043B\u043E\u043A\u0430\u043B\u044C\u043D\u043E.",
      "placement.confirm": "\u041F\u043E\u0434\u0442\u0432\u0435\u0440\u0434\u0438\u0442\u044C \u0430\u0432\u0442\u043E\u043D\u043E\u043C\u043D\u044B\u0439 \u0440\u0435\u0436\u0438\u043C",
      "placement.confirming": "\u041F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u0435\u2026",
      "placement.unknownTitle": "\u0421\u0442\u0430\u0442\u0443\u0441 \u0440\u0430\u0437\u043C\u0435\u0449\u0435\u043D\u0438\u044F \u043D\u0435\u0438\u0437\u0432\u0435\u0441\u0442\u0435\u043D",
      "placement.unknownText": "\u041D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u043F\u0440\u043E\u0447\u0438\u0442\u0430\u0442\u044C \u0441\u043E\u0441\u0442\u043E\u044F\u043D\u0438\u0435 \u043A\u043B\u0430\u0441\u0442\u0435\u0440\u0430. \u0417\u0430\u0434\u0430\u0447\u0438 Dependencies \u043F\u0440\u0438\u043E\u0441\u0442\u0430\u043D\u043E\u0432\u043B\u0435\u043D\u044B \u0434\u043E \u0432\u043E\u0441\u0441\u0442\u0430\u043D\u043E\u0432\u043B\u0435\u043D\u0438\u044F \u0434\u0430\u043D\u043D\u044B\u0445.",
      "placement.unavailableTitle": "\u0421\u0435\u0440\u0432\u0438\u0441 Remote agents \u043D\u0435\u0434\u043E\u0441\u0442\u0443\u043F\u0435\u043D",
      "placement.unavailableText": "\u041A\u043B\u0430\u0441\u0442\u0435\u0440 \u043D\u0430\u0441\u0442\u0440\u043E\u0435\u043D, \u043D\u043E \u0437\u0430\u0449\u0438\u0442\u0430 \xAB\u0442\u043E\u043B\u044C\u043A\u043E \u043D\u0430 \u043B\u0438\u0434\u0435\u0440\u0435\xBB \u043D\u0435\u0434\u043E\u0441\u0442\u0443\u043F\u043D\u0430. \u0417\u0430\u0434\u0430\u0447\u0438 Dependencies \u043E\u0441\u0442\u0430\u044E\u0442\u0441\u044F \u043F\u0440\u0438\u043E\u0441\u0442\u0430\u043D\u043E\u0432\u043B\u0435\u043D\u043D\u044B\u043C\u0438, \u043B\u043E\u043A\u0430\u043B\u044C\u043D\u044B\u0439 \u0440\u0435\u0437\u0435\u0440\u0432 \u043D\u0435 \u0441\u043E\u0437\u0434\u0430\u0451\u0442\u0441\u044F.",
      "placement.blockedTitle": "\u0417\u0430\u0434\u0430\u0447\u0438 Dependencies \u0437\u0430\u0431\u043B\u043E\u043A\u0438\u0440\u043E\u0432\u0430\u043D\u044B",
      "placement.blockedText": "Dependencies \u043D\u0435 \u043C\u043E\u0436\u0435\u0442 \u0437\u0430\u043F\u043B\u0430\u043D\u0438\u0440\u043E\u0432\u0430\u0442\u044C \u0437\u0430\u0434\u0430\u0447\u0438 \u0432 \u0442\u0435\u043A\u0443\u0449\u0435\u043C \u0441\u043E\u0441\u0442\u043E\u044F\u043D\u0438\u0438 \u0440\u0430\u0437\u043C\u0435\u0449\u0435\u043D\u0438\u044F.",
      "placement.reason": "\u041F\u0440\u0438\u0447\u0438\u043D\u0430: {reason}",
      "placement.reason.providerUnavailable": "\u0421\u0435\u0440\u0432\u0438\u0441 automation placement \u043D\u0435\u0434\u043E\u0441\u0442\u0443\u043F\u0435\u043D \u043F\u0440\u0438 \u043D\u0430\u0441\u0442\u0440\u043E\u0435\u043D\u043D\u043E\u043C \u043A\u043B\u0430\u0441\u0442\u0435\u0440\u0435.",
      "placement.reason.removed": "\u041D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0430 \u043A\u043B\u0430\u0441\u0442\u0435\u0440\u0430 \u0443\u0434\u0430\u043B\u0435\u043D\u0430; \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0434\u0438\u0442\u0435 \u0430\u0432\u0442\u043E\u043D\u043E\u043C\u043D\u044B\u0439 \u0440\u0435\u0436\u0438\u043C \u0434\u043B\u044F \u044D\u0442\u043E\u0433\u043E \u0443\u0434\u0430\u043B\u0435\u043D\u0438\u044F.",
      "placement.reason.unknown": "\u0421\u0442\u0430\u0442\u0443\u0441 \u043D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0438 \u043A\u043B\u0430\u0441\u0442\u0435\u0440\u0430 \u043D\u0435\u0438\u0437\u0432\u0435\u0441\u0442\u0435\u043D.",
      "escalations.title": "\u042D\u0441\u043A\u0430\u043B\u0430\u0446\u0438\u0438",
      "escalations.status.pending": "\u041E\u0436\u0438\u0434\u0430\u0435\u0442 \u043F\u0443\u0431\u043B\u0438\u043A\u0430\u0446\u0438\u0438",
      "escalations.status.blocked": "\u041F\u0443\u0431\u043B\u0438\u043A\u0430\u0446\u0438\u044F \u0437\u0430\u0431\u043B\u043E\u043A\u0438\u0440\u043E\u0432\u0430\u043D\u0430",
      "escalations.status.published": "\u041E\u043F\u0443\u0431\u043B\u0438\u043A\u043E\u0432\u0430\u043D\u043E",
      "escalations.status.dismissed": "\u041E\u0442\u043A\u043B\u043E\u043D\u0435\u043D\u043E",
      "escalations.occurrence": "\u041F\u0440\u043E\u043F\u0443\u0449\u0435\u043D\u043D\u044B\u0439 \u0437\u0430\u043F\u0443\u0441\u043A: {time}",
      "escalations.key": "\u0418\u043D\u0446\u0438\u0434\u0435\u043D\u0442: {key}"
    };
    var CSS = `
    .dsh-deps-settings { display: flex; flex-direction: column; gap: 18px; max-width: 700px; color: var(--dsw-alias-label-primary); font-size: 13px; }
    .dsh-deps-settings__banner { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 9px 12px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 9px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.45; }
    .dsh-deps-settings__banner strong { color: var(--dsw-alias-label-primary); font-weight: 600; }
    .dsh-deps-settings__banner--warn { border-color: var(--dsw-alias-state-warn-primary); color: var(--dsw-alias-state-warn-label); }
    .dsh-deps-settings__banner--warn strong { color: inherit; }
    .dsh-deps-settings__banner--error { border-color: var(--dsw-alias-state-error-primary); color: var(--dsw-alias-state-error-primary); }
    .dsh-deps-settings__banner--error strong { color: inherit; }
    .dsh-deps-settings__bannermeta { flex: 1 0 100%; color: inherit; }
    .dsh-deps-settings__card { overflow: hidden; border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; background: var(--dsw-alias-bg-layer-1); }
    .dsh-deps-settings__cardhead { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 14px; border-bottom: 1px solid var(--dsw-alias-border-l1); }
    .dsh-deps-settings__cardtitle { margin: 0; font-size: 13px; font-weight: 600; }
    .dsh-deps-settings__linkbutton { padding: 0; border: 0; background: none; color: var(--dsw-alias-link); font: inherit; cursor: pointer; }
    .dsh-deps-settings__linkbutton:disabled { opacity: .5; cursor: not-allowed; }
    .dsh-deps-settings__grouphead { padding: 10px 14px 4px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-tertiary); font-size: 11px; letter-spacing: .02em; }
    .dsh-deps-settings__repo { display: flex; align-items: flex-start; gap: 11px; padding: 11px 14px; border-bottom: 1px solid var(--dsw-alias-border-l2); cursor: pointer; }
    .dsh-deps-settings__repo:last-child { border-bottom: 0; }
    .dsh-deps-settings__repo[data-disabled="true"] { opacity: .55; cursor: not-allowed; }
    .dsh-deps-settings__checkbox { width: 15px; height: 15px; margin: 2px 0 0; flex: none; accent-color: var(--dsw-alias-brand-primary); }
    .dsh-deps-settings__repotext { display: flex; flex-direction: column; min-width: 0; }
    .dsh-deps-settings__reponame { font-weight: 600; margin-bottom: 3px; }
    .dsh-deps-settings__repometa { color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 1.45; word-break: break-word; }
    .dsh-deps-settings__empty { margin: 0; padding: 12px 14px; color: var(--dsw-alias-label-secondary); font-size: 12px; }
    .dsh-deps-settings__schedule { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 20px; padding: 14px; }
    .dsh-deps-settings__scheduletext { min-width: 0; flex: 1 1 280px; }
    .dsh-deps-settings__label { display: block; margin-bottom: 4px; font-weight: 600; }
    .dsh-deps-settings__hint { margin: 0; color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 1.45; }
    .dsh-deps-settings__select { min-width: 180px; max-width: 100%; min-height: 34px; padding: 0 9px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font: inherit; }
    .dsh-deps-settings__select:disabled { opacity: .6; cursor: not-allowed; }
    .dsh-deps-settings__scheduleerror { padding: 0 14px 12px; }
    .dsh-deps-settings__note { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; }
    .dsh-deps-settings__error { margin: 0; color: var(--dsw-alias-state-error-primary); font-size: 12px; }
    .dsh-deps-settings__ok { margin: 0; color: var(--dsw-alias-state-success-primary); font-size: 12px; }
    .dsh-deps-settings__actions { display: flex; flex-wrap: wrap; align-items: center; gap: 9px; padding-top: 4px; }
    .dsh-deps-settings__button { min-height: 34px; padding: 0 14px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); font: inherit; cursor: pointer; }
    .dsh-deps-settings__button:disabled { opacity: .5; cursor: not-allowed; }
    .dsh-deps-settings__button--primary { border-color: transparent; background: var(--dsw-alias-label-primary); color: var(--dsw-alias-bg-base); font-weight: 600; }
    .dsh-deps-settings__button--ghost { border-color: transparent; background: transparent; color: var(--dsw-alias-label-secondary); }
    .dsh-deps-settings__button:hover:not(:disabled) { filter: brightness(1.08); }
    .dsh-deps-settings__next { margin-left: 4px; color: var(--dsw-alias-label-tertiary); font-size: 12px; }
    .dsh-deps-settings__escalations { margin: 0; padding: 0; list-style: none; }
    .dsh-deps-settings__escalation { padding: 11px 14px; border-bottom: 1px solid var(--dsw-alias-border-l2); }
    .dsh-deps-settings__escalation:last-child { border-bottom: 0; }
    .dsh-deps-settings__escalationhead { display: flex; justify-content: space-between; gap: 12px; align-items: baseline; }
    .dsh-deps-settings__escalationrepo { font-weight: 600; }
    .dsh-deps-settings__badge { color: var(--dsw-alias-label-tertiary); font-size: 11px; }
    .dsh-deps-settings__escalationcause { margin: 4px 0 0; color: var(--dsw-alias-label-secondary); line-height: 1.45; }
    .dsh-deps-settings__escalationmeta { margin: 3px 0 0; color: var(--dsw-alias-label-tertiary); font-size: 12px; word-break: break-word; }
    .dsh-deps-settings__link { display: inline-block; margin-top: 5px; color: var(--dsw-alias-link); font-size: 12px; word-break: break-all; }
    .dsh-deps-settings__button:focus-visible, .dsh-deps-settings__linkbutton:focus-visible, .dsh-deps-settings__link:focus-visible, .dsh-deps-settings__select:focus-visible, .dsh-deps-settings__checkbox:focus-visible { outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); outline-offset: 1px; }
    `;
    var fallbackTranslate = (key) => EN[key] ?? key;
    function placementView(placement) {
      if (placement.status === "unknown") return "unknown";
      if (placement.status === "configured") {
        if (!placement.providerAvailable) return "unavailable";
        if (placement.mode === "blocked") return "blocked";
        return "cluster";
      }
      if (placement.previouslyConfigured && placement.confirmationRequired) return "removed";
      if (placement.mode === "blocked") return "blocked";
      return "standalone";
    }
    var KNOWN_PLACEMENT_REASONS = {
      "automation placement service is unavailable while a cluster is configured": "placement.reason.providerUnavailable",
      "cluster setup was removed; confirm standalone mode for this removal": "placement.reason.removed",
      "cluster setup status is unknown": "placement.reason.unknown"
    };
    function PlacementBanner(props) {
      const { placement, t } = props;
      const view = placementView(placement);
      const placementReasonKey = placement.reason === null ? void 0 : KNOWN_PLACEMENT_REASONS[placement.reason];
      const reason = placement.reason !== null && placement.reason.trim() !== "" ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-deps-settings__bannermeta", children: t("placement.reason", {
        reason: placementReasonKey === void 0 ? placement.reason : t(placementReasonKey)
      }) }) : null;
      if (view === "cluster" || view === "standalone") {
        const title2 = view === "cluster" ? "placement.clusterTitle" : "placement.standaloneTitle";
        const text3 = view === "cluster" ? "placement.clusterText" : "placement.standaloneText";
        return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-deps-settings__banner", role: "status", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("strong", { children: t(title2) }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: t(text3) })
        ] });
      }
      if (view === "removed") {
        return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-deps-settings__banner dsh-deps-settings__banner--warn", role: "status", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("strong", { children: t("placement.removedTitle") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: t("placement.removedText") }),
          reason,
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "button",
            {
              type: "button",
              className: "dsh-deps-settings__button",
              disabled: props.disabled || placement.confirmationId === null,
              onClick: props.onConfirm,
              children: props.confirming ? t("placement.confirming") : t("placement.confirm")
            }
          )
        ] });
      }
      const title = view === "unknown" ? "placement.unknownTitle" : view === "unavailable" ? "placement.unavailableTitle" : "placement.blockedTitle";
      const text2 = view === "unknown" ? "placement.unknownText" : view === "unavailable" ? "placement.unavailableText" : "placement.blockedText";
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-deps-settings__banner dsh-deps-settings__banner--error", role: "alert", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("strong", { children: t(title) }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: t(text2) }),
        reason
      ] });
    }
    function EscalationsCard(props) {
      const visible = props.escalations.filter((escalation) => escalation.status !== "dismissed");
      if (visible.length === 0) return null;
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: "dsh-deps-settings__card", "aria-labelledby": props.titleId, children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dsh-deps-settings__cardhead", children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h2", { id: props.titleId, className: "dsh-deps-settings__cardtitle", children: props.t("escalations.title") }) }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("ul", { className: "dsh-deps-settings__escalations", children: visible.map((escalation) => /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
          "li",
          {
            className: "dsh-deps-settings__escalation",
            "data-status": escalation.status,
            children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-deps-settings__escalationhead", children: [
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-deps-settings__escalationrepo", children: escalation.repository }),
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-deps-settings__badge", children: props.t(`escalations.status.${escalation.status}`) })
              ] }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-deps-settings__escalationcause", children: escalation.cause }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-deps-settings__escalationmeta", children: props.t("escalations.occurrence", {
                time: formatLocalDateTime(escalation.occurrenceAt) ?? escalation.occurrenceAt
              }) }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-deps-settings__escalationmeta", children: props.t("escalations.key", { key: escalation.key }) }),
              escalation.url !== null && escalation.url !== "" ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
                "a",
                {
                  className: "dsh-deps-settings__link",
                  href: escalation.url,
                  target: "_blank",
                  rel: "noreferrer",
                  children: escalation.url
                }
              ) : null
            ]
          },
          escalation.key
        )) })
      ] });
    }
    function DependenciesSettingsPage(props) {
      const t = props.t ?? fallbackTranslate;
      const form = props.form;
      const state = form?.state;
      const stableRevision = state?.revision;
      const stableStatus = state?.status;
      const [draft, setDraft] = (0, import_react.useState)(() => draftFromValues(state?.value));
      const [statusState, setStatusState] = (0, import_react.useState)({ phase: "loading" });
      const [reloadToken, setReloadToken] = (0, import_react.useState)(0);
      const [saving, setSaving] = (0, import_react.useState)(false);
      const [confirming, setConfirming] = (0, import_react.useState)(false);
      const [saved, setSaved] = (0, import_react.useState)(false);
      const [failed, setFailed] = (0, import_react.useState)(false);
      const [confirmFailed, setConfirmFailed] = (0, import_react.useState)(false);
      const lastSyncKey = (0, import_react.useRef)(/* @__PURE__ */ Symbol("initial"));
      const edited = (0, import_react.useRef)(false);
      const id = (0, import_react.useId)();
      (0, import_react.useEffect)(() => {
        if (stableStatus !== "ready") return;
        const key = `${stableStatus}:${String(stableRevision)}`;
        if (lastSyncKey.current === key) return;
        lastSyncKey.current = key;
        if (!edited.current) setDraft(draftFromValues(state?.value));
        setFailed(false);
        setConfirmFailed(false);
      }, [stableRevision, stableStatus]);
      (0, import_react.useEffect)(() => {
        if (props.view === "summary") return;
        let cancelled = false;
        setStatusState((current) => current.phase === "ready" ? current : { phase: "loading" });
        void fetchStatus().then(
          (data) => {
            if (!cancelled) setStatusState({ phase: "ready", data });
          },
          (error) => {
            if (!cancelled) {
              setStatusState({
                phase: "error",
                message: error instanceof Error ? error.message : String(error)
              });
            }
          }
        );
        return () => {
          cancelled = true;
        };
      }, [reloadToken, props.view]);
      if (props.view === "summary") return t("summary");
      if (form === void 0 || state === void 0 || form.mutate === void 0) {
        return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-deps-settings", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("style", { children: CSS }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-deps-settings__note", role: "status", children: t("unavailable") })
        ] });
      }
      if (stableStatus === "loading") {
        return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-deps-settings", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("style", { children: CSS }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-deps-settings__note", role: "status", children: t("loading") })
        ] });
      }
      if (stableStatus === "unavailable") {
        return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-deps-settings", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("style", { children: CSS }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-deps-settings__note", role: "status", children: t("unavailable") })
        ] });
      }
      if (statusState.phase === "loading") {
        return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-deps-settings", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("style", { children: CSS }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-deps-settings__note", role: "status", children: t("statusLoading") })
        ] });
      }
      if (statusState.phase === "error") {
        return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-deps-settings", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("style", { children: CSS }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-deps-settings__banner dsh-deps-settings__banner--error", role: "alert", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("strong", { children: t("statusError") }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: statusState.message })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dsh-deps-settings__actions", children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "button",
            {
              type: "button",
              className: "dsh-deps-settings__button",
              onClick: () => {
                setReloadToken((token) => token + 1);
              },
              children: t("retry")
            }
          ) })
        ] });
      }
      const repositories = statusState.data.repositories;
      const settings = readSettings(state.value);
      const selected = effectiveSelection(draft, repositories, settings.repositories);
      const selectedSet = new Set(selected);
      const writable = state.writable !== false;
      const disabled = saving || confirming || !writable;
      const dirty = !sameSettings(draft, state.value, repositories);
      const invalidFrequency = settings.invalidFrequency && draft.frequency === settings.frequency;
      const nextRun = formatLocalDateTime(statusState.data.nextRunAt);
      const freqId = `${id}-frequency`;
      const frequencyErrorId = `${freqId}-error`;
      const frequencyHintId = `${freqId}-hint`;
      const repositoriesTitleId = `${id}-repositories-title`;
      const escalationsTitleId = `${id}-escalations-title`;
      const gitRepositories = repositories.filter((repository) => repository.isGit);
      const nonGitRepositories = repositories.filter((repository) => !repository.isGit);
      const groups = [];
      for (const repository of gitRepositories) {
        const key = repository.workspaceId !== "" ? repository.workspaceId : repository.title;
        const group = groups.find((entry) => entry.workspaceId === key);
        if (group === void 0) {
          groups.push({
            workspaceId: key,
            title: repository.title,
            repositories: [repository]
          });
        } else {
          group.repositories.push(repository);
        }
      }
      const mutate = form.mutate;
      const save = async () => {
        const ops = buildSettingsOps(draft, state.value, repositories);
        if (ops.length === 0) return;
        setSaving(true);
        setSaved(false);
        setFailed(false);
        setConfirmFailed(false);
        try {
          const accepted = await mutate(ops, state.revision);
          if (accepted === true) {
            edited.current = false;
            setSaved(true);
            setReloadToken((token) => token + 1);
          } else {
            setFailed(true);
          }
        } catch {
          setFailed(true);
        } finally {
          setSaving(false);
        }
      };
      const confirmStandalone = async () => {
        const confirmationId = statusState.data.placement.confirmationId;
        if (confirmationId === null) return;
        setConfirming(true);
        setSaved(false);
        setFailed(false);
        setConfirmFailed(false);
        try {
          const accepted = await mutate(confirmStandaloneOps(confirmationId), state.revision);
          if (accepted === true) {
            setReloadToken((token) => token + 1);
          } else {
            setConfirmFailed(true);
          }
        } catch {
          setConfirmFailed(true);
        } finally {
          setConfirming(false);
        }
      };
      const cancel = () => {
        edited.current = false;
        setDraft(draftFromValues(state.value));
        setSaved(false);
        setFailed(false);
        setConfirmFailed(false);
      };
      const onDraftChange = () => {
        edited.current = true;
        setSaved(false);
        setFailed(false);
        setConfirmFailed(false);
      };
      const renderRepository = (repository, rowIndex) => {
        const rowId = `${id}-repo-${rowIndex}`;
        const gitSelected = repository.isGit && selectedSet.has(repository.id);
        const meta = repository.isGit ? `${repository.path} \xB7 ${t("repo.git")} \xB7 ${gitSelected ? t("repo.selected") : t("repo.notSelected")}` : t("repo.notGit");
        return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
          "label",
          {
            className: "dsh-deps-settings__repo",
            "data-disabled": repository.isGit ? void 0 : "true",
            "data-repo-id": repository.id,
            children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
                "input",
                {
                  type: "checkbox",
                  className: "dsh-deps-settings__checkbox",
                  "data-repo-id": repository.id,
                  checked: gitSelected,
                  disabled: disabled || !repository.isGit,
                  "aria-describedby": `${rowId}-meta`,
                  onChange: (event) => {
                    if (!repository.isGit) return;
                    setDraft(
                      (current) => toggleRepository(
                        current,
                        state.value,
                        repositories,
                        repository.id,
                        event.target.checked
                      )
                    );
                    onDraftChange();
                  }
                }
              ),
              /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-deps-settings__repotext", children: [
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-deps-settings__reponame", children: repository.title }),
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { id: `${rowId}-meta`, className: "dsh-deps-settings__repometa", children: meta })
              ] })
            ]
          },
          repository.id
        );
      };
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-deps-settings", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("style", { children: CSS }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          PlacementBanner,
          {
            placement: statusState.data.placement,
            t,
            disabled,
            confirming,
            onConfirm: () => {
              void confirmStandalone();
            }
          }
        ),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: "dsh-deps-settings__card", "aria-labelledby": repositoriesTitleId, children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-deps-settings__cardhead", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h2", { id: repositoriesTitleId, className: "dsh-deps-settings__cardtitle", children: t("repositories") }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
              "button",
              {
                type: "button",
                className: "dsh-deps-settings__linkbutton",
                disabled: disabled || selected.length === 0,
                onClick: () => {
                  setDraft((current) => clearSelection(current));
                  onDraftChange();
                },
                children: t("clearAll")
              }
            )
          ] }),
          repositories.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-deps-settings__empty", role: "status", children: t("repos.empty") }) : null,
          groups.map((group) => /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
            "div",
            {
              className: "dsh-deps-settings__group",
              "data-workspace-id": group.workspaceId,
              children: [
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dsh-deps-settings__grouphead", children: `${group.title} \xB7 ${t(
                  `repositoryCount.${repositoryCountForm(group.repositories.length)}`,
                  {
                    count: group.repositories.length
                  }
                )}` }),
                group.repositories.map(
                  (repository) => renderRepository(repository, repositories.indexOf(repository))
                )
              ]
            },
            group.workspaceId
          )),
          nonGitRepositories.length > 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-deps-settings__group", "data-workspace-id": "__no-git", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dsh-deps-settings__grouphead", children: t("repos.noGitGroup") }),
            nonGitRepositories.map(
              (repository) => renderRepository(repository, repositories.indexOf(repository))
            )
          ] }) : null
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: "dsh-deps-settings__card", "aria-labelledby": `${freqId}-label`, children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-deps-settings__schedule", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-deps-settings__scheduletext", children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("label", { id: `${freqId}-label`, className: "dsh-deps-settings__label", htmlFor: freqId, children: t("frequency") }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { id: frequencyHintId, className: "dsh-deps-settings__hint", children: t("frequencyHint") })
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
              "select",
              {
                id: freqId,
                className: "dsh-deps-settings__select",
                value: draft.frequency,
                disabled,
                "aria-invalid": invalidFrequency,
                "aria-describedby": invalidFrequency ? `${frequencyHintId} ${frequencyErrorId}` : frequencyHintId,
                onChange: (event) => {
                  const next = event.target.value;
                  if (next !== "weekly" && next !== "biweekly" && next !== "monthly") return;
                  setDraft((current) => ({ ...current, frequency: next }));
                  onDraftChange();
                },
                children: FREQUENCIES.map((frequency) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)("option", { value: frequency, children: t(`frequency.${frequency}`) }, frequency))
              }
            )
          ] }),
          invalidFrequency ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "p",
            {
              id: frequencyErrorId,
              className: "dsh-deps-settings__error dsh-deps-settings__scheduleerror",
              role: "alert",
              children: t("error.frequency")
            }
          ) : null
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-deps-settings__note", children: t("note") }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          EscalationsCard,
          {
            titleId: escalationsTitleId,
            escalations: statusState.data.escalations,
            t
          }
        ),
        !writable ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-deps-settings__note", role: "status", children: t("readOnly") }) : null,
        saved ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-deps-settings__ok", role: "status", children: t("saved") }) : null,
        failed ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-deps-settings__error", role: "alert", children: t("saveFailed") }) : null,
        confirmFailed ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-deps-settings__error", role: "alert", children: t("confirmFailed") }) : null,
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-deps-settings__actions", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "button",
            {
              type: "button",
              className: "dsh-deps-settings__button dsh-deps-settings__button--primary",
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
              className: "dsh-deps-settings__button dsh-deps-settings__button--ghost",
              disabled: disabled || !dirty,
              onClick: cancel,
              children: t("cancel")
            }
          ),
          nextRun !== null ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-deps-settings__next", children: t("nextRun", { time: nextRun }) }) : null
        ] })
      ] });
    }

    // packages/plugin-dependencies/src/client/index.tsx
    var inject = ["slots", "locale"];
    var NS = "dsh-studio-dependencies-settings";
    var ROW_CONFIG_KEYS = [
      "@dsh-studio/setup#dsh-studio-dependencies",
      "@dsh-studio/plugin-dependencies#dsh-studio-dependencies"
    ];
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
              (props) => DependenciesSettingsPage(props)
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
