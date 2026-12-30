window.__ModuleLoader__.load({
  id: "@dsh-studio/plugin-openspec",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    "use strict";
    var __create = Object.create;
    var __defProp = Object.defineProperty;
    var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
    var __getOwnPropNames = Object.getOwnPropertyNames;
    var __getProtoOf = Object.getPrototypeOf;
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
    var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
      // If the importer is in node compatibility mode or this is not an ESM
      // file that has been converted to a CommonJS file using a Babel-
      // compatible transform (i.e. "__esModule" has not been set), then set
      // "default" to the CommonJS "module.exports" for node compatibility.
      isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
      mod
    ));
    var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

    // packages/plugin-openspec/src/client/index.tsx
    var index_exports = {};
    __export(index_exports, {
      CHANGES_PATH: () => CHANGES_PATH,
      CapabilityBody: () => CapabilityBody,
      CapabilityView: () => CapabilityView,
      ChangeBody: () => ChangeBody,
      ChangeListObservation: () => ChangeListObservation,
      ChangeView: () => ChangeView,
      DirectoryObservation: () => DirectoryObservation,
      FileWatch: () => FileWatch,
      InlineText: () => InlineText,
      OpenSpecLifeLine: () => OpenSpecLifeLine,
      OpenSpecTab: () => OpenSpecTab,
      PANEL_CSS: () => PANEL_CSS,
      ProgressBar: () => ProgressBar,
      RequirementList: () => RequirementList,
      ReviewerSettingsSection: () => ReviewerSettingsSection,
      RootBody: () => RootBody,
      RootView: () => RootView,
      RulebookSettings: () => RulebookSettings,
      RulebookView: () => RulebookView,
      TaskChecklist: () => TaskChecklist,
      apply: () => apply,
      createHandoff: () => createHandoff,
      inject: () => inject,
      registerPanel: () => registerPanel,
      scenarioSteps: () => scenarioSteps
    });
    module.exports = __toCommonJS(index_exports);
    var primitives2 = __toESM(require("@deepseek-ai/dsh-client-ui-primitives"), 1);
    var import_dsh_client_ui_primitives = require("@deepseek-ai/dsh-client-ui-primitives");
    var import_react = require("react");

    // packages/plugin-openspec/src/host/reviewers.ts
    var REVIEWER_IDS = ["codex", "claude", "subagent"];
    var REVIEW_KINDS = ["spec", "lane", "integration"];
    var DEFAULT_REVIEWER_PREFERENCES = Object.freeze({
      spec: "codex",
      lane: "codex",
      integration: "codex"
    });
    var REVIEWER_TOOLS = {
      codex: "subagent_codex",
      claude: "subagent_claude_code",
      subagent: "subagent"
    };
    var REVIEWER_LABELS = {
      codex: "Codex",
      claude: "Claude",
      subagent: "Subagent"
    };
    function isReviewerId(value) {
      return typeof value === "string" && REVIEWER_IDS.includes(value);
    }

    // packages/plugin-openspec/src/client/panel.ts
    var primitives = __toESM(require("@deepseek-ai/dsh-client-ui-primitives"), 1);
    var CHANGES_PATH = "api/plugins/dsh-studio-openspec/changes";
    var RULES_PATH = "api/plugins/dsh-studio-openspec/rules";
    var CHANGE_PATH = "api/plugins/dsh-studio-openspec/change";
    var SPECS_PATH = "api/plugins/dsh-studio-openspec/specs";
    var ARCHIVE_PATH = "api/plugins/dsh-studio-openspec/archive";
    var OPENSPEC_ID = "@dsh-studio/plugin-openspec/panel";
    var OPENSPEC_KIND = "openspec";
    var ROOT_ADDRESS = "sidebar://openspec";
    var SPECS_ADDRESS = "dsh-resource://openspec/specs";
    var EXPLORE_DRAFT = "/openspec-explore ";
    var PROPOSE_DRAFT = "/openspec-propose ";
    function applyDraft(name) {
      return `/openspec-apply-change ${name}`;
    }
    function repairDraft(action, name) {
      switch (action) {
        case "finish-planning":
          return `Finish the plan for the OpenSpec change ${name}: complete its design, delta specs and tasks so it is ready to apply.`;
        case "repair-findings":
          return `Repair the blocking spec-review findings for ${name} and re-run the independent spec review with the same reviewer.`;
      }
    }
    var CHANGE_SEGMENT = "dsh-resource://openspec/change/";
    var ARCHIVED_CHANGE_SEGMENT = "dsh-resource://openspec/archive-change/";
    var CAPABILITY_SEGMENT = "dsh-resource://openspec/spec/";
    function changeAddress(name, artifact) {
      return `${CHANGE_SEGMENT}${encodeURIComponent(name)}${artifact === void 0 ? "" : `/${artifact}`}`;
    }
    function archivedChangeAddress(name, artifact) {
      return `${ARCHIVED_CHANGE_SEGMENT}${encodeURIComponent(name)}${artifact === void 0 ? "" : `/${artifact}`}`;
    }
    function isArtifactKind(value) {
      return ARTIFACT_KINDS.includes(value);
    }
    function changeSegment(address, prefix) {
      if (!address.startsWith(prefix)) return void 0;
      const rest = address.slice(prefix.length);
      if (rest === "" || rest.includes("?") || rest.includes("#")) return void 0;
      const parts = rest.split("/");
      if (parts.length > 2) return void 0;
      let name;
      try {
        name = decodeURIComponent(parts[0] ?? "");
      } catch {
        return void 0;
      }
      if (name === "") return void 0;
      const encodedArtifact = parts[1];
      if (encodedArtifact === void 0) return { name };
      let artifact;
      try {
        artifact = decodeURIComponent(encodedArtifact);
      } catch {
        return void 0;
      }
      if (!isArtifactKind(artifact)) return void 0;
      return { name, artifact };
    }
    function capabilityAddress(id) {
      return `${CAPABILITY_SEGMENT}${encodeURIComponent(id)}`;
    }
    function singleSegment(address, prefix) {
      if (!address.startsWith(prefix)) return void 0;
      const rest = address.slice(prefix.length);
      if (rest === "" || rest.includes("/") || rest.includes("?") || rest.includes("#"))
        return void 0;
      try {
        const value = decodeURIComponent(rest);
        return value === "" ? void 0 : value;
      } catch {
        return void 0;
      }
    }
    function openSpecTarget(address) {
      if (address === ROOT_ADDRESS) return { view: "root", segment: "changes" };
      if (address === SPECS_ADDRESS) return { view: "root", segment: "specs" };
      const archived = changeSegment(address, ARCHIVED_CHANGE_SEGMENT);
      if (archived !== void 0) {
        return {
          view: "change",
          name: archived.name,
          archived: true,
          ...archived.artifact === void 0 ? {} : { artifact: archived.artifact }
        };
      }
      const change = changeSegment(address, CHANGE_SEGMENT);
      if (change !== void 0) return { view: "change", ...change };
      const id = singleSegment(address, CAPABILITY_SEGMENT);
      if (id !== void 0) return { view: "capability", id };
      return void 0;
    }
    function canOpenOpenSpec(address) {
      return openSpecTarget(address) !== void 0;
    }
    function openSpecTitle(address) {
      const target = openSpecTarget(address);
      if (target?.view === "change") return target.name;
      if (target?.view === "capability") return target.id;
      return "OpenSpec";
    }
    function fileAddress(sessionId, path) {
      return `dsh-resource://file/session/${sessionId}/${path}`;
    }
    function observedChange(sessionId, address) {
      const prefix = `dsh-resource://file/session/${sessionId}/`;
      if (!address.startsWith(prefix)) return void 0;
      const path = address.slice(prefix.length);
      if (path === "openspec/changes" || path === "openspec/changes/") return { membership: true };
      if (!path.startsWith("openspec/changes/")) return void 0;
      const rest = path.slice("openspec/changes/".length);
      if (rest === "" || rest.startsWith("archive/") || rest === "archive") return void 0;
      const name = rest.split("/")[0];
      if (name === void 0 || name === "") return void 0;
      return { name };
    }
    function changeArtifactPath(name, kind) {
      return `openspec/changes/${name}/${kind}.md`;
    }
    function deltaSpecPath(name, capability) {
      return `openspec/changes/${name}/specs/${capability}/spec.md`;
    }
    function capabilitySpecPath(id) {
      return `openspec/specs/${id}/spec.md`;
    }
    function changeWatchPaths(name, capabilities, taskPaths = []) {
      return [
        .../* @__PURE__ */ new Set([
          changeArtifactPath(name, "proposal"),
          changeArtifactPath(name, "design"),
          changeArtifactPath(name, "tasks"),
          `openspec/changes/${name}/reviews/spec-review.md`,
          `openspec/changes/${name}/reviews/integration-review.md`,
          `openspec/changes/${name}/reviews`,
          `openspec/changes/${name}/design/approved`,
          ...capabilities.map((capability) => deltaSpecPath(name, capability)),
          ...taskPaths
        ])
      ];
    }
    function changeListWatchAddresses(sessionId, rows) {
      return rows.filter((row) => row.archived !== true).flatMap(
        (row) => changeWatchPaths(row.name, row.deltaCapabilities ?? []).map(
          (path) => fileAddress(sessionId, path)
        )
      );
    }
    function changeListDirectoryAddresses(sessionId, rows) {
      const paths = ["openspec/changes"];
      for (const row of rows) {
        if (row.archived !== true) paths.push(`openspec/changes/${row.name}/specs`);
      }
      return paths.map((path) => fileAddress(sessionId, path));
    }
    function derivePhase(row) {
      if (row.archived === true) return "archived";
      if (row.status === "no-tasks") return "planning";
      if (row.status === "complete") return "complete";
      const total = row.totalTasks ?? 0;
      if (total <= 0) return "planning";
      const done = Math.min(Math.max(row.completedTasks ?? 0, 0), total);
      if (done >= total) return "complete";
      if (done === 0) return "ready-to-apply";
      return "applying";
    }
    function phaseOf(row) {
      return row.phase ?? derivePhase(row);
    }
    function isComplete(change) {
      if (change.delivery?.mode === "invalid") return false;
      if (change.delivery?.mode === "record") {
        return change.delivery.record.implementationPr?.state === "merged" && change.totalTasks > 0 && change.completedTasks >= change.totalTasks;
      }
      if (change.totalTasks > 0) return change.completedTasks >= change.totalTasks;
      return change.phase === "complete";
    }
    function taskPercent(row) {
      if (row.totalTasks <= 0) return null;
      const done = Math.min(Math.max(row.completedTasks, 0), row.totalTasks);
      return Math.floor(done * 100 / row.totalTasks);
    }
    function relativeLabel(modified, now = /* @__PURE__ */ new Date()) {
      if (modified === null || modified === void 0) return null;
      const at = new Date(modified).getTime();
      if (Number.isNaN(at)) return null;
      const { unit, n } = primitives.relativeTime(at, now.getTime());
      if (unit === "now") return "just now";
      const suffix = {
        minutes: "m",
        hours: "h",
        days: "d",
        months: "mo",
        years: "y"
      };
      return `${String(n)}${suffix[unit]} ago`;
    }
    function isoDate(value) {
      if (value === null || value === void 0) return null;
      const direct = /^(\d{4}-\d{2}-\d{2})/.exec(value);
      if (direct?.[1] !== void 0) return direct[1];
      const date = new Date(value);
      if (Number.isNaN(date.getTime())) return null;
      return `${String(date.getFullYear())}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
    }
    function two(value) {
      return String(value).padStart(2, "0");
    }
    function summaryText(value) {
      return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
    }
    function matchesQuery(query, ...values) {
      const needle = query.trim().toLowerCase();
      if (needle === "") return true;
      return values.some((value) => typeof value === "string" && value.toLowerCase().includes(needle));
    }
    function sortChanges(rows) {
      return [...rows].sort(
        (left, right) => Number(left.status === "complete") - Number(right.status === "complete")
      );
    }
    function sortArchived(rows) {
      return [...rows].sort(
        (left, right) => (right.archivedAt ?? "").localeCompare(left.archivedAt ?? "")
      );
    }
    function sortHistory(entries) {
      return [...entries].sort((left, right) => right.date.localeCompare(left.date));
    }
    var TASK_LINE_PATTERN = /^\s*(?:[-*+]|\d{1,9}[.)])\s*\[(?:\s*([^\]\s]?)\s*\](?![([])|\s+\])\s*(.*)/;
    function parseTaskLines(content) {
      const tasks = [];
      for (const line of content.split(/\r?\n/)) {
        const match = TASK_LINE_PATTERN.exec(line);
        if (match === null) continue;
        tasks.push({
          done: (match[1] ?? "").toLowerCase() === "x",
          description: (match[2] ?? "").trim()
        });
      }
      return tasks;
    }
    function parseTaskGroups(content) {
      const groups = [];
      let current;
      const open = (title) => {
        const group = { title, tasks: [] };
        groups.push(group);
        return group;
      };
      for (const line of content.split(/\r?\n/)) {
        const heading = /^##\s+(.+)$/.exec(line);
        if (heading !== null) {
          current = open((heading[1] ?? "").trim());
          continue;
        }
        const match = TASK_LINE_PATTERN.exec(line);
        if (match === null) continue;
        if (current === void 0) current = open("");
        current.tasks.push({
          done: (match[1] ?? "").toLowerCase() === "x",
          description: (match[2] ?? "").trim()
        });
      }
      return groups;
    }
    var ROOT_SEGMENTS = ["changes", "specs", "archive"];
    function segmentStorageKey(sessionId) {
      return `dsh-setup-openspec-panel.root-segment.${sessionId}`;
    }
    function isRootSegment(value) {
      return value === "changes" || value === "specs" || value === "archive";
    }
    function readSegment(storage, sessionId) {
      if (storage === void 0) return void 0;
      try {
        const value = storage.getItem(segmentStorageKey(sessionId));
        return isRootSegment(value) ? value : void 0;
      } catch {
        return void 0;
      }
    }
    function writeSegment(storage, sessionId, segment) {
      if (storage === void 0) return;
      try {
        storage.setItem(segmentStorageKey(sessionId), segment);
      } catch {
      }
    }
    function initialRootSegment(explicit, stored) {
      return explicit === "specs" ? "specs" : stored ?? "changes";
    }
    function defaultSegmentStorage() {
      try {
        return typeof globalThis.sessionStorage === "undefined" ? void 0 : globalThis.sessionStorage;
      } catch {
        return void 0;
      }
    }
    var ARTIFACT_KINDS = ["proposal", "design", "specs", "tasks"];
    function hasArtifact(change, kind) {
      if (kind === "specs") {
        return (change.deltas?.length ?? 0) > 0 || change.specs.length > 0 || (change.presence?.specs ?? 0) > 0;
      }
      if (kind === "tasks") {
        return change.artifacts.tasks !== null || (change.taskFiles?.length ?? 0) > 0 || (change.taskFilePaths?.length ?? 0) > 0 || change.presence?.tasks === true || change.archived !== true && change.totalTasks > 0;
      }
      return change.artifacts[kind] !== null || change.presence?.[kind] === true;
    }
    function deltaCapabilities(deltas) {
      return [...new Set(deltas.map((delta) => delta.capability))];
    }
    function initialArtifact(change) {
      return ARTIFACT_KINDS.find((kind) => hasArtifact(change, kind)) ?? "proposal";
    }
    var LOADING = { phase: "loading" };
    function isRecord(value) {
      return typeof value === "object" && value !== null && !Array.isArray(value);
    }
    function integer(value) {
      return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : void 0;
    }
    function stringOrNull(value) {
      return typeof value === "string" ? value : null;
    }
    function decodePresence(value) {
      if (!isRecord(value)) return { proposal: false, design: false, tasks: false, specs: 0 };
      return {
        proposal: value.proposal === true,
        design: value.design === true,
        tasks: value.tasks === true,
        specs: integer(value.specs) ?? 0
      };
    }
    var COMMIT_PAGE = /^https?:\/\/[^\s"'<>]+$/;
    function decodeCommit(value) {
      if (!isRecord(value) || typeof value.short !== "string" || value.short.trim() === "") return null;
      const url = typeof value.url === "string" && COMMIT_PAGE.test(value.url) ? value.url : void 0;
      return {
        short: value.short,
        at: typeof value.at === "string" ? value.at : "",
        subject: typeof value.subject === "string" ? value.subject : "",
        ...url === void 0 ? {} : { url }
      };
    }
    function decodePhase(value) {
      return value === "planning" || value === "ready-to-apply" || value === "applying" || value === "complete" || value === "archived" ? value : void 0;
    }
    function decodeDeltaCapabilities(value) {
      if (value === void 0) return void 0;
      if (!Array.isArray(value)) return [];
      return value.filter((entry) => typeof entry === "string" && entry.trim() !== "");
    }
    function decodeChangeRow(value) {
      if (!isRecord(value) || typeof value.name !== "string" || value.name.trim() === "")
        return void 0;
      const completedTasks = integer(value.completedTasks) ?? 0;
      const totalTasks = integer(value.totalTasks) ?? 0;
      const phase = decodePhase(value.phase);
      const deltaCapabilities2 = decodeDeltaCapabilities(value.deltaCapabilities);
      const review = decodeReview(value.review);
      return {
        name: value.name,
        completedTasks,
        totalTasks,
        status: typeof value.status === "string" ? value.status : "no-tasks",
        presence: decodePresence(value.presence),
        ...phase === void 0 ? {} : { phase },
        ...typeof value.archived === "boolean" ? { archived: value.archived } : {},
        ...value.archivedAt === void 0 ? {} : { archivedAt: stringOrNull(value.archivedAt) },
        ...value.summary === void 0 ? {} : { summary: summaryText(value.summary) },
        ...value.why === void 0 ? {} : { why: summaryText(value.why) },
        ...value.requirementCount === void 0 ? {} : { requirementCount: integer(value.requirementCount) ?? 0 },
        ...deltaCapabilities2 === void 0 ? {} : { deltaCapabilities: deltaCapabilities2 },
        ...value.modified === void 0 ? {} : { modified: stringOrNull(value.modified) },
        ...value.commit === void 0 ? {} : { commit: decodeCommit(value.commit) },
        ...review === void 0 ? {} : { review }
      };
    }
    function decodeReview(value) {
      if (!isRecord(value) || !isRecord(value.canonical)) return void 0;
      const canonicalState = value.canonical.state;
      if (canonicalState !== "incomplete" && canonicalState !== "pending" && canonicalState !== "findings" && canonicalState !== "stale" && canonicalState !== "pass")
        return void 0;
      const overlay = value.overlay === "reviewing" || value.overlay === "unavailable" || value.overlay === "draft" || value.overlay === "cancelled" ? value.overlay : void 0;
      const effective = value.effective === "incomplete" || value.effective === "pending" || value.effective === "findings" || value.effective === "stale" || value.effective === "pass" || value.effective === "reviewing" || value.effective === "unavailable" || value.effective === "draft" || value.effective === "cancelled" ? value.effective : canonicalState;
      const callable = isRecord(value.callableReviewer) ? value.callableReviewer : null;
      return {
        canonical: value.canonical,
        ...overlay === void 0 ? {} : { overlay },
        effective,
        callableReviewer: callable,
        sessionAvailable: value.sessionAvailable === true,
        hostAvailable: value.hostAvailable === true
      };
    }
    function decodeChangeRows(value) {
      if (!Array.isArray(value)) return void 0;
      const rows = [];
      for (const entry of value) {
        const row = decodeChangeRow(entry);
        if (row === void 0) return void 0;
        rows.push(row);
      }
      return rows;
    }
    function decodeCounts(value, changes, archived) {
      const record = isRecord(value) ? value : void 0;
      return {
        active: integer(record?.active) ?? changes.length,
        archived: integer(record?.archived) ?? archived.length,
        capabilities: integer(record?.capabilities) ?? 0
      };
    }
    function decodePending(value) {
      if (!Array.isArray(value)) return [];
      return value.filter((entry) => entry === "archive" || entry === "specs");
    }
    function decodeChangeList(body) {
      const changes = decodeChangeRows(body.changes);
      if (changes === void 0) return void 0;
      const archived = body.archived === void 0 ? [] : decodeChangeRows(body.archived);
      if (archived === void 0) return void 0;
      const workspace = typeof body.workspace === "string" ? body.workspace : void 0;
      const version = integer(body.version);
      return {
        changes,
        archived,
        counts: decodeCounts(body.counts, changes, archived),
        pending: decodePending(body.pending),
        ...workspace === void 0 ? {} : { workspace },
        ...version === void 0 ? {} : { version }
      };
    }
    function decodeCountsResponse(body) {
      const record = isRecord(body.counts) ? body.counts : void 0;
      const active = integer(record?.active);
      const archived = integer(record?.archived);
      const capabilities = integer(record?.capabilities);
      if (active === void 0 && archived === void 0 && capabilities === void 0) return void 0;
      const workspace = typeof body.workspace === "string" ? body.workspace : void 0;
      const version = integer(body.version);
      return {
        counts: {
          ...active === void 0 ? {} : { active },
          ...archived === void 0 ? {} : { archived },
          ...capabilities === void 0 ? {} : { capabilities }
        },
        pending: decodePending(body.pending),
        ...workspace === void 0 ? {} : { workspace },
        ...version === void 0 ? {} : { version }
      };
    }
    function decodeRequirementScenario(value) {
      if (!isRecord(value) || typeof value.name !== "string") return void 0;
      return { name: value.name, rawText: typeof value.rawText === "string" ? value.rawText : "" };
    }
    function decodeRequirement(value) {
      if (!isRecord(value) || typeof value.name !== "string") return void 0;
      const scenarios = [];
      if (Array.isArray(value.scenarios)) {
        for (const entry of value.scenarios) {
          const scenario = decodeRequirementScenario(entry);
          if (scenario !== void 0) scenarios.push(scenario);
        }
      }
      return { name: value.name, text: typeof value.text === "string" ? value.text : "", scenarios };
    }
    function decodeRequirements(value) {
      if (value === void 0) return [];
      if (!Array.isArray(value)) return void 0;
      const requirements = [];
      for (const entry of value) {
        const requirement = decodeRequirement(entry);
        if (requirement === void 0) return void 0;
        requirements.push(requirement);
      }
      return requirements;
    }
    function decodeOperation(value) {
      return value === "ADDED" || value === "MODIFIED" || value === "REMOVED" || value === "RENAMED" ? value : void 0;
    }
    function decodeRename(value) {
      if (!isRecord(value) || typeof value.from !== "string" || typeof value.to !== "string")
        return void 0;
      return { from: value.from, to: value.to };
    }
    function decodeDelta(value) {
      if (!isRecord(value) || typeof value.capability !== "string") return void 0;
      const operation = decodeOperation(value.operation);
      if (operation === void 0) return void 0;
      const requirements = decodeRequirements(value.requirements);
      if (requirements === void 0) return void 0;
      const rename = decodeRename(value.rename);
      return {
        capability: value.capability,
        operation,
        requirements,
        ...rename === void 0 ? {} : { rename }
      };
    }
    function decodeDeltas(value) {
      if (value === void 0) return [];
      if (!Array.isArray(value)) return void 0;
      const deltas = [];
      for (const entry of value) {
        const delta = decodeDelta(entry);
        if (delta === void 0) return void 0;
        deltas.push(delta);
      }
      return deltas;
    }
    function decodeDeltaSpecs(value) {
      if (value === void 0) return [];
      if (!Array.isArray(value)) return void 0;
      const specs = [];
      for (const entry of value) {
        if (!isRecord(entry) || typeof entry.capability !== "string") return void 0;
        specs.push({
          capability: entry.capability,
          body: typeof entry.body === "string" ? entry.body : "",
          modified: typeof entry.modified === "string" ? entry.modified : ""
        });
      }
      return specs;
    }
    function decodeArtifacts(value) {
      if (!isRecord(value)) return void 0;
      const field = (key) => {
        const raw = value[key];
        if (raw === void 0 || raw === null) return null;
        return typeof raw === "string" ? raw : void 0;
      };
      const proposal = field("proposal");
      const design = field("design");
      const tasks = field("tasks");
      if (proposal === void 0 || design === void 0 || tasks === void 0) return void 0;
      return { proposal, design, tasks };
    }
    function decodeTaskFiles(value) {
      if (value === void 0) return [];
      if (!Array.isArray(value)) return void 0;
      const files = [];
      for (const entry of value) {
        if (!isRecord(entry) || typeof entry.path !== "string" || typeof entry.body !== "string")
          return void 0;
        files.push({
          path: entry.path,
          body: entry.body,
          ...typeof entry.modified === "string" ? { modified: entry.modified } : {}
        });
      }
      return files;
    }
    function decodeArtifactKind(value) {
      return value === "proposal" || value === "design" || value === "specs" || value === "tasks" ? value : void 0;
    }
    function decodeTaskFilePaths(value) {
      if (!Array.isArray(value)) return void 0;
      return value.filter((entry) => typeof entry === "string" && entry !== "");
    }
    function decodeChangeDetail(value) {
      if (!isRecord(value) || typeof value.name !== "string") return void 0;
      const artifacts = decodeArtifacts(value.artifacts);
      const specs = decodeDeltaSpecs(value.specs);
      const deltas = decodeDeltas(value.deltas);
      const taskFiles = decodeTaskFiles(value.taskFiles);
      if (artifacts === void 0 || specs === void 0 || deltas === void 0 || taskFiles === void 0)
        return void 0;
      const phase = decodePhase(value.phase);
      const initial = decodeArtifactKind(value.initial);
      const taskFilePaths = decodeTaskFilePaths(value.taskFilePaths);
      const review = decodeReview(value.review);
      return {
        name: value.name,
        status: typeof value.status === "string" ? value.status : "no-tasks",
        completedTasks: integer(value.completedTasks) ?? 0,
        totalTasks: integer(value.totalTasks) ?? 0,
        artifacts,
        specs,
        modified: stringOrNull(value.modified),
        deltas,
        ...taskFiles.length === 0 ? {} : { taskFiles },
        ...taskFilePaths === void 0 ? {} : { taskFilePaths },
        ...initial === void 0 ? {} : { initial },
        ...value.presence === void 0 ? {} : { presence: decodePresence(value.presence) },
        ...phase === void 0 ? {} : { phase },
        ...typeof value.archived === "boolean" ? { archived: value.archived } : {},
        ...value.archivedAt === void 0 ? {} : { archivedAt: stringOrNull(value.archivedAt) },
        ...value.summary === void 0 ? {} : { summary: summaryText(value.summary) },
        ...value.commit === void 0 ? {} : { commit: decodeCommit(value.commit) },
        ...review === void 0 ? {} : { review }
      };
    }
    function decodeHistoryEntry(value) {
      if (!isRecord(value) || typeof value.name !== "string" || typeof value.date !== "string")
        return void 0;
      return {
        name: value.name,
        date: value.date,
        completedTasks: integer(value.completedTasks) ?? 0,
        totalTasks: integer(value.totalTasks) ?? 0,
        commit: decodeCommit(value.commit)
      };
    }
    function decodeHistory(value) {
      if (value === void 0) return [];
      if (!Array.isArray(value)) return void 0;
      const history = [];
      for (const entry of value) {
        const decoded = decodeHistoryEntry(entry);
        if (decoded === void 0) return void 0;
        history.push(decoded);
      }
      return history;
    }
    function decodeCapabilityRows(value) {
      if (!Array.isArray(value)) return void 0;
      const rows = [];
      for (const entry of value) {
        if (!isRecord(entry) || typeof entry.id !== "string") return void 0;
        const lastChange = decodeHistoryEntry(entry.lastChange);
        rows.push({
          id: entry.id,
          requirementCount: integer(entry.requirementCount) ?? 0,
          ...entry.purpose === void 0 ? {} : { purpose: summaryText(entry.purpose) ?? void 0 },
          ...entry.modified === void 0 ? {} : { modified: stringOrNull(entry.modified) },
          ...entry.lastChange === void 0 || entry.lastChange === null ? {} : { lastChange },
          ...entry.commit === void 0 ? {} : { commit: decodeCommit(entry.commit) }
        });
      }
      return rows;
    }
    function decodeCapabilityDetail(value) {
      if (!isRecord(value) || typeof value.id !== "string") return void 0;
      const requirements = decodeRequirements(value.requirements);
      const history = decodeHistory(value.history);
      if (requirements === void 0 || history === void 0) return void 0;
      const capability = {
        id: value.id,
        requirementCount: integer(value.requirementCount) ?? 0,
        body: typeof value.body === "string" ? value.body : "",
        modified: typeof value.modified === "string" ? value.modified : "",
        requirements,
        history
      };
      return {
        ...capability,
        ...value.purpose === void 0 ? {} : { purpose: summaryText(value.purpose) ?? void 0 },
        ...value.commit === void 0 ? {} : { commit: decodeCommit(value.commit) }
      };
    }
    function decodeChangeExtra(body) {
      if (!isRecord(body.extra)) return void 0;
      const extra = body.extra;
      const deltas = decodeDeltas(extra.deltas);
      const taskFiles = decodeTaskFiles(extra.taskFiles);
      if (deltas === void 0 || taskFiles === void 0) return void 0;
      return { deltas, taskFiles, commit: decodeCommit(extra.commit) };
    }
    function decodeCapabilityExtra(body) {
      if (!isRecord(body.extra)) return void 0;
      const extra = body.extra;
      const requirements = decodeRequirements(extra.requirements);
      const history = decodeHistory(extra.history);
      if (requirements === void 0 || history === void 0) return void 0;
      return {
        purpose: typeof extra.purpose === "string" ? extra.purpose : "",
        requirements,
        history,
        commit: decodeCommit(extra.commit)
      };
    }
    function decodeChangeBodies(body) {
      if (!isRecord(body.bodies)) return void 0;
      const bodies = body.bodies;
      const artifacts = decodeArtifacts(bodies.artifacts);
      const specs = decodeDeltaSpecs(bodies.specs);
      const deltas = decodeDeltas(bodies.deltas);
      if (artifacts === void 0 || specs === void 0 || deltas === void 0) return void 0;
      const taskFilePaths = decodeTaskFilePaths(bodies.taskFilePaths);
      return {
        artifacts,
        specs,
        ...bodies.deltas === void 0 ? {} : { deltas },
        ...bodies.summary === void 0 ? {} : { summary: summaryText(bodies.summary) },
        ...taskFilePaths === void 0 ? {} : { taskFilePaths }
      };
    }
    function partSettled(part, parts) {
      if (part === "bodies") return parts.bodies !== void 0;
      if (part === "deltas") return parts.deltas !== void 0 || parts.bodies?.deltas !== void 0;
      if (part === "tasks") return parts.taskFiles !== void 0;
      if (part === "commit") return parts.commit !== void 0;
      if (part === "progress") return parts.progress !== void 0;
      return false;
    }
    function newestOf(times) {
      let newest = null;
      for (const time of times) {
        if (typeof time !== "string" || Number.isNaN(Date.parse(time))) continue;
        if (newest === null || Date.parse(time) > Date.parse(newest)) newest = time;
      }
      return newest;
    }
    function mergeChangeParts(detail, parts) {
      if (parts.bodies === void 0 && parts.deltas === void 0 && parts.taskFiles === void 0 && parts.commit === void 0 && parts.progress === void 0) {
        return detail;
      }
      if (parts.workspace !== void 0 && detail.workspace !== void 0 && parts.workspace !== detail.workspace) {
        return detail;
      }
      if (parts.version !== void 0 && detail.version !== void 0 && parts.version < detail.version) {
        return detail;
      }
      const bodies = parts.bodies;
      const taskFiles = parts.taskFiles ?? detail.taskFiles;
      return {
        ...detail,
        ...bodies === void 0 ? {} : {
          artifacts: bodies.artifacts,
          specs: bodies.specs,
          ...bodies.deltas === void 0 ? {} : { deltas: bodies.deltas },
          summary: summaryText(detail.summary) ?? bodies.summary ?? detail.summary,
          ...bodies.taskFilePaths === void 0 ? {} : { taskFilePaths: bodies.taskFilePaths }
        },
        ...parts.deltas === void 0 ? {} : { deltas: parts.deltas },
        ...taskFiles === void 0 ? {} : { taskFiles },
        ...parts.commit === void 0 ? {} : { commit: parts.commit },
        ...parts.progress === void 0 ? {} : {
          status: parts.progress.status,
          completedTasks: parts.progress.completedTasks,
          totalTasks: parts.progress.totalTasks,
          ...parts.progress.phase === void 0 ? {} : { phase: parts.progress.phase }
        },
        // A schema-defined task path may carry the newest time the header had not seen.
        modified: newestOf([detail.modified, ...(taskFiles ?? []).map((file) => file.modified)]),
        pending: (detail.pending ?? []).filter((part) => !partSettled(part, parts))
      };
    }
    function mergeChangeDetail(detail, extra) {
      return {
        ...detail,
        deltas: extra.deltas,
        taskFiles: extra.taskFiles,
        commit: extra.commit,
        pending: []
      };
    }
    function mergeCapabilityDetail(detail, extra) {
      return {
        ...detail,
        purpose: extra.purpose === "" ? detail.purpose : extra.purpose,
        requirements: extra.requirements,
        history: extra.history,
        commit: extra.commit,
        pending: []
      };
    }
    var StaleBindingError = class extends Error {
    };
    var SessionLostError = class extends Error {
    };
    var AbsentItemError = class extends Error {
    };
    var bindingListeners = /* @__PURE__ */ new Set();
    function onBindingNotice(listener) {
      bindingListeners.add(listener);
      return () => bindingListeners.delete(listener);
    }
    function notifyBinding(notice) {
      for (const listener of [...bindingListeners]) listener(notice);
    }
    function notifyRowChanged(sessionId, workspace, name) {
      notifyBinding({
        kind: "row",
        sessionId,
        ...workspace === void 0 ? {} : { workspace },
        name
      });
    }
    function notifyAdmissionChanged(sessionId, workspace) {
      notifyBinding({
        kind: "invalidated",
        sessionId,
        ...workspace === void 0 ? {} : { workspace }
      });
    }
    var sessionHolds = /* @__PURE__ */ new Map();
    function holdSessionBinding(sessionId) {
      sessionHolds.set(sessionId, (sessionHolds.get(sessionId) ?? 0) + 1);
      let held = true;
      return () => {
        if (!held) return;
        held = false;
        const remaining = (sessionHolds.get(sessionId) ?? 1) - 1;
        if (remaining > 0) {
          sessionHolds.set(sessionId, remaining);
          return;
        }
        sessionHolds.delete(sessionId);
        sessionBindings.delete(sessionId);
        bindingGenerations.set(sessionId, bindingGeneration(sessionId) + 1);
      };
    }
    function sessionHeld(sessionId) {
      return (sessionHolds.get(sessionId) ?? 0) > 0;
    }
    var lastReads = /* @__PURE__ */ new Map();
    var sessionBindings = /* @__PURE__ */ new Map();
    var workspaceVersions = /* @__PURE__ */ new Map();
    var bindingGenerations = /* @__PURE__ */ new Map();
    var observedVersions = /* @__PURE__ */ new Map();
    function rememberObservedVersion(address, version) {
      const remembered = observedVersions.get(address);
      observedVersions.set(address, version);
      if (remembered === void 0) return "first";
      return remembered === version ? "continued" : "changed";
    }
    function forgetObservedVersion(address) {
      observedVersions.delete(address);
    }
    function hasObservedVersion(address) {
      return observedVersions.has(address);
    }
    function observationContinuous(addresses) {
      return addresses.length > 0 && addresses.every((address) => observedVersions.has(address));
    }
    function readKey(workspace, view, item, archived) {
      return `${workspace}\0${view}\0${item}\0${archived ? "archived" : "active"}`;
    }
    function workspaceOf(sessionId) {
      return sessionBindings.get(sessionId)?.workspace;
    }
    function versionOf(sessionId) {
      return sessionBindings.get(sessionId)?.version;
    }
    function bindingGeneration(sessionId) {
      return bindingGenerations.get(sessionId) ?? 0;
    }
    function lastReadForWorkspace(workspace, view, item = "", archived = false) {
      return lastReads.get(readKey(workspace, view, item, archived));
    }
    function confirmedSnapshot(sessionId, view) {
      const workspace = workspaceOf(sessionId);
      if (workspace === void 0) return void 0;
      return lastReadForWorkspace(workspace, view);
    }
    function invalidateWorkspaceReads(workspace, version) {
      const prefix = `${workspace}\0`;
      for (const key of [...lastReads.keys()]) if (key.startsWith(prefix)) lastReads.delete(key);
      if (version === void 0) return;
      if (version > (workspaceVersions.get(workspace) ?? 0)) workspaceVersions.set(workspace, version);
    }
    function observationId(path) {
      let a = 2166136261;
      let b = 2654435769;
      for (let index = 0; index < path.length; index += 1) {
        const code = path.charCodeAt(index);
        a = Math.imul(a ^ code, 16777619) >>> 0;
        b = Math.imul(b ^ code, 2246822507) >>> 0;
      }
      return `${a.toString(16).padStart(8, "0")}${b.toString(16).padStart(8, "0")}`;
    }
    function observationFreshness(entries) {
      if (entries.length === 0) return true;
      const parts = entries.map(([address, version, previousVersion]) => {
        const match = /^dsh-resource:\/\/file\/session\/[^/]+\/(.*)$/u.exec(address);
        const observed = version ?? (previousVersion === void 0 ? "absent" : `absent:${previousVersion}`);
        return `${observationId(match?.[1] ?? address)}@${observed}`;
      }).sort();
      return { observe: parts.join("\n") };
    }
    function freshness(sessionId, fresh) {
      if (fresh === false) return "";
      if (typeof fresh === "object") {
        const version2 = versionOf(sessionId);
        return `&fresh=1${version2 === void 0 ? "" : `&version=${String(version2)}`}&observe=${encodeURIComponent(fresh.observe)}`;
      }
      if (fresh === "verify") return "&fresh=1";
      const version = versionOf(sessionId);
      return version === void 0 ? "&fresh=1" : `&fresh=1&version=${String(version)}`;
    }
    function isSessionLoss(message, body) {
      return body?.code === "session" || /not live in this host|A session id is required/u.test(message);
    }
    function isRootLoss(message, body) {
      return body?.code === "root" || /No workspace-local OpenSpec root was found/u.test(message);
    }
    function loseBinding(sessionId, message) {
      bindingGenerations.set(sessionId, bindingGeneration(sessionId) + 1);
      sessionBindings.delete(sessionId);
      notifyBinding({ kind: "lost", sessionId, message });
    }
    function applyBinding(sessionId, generation, workspace, version, held) {
      if (!held || !sessionHeld(sessionId)) return;
      const current = workspaceOf(sessionId);
      if (bindingGeneration(sessionId) !== generation) {
        if (workspace !== current) {
          throw new StaleBindingError(
            "The OpenSpec response belongs to a workspace this panel already left."
          );
        }
        return;
      }
      const binding = { workspace, ...version === void 0 ? {} : { version } };
      if (current !== void 0 && current !== workspace) {
        bindingGenerations.set(sessionId, generation + 1);
        sessionBindings.set(sessionId, binding);
        notifyBinding({ kind: "rebound", sessionId });
        return;
      }
      sessionBindings.set(sessionId, binding);
      notifyBinding({ kind: "confirmed", sessionId });
    }
    function rebindSession(sessionId) {
      bindingGenerations.set(sessionId, bindingGeneration(sessionId) + 1);
      sessionBindings.delete(sessionId);
      notifyBinding({ kind: "rebound", sessionId });
    }
    async function request(sessionId, view, item, archived, path, failure, notUnderstood, decode, store = true, stale) {
      const generation = bindingGeneration(sessionId);
      const heldAtStart = sessionHeld(sessionId);
      const response = await fetch(path, {
        headers: { accept: "application/json" },
        credentials: "same-origin"
      });
      if (!response.ok) {
        const body2 = await response.json().catch(() => void 0);
        const message = typeof body2?.error === "string" ? body2.error : `${failure} (${String(response.status)}).`;
        if (response.status === 400 && isSessionLoss(message, body2)) {
          if (bindingGeneration(sessionId) !== generation) throw new StaleBindingError(message);
          loseBinding(sessionId, message);
          throw new SessionLostError(message);
        }
        if (isRootLoss(message, body2)) {
          if (bindingGeneration(sessionId) !== generation) throw new StaleBindingError(message);
          loseBinding(sessionId, message);
          throw new SessionLostError(message);
        }
        if (response.status === 400 && body2?.code === "absent") {
          if (bindingGeneration(sessionId) !== generation) throw new StaleBindingError(message);
          throw new AbsentItemError(message);
        }
        throw new Error(message);
      }
      const body = await response.json();
      const value = isRecord(body) ? decode(body) : void 0;
      if (value === void 0) throw new Error(notUnderstood);
      if (!isRecord(body)) return value;
      const workspace = typeof body.workspace === "string" ? body.workspace : void 0;
      const version = integer(body.version);
      if (workspace === void 0) return value;
      applyBinding(sessionId, generation, workspace, version, heldAtStart);
      const knownVersion = workspaceVersions.get(workspace);
      if (version !== void 0 && knownVersion !== void 0 && version < knownVersion) {
        if (stale !== void 0 && (version <= stale.version || stale.count >= 2)) {
          throw new Error(
            `${failure}: the Host kept returning an older workspace version than this page already saw.`
          );
        }
        return request(sessionId, view, item, archived, path, failure, notUnderstood, decode, store, {
          version,
          count: (stale?.count ?? 0) + 1
        });
      }
      if (version !== void 0 && (knownVersion === void 0 || version > knownVersion)) {
        workspaceVersions.set(workspace, version);
      }
      if (store) lastReads.set(readKey(workspace, view, item, archived), value);
      return value;
    }
    async function requestChangeList(sessionId, fresh = false) {
      return request(
        sessionId,
        "changes",
        "",
        false,
        `${CHANGES_PATH}?session=${encodeURIComponent(sessionId)}&active=1${freshness(sessionId, fresh)}`,
        "The OpenSpec change list request failed",
        "The OpenSpec change list response was not understood.",
        decodeChangeList
      );
    }
    async function requestLifeLine(sessionId, fresh = false) {
      return request(
        sessionId,
        "changes",
        "",
        false,
        `${CHANGES_PATH}?session=${encodeURIComponent(sessionId)}&life=1${freshness(sessionId, fresh)}`,
        "The OpenSpec life line request failed",
        "The OpenSpec life line response was not understood.",
        (body) => {
          if (!isRecord(body.session)) return void 0;
          const session = body.session;
          if (typeof session.specFlow !== "boolean") return void 0;
          return {
            session,
            ...typeof body.workspace === "string" ? { workspace: body.workspace } : {},
            ...typeof body.version === "number" ? { version: body.version } : {}
          };
        },
        false
      );
    }
    async function requestReviewAction(sessionId, name, action) {
      const response = await fetch(`${CHANGES_PATH}?session=${encodeURIComponent(sessionId)}`, {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ name, action })
      });
      const body = await response.json().catch(() => void 0);
      if (!response.ok) {
        throw new Error(
          typeof body?.error === "string" ? body.error : `The OpenSpec review action failed (${String(response.status)}).`
        );
      }
      return typeof body?.overlay === "string" ? body.overlay : void 0;
    }
    async function requestTotalSegment(sessionId, segment, fresh = false) {
      return request(
        sessionId,
        "changes",
        "",
        false,
        `${CHANGES_PATH}?session=${encodeURIComponent(sessionId)}&totals=1&segment=${segment}${freshness(sessionId, fresh)}`,
        "The OpenSpec totals request failed",
        "The OpenSpec totals response was not understood.",
        decodeCountsResponse,
        false
      );
    }
    async function requestPreview(sessionId, fresh = false) {
      return request(
        sessionId,
        "changes",
        "",
        false,
        `${CHANGES_PATH}?session=${encodeURIComponent(sessionId)}&preview=1${freshness(sessionId, fresh)}`,
        "The OpenSpec archive preview request failed",
        "The OpenSpec archive preview response was not understood.",
        decodeChangeList,
        false
      );
    }
    async function requestArchiveList(sessionId, fresh = false) {
      return request(
        sessionId,
        "archive",
        "",
        false,
        `${CHANGES_PATH}?session=${encodeURIComponent(sessionId)}&archive=1${freshness(sessionId, fresh)}`,
        "The OpenSpec archive request failed",
        "The OpenSpec archive response was not understood.",
        decodeChangeList
      );
    }
    async function requestChangeFast(sessionId, name, archived = false, fresh = false, artifact) {
      return request(
        sessionId,
        "change",
        name,
        archived,
        `${CHANGE_PATH}?session=${encodeURIComponent(sessionId)}&name=${encodeURIComponent(name)}${archived ? "&archived=1" : ""}&fast=1${artifact === void 0 ? "" : `&artifact=${artifact}`}${freshness(sessionId, fresh)}`,
        "The OpenSpec change request failed",
        "The OpenSpec change response was not understood.",
        (body) => {
          const change = decodeChangeDetail(body.change);
          if (change === void 0) return void 0;
          const pending = decodePendingReads(body.pending);
          const workspace = typeof body.workspace === "string" ? body.workspace : void 0;
          const version = integer(body.version);
          const bound = {
            ...pending.length === 0 ? change : { ...change, pending },
            ...workspace === void 0 ? {} : { workspace },
            ...version === void 0 ? {} : { version }
          };
          return {
            change: bound,
            pending,
            ...body.parts === true ? { parts: true } : {},
            ...workspace === void 0 ? {} : { workspace },
            ...version === void 0 ? {} : { version }
          };
        },
        false
      );
    }
    async function requestChangeRest(sessionId, name, archived = false) {
      return request(
        sessionId,
        "change",
        name,
        archived,
        `${CHANGE_PATH}?session=${encodeURIComponent(sessionId)}&name=${encodeURIComponent(name)}${archived ? "&archived=1" : ""}&rest=1`,
        "The OpenSpec change request failed",
        "The OpenSpec change response was not understood.",
        (body) => {
          const extra = decodeChangeExtra(body);
          if (extra === void 0) return void 0;
          const workspace = typeof body.workspace === "string" ? body.workspace : void 0;
          const version = integer(body.version);
          return {
            extra,
            ...workspace === void 0 ? {} : { workspace },
            ...version === void 0 ? {} : { version }
          };
        },
        false
      );
    }
    function changePartPath(sessionId, name, archived, part, fresh = false) {
      return `${CHANGE_PATH}?session=${encodeURIComponent(sessionId)}&name=${encodeURIComponent(name)}${archived ? "&archived=1" : ""}&part=${part}${freshness(sessionId, fresh)}`;
    }
    async function requestChangeBodies(sessionId, name, archived = false, fresh = false) {
      return request(
        sessionId,
        "change",
        name,
        archived,
        changePartPath(sessionId, name, archived, "bodies", fresh),
        "The OpenSpec change bodies request failed",
        "The OpenSpec change bodies response was not understood.",
        (body) => {
          const bodies = decodeChangeBodies(body);
          if (bodies === void 0) return void 0;
          const workspace = typeof body.workspace === "string" ? body.workspace : void 0;
          const version = integer(body.version);
          return {
            value: bodies,
            ...workspace === void 0 ? {} : { workspace },
            ...version === void 0 ? {} : { version }
          };
        },
        false
      );
    }
    async function requestChangeDeltas(sessionId, name, archived = false, fresh = false) {
      return request(
        sessionId,
        "change",
        name,
        archived,
        changePartPath(sessionId, name, archived, "deltas", fresh),
        "The OpenSpec change deltas request failed",
        "The OpenSpec change deltas response was not understood.",
        (body) => {
          const deltas = decodeDeltas(body.deltas);
          if (deltas === void 0) return void 0;
          const workspace = typeof body.workspace === "string" ? body.workspace : void 0;
          const version = integer(body.version);
          return {
            value: deltas,
            ...workspace === void 0 ? {} : { workspace },
            ...version === void 0 ? {} : { version }
          };
        },
        false
      );
    }
    async function requestChangeTasks(sessionId, name, archived = false, fresh = false) {
      return request(
        sessionId,
        "change",
        name,
        archived,
        changePartPath(sessionId, name, archived, "tasks", fresh),
        "The OpenSpec change task files request failed",
        "The OpenSpec change task files response was not understood.",
        (body) => {
          const taskFiles = decodeTaskFiles(body.taskFiles);
          if (taskFiles === void 0) return void 0;
          const workspace = typeof body.workspace === "string" ? body.workspace : void 0;
          const version = integer(body.version);
          return {
            value: taskFiles,
            ...workspace === void 0 ? {} : { workspace },
            ...version === void 0 ? {} : { version }
          };
        },
        false
      );
    }
    async function requestChangeCommit(sessionId, name, archived = false, fresh = false) {
      return request(
        sessionId,
        "change",
        name,
        archived,
        changePartPath(sessionId, name, archived, "commit", fresh),
        "The OpenSpec change commit request failed",
        "The OpenSpec change commit response was not understood.",
        (body) => {
          const commit = body.commit === void 0 ? null : decodeCommit(body.commit);
          if (commit === void 0) return void 0;
          const workspace = typeof body.workspace === "string" ? body.workspace : void 0;
          const version = integer(body.version);
          return {
            value: commit,
            ...workspace === void 0 ? {} : { workspace },
            ...version === void 0 ? {} : { version }
          };
        },
        false
      );
    }
    async function requestChangeProgress(sessionId, name, archived = false, fresh = false) {
      return request(
        sessionId,
        "change",
        name,
        archived,
        changePartPath(sessionId, name, archived, "progress", fresh),
        "The OpenSpec change progress request failed",
        "The OpenSpec change progress response was not understood.",
        (body) => {
          if (!isRecord(body.progress)) return void 0;
          const progress = body.progress;
          if (typeof progress.status !== "string") return void 0;
          const completedTasks = integer(progress.completedTasks);
          const totalTasks = integer(progress.totalTasks);
          if (completedTasks === void 0 || totalTasks === void 0) return void 0;
          const phase = decodePhase(progress.phase);
          const workspace = typeof body.workspace === "string" ? body.workspace : void 0;
          const version = integer(body.version);
          return {
            value: {
              status: progress.status,
              completedTasks,
              totalTasks,
              ...phase === void 0 ? {} : { phase }
            },
            ...workspace === void 0 ? {} : { workspace },
            ...version === void 0 ? {} : { version }
          };
        },
        false
      );
    }
    function decodeActiveRow(body) {
      const raw = body.row;
      const row = raw === null || raw === void 0 ? null : decodeChangeRow(raw);
      if (raw !== null && raw !== void 0 && row === void 0) return void 0;
      const workspace = typeof body.workspace === "string" ? body.workspace : void 0;
      const version = integer(body.version);
      return {
        row: row ?? null,
        ...workspace === void 0 ? {} : { workspace },
        ...version === void 0 ? {} : { version }
      };
    }
    async function requestActiveRow(sessionId, name, fresh = false) {
      return request(
        sessionId,
        "changes",
        name,
        false,
        `${CHANGES_PATH}?session=${encodeURIComponent(sessionId)}&row=${encodeURIComponent(name)}${freshness(sessionId, fresh)}`,
        "The OpenSpec change row request failed",
        "The OpenSpec change row response was not understood.",
        decodeActiveRow,
        false
      );
    }
    async function requestCapabilities(sessionId, fresh = false) {
      return request(
        sessionId,
        "specs",
        "",
        false,
        `${SPECS_PATH}?session=${encodeURIComponent(sessionId)}${freshness(sessionId, fresh)}`,
        "The OpenSpec capability list request failed",
        "The OpenSpec capability list response was not understood.",
        (body) => {
          const capabilities = decodeCapabilityRows(body.capabilities);
          if (capabilities === void 0) return void 0;
          const workspace = typeof body.workspace === "string" ? body.workspace : void 0;
          const version = integer(body.version);
          return {
            capabilities,
            ...workspace === void 0 ? {} : { workspace },
            ...version === void 0 ? {} : { version }
          };
        }
      );
    }
    async function requestCapabilityFast(sessionId, id, fresh = false) {
      return request(
        sessionId,
        "capability",
        id,
        false,
        `${SPECS_PATH}?session=${encodeURIComponent(sessionId)}&id=${encodeURIComponent(id)}&fast=1${freshness(sessionId, fresh)}`,
        "The OpenSpec capability request failed",
        "The OpenSpec capability response was not understood.",
        (body) => {
          const capability = decodeCapabilityDetail(body.capability);
          if (capability === void 0) return void 0;
          const pending = decodePendingReads(body.pending);
          const workspace = typeof body.workspace === "string" ? body.workspace : void 0;
          const version = integer(body.version);
          const bound = {
            ...pending.length === 0 ? capability : { ...capability, pending },
            ...workspace === void 0 ? {} : { workspace },
            ...version === void 0 ? {} : { version }
          };
          return {
            capability: bound,
            pending,
            ...workspace === void 0 ? {} : { workspace },
            ...version === void 0 ? {} : { version }
          };
        },
        false
      );
    }
    async function requestCapabilityRest(sessionId, id) {
      return request(
        sessionId,
        "capability",
        id,
        false,
        `${SPECS_PATH}?session=${encodeURIComponent(sessionId)}&id=${encodeURIComponent(id)}&rest=1`,
        "The OpenSpec capability request failed",
        "The OpenSpec capability response was not understood.",
        (body) => {
          const extra = decodeCapabilityExtra(body);
          if (extra === void 0) return void 0;
          const workspace = typeof body.workspace === "string" ? body.workspace : void 0;
          const version = integer(body.version);
          return {
            extra,
            ...workspace === void 0 ? {} : { workspace },
            ...version === void 0 ? {} : { version }
          };
        },
        false
      );
    }
    function decodePendingReads(value) {
      if (!Array.isArray(value)) return [];
      return value.filter((entry) => typeof entry === "string");
    }
    async function requestArchive(sessionId, name, workspace) {
      const generation = bindingGeneration(sessionId);
      const response = await fetch(ARCHIVE_PATH, {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          session: sessionId,
          name,
          ...workspace === void 0 ? {} : { workspace }
        })
      });
      const body = await response.json().catch(() => void 0);
      if (!response.ok) {
        const record = isRecord(body) ? body : void 0;
        const error = record !== void 0 && typeof record.error === "string" ? record.error : void 0;
        const message = error ?? `The OpenSpec archive request failed (${String(response.status)}).`;
        if (response.status === 400 && isSessionLoss(message, record)) {
          if (bindingGeneration(sessionId) !== generation) throw new StaleBindingError(message);
          loseBinding(sessionId, message);
          throw new SessionLostError(message);
        }
        if (isRootLoss(message, record)) {
          if (bindingGeneration(sessionId) !== generation) throw new StaleBindingError(message);
          loseBinding(sessionId, message);
          throw new SessionLostError(message);
        }
        if (record?.code === "workspace") {
          if (bindingGeneration(sessionId) !== generation) throw new StaleBindingError(message);
          rebindSession(sessionId);
          throw new StaleBindingError(message);
        }
        if (response.status === 409 && record?.code === "absent") {
          if (bindingGeneration(sessionId) !== generation) throw new StaleBindingError(message);
          throw new AbsentItemError(message);
        }
        throw new Error(message);
      }
      if (!isRecord(body) || body.ok !== true) {
        throw new Error("The OpenSpec archive response was not understood.");
      }
      const version = integer(body.version);
      const affected = workspace ?? workspaceOf(sessionId);
      if (affected !== void 0) invalidateWorkspaceReads(affected, version);
      notifyBinding({
        kind: "invalidated",
        sessionId,
        ...affected === void 0 ? {} : { workspace: affected },
        ...version === void 0 ? {} : { version }
      });
      if (body.name === void 0) return version === void 0 ? {} : { version };
      if (typeof body.name !== "string" || body.name === "") {
        throw new Error("The OpenSpec archive response was not understood.");
      }
      return version === void 0 ? { name: body.name } : { name: body.name, version };
    }

    // packages/plugin-openspec/src/client/reviewer-settings.ts
    function isRecord2(value) {
      return typeof value === "object" && value !== null && !Array.isArray(value);
    }
    function reviewerDraftFromValues(value) {
      const record = isRecord2(value) ? value : {};
      const reviewers = isRecord2(record.reviewers) ? record.reviewers : {};
      const read = (kind) => {
        const saved = reviewers[kind];
        return isReviewerId(saved) ? saved : DEFAULT_REVIEWER_PREFERENCES[kind];
      };
      return { spec: read("spec"), lane: read("lane"), integration: read("integration") };
    }
    function sameReviewerDraft(left, right) {
      return REVIEW_KINDS.every((kind) => left[kind] === right[kind]);
    }
    function buildReviewerSettingsOps(draft, base) {
      return REVIEW_KINDS.filter((kind) => draft[kind] !== base[kind]).map((kind) => ({
        op: "set",
        path: ["reviewers", kind],
        value: draft[kind]
      }));
    }

    // packages/plugin-openspec/src/client/index.tsx
    var import_jsx_runtime = require("react/jsx-runtime");
    var inject = ["sessions", "conversation"];
    function apply(ctx) {
      ctx.inject(PANEL_SERVICES, (panelCtx) => {
        registerPanel(panelCtx);
      });
    }
    var PANEL_SERVICES = ["sidebarRight", "sidebarRightTabs", "slots", "locale", "resources"];
    var NS = "dsh-studio-openspec-panel";
    var EN = {
      "guide.title": "OpenSpec",
      "guide.description": "Browse OpenSpec changes, archive, and capability specs",
      "segment.label": "OpenSpec view",
      "segment.changes": "Changes",
      "segment.specs": "Specs",
      "segment.archive": "Archive",
      "root.explore": "Explore",
      "root.propose": "Propose",
      "root.exploreBody": "Outline a change before proposing it.",
      "root.proposeBody": "Write a new change proposal.",
      "actions.seeArchive": "See all archive",
      "group.inProgress": "In progress",
      "group.complete": "Complete",
      "group.recentlyArchived": "Recently archived",
      "state.loading": "Loading\u2026",
      "state.refreshing": "Updating\u2026",
      "state.retry": "Retry",
      "status.runtime": "Runtime",
      "status.starting": "Starting",
      "status.installing": "Installing",
      "status.updating": "Updating",
      "status.ready": "Ready",
      "status.unavailable": "Unavailable",
      "status.unsupported": "Unsupported platform",
      "status.configurationError": "Configuration error",
      "status.managed": "managed",
      "status.external": "external",
      "status.exposure.active": "new DSH commands inherit it",
      "status.exposure.inactive": "new DSH commands do not inherit it",
      "status.exposure.external": "external executable",
      "status.exposure.error": "DSH command exposure failed",
      "workflow.explore": "Explore",
      "workflow.propose": "Propose",
      "workflow.applyChange": "Apply",
      "rulebook.summary": "Managed rules for Explore, Propose, Update, Apply, and Archive \xB7 read-only",
      "rulebook.title": "OpenSpec rules",
      "rulebook.readOnly": "Read-only preview of the exact rules the plugin applies.",
      "rulebook.runtime": "Runtime configuration",
      "rulebook.runtimeUnavailable": "Runtime status is unavailable.",
      "rulebook.status": "Status",
      "rulebook.selection": "Selected executable",
      "rulebook.cache": "Private cache",
      "rulebook.autoInstall": "Automatic installation",
      "rulebook.updateInterval": "Update check interval",
      "rulebook.exposure": "DSH command exposure",
      "rulebook.on": "On",
      "rulebook.off": "Off",
      "rulebook.skill": "Skill",
      "rulebook.draft": "Panel draft",
      "rulebook.noDraft": "Panel Archive action",
      "rulebook.custom": "Plugin-managed rules",
      "rulebook.officialOnly": "Official skill only",
      "rulebook.instructions": "Custom instructions",
      "rulebook.noCustom": "Plugin-owned instructions",
      "rulebook.behavior": "Behavior and safeguards",
      "rulebook.loading": "Loading OpenSpec rules\u2026",
      "rulebook.error": "The OpenSpec rules could not be loaded.",
      "reviewers.title": "Reviewer preferences",
      "reviewers.note": "Choose the reviewer tool for each review kind. Availability reflects tools registered in this profile, not the current session preset. Subagent selects the native Subagent tool route, not a fixed model. Changes apply when the skill is loaded next.",
      "reviewers.limits": "Reviewer routing is guidance to the agent, not technical enforcement: the Host does not intercept a wrong reviewer tool call or enforce a read-only reviewer boundary.",
      "reviewers.spec": "Spec review",
      "reviewers.lane": "Lane review",
      "reviewers.integration": "Integration review",
      "reviewers.effective": "Host-effective in this profile",
      "reviewers.fallbackFrom": "fallback from",
      "reviewers.none": "No registered reviewer",
      "reviewers.savedUnavailable": "saved, unavailable",
      "reviewers.save": "Save",
      "reviewers.saving": "Saving\u2026",
      "reviewers.discard": "Discard",
      "reviewers.saved": "Reviewer preferences saved.",
      "reviewers.saveFailed": "Reviewer preferences were not saved. The configuration may have changed; discard and try again.",
      "reviewers.loading": "Loading reviewer preferences\u2026",
      "reviewers.unavailable": "Reviewer availability could not be loaded.",
      "reviewers.readOnlyForm": "Reviewer settings are read-only because the Host configuration form is unavailable.",
      "reviewers.readOnlyProfile": "Reviewer settings are read-only in this profile.",
      "reviewers.noTools": "No reviewer tools are registered in this profile.",
      "specs.emptyTitle": "No accepted specs yet",
      "specs.emptyBody": "Archive a completed change to add one.",
      "specs.archive": "Open archive",
      "specs.filterLabel": "Filter capabilities",
      "specs.filterPlaceholder": "Search capabilities\u2026",
      "specs.noMatch": "No capabilities match this filter.",
      "specs.orderNewest": "Newest first",
      "specs.orderOldest": "Oldest first",
      "specs.req": "req",
      "specs.acceptedVia": "Accepted via",
      "archive.emptyTitle": "Nothing archived yet",
      "archive.emptyBody": "Complete a change and archive it to keep its history here.",
      "archive.filterLabel": "Filter archived changes",
      "archive.filterPlaceholder": "Search archive\u2026",
      "archive.noMatch": "No archived changes match this filter.",
      "presence.proposal": "proposal",
      "presence.design": "design",
      "presence.spec": "spec",
      "presence.specs": "specs",
      "presence.tasks": "tasks",
      "phase.archived": "archived",
      "change.apply": "Apply change",
      "change.applyShort": "Apply",
      "change.archive": "Archive",
      "change.archiving": "Archiving\u2026",
      "change.archiveRefused": "Archive refused",
      "change.applyComplete": "the change is complete",
      "change.applyNeedsReview": "spec review has not passed",
      "change.deliveryInvalid": "delivery record is invalid",
      "change.applyPlanNotMerged": "the plan PR is not merged",
      "change.applyPlanChanged": "the plan changed after its merge; merge an updated plan PR and record it",
      "change.applyPlanUnverified": "the merged plan PR cannot be verified",
      "change.applyImplementationMerged": "the implementation PR is merged; finish the remaining tasks",
      "change.archiveImplementationOpen": "the implementation PR is not merged",
      "change.archiveIncomplete": "every task must be complete before archiving",
      "change.tasks": "tasks",
      "change.finishPlan": "Finish plan",
      "change.finishPlanHint": "Click to ask the agent to finish the plan",
      "change.artifactLabel": "Change artifacts",
      "change.deltas": "delta specs",
      "change.updated": "updated",
      "change.tasksNotWritten": "tasks not written yet",
      "change.unparsedTasks": "tasks not parsed from the file.",
      "artifact.proposal": "Why",
      "artifact.design": "Design",
      "artifact.specs": "Specs",
      "artifact.tasks": "Tasks",
      "artifact.notWritten": "Not written yet.",
      "capability.requirements": "requirements",
      "capability.scenarios": "scenarios",
      "capability.accepted": "Accepted",
      "capability.via": "via",
      "capability.openAccepted": "Open accepted spec",
      "capability.sections": "Capability sections",
      "capability.requirementsTab": "Requirements",
      "capability.historyTab": "History",
      "capability.historyEmpty": "No archived change produced this capability.",
      "requirements.filterLabel": "Filter requirements",
      "requirements.filterPlaceholder": "Search requirements\u2026",
      "requirements.noMatch": "No requirements match this filter.",
      "delta.from": "from",
      "delta.to": "to",
      "scenario.label": "Scenario:",
      "scenario.when": "WHEN",
      "scenario.then": "THEN",
      "scenario.and": "AND",
      "scenario.but": "BUT",
      "markdown.copy": "Copy",
      "markdown.copied": "Copied",
      "markdown.footnotes": "Footnotes",
      "review.title": "Spec-review gate",
      "review.plan": "Full plan",
      "review.independent": "Independent review",
      "review.access": "Plan and Apply",
      "review.locked": "Independent spec review is required before plan artifacts and Apply become available.",
      "review.findings": "Blocking findings",
      "review.repair": "Repair and re-review",
      "review.draft": "Discuss draft",
      "review.retry": "Retry review",
      "review.cancel": "Cancel review",
      "review.pending": "Review pending",
      "review.reviewing": "Review running",
      "review.pass": "PASS",
      "review.passCopy": "Current independent spec review PASS; the plan is open and Apply is enabled.",
      "review.completeCopy": "Current independent spec review PASS; all tasks are complete, so Archive is available.",
      "review.stale": "Review stale",
      "review.findingsState": "FINDINGS",
      "review.unavailable": "Review not completed",
      "review.draftState": "Draft discussion",
      "review.cancelled": "Review cancelled",
      "life.label": "OpenSpec life line",
      "life.phase.explore": "Explore",
      "life.phase.propose": "Propose",
      "life.phase.review": "Review",
      "life.phase.apply": "Apply",
      "life.phase.verify": "Verify",
      "life.phase.complete": "Complete",
      "life.phase.archive": "Archive",
      "life.exploreStatus": "Clarifying the task and boundaries; no change is created yet.",
      "life.proposeStatus": "Assembling the complete plan; Review starts after it is complete.",
      "life.pendingStatus": "Review is pending; the plan stays closed.",
      "life.staleStatus": "The plan changed after review; a fresh review is required.",
      "life.reviewingStatus": "Review is running; the independent reviewer is checking the plan.",
      "life.findingsStatus": "The reviewer returned findings; the plan stays closed.",
      "life.unavailableStatus": "Review is not completed; discuss the draft or retry.",
      "life.draftStatus": "Draft discussion is active; this is not an approval or handoff.",
      "life.cancelledStatus": "Review was cancelled; restart it when ready.",
      "life.readyStatus": "Review PASS received; Apply can start.",
      "life.applyingStatus": "Apply in progress.",
      "life.verifyingStatus": "All tasks are checked; Verify needs a current integration PASS.",
      "life.completeStatus": "Complete; all tasks and checks are complete. Archive is available.",
      "life.archivedStatus": "Archive complete; the change is read-only.",
      "life.recordInvalidStatus": "Delivery record is invalid; Apply and Archive stay closed.",
      "life.recordInvalidHint": "Fix openspec/changes/<name>/reviews/delivery.json using the delivery guidance.",
      "life.recordArchivedHint": "The change is archived under openspec/changes/archive/; fix its archived delivery.json there.",
      "life.doneDone": "Done-Done",
      "life.doneDoneStatus": "Done-Done: both PRs are merged, release is confirmed, specs synced and the change archived.",
      "life.releasePending": "Release pending",
      "life.releasePendingStatus": "All seven stages are done; release is pending.",
      "life.proposeReadyStatus": "Spec review PASS received; open the plan-only PR and record it.",
      "life.reviewStatus": "Plan PR awaits the owner to merge it; Review completes when merged.",
      "life.verifyStatus": "Implementation PR awaits the owner to merge it; Verify completes when merged.",
      "life.applyReviewNeededStatus": "Apply is open, but implementation waits for current spec-review PASS.",
      "life.applyPlanChangedStatus": "The plan changed after its recorded merge; merge an updated plan PR and record it before Apply.",
      "life.applyPlanUnverifiedStatus": "The recorded plan PR merge commit cannot be verified; update the delivery record before Apply.",
      "life.completeTasksStatus": "Implementation PR is merged; finish and check the remaining tasks.",
      "life.archivePendingStatus": "All tasks are checked; sync the delta specs and archive the change.",
      "life.syncPendingStatus": "Change is archived; spec sync is not confirmed.",
      "life.integrationFindingsStatus": "Integration review returned findings; refresh it before the PR merges.",
      "life.integrationFindingsMergedStatus": "Integration review returned findings; refresh it for the merged implementation.",
      "life.integrationStaleStatus": "Integration review is stale; refresh it before the PR merges.",
      "life.integrationStaleMergedStatus": "Integration review is stale; refresh it for the merged implementation.",
      "life.integrationPendingStatus": "Integration review is missing or pending; Verify needs current integration PASS before the PR merges.",
      "life.integrationPendingMergedStatus": "Integration review is missing or pending; record a current integration PASS for the merged implementation.",
      "life.badge.proposing": "Proposing",
      "life.badge.ready": "Ready to apply",
      "life.badge.applying": "Applying",
      "life.badge.awaitingPlanMerge": "Awaiting plan merge",
      "life.badge.awaitingImplementationMerge": "Awaiting PR merge",
      "life.badge.tasksRemaining": "Tasks remaining",
      "life.badge.archivePending": "Archive pending",
      "life.badge.syncPending": "Sync pending",
      "life.badge.invalidRecord": "Record invalid",
      "life.badge.planChanged": "Plan PR update needed",
      "life.badge.planUnverified": "Plan merge unverified",
      "life.badge.integrationStale": "Integration stale",
      "life.badge.integrationPending": "Integration pending",
      "life.openPlan": "Open plan",
      "life.openTasks": "Open tasks",
      "life.viewFindings": "View findings",
      "life.restart": "Restart review"
    };
    var fallbackTranslate = (key) => EN[key] ?? key;
    var alwaysOpenSession = (select) => select({ openState: "open" });
    var noResource = () => ({ status: "none" });
    function registerPanel(ctx) {
      const tabs = ctx.get("sidebarRightTabs");
      const slots = ctx.get("slots");
      const locale = ctx.get("locale");
      const sidebarRight = ctx.get("sidebarRight");
      if (tabs === void 0 || slots === void 0 || locale === void 0 || sidebarRight === void 0 || ctx.get("resources") === void 0) {
        return;
      }
      const sessions = ctx.get("sessions");
      const conversation = ctx.get("conversation");
      const handoff = createHandoff(sessions, conversation, sidebarRight);
      ctx.effect(() => locale.register(NS, "en", EN));
      const t = locale.bind(NS);
      ctx.effect(
        () => tabs.register({
          id: OPENSPEC_ID,
          kind: OPENSPEC_KIND,
          patterns: [ROOT_ADDRESS, "dsh-resource://openspec/**"],
          priority: "extension",
          canOpen: canOpenOpenSpec,
          title: openSpecTitle,
          guide: [
            {
              id: "open",
              commandId: "openspec.panel",
              order: 10,
              title: () => t("guide.title"),
              description: () => t("guide.description")
            }
          ]
        })
      );
      ctx.effect(
        () => slots.inject(
          "sidebar.right.pane.tab",
          () => slots.register({ name: "sidebar.right.pane.tab", key: OPENSPEC_ID, locale: NS }, (props) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)(OpenSpecTab, { ...props, handoff }))
        )
      );
      ctx.effect(
        () => slots.inject(
          "conversation.input.dock",
          () => slots.register(
            { name: "conversation.input.dock", id: OPENSPEC_ID, order: 5, locale: NS },
            (props) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)(OpenSpecLifeLine, { sessionId: props.sessionId, t: props.t ?? t, handoff })
          )
        )
      );
      ctx.effect(
        () => slots.inject("plugins.row.config", () => {
          const component = (props) => {
            const page = props;
            return /* @__PURE__ */ (0, import_jsx_runtime.jsx)(RulebookSettings, { view: page.view ?? "page", t, form: page.form });
          };
          const disposeSetup = slots.register(
            {
              name: "plugins.row.config",
              key: "@dsh-studio/setup#dsh-studio-openspec",
              locale: NS
            },
            component
          );
          const disposeDirect = slots.register(
            {
              name: "plugins.row.config",
              key: "@dsh-studio/plugin-openspec#dsh-studio-openspec",
              locale: NS
            },
            component
          );
          return () => {
            disposeSetup();
            disposeDirect();
          };
        })
      );
    }
    function decodeRulebook(value) {
      if (typeof value !== "object" || value === null || Array.isArray(value)) return void 0;
      const record = value;
      if (!Array.isArray(record.workflows)) return void 0;
      return value;
    }
    function reviewerRouteLabel(route, t) {
      const effective = route.effective === null ? t("reviewers.none") : `${REVIEWER_LABELS[route.effective]} (${REVIEWER_TOOLS[route.effective]})`;
      const fallback = route.fallback && route.effective !== null ? ` \xB7 ${t("reviewers.fallbackFrom")} ${REVIEWER_LABELS[route.preferred]}` : "";
      return `${t("reviewers.effective")}: ${effective}${fallback}`;
    }
    function ReviewerSettingsSection(props) {
      const { form, reviewers, t } = props;
      const stableState = form?.state;
      const stableRevision = stableState?.revision;
      const stableStatus = stableState?.status;
      const initialBase = reviewerDraftFromValues(stableState?.value);
      const [formState, setFormState] = (0, import_react.useState)({
        draft: initialBase,
        base: initialBase,
        ...stableRevision === void 0 ? {} : { revision: stableRevision }
      });
      const [saving, setSaving] = (0, import_react.useState)(false);
      const [saved, setSaved] = (0, import_react.useState)(false);
      const [failed, setFailed] = (0, import_react.useState)(false);
      const latestRevision = (0, import_react.useRef)(stableRevision);
      latestRevision.current = stableRevision;
      (0, import_react.useEffect)(() => {
        const nextBase = reviewerDraftFromValues(stableState?.value);
        setFormState((previous) => {
          if (sameReviewerDraft(previous.draft, previous.base)) {
            return {
              draft: nextBase,
              base: nextBase,
              ...stableRevision === void 0 ? {} : { revision: stableRevision }
            };
          }
          return { ...previous, base: nextBase };
        });
      }, [stableRevision, stableStatus]);
      const readyReviewers = reviewers?.status === "ready" ? reviewers : void 0;
      const formReady = form !== void 0 && form.mutate !== void 0 && stableState !== void 0 && stableStatus !== "loading" && stableStatus !== "unavailable";
      const writable = formReady && stableState.writable !== false;
      const ops = buildReviewerSettingsOps(formState.draft, formState.base);
      const dirty = ops.length > 0;
      const disabled = saving || !writable;
      const updateDraft = (kind, value) => {
        if (!isReviewerId(value)) return;
        setFormState((previous) => ({
          ...previous,
          draft: { ...previous.draft, [kind]: value }
        }));
        setSaved(false);
        setFailed(false);
      };
      const discard = () => {
        const base = reviewerDraftFromValues(stableState?.value);
        setFormState({
          draft: base,
          base,
          ...stableRevision === void 0 ? {} : { revision: stableRevision }
        });
        setSaved(false);
        setFailed(false);
      };
      const save = async () => {
        if (!formReady || form?.mutate === void 0 || ops.length === 0) return;
        setSaving(true);
        setSaved(false);
        setFailed(false);
        try {
          const accepted = await form.mutate(ops, formState.revision);
          if (accepted !== true) {
            setFailed(true);
            return;
          }
          setFormState((previous) => ({
            ...previous,
            base: previous.draft,
            ...latestRevision.current === void 0 ? {} : { revision: latestRevision.current }
          }));
          setSaved(true);
          props.onSaved?.();
        } catch {
          setFailed(true);
        } finally {
          setSaving(false);
        }
      };
      const routeFacts = readyReviewers ? REVIEW_KINDS.map((kind) => {
        const route = readyReviewers.routes[kind];
        const saved2 = formReady ? formState.draft[kind] : route.preferred;
        const unavailable = !readyReviewers.available.includes(saved2);
        return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("li", { children: `${t(`reviewers.${kind}`)}: ${REVIEWER_LABELS[saved2]}${unavailable ? ` (${t("reviewers.savedUnavailable")})` : ""} \xB7 ${reviewerRouteLabel(route, t)}` }, kind);
      }) : null;
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: "dsh-openspec-rule-card dsh-openspec-reviewers", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h4", { children: t("reviewers.title") }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-openspec-rule-text", children: t("reviewers.limits") }),
        readyReviewers === void 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-openspec-reviewers-unavailable", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-openspec-rule-text", role: "alert", children: t("reviewers.unavailable") }),
          props.onRetry === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)(import_dsh_client_ui_primitives.Button, { type: "button", variant: "outline", size: "sm", onClick: props.onRetry, children: t("state.retry") })
        ] }) : /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-openspec-rule-text", children: t("reviewers.note") }),
          stableStatus === "loading" ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-openspec-rule-text", role: "status", children: t("reviewers.loading") }) : null,
          stableStatus !== "loading" && !formReady ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-openspec-rule-text", role: "status", children: t("reviewers.readOnlyForm") }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("ul", { className: "dsh-openspec-reviewers-facts", children: routeFacts })
          ] }) : null,
          formReady ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
            !writable ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-openspec-rule-text", role: "status", children: t("reviewers.readOnlyProfile") }) : null,
            readyReviewers.available.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-openspec-rule-text", children: t("reviewers.noTools") }) : null,
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dsh-openspec-reviewers-grid", children: REVIEW_KINDS.map((kind) => {
              const current = formState.draft[kind];
              const label = t(`reviewers.${kind}`);
              const savedUnavailable = !readyReviewers.available.includes(current);
              return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("label", { className: "dsh-openspec-reviewers-field", children: [
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: label }),
                /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
                  "select",
                  {
                    "aria-label": label,
                    value: current,
                    disabled,
                    onChange: (event) => updateDraft(kind, event.target.value),
                    children: [
                      savedUnavailable ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("option", { value: current, disabled: true, children: `${REVIEWER_LABELS[current]} (${t("reviewers.savedUnavailable")})` }) : null,
                      readyReviewers.available.map((id) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)("option", { value: id, children: REVIEWER_LABELS[id] }, id))
                    ]
                  }
                ),
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("small", { children: reviewerRouteLabel(readyReviewers.routes[kind], t) })
              ] }, kind);
            }) }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-openspec-reviewers-actions", children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
                import_dsh_client_ui_primitives.Button,
                {
                  type: "button",
                  variant: "outline",
                  size: "sm",
                  disabled: disabled || !dirty,
                  onClick: () => {
                    void save();
                  },
                  children: saving ? t("reviewers.saving") : t("reviewers.save")
                }
              ),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
                import_dsh_client_ui_primitives.Button,
                {
                  type: "button",
                  variant: "ghost",
                  size: "sm",
                  disabled: disabled || !dirty,
                  onClick: discard,
                  children: t("reviewers.discard")
                }
              )
            ] }),
            saved ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-openspec-rule-text", role: "status", children: t("reviewers.saved") }) : null,
            failed ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-openspec-rule-text", role: "alert", children: t("reviewers.saveFailed") }) : null
          ] }) : null
        ] })
      ] });
    }
    function RulebookSettings(props) {
      const { t } = props;
      const [state, setState] = (0, import_react.useState)({ phase: "loading" });
      const [attempt, setAttempt] = (0, import_react.useState)(0);
      (0, import_react.useEffect)(() => {
        if (props.view !== "page") return;
        let cancelled = false;
        setState((previous) => previous.rulebook === void 0 ? { phase: "loading" } : previous);
        void fetch(RULES_PATH, {
          headers: { accept: "application/json" },
          credentials: "same-origin"
        }).then(async (response) => {
          if (!response.ok) throw new Error(`${t("rulebook.error")} (${String(response.status)}).`);
          const value = decodeRulebook(await response.json());
          if (value === void 0) throw new Error(t("rulebook.error"));
          if (!cancelled) setState({ phase: "ready", rulebook: value });
        }).catch((error) => {
          if (!cancelled)
            setState({
              phase: "error",
              message: error instanceof Error ? error.message : String(error)
            });
        });
        return () => {
          cancelled = true;
        };
      }, [attempt, props.view, t]);
      if (props.view === "summary") return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: t("rulebook.summary") });
      if (state.phase === "loading") {
        return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-openspec-rulebook", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("style", { children: PANEL_CSS }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-openspec-state", role: "status", children: t("rulebook.loading") })
        ] });
      }
      if (state.phase === "error" || state.rulebook === void 0) {
        return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-openspec-rulebook", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("style", { children: PANEL_CSS }),
          errorState({
            message: state.message ?? t("rulebook.error"),
            t,
            onRetry: () => setAttempt((value) => value + 1)
          })
        ] });
      }
      return /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
        RulebookView,
        {
          rulebook: state.rulebook,
          t,
          onRetry: () => setAttempt((value) => value + 1),
          reviewerSection: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            ReviewerSettingsSection,
            {
              form: props.form,
              reviewers: state.rulebook.reviewers,
              t,
              onRetry: () => setAttempt((value) => value + 1),
              onSaved: () => setAttempt((value) => value + 1)
            }
          )
        }
      );
    }
    function runtimeSummary(runtime, t) {
      const selection = runtime.selection;
      return [
        [t("rulebook.status"), runtimePhaseLabel(runtime.phase, t)],
        [
          t("rulebook.selection"),
          selection === null ? t("status.unavailable") : `${selection.source === "managed" ? t("status.managed") : t("status.external")} ${selection.version} \xB7 ${selection.executable}`
        ],
        [t("rulebook.cache"), runtime.cacheDir ?? t("status.unavailable")],
        [t("rulebook.autoInstall"), runtime.autoInstall ? t("rulebook.on") : t("rulebook.off")],
        [t("rulebook.updateInterval"), `${String(runtime.updateIntervalHours)} h`],
        [
          t("rulebook.exposure"),
          `${t(`status.exposure.${runtime.exposure}`)}${runtime.lastError === null ? "" : ` \xB7 ${runtime.lastError}`}`
        ]
      ];
    }
    function RulebookWorkflowCard(props) {
      const { workflow, t } = props;
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("article", { className: "dsh-openspec-rule-card", "data-workflow": workflow.id, children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-openspec-rule-card-head", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h4", { children: workflow.label }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-openspec-rule-badge", "data-custom": workflow.custom ? "true" : "false", children: workflow.custom ? t("rulebook.custom") : t("rulebook.officialOnly") })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("dl", { className: "dsh-openspec-rule-facts", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: t("rulebook.skill") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dd", { children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("code", { children: workflow.skill }) }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: t("rulebook.draft") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dd", { children: workflow.draft === null ? t("rulebook.noDraft") : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("code", { children: workflow.draft }) })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h5", { children: workflow.custom ? t("rulebook.instructions") : t("rulebook.noCustom") }),
        workflow.custom ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("pre", { className: "dsh-openspec-rule-code", children: workflow.instructions }) : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-openspec-rule-text", children: workflow.instructions }),
        workflow.notes.length === 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h5", { children: t("rulebook.behavior") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("ul", { className: "dsh-openspec-rule-notes", children: workflow.notes.map((note) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)("li", { children: note }, note)) })
        ] })
      ] }, workflow.id);
    }
    function RulebookView(props) {
      const { rulebook, t } = props;
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-openspec-rulebook", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("style", { children: PANEL_CSS }),
        props.reviewerSection,
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("header", { className: "dsh-openspec-rulebook-header", children: /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h3", { children: t("rulebook.title") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { children: t("rulebook.readOnly") })
        ] }) }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: "dsh-openspec-rule-card", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h4", { children: t("rulebook.runtime") }),
          rulebook.runtime === null ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-openspec-rule-text", children: t("rulebook.runtimeUnavailable") }) : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dl", { className: "dsh-openspec-rule-facts", children: runtimeSummary(rulebook.runtime, t).map(([label, value]) => /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_react.Fragment, { children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: label }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dd", { children: value })
          ] }, label)) })
        ] }),
        rulebook.workflows.map((workflow) => RulebookWorkflowCard({ workflow, t }))
      ] });
    }
    function createHandoff(sessions, conversation, sidebarRight) {
      return {
        draft(sessionId, text) {
          const actx = sessions?.scope(sessionId);
          if (actx === void 0 || conversation === void 0) {
            throw new Error("The session is not open, so the command line was not filled.");
          }
          conversation.input.for(actx).setDraft(text);
        },
        open(address) {
          sidebarRight.openResource(address);
        },
        startReview(sessionId, text) {
          const actx = sessions?.scope(sessionId);
          if (actx === void 0 || conversation === void 0) return;
          const input = conversation.input.for(actx);
          const snapshot = input.state?.getSnapshot();
          const actions = input.actions;
          if (snapshot === void 0 || actions === void 0) {
            input.setDraft(text);
            return;
          }
          const free = snapshot.draft.trim() === "" && snapshot.attachmentIds.length === 0 && snapshot.occurrences.length === 0 && snapshot.phase === "plain";
          if (free) {
            if (actions.captureInsertion().draftRev !== snapshot.draftRev) return;
            actions.setDraft(text);
            queueMicrotask(() => {
              const current = input.state?.getSnapshot();
              if (current?.phase === "plain" && current.draft === text) actions.submit();
            });
            return;
          }
          const binding = sessions?.binding?.(sessionId);
          const append = conversation.input.requestDraftInitialization;
          if (append !== void 0 && binding !== void 0) {
            try {
              const outcome = append.call(conversation.input, binding, {
                prompt: snapshot.draft !== "" && !snapshot.draft.endsWith("\n") ? `
    ${text}` : text,
                whenDraftExists: "append"
              });
              if (outcome !== "blocked") return;
            } catch {
            }
          }
          if (snapshot.attachmentIds.length === 0 && snapshot.occurrences.length === 0 && snapshot.phase === "plain") {
            input.setDraft(
              snapshot.draft !== "" && !snapshot.draft.endsWith("\n") ? `${snapshot.draft}
    ${text}` : `${snapshot.draft}${text}`
            );
          }
        }
      };
    }
    function reviewPrompt(change) {
      return `Continue the OpenSpec change ${change}: run the configured independent spec review for the current plan and return the verdict.`;
    }
    async function archiveChange(sessionId, name, open, workspace) {
      const archived = await requestArchive(sessionId, name, workspace);
      if (archived.name !== void 0) open(archivedChangeAddress(archived.name));
    }
    function OpenSpecTab(props) {
      const { tab } = props.useTabInfo();
      const target = openSpecTarget(tab.navigation.address);
      const t = props.t ?? fallbackTranslate;
      const sessionOpen = (props.useSession ?? alwaysOpenSession)(
        (snapshot) => snapshot.openState === "open"
      );
      if (target === void 0) return null;
      if (!sessionOpen) {
        return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("style", { children: PANEL_CSS }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dsh-openspec-panel", children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dsh-openspec-scroll", children: loadingLine(t) }) })
        ] });
      }
      const draft = (text) => {
        props.handoff?.draft(props.sessionId, text);
      };
      const open = (address) => {
        const action = tab.actions.openResource;
        if (typeof action === "function") action(address);
        else props.handoff?.open(address);
      };
      let body;
      if (target.view === "root") {
        body = /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          RootBody,
          {
            tab,
            initialSegment: target.segment,
            sessionId: props.sessionId,
            t,
            draft,
            open,
            storage: props.storage,
            useResource: props.useResource
          }
        );
      } else if (target.view === "change") {
        body = /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          ChangeBody,
          {
            tab,
            name: target.name,
            archived: target.archived === true,
            initialArtifact: target.artifact,
            sessionId: props.sessionId,
            t,
            draft,
            open,
            handoff: props.handoff,
            useResource: props.useResource
          }
        );
      } else {
        body = /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          CapabilityBody,
          {
            tab,
            id: target.id,
            sessionId: props.sessionId,
            t,
            open,
            useResource: props.useResource
          }
        );
      }
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("style", { children: PANEL_CSS }),
        body
      ] });
    }
    function useSessionHold(sessionId) {
      (0, import_react.useEffect)(() => holdSessionBinding(sessionId), [sessionId]);
    }
    function useBindingLoss(sessionId, lose) {
      const latest = (0, import_react.useRef)(lose);
      latest.current = lose;
      (0, import_react.useEffect)(() => {
        if (sessionId === void 0) return void 0;
        return onBindingNotice((notice) => {
          if (notice.kind === "lost" && notice.sessionId === sessionId) latest.current(notice.message);
        });
      }, [sessionId]);
    }
    function useBindingEvents(sessionId, events) {
      const latest = (0, import_react.useRef)(events);
      latest.current = events;
      (0, import_react.useEffect)(() => {
        if (sessionId === void 0) return void 0;
        return onBindingNotice((notice) => {
          if (notice.kind === "rebound" && notice.sessionId === sessionId) {
            latest.current.rebound();
            return;
          }
          if (notice.kind !== "invalidated") return;
          const mine = notice.workspace === void 0 ? notice.sessionId === sessionId : notice.workspace === workspaceOf(sessionId);
          if (mine) latest.current.invalidated?.();
        });
      }, [sessionId]);
    }
    function useRead(read, seed) {
      const seeded = seed === void 0 ? void 0 : confirmedSnapshot(seed.sessionId, seed.view);
      const [state, setState] = (0, import_react.useState)(
        seeded === void 0 ? LOADING : { phase: "ready", value: seeded }
      );
      const [refreshing, setRefreshing] = (0, import_react.useState)(seeded !== void 0);
      const [failure, setFailure] = (0, import_react.useState)(void 0);
      const sequence = (0, import_react.useRef)(0);
      const shown = (0, import_react.useRef)(seeded);
      const failed = (0, import_react.useRef)(void 0);
      const started = (0, import_react.useRef)(false);
      const busy = (0, import_react.useRef)(false);
      if (state.phase === "ready") shown.current = state.value;
      const reset = () => {
        sequence.current += 1;
        shown.current = void 0;
        failed.current = void 0;
        busy.current = false;
        setState(LOADING);
        setFailure(void 0);
        setRefreshing(false);
      };
      const lose = (message) => {
        sequence.current += 1;
        shown.current = void 0;
        failed.current = void 0;
        busy.current = false;
        setState({ phase: "error", message });
        setFailure(void 0);
        setRefreshing(false);
      };
      const seedView = seed?.view;
      const seedSession = seed?.sessionId;
      useBindingLoss(seedSession, lose);
      (0, import_react.useEffect)(() => {
        if (seedSession === void 0 || seedView === void 0) return void 0;
        return onBindingNotice((notice) => {
          if (notice.kind !== "confirmed" || notice.sessionId !== seedSession) return;
          if (shown.current !== void 0) return;
          const snapshot = confirmedSnapshot(seedSession, seedView);
          if (snapshot === void 0) return;
          shown.current = snapshot;
          setState({ phase: "ready", value: snapshot });
          if (failed.current === void 0) {
            setRefreshing(true);
            return;
          }
          setFailure(failed.current);
        });
      }, [seedSession, seedView]);
      const reload = (fresh = false) => {
        const current = sequence.current + 1;
        sequence.current = current;
        started.current = true;
        busy.current = true;
        if (shown.current === void 0) setState(LOADING);
        else setRefreshing(true);
        read(fresh).then(
          (value) => {
            if (sequence.current !== current) return;
            busy.current = false;
            shown.current = value;
            failed.current = void 0;
            setState({ phase: "ready", value });
            setFailure(void 0);
            setRefreshing(false);
          },
          (error) => {
            if (sequence.current !== current) return;
            busy.current = false;
            if (error instanceof StaleBindingError) return;
            const message = error instanceof Error ? error.message : String(error);
            if (error instanceof SessionLostError) {
              lose(message);
              return;
            }
            failed.current = message;
            if (shown.current === void 0) setState({ phase: "error", message });
            else setFailure(message);
            setRefreshing(false);
          }
        );
      };
      useBindingEvents(seedSession, {
        rebound() {
          reset();
        },
        invalidated() {
          if (!started.current || busy.current || shown.current === void 0) return;
          reload(true);
        }
      });
      const apply2 = (update) => {
        if (shown.current === void 0) return;
        const next = update(shown.current);
        shown.current = next;
        setState({ phase: "ready", value: next });
      };
      return { state, refreshing, failure, reload, apply: apply2, reset };
    }
    function usePartialRead(options) {
      const [state, setState] = (0, import_react.useState)(LOADING);
      const [refreshing, setRefreshing] = (0, import_react.useState)(false);
      const [failure, setFailure] = (0, import_react.useState)(void 0);
      const sequence = (0, import_react.useRef)(0);
      const shown = (0, import_react.useRef)(void 0);
      const started = (0, import_react.useRef)(false);
      const busy = (0, import_react.useRef)(false);
      if (state.phase === "ready") shown.current = state.value;
      const lose = (message) => {
        sequence.current += 1;
        shown.current = void 0;
        busy.current = false;
        setState({ phase: "error", message });
        setFailure(void 0);
        setRefreshing(false);
      };
      const fail = (error) => {
        busy.current = false;
        if (error instanceof StaleBindingError) return;
        const message = error instanceof Error ? error.message : String(error);
        if (error instanceof AbsentItemError) {
          lose(message);
          return;
        }
        if (error instanceof SessionLostError) {
          lose(message);
          return;
        }
        if (shown.current === void 0) setState({ phase: "error", message });
        else setFailure(message);
        setRefreshing(false);
      };
      useBindingLoss(options.sessionId, lose);
      const reset = () => {
        sequence.current += 1;
        shown.current = void 0;
        busy.current = false;
        setState(LOADING);
        setFailure(void 0);
        setRefreshing(false);
      };
      const reload = (fresh = false) => {
        const current = sequence.current + 1;
        sequence.current = current;
        started.current = true;
        busy.current = true;
        if (shown.current === void 0) setState(LOADING);
        else setRefreshing(true);
        options.fast(fresh).then(
          (fast) => {
            if (sequence.current !== current) return;
            busy.current = false;
            const painted = options.initial(fast, shown.current);
            shown.current = painted;
            setState({ phase: "ready", value: painted });
            setFailure(void 0);
            if (options.needsRest !== void 0 && !options.needsRest(fast)) {
              setRefreshing(false);
              return;
            }
            setRefreshing(true);
            busy.current = true;
            void options.rest().then(
              (rest) => {
                if (sequence.current !== current) return;
                busy.current = false;
                const merged = options.merge(fast, rest);
                shown.current = merged;
                setState({ phase: "ready", value: merged });
                setRefreshing(false);
              },
              (error) => {
                if (sequence.current !== current) return;
                fail(error);
              }
            );
          },
          (error) => {
            if (sequence.current !== current) return;
            fail(error);
          }
        );
      };
      useBindingEvents(options.sessionId, {
        rebound() {
          if (!started.current) return;
          reset();
          reload();
        },
        invalidated() {
          if (!started.current || busy.current || shown.current === void 0) return;
          reload(true);
        }
      });
      const apply2 = (update) => {
        if (shown.current === void 0) return;
        const next = update(shown.current);
        shown.current = next;
        setState({ phase: "ready", value: next });
      };
      return { state, refreshing, failure, reload, apply: apply2, reset };
    }
    function useTabRefresh(tab, verify, resume) {
      const latestVerify = (0, import_react.useRef)(verify);
      latestVerify.current = verify;
      const latestResume = (0, import_react.useRef)(resume);
      latestResume.current = resume;
      (0, import_react.useEffect)(
        () => tab.actions.bindCommands({ refresh: () => latestVerify.current() }),
        [tab.actions]
      );
      const wasVisible = (0, import_react.useRef)(tab.visible);
      (0, import_react.useEffect)(() => {
        if (tab.visible && !wasVisible.current) latestResume.current();
        wasVisible.current = tab.visible;
      }, [tab.visible]);
    }
    var LIVE_DEBOUNCE_MS = 300;
    function isDirectoryWatch(address) {
      const match = /^dsh-resource:\/\/file\/session\/[^/]+\/(.*)$/u.exec(address);
      const path = match?.[1] ?? address;
      return path === "openspec/changes" || path.endsWith("/specs") || path.endsWith("/reviews") || path.endsWith("/design/approved") || /^openspec\/changes\/[^/]+$/u.test(path);
    }
    function FileWatch(props) {
      const file = props.useResource(props.address);
      const state = (0, import_react.useRef)({ settled: false, live: false, sawLoading: false });
      const settled = (0, import_react.useRef)(props.settle);
      settled.current = props.settle;
      const changed = (0, import_react.useRef)(props.change);
      changed.current = props.change;
      const status = file.status;
      const version = file.value?.version;
      (0, import_react.useEffect)(() => {
        const current = state.current;
        if (status === "loading") {
          current.sawLoading = true;
          return;
        }
        if (!current.settled) {
          current.settled = true;
          current.baseline = version;
          current.live = status === "live";
          if (status !== "live" || version === void 0) {
            const previouslyObserved = hasObservedVersion(props.address);
            forgetObservedVersion(props.address);
            settled.current(
              props.address,
              status === "live" || status === "failed" && !isDirectoryWatch(props.address) && (current.sawLoading || previouslyObserved),
              false
            );
            return;
          }
          const continuity = rememberObservedVersion(props.address, version);
          settled.current(props.address, true, continuity === "continued");
          if (continuity === "changed") changed.current(version);
          return;
        }
        if (status === "live") {
          if (!current.live) {
            if (version !== void 0) rememberObservedVersion(props.address, version);
            changed.current(version);
            current.baseline = version;
            current.live = true;
          } else if (version !== current.baseline) {
            current.baseline = version;
            if (version !== void 0) rememberObservedVersion(props.address, version);
            changed.current(version);
          }
          return;
        }
        if (current.live) {
          current.live = false;
          const previous = current.baseline;
          forgetObservedVersion(props.address);
          changed.current(void 0, previous);
        }
      }, [status, version]);
      return null;
    }
    function createObservationBatch(reconcile) {
      const known = /* @__PURE__ */ new Set();
      const pending = /* @__PURE__ */ new Set();
      let observable = false;
      let unproven = false;
      let closed = true;
      const unconfirmed = /* @__PURE__ */ new Set();
      return {
        add(addresses) {
          const present = new Set(addresses);
          for (const address of [...known]) {
            if (present.has(address)) continue;
            known.delete(address);
            pending.delete(address);
            unconfirmed.delete(address);
            forgetObservedVersion(address);
          }
          let added = false;
          for (const address of addresses) {
            if (known.has(address)) continue;
            known.add(address);
            pending.add(address);
            added = true;
          }
          if (added) closed = false;
        },
        settle(address, live, continuous) {
          if (closed || !pending.delete(address)) return;
          if (live) observable = true;
          if (!continuous) {
            unproven = true;
            unconfirmed.add(address);
          } else {
            unconfirmed.delete(address);
          }
          if (pending.size > 0) return;
          const fire = observable && unproven;
          observable = false;
          unproven = false;
          closed = true;
          if (fire) reconcile();
        },
        confirmed() {
          unconfirmed.clear();
        },
        discard() {
          for (const address of unconfirmed) forgetObservedVersion(address);
          unconfirmed.clear();
        },
        clear() {
          known.clear();
          pending.clear();
          observable = false;
          unproven = false;
          closed = true;
        }
      };
    }
    function useObservation(reconcile) {
      const batch = (0, import_react.useRef)(void 0);
      if (batch.current === void 0) batch.current = createObservationBatch(reconcile);
      const disposed = (0, import_react.useRef)(false);
      (0, import_react.useEffect)(
        () => () => {
          disposed.current = true;
          batch.current?.discard();
          batch.current?.clear();
        },
        []
      );
      return {
        add(addresses) {
          if (!disposed.current) batch.current?.add(addresses);
        },
        settle(address, observable, continuous) {
          if (!disposed.current) batch.current?.settle(address, observable, continuous);
        },
        change() {
          if (!disposed.current) reconcile();
        },
        confirmed() {
          batch.current?.confirmed();
        }
      };
    }
    function useLiveReload(reload) {
      const latest = (0, import_react.useRef)(reload);
      latest.current = reload;
      const timer = (0, import_react.useRef)(void 0);
      (0, import_react.useEffect)(
        () => () => {
          if (timer.current !== void 0) clearTimeout(timer.current);
          timer.current = void 0;
        },
        []
      );
      const schedule = (() => {
        if (timer.current !== void 0) clearTimeout(timer.current);
        timer.current = setTimeout(() => {
          timer.current = void 0;
          latest.current();
        }, LIVE_DEBOUNCE_MS);
      });
      schedule.cancel = () => {
        if (timer.current !== void 0) clearTimeout(timer.current);
        timer.current = void 0;
      };
      return schedule;
    }
    function changePartsFor(detail, artifact) {
      const kind = artifact ?? detail.initial ?? initialArtifact(detail);
      const parts = ["bodies", "commit"];
      if ((detail.pending ?? []).includes("progress")) parts.push("progress");
      if (kind === "specs") parts.push("deltas");
      if (kind === "tasks") parts.push("tasks");
      return parts;
    }
    function useChangeRead(options) {
      const [state, setState] = (0, import_react.useState)(LOADING);
      const [refreshing, setRefreshing] = (0, import_react.useState)(false);
      const [failure, setFailure] = (0, import_react.useState)(void 0);
      const sequence = (0, import_react.useRef)(0);
      const shown = (0, import_react.useRef)(void 0);
      const base = (0, import_react.useRef)(void 0);
      const parts = (0, import_react.useRef)({});
      const requested = (0, import_react.useRef)(/* @__PURE__ */ new Set());
      const artifactRequests = (0, import_react.useRef)(/* @__PURE__ */ new Set());
      const partFreshness = (0, import_react.useRef)(false);
      const due = (0, import_react.useRef)(/* @__PURE__ */ new Set());
      const failures = (0, import_react.useRef)(/* @__PURE__ */ new Map());
      const servesParts = (0, import_react.useRef)(false);
      const binding = (0, import_react.useRef)({});
      const staleTaskFiles = (0, import_react.useRef)(void 0);
      const started = (0, import_react.useRef)(false);
      const busy = (0, import_react.useRef)(false);
      if (state.phase === "ready") shown.current = state.value;
      const publish = () => {
        if (base.current === void 0) return;
        const merged = mergeChangeParts(base.current, parts.current);
        const fallback = staleTaskFiles.current;
        const painted = fallback !== void 0 && parts.current.taskFiles === void 0 ? {
          ...merged,
          taskFiles: fallback.taskFiles,
          ...fallback.modified === void 0 ? {} : { modified: fallback.modified }
        } : merged;
        shown.current = painted;
        setState({ phase: "ready", value: painted });
      };
      const lose = (message) => {
        sequence.current += 1;
        shown.current = void 0;
        base.current = void 0;
        parts.current = {};
        binding.current = {};
        staleTaskFiles.current = void 0;
        requested.current.clear();
        artifactRequests.current.clear();
        due.current.clear();
        failures.current.clear();
        busy.current = false;
        setState({ phase: "error", message });
        setFailure(void 0);
        setRefreshing(false);
      };
      useBindingLoss(options.sessionId, lose);
      const fail = (error) => {
        busy.current = false;
        if (error instanceof StaleBindingError) return;
        const message = error instanceof Error ? error.message : String(error);
        if (error instanceof AbsentItemError) {
          lose(message);
          return;
        }
        if (error instanceof SessionLostError) {
          lose(message);
          return;
        }
        if (shown.current === void 0) setState({ phase: "error", message });
        else setFailure(message);
        setRefreshing(false);
      };
      const settlePart = (part) => {
        if (!due.current.delete(part)) return;
        if (due.current.size === 0) {
          busy.current = false;
          setRefreshing(false);
        }
      };
      const requestPart = (part) => {
        if (requested.current.has(part)) return;
        requested.current.add(part);
        const current = sequence.current;
        const read = part === "bodies" ? options.bodies(partFreshness.current) : part === "deltas" ? options.deltas(partFreshness.current) : part === "tasks" ? options.tasks(partFreshness.current) : part === "progress" ? options.progress(partFreshness.current) : options.commit(partFreshness.current);
        void read.then(
          (value) => {
            if (sequence.current !== current) return;
            const bound = binding.current;
            const workspace = value.workspace ?? bound.workspace;
            const version = value.version ?? bound.version;
            const tagged = {
              ...workspace === void 0 ? {} : { workspace },
              ...version === void 0 ? {} : { version }
            };
            if (part === "bodies")
              parts.current = {
                ...parts.current,
                bodies: value.value,
                ...tagged
              };
            else if (part === "deltas")
              parts.current = {
                ...parts.current,
                deltas: value.value,
                ...tagged
              };
            else if (part === "tasks") {
              staleTaskFiles.current = void 0;
              parts.current = {
                ...parts.current,
                taskFiles: value.value,
                ...tagged
              };
            } else if (part === "progress")
              parts.current = {
                ...parts.current,
                progress: value.value,
                ...tagged
              };
            else
              parts.current = { ...parts.current, commit: value.value, ...tagged };
            failures.current.delete(part);
            setFailure(
              failures.current.size === 0 ? void 0 : [...failures.current.values()].join(" ")
            );
            publish();
            if (part === "progress") options.onProgress?.(workspace);
            settlePart(part);
          },
          (error) => {
            if (sequence.current !== current) return;
            if (error instanceof StaleBindingError) return;
            if (error instanceof AbsentItemError) {
              fail(error);
              return;
            }
            if (error instanceof SessionLostError) {
              fail(error);
              return;
            }
            const message = error instanceof Error ? error.message : String(error);
            failures.current.set(part, message);
            setFailure([...failures.current.values()].join(" "));
            settlePart(part);
          }
        );
      };
      const ensure = (artifact) => {
        if (base.current === void 0 || !servesParts.current) return;
        for (const part of changePartsFor(base.current, artifact)) {
          requestPart(part);
        }
        if (artifact === void 0) return;
        const effective = mergeChangeParts(base.current, parts.current);
        if (artifact === "specs") {
          const loaded = effective.specs.length > 0 || (effective.deltas?.length ?? 0) > 0;
          if (loaded || !hasArtifact(effective, "specs") || !(effective.pending ?? []).some((part) => part === "bodies" || part === "deltas") || artifactRequests.current.has("specs")) {
            return;
          }
          artifactRequests.current.add("specs");
          const current2 = sequence.current;
          void options.fast(false, "specs").then(
            (response) => {
              if (sequence.current !== current2) return;
              const next = response.change;
              const bound = binding.current;
              if (next.workspace !== void 0 && bound.workspace !== void 0 && next.workspace !== bound.workspace || next.version !== void 0 && bound.version !== void 0 && next.version < bound.version) {
                return;
              }
              if (next.specs.length === 0 && next.deltas === void 0) return;
              const currentDetail = base.current;
              if (currentDetail === void 0) return;
              base.current = {
                ...currentDetail,
                ...next.specs.length === 0 ? {} : { specs: next.specs },
                ...next.deltas === void 0 ? {} : { deltas: next.deltas },
                ...next.modified === null ? {} : { modified: next.modified }
              };
              failures.current.delete("artifact:specs");
              setFailure(
                failures.current.size === 0 ? void 0 : [...failures.current.values()].join(" ")
              );
              publish();
            },
            (error) => {
              if (sequence.current !== current2) return;
              if (error instanceof StaleBindingError) return;
              if (error instanceof AbsentItemError) {
                fail(error);
                return;
              }
              if (error instanceof SessionLostError) {
                fail(error);
                return;
              }
              const message = error instanceof Error ? error.message : String(error);
              failures.current.set("artifact:specs", message);
              setFailure([...failures.current.values()].join(" "));
            }
          );
          return;
        }
        if (effective.artifacts[artifact] !== null || !hasArtifact(effective, artifact) || !(effective.pending ?? []).includes("bodies") || artifactRequests.current.has(artifact)) {
          return;
        }
        artifactRequests.current.add(artifact);
        const current = sequence.current;
        const readArtifact = options.fast(false, artifact);
        void readArtifact.then(
          (response) => {
            if (sequence.current !== current) return;
            const next = response.change;
            const bound = binding.current;
            if (next.workspace !== void 0 && bound.workspace !== void 0 && next.workspace !== bound.workspace || next.version !== void 0 && bound.version !== void 0 && next.version < bound.version) {
              return;
            }
            const body = next.artifacts[artifact];
            if (body === null || base.current === void 0) return;
            base.current = {
              ...base.current,
              artifacts: { ...base.current.artifacts, [artifact]: body },
              ...next.modified === null ? {} : { modified: next.modified }
            };
            failures.current.delete(`artifact:${artifact}`);
            setFailure(
              failures.current.size === 0 ? void 0 : [...failures.current.values()].join(" ")
            );
            publish();
          },
          (error) => {
            if (sequence.current !== current) return;
            if (error instanceof StaleBindingError) return;
            if (error instanceof AbsentItemError) {
              fail(error);
              return;
            }
            if (error instanceof SessionLostError) {
              fail(error);
              return;
            }
            const message = error instanceof Error ? error.message : String(error);
            failures.current.set(`artifact:${artifact}`, message);
            setFailure([...failures.current.values()].join(" "));
          }
        );
      };
      const reload = (fresh = false) => {
        const current = sequence.current + 1;
        sequence.current = current;
        started.current = true;
        busy.current = true;
        artifactRequests.current.clear();
        if (shown.current === void 0) setState(LOADING);
        else setRefreshing(true);
        options.fast(fresh).then(
          (fast) => {
            if (sequence.current !== current) return;
            const previous = binding.current;
            const next = { workspace: fast.change.workspace, version: fast.change.version };
            const moved = previous.workspace !== void 0 && next.workspace !== void 0 && previous.workspace !== next.workspace || previous.version !== void 0 && next.version !== void 0 && previous.version !== next.version;
            if (moved) {
              parts.current = {};
              staleTaskFiles.current = void 0;
              if (previous.workspace !== void 0 && previous.workspace === next.workspace && shown.current?.taskFiles !== void 0 && shown.current.taskFiles.length > 0) {
                staleTaskFiles.current = {
                  taskFiles: shown.current.taskFiles,
                  ...shown.current.modified == null ? {} : { modified: shown.current.modified }
                };
              }
            }
            binding.current = next;
            base.current = fast.change;
            requested.current.clear();
            failures.current.clear();
            due.current.clear();
            servesParts.current = fast.parts === true;
            setFailure(void 0);
            publish();
            if (fast.parts === true) {
              partFreshness.current = typeof fresh === "object" ? fresh : false;
              setRefreshing(true);
              for (const part of changePartsFor(fast.change, void 0)) {
                due.current.add(part);
              }
              ensure();
              partFreshness.current = false;
              if (due.current.size === 0) {
                busy.current = false;
                setRefreshing(false);
              }
              return;
            }
            if (fast.pending.length === 0) {
              busy.current = false;
              setRefreshing(false);
              return;
            }
            setRefreshing(true);
            void options.rest().then(
              (rest) => {
                if (sequence.current !== current) return;
                busy.current = false;
                const header = fast.change;
                const foreign = rest.workspace !== void 0 && header.workspace !== void 0 && rest.workspace !== header.workspace || rest.version !== void 0 && header.version !== void 0 && rest.version < header.version;
                if (foreign) {
                  setRefreshing(false);
                  return;
                }
                const merged = mergeChangeDetail(header, rest.extra);
                base.current = merged;
                shown.current = merged;
                setState({ phase: "ready", value: merged });
                setRefreshing(false);
              },
              (error) => {
                if (sequence.current !== current) return;
                fail(error);
              }
            );
          },
          (error) => {
            if (sequence.current !== current) return;
            fail(error);
          }
        );
      };
      const reset = () => {
        sequence.current += 1;
        shown.current = void 0;
        base.current = void 0;
        parts.current = {};
        binding.current = {};
        staleTaskFiles.current = void 0;
        requested.current.clear();
        artifactRequests.current.clear();
        due.current.clear();
        failures.current.clear();
        busy.current = false;
        setState(LOADING);
        setFailure(void 0);
        setRefreshing(false);
      };
      useBindingEvents(options.sessionId, {
        rebound() {
          if (!started.current) return;
          reset();
          reload();
        },
        invalidated() {
          if (!started.current) return;
          reset();
          reload(true);
        }
      });
      return {
        state,
        refreshing,
        failure,
        reload,
        reset,
        absent(message) {
          lose(message);
        },
        apply(update) {
          if (shown.current === void 0) return;
          const next = update(shown.current);
          shown.current = next;
          setState({ phase: "ready", value: next });
        },
        ensure
      };
    }
    function useMarkdownLabels(t) {
      return (0, import_react.useMemo)(
        () => ({
          code: { copyLabel: t("markdown.copy"), copiedLabel: t("markdown.copied") },
          footnotes: t("markdown.footnotes")
        }),
        [t]
      );
    }
    function ChangeListObservation(props) {
      const batch = (0, import_react.useRef)({
        names: /* @__PURE__ */ new Set(),
        membership: false,
        versions: /* @__PURE__ */ new Map()
      });
      const latest = (0, import_react.useRef)(props);
      latest.current = props;
      const disposed = (0, import_react.useRef)(false);
      (0, import_react.useEffect)(
        () => () => {
          disposed.current = true;
          for (const address of batch.current.versions.keys()) forgetObservedVersion(address);
        },
        []
      );
      const observation = useObservation(() => {
        batch.current.membership = true;
        notify();
      });
      const notify = useLiveReload(() => {
        observation.confirmed();
        const pending = batch.current;
        batch.current = { names: /* @__PURE__ */ new Set(), membership: false, versions: /* @__PURE__ */ new Map() };
        const fresh = observationFreshness(
          [...pending.versions.entries()].map(
            ([address, [version, previous]]) => [address, version, previous]
          )
        );
        if (pending.membership) {
          latest.current.reconcile(fresh);
          return;
        }
        for (const name of pending.names) latest.current.refreshRow(name, fresh);
      });
      const fileAddresses = changeListWatchAddresses(props.sessionId, props.rows);
      const directoryAddresses = changeListDirectoryAddresses(props.sessionId, props.rows);
      const addresses = [...fileAddresses, ...directoryAddresses];
      observation.add(addresses);
      const changed = (address, version, previous) => {
        if (disposed.current) return;
        const target = observedChange(props.sessionId, address);
        if (target === void 0) return;
        const visible = typeof props.visible === "function" ? props.visible() : props.visible;
        if (version === void 0 && visible === false) return;
        batch.current.versions.set(address, [version, previous]);
        if ("membership" in target) batch.current.membership = true;
        else batch.current.names.add(target.name);
        notify();
      };
      return addresses.map((address) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
        FileWatch,
        {
          address,
          useResource: props.useResource,
          settle: observation.settle,
          change: (version, previous) => changed(address, version, previous)
        },
        address
      ));
    }
    function DirectoryObservation(props) {
      const dirty = (0, import_react.useRef)(/* @__PURE__ */ new Map());
      (0, import_react.useEffect)(
        () => () => {
          for (const address2 of dirty.current.keys()) forgetObservedVersion(address2);
        },
        []
      );
      const observation = useObservation(() => notify());
      const notify = useLiveReload(() => {
        observation.confirmed();
        const entries = [...dirty.current.entries()].map(
          ([address2, [version, previous]]) => [address2, version, previous]
        );
        dirty.current.clear();
        props.reload(entries.length > 0 ? observationFreshness(entries) : true);
      });
      const address = fileAddress(props.sessionId, props.path);
      observation.add([address]);
      return /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
        FileWatch,
        {
          address,
          useResource: props.useResource,
          settle: observation.settle,
          change: (version, previous) => {
            const visible = typeof props.visible === "function" ? props.visible() : props.visible;
            if (version === void 0 && visible === false) return;
            dirty.current.set(address, [version, previous]);
            observation.change();
          }
        }
      );
    }
    function RootBody(props) {
      const { tab, initialSegment, sessionId, t, draft, open } = props;
      useSessionHold(sessionId);
      const storage = props.storage ?? defaultSegmentStorage();
      const start = initialRootSegment(initialSegment, readSegment(storage, sessionId));
      const [segment, setSegment] = (0, import_react.useState)(start);
      const [specOrder, setSpecOrder] = (0, import_react.useState)("newest");
      const [specQuery, setSpecQuery] = (0, import_react.useState)("");
      const [archiveQuery, setArchiveQuery] = (0, import_react.useState)("");
      const changes = useRead((fresh) => requestChangeList(sessionId, fresh), {
        sessionId,
        view: "changes"
      });
      const archive = useRead((fresh) => requestArchiveList(sessionId, fresh), {
        sessionId,
        view: "archive"
      });
      const capabilities = useRead(
        (fresh) => requestCapabilities(sessionId, fresh),
        {
          sessionId,
          view: "specs"
        }
      );
      const [totals, setTotals] = (0, import_react.useState)({ counts: {}, failures: {} });
      const totalsRequests = (0, import_react.useRef)(/* @__PURE__ */ new Set());
      const list = changes.state.phase === "ready" ? changes.state.value : void 0;
      const pending = list?.pending ?? [];
      const listKey = list === void 0 ? void 0 : `${list.workspace ?? ""}\0${String(list.version ?? "")}`;
      const listRef = (0, import_react.useRef)(void 0);
      listRef.current = list;
      const forced = (0, import_react.useRef)({
        segments: /* @__PURE__ */ new Set(),
        preview: false
      });
      const versionReload = (0, import_react.useRef)(void 0);
      const reloadForNewerVersion = (response) => {
        const current = listRef.current;
        if (current === void 0 || response.workspace === void 0 || response.version === void 0 || current.workspace === void 0 || current.version === void 0) {
          return false;
        }
        if (response.workspace !== current.workspace || response.version <= current.version) {
          return false;
        }
        const key = `${response.workspace}\0${String(response.version)}`;
        if (versionReload.current !== key) {
          versionReload.current = key;
          forced.current.segments.clear();
          forced.current.preview = false;
          changes.reload(false);
        }
        return true;
      };
      const totalsKey = (0, import_react.useRef)(void 0);
      (0, import_react.useEffect)(() => {
        if (listKey === void 0 || totalsKey.current === listKey) return;
        totalsKey.current = listKey;
        setTotals({ counts: {}, failures: {} });
        setPreview(void 0);
        setPreviewFailure(void 0);
      }, [listKey]);
      const mergeTotals = (response) => {
        const current = listRef.current;
        if (current === void 0) return;
        if (reloadForNewerVersion(response)) return;
        if (response.workspace !== current.workspace || response.version !== current.version) return;
        setTotals((previous) => {
          const sameVersion = previous.workspace === current.workspace && previous.version === current.version;
          const failures = sameVersion ? { ...previous.failures } : {};
          if (response.counts.archived !== void 0) delete failures.archive;
          if (response.counts.capabilities !== void 0) delete failures.specs;
          return {
            workspace: current.workspace,
            version: current.version,
            counts: { ...sameVersion ? previous.counts : {}, ...response.counts },
            failures
          };
        });
      };
      (0, import_react.useEffect)(() => {
        if (list === void 0 || listKey === void 0) return;
        for (const key of [...totalsRequests.current]) {
          if (!key.startsWith(`${listKey}\0`)) totalsRequests.current.delete(key);
        }
        for (const segment2 of pending) {
          const confirmedForVersion = totals.workspace === list.workspace && totals.version === list.version && (segment2 === "archive" ? totals.counts.archived !== void 0 : totals.counts.capabilities !== void 0);
          if (confirmedForVersion) continue;
          const requestKey = `${listKey}\0${segment2}`;
          if (totalsRequests.current.has(requestKey)) continue;
          totalsRequests.current.add(requestKey);
          const fresh = forced.current.segments.delete(segment2) ? "verify" : false;
          requestTotalSegment(sessionId, segment2, fresh).then(
            (response) => mergeTotals(response),
            (error) => {
              if (error instanceof SessionLostError) return;
              const current = listRef.current;
              if (current === void 0) return;
              const currentKey = `${current.workspace ?? ""}\0${String(current.version ?? "")}`;
              if (currentKey !== listKey) return;
              setTotals((previous) => {
                const sameVersion = previous.workspace === current.workspace && previous.version === current.version;
                return {
                  workspace: current.workspace,
                  version: current.version,
                  counts: sameVersion ? previous.counts : {},
                  failures: {
                    ...sameVersion ? previous.failures : {},
                    [segment2]: error instanceof Error ? error.message : String(error)
                  }
                };
              });
            }
          );
        }
      });
      const [preview, setPreview] = (0, import_react.useState)();
      const [previewFailure, setPreviewFailure] = (0, import_react.useState)(void 0);
      const previewRequests = (0, import_react.useRef)(/* @__PURE__ */ new Set());
      (0, import_react.useEffect)(() => {
        if (list === void 0 || listKey === void 0 || list.changes.length > 0) return;
        if (preview?.key === listKey || previewRequests.current.has(listKey)) return;
        previewRequests.current.add(listKey);
        requestPreview(sessionId, forced.current.preview ? "verify" : false).then(
          (response) => {
            forced.current.preview = false;
            const current = listRef.current;
            if (current === void 0) return;
            if (reloadForNewerVersion(response)) return;
            if (response.workspace !== current.workspace || response.version !== current.version) return;
            setPreview({ key: listKey, cards: response.archived });
            setPreviewFailure(void 0);
            setTotals((previous) => {
              const sameVersion = previous.workspace === current.workspace && previous.version === current.version;
              return {
                workspace: current.workspace,
                version: current.version,
                counts: { ...sameVersion ? previous.counts : {}, archived: response.counts.archived },
                failures: sameVersion ? previous.failures : {}
              };
            });
          },
          (error) => {
            forced.current.preview = false;
            if (error instanceof SessionLostError) return;
            const current = listRef.current;
            const currentKey = current === void 0 ? void 0 : `${current.workspace ?? ""}\0${String(current.version ?? "")}`;
            if (currentKey !== listKey) return;
            setPreviewFailure(error instanceof Error ? error.message : String(error));
          }
        );
      });
      const mergedList = list === void 0 ? void 0 : {
        ...list,
        archived: preview !== void 0 && preview.key === listKey ? preview.cards : list.archived,
        counts: {
          ...list.counts,
          ...totals.workspace === list.workspace && totals.version === list.version ? totals.counts : {}
        },
        pending: (list.pending ?? []).filter(
          (segment2) => segment2 === "archive" ? totals.workspace !== list.workspace || totals.version !== list.version || totals.counts.archived === void 0 : totals.workspace !== list.workspace || totals.version !== list.version || totals.counts.capabilities === void 0
        )
      };
      const backgroundFailure = [...Object.values(totals.failures), previewFailure].filter((message) => message !== void 0).join(" ") || void 0;
      const retryBackground = () => {
        const failed = Object.keys(totals.failures);
        if (failed.length > 0) {
          for (const segment2 of failed) forced.current.segments.add(segment2);
          for (const key of [...totalsRequests.current]) {
            if (failed.some((segment2) => key.endsWith(`\0${segment2}`))) {
              totalsRequests.current.delete(key);
            }
          }
          setTotals((previous) => ({ ...previous, failures: {} }));
        }
        if (previewFailure !== void 0) {
          forced.current.preview = true;
          if (listKey !== void 0) previewRequests.current.delete(listKey);
          setPreviewFailure(void 0);
        }
      };
      const mergedState = changes.state.phase === "ready" ? { phase: "ready", value: mergedList ?? changes.state.value } : changes.state;
      const rowSequences = (0, import_react.useRef)(/* @__PURE__ */ new Map());
      const refreshRow = (name, fresh = true) => {
        const current = (rowSequences.current.get(name) ?? 0) + 1;
        rowSequences.current.set(name, current);
        requestActiveRow(sessionId, name, fresh).then(
          (response) => {
            if (rowSequences.current.get(name) !== current) return;
            const previousList = listRef.current;
            const rowWasPresent = previousList?.changes.some((entry) => entry.name === name) === true;
            const removedKnown = (response.row === null || response.row === void 0) && rowWasPresent;
            changes.apply((value) => {
              const row = response.row;
              const next = row === null || row === void 0 ? value.changes.filter((entry) => entry.name !== name) : value.changes.map((entry) => entry.name === name ? row : entry);
              return {
                ...value,
                changes: next,
                counts: { ...value.counts, active: next.length },
                ...removedKnown ? {
                  pending: [.../* @__PURE__ */ new Set([...value.pending ?? [], "archive"])]
                } : {},
                // A forced row check advances the shared version: adopt it so the
                // new version's totals are requested and old replies cannot win.
                ...response.workspace === void 0 ? {} : { workspace: response.workspace },
                ...response.version === void 0 ? {} : { version: response.version }
              };
            });
            if (previousList !== void 0 && response.workspace !== void 0 && response.version !== void 0 && previousList.workspace === response.workspace && previousList.version !== void 0 && response.version !== previousList.version) {
              const oldKey = `${previousList.workspace}\0${String(previousList.version)}`;
              const newKey = `${response.workspace}\0${String(response.version)}`;
              totalsKey.current = newKey;
              if (removedKnown) {
                setTotals((previous) => ({
                  workspace: response.workspace,
                  version: response.version,
                  counts: previous.workspace === previousList.workspace && previous.counts.capabilities !== void 0 ? { capabilities: previous.counts.capabilities } : {},
                  failures: {}
                }));
                setPreview(void 0);
                setPreviewFailure(void 0);
                previewRequests.current.clear();
              } else {
                setTotals(
                  (previous) => previous.workspace === previousList.workspace ? { ...previous, workspace: response.workspace, version: response.version } : previous
                );
                setPreview(
                  (previous) => previous?.key === oldKey ? { ...previous, key: newKey } : previous
                );
              }
            }
            if (removedKnown) {
              const workspace = response.workspace ?? previousList?.workspace;
              const version = response.version ?? previousList?.version;
              if (workspace !== void 0 && version !== void 0) {
                const key = `${workspace}\0${String(version)}`;
                totalsRequests.current.delete(`${key}\0archive`);
                previewRequests.current.delete(key);
                setPreview(void 0);
                setPreviewFailure(void 0);
                setTotals((previous) => {
                  if (previous.workspace !== workspace || previous.version !== version || previous.counts.archived === void 0) {
                    return previous;
                  }
                  const counts = { ...previous.counts };
                  delete counts.archived;
                  return { ...previous, counts };
                });
              }
            }
          },
          () => {
            if (rowSequences.current.get(name) === current) changes.reload(true);
          }
        );
      };
      const knownRows = (0, import_react.useRef)([]);
      if (changes.state.phase === "ready") knownRows.current = changes.state.value.changes;
      const useResource = props.useResource ?? noResource;
      const visibleRef = (0, import_react.useRef)(tab.visible);
      visibleRef.current = tab.visible;
      const started = (0, import_react.useRef)({ specs: false, archive: false });
      const loadSpecs = (fresh = false) => {
        started.current.specs = true;
        capabilities.reload(fresh);
      };
      const loadArchive = (fresh = false) => {
        started.current.archive = true;
        archive.reload(fresh);
      };
      (0, import_react.useEffect)(() => {
        writeSegment(storage, sessionId, start);
        changes.reload();
        if (start === "specs") loadSpecs();
        if (start === "archive") loadArchive();
      }, []);
      useTabRefresh(
        tab,
        () => {
          if (segment === "specs") capabilities.reload("verify");
          else if (segment === "archive") archive.reload("verify");
          else changes.reload("verify");
        },
        () => {
          if (segment === "specs") {
            if (!observationContinuous([fileAddress(sessionId, "openspec/specs")])) {
              capabilities.reload("verify");
            }
            return;
          }
          if (segment === "archive") {
            archive.reload("verify");
            return;
          }
          const rows = knownRows.current;
          const addresses = [
            ...changeListWatchAddresses(sessionId, rows),
            ...changeListDirectoryAddresses(sessionId, rows)
          ];
          if (!observationContinuous(addresses)) changes.reload("verify");
        }
      );
      const choose = (next) => {
        setSegment(next);
        writeSegment(storage, sessionId, next);
        if (next === "specs" && !started.current.specs) loadSpecs();
        if (next === "archive" && !started.current.archive) loadArchive();
      };
      const segmentRef = (0, import_react.useRef)(segment);
      segmentRef.current = segment;
      (0, import_react.useEffect)(
        () => onBindingNotice((notice) => {
          if (notice.kind === "invalidated") {
            const mine = notice.workspace === void 0 ? notice.sessionId === sessionId : notice.workspace === workspaceOf(sessionId);
            if (!mine) return;
            setTotals({ counts: {}, failures: {} });
            setPreview(void 0);
            setPreviewFailure(void 0);
            totalsRequests.current.clear();
            previewRequests.current.clear();
            return;
          }
          if (notice.kind === "row") {
            const mine = notice.workspace === void 0 ? notice.sessionId === sessionId : notice.workspace === workspaceOf(sessionId);
            if (mine) refreshRow(notice.name, false);
            return;
          }
          if (notice.kind === "advanced") {
            if (notice.sessionId !== sessionId || notice.workspace !== workspaceOf(sessionId)) return;
            reloadForNewerVersion({ workspace: notice.workspace, version: notice.version });
            return;
          }
          if (notice.kind === "confirmed") return;
          if (notice.sessionId !== sessionId) return;
          setTotals({ counts: {}, failures: {} });
          setPreview(void 0);
          setPreviewFailure(void 0);
          totalsRequests.current.clear();
          previewRequests.current.clear();
          if (notice.kind === "lost") {
            started.current = { specs: false, archive: false };
            return;
          }
          const current = segmentRef.current;
          changes.reload();
          if (current === "archive" && started.current.archive) archive.reload();
          else if (current === "specs" && started.current.specs) capabilities.reload();
          if (current !== "archive") started.current.archive = false;
          if (current !== "specs") started.current.specs = false;
        }),
        [sessionId]
      );
      const [archiveState, setArchiveState] = (0, import_react.useState)({ busy: false });
      const archiveChangeAction = (name) => {
        if (archiveState.busy) return;
        setArchiveState({ name, busy: true });
        archiveChange(sessionId, name, open, mergedList?.workspace).then(
          () => setArchiveState({ busy: false }),
          (error) => {
            if (error instanceof SessionLostError || error instanceof StaleBindingError) {
              setArchiveState({ busy: false });
              return;
            }
            if (error instanceof AbsentItemError) {
              setArchiveState({ busy: false });
              changes.reload("verify");
              return;
            }
            setArchiveState({
              name,
              busy: false,
              reason: error instanceof Error ? error.message : String(error)
            });
          }
        );
      };
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
        segment === "changes" ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          ChangeListObservation,
          {
            sessionId,
            rows: knownRows.current,
            useResource,
            visible: () => visibleRef.current,
            refreshRow,
            reconcile: (fresh) => changes.reload(fresh ?? true)
          }
        ) : null,
        segment === "specs" ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          DirectoryObservation,
          {
            sessionId,
            path: "openspec/specs",
            useResource,
            visible: () => visibleRef.current,
            reload: (fresh) => capabilities.reload(fresh ?? true)
          }
        ) : null,
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          RootView,
          {
            segment,
            changes: mergedState,
            archive: archive.state,
            capabilities: capabilities.state,
            refreshing: segment === "specs" ? capabilities.refreshing : segment === "archive" ? archive.refreshing : changes.refreshing,
            failures: {
              changes: changes.failure,
              archive: archive.failure,
              specs: capabilities.failure
            },
            backgroundError: backgroundFailure,
            onRetryBackground: retryBackground,
            specQuery,
            archiveQuery,
            t,
            onSegment: choose,
            onSpecQuery: setSpecQuery,
            onArchiveQuery: setArchiveQuery,
            specOrder,
            onSpecOrder: setSpecOrder,
            onRetry: () => {
              if (segment === "specs") loadSpecs("verify");
              else if (segment === "archive") archive.reload("verify");
              else changes.reload("verify");
            },
            onOpenChange: (name, archived) => open(archived ? archivedChangeAddress(name) : changeAddress(name)),
            onOpenArtifact: (name, archived, artifact) => open(archived ? archivedChangeAddress(name, artifact) : changeAddress(name, artifact)),
            onOpenCapability: (id) => open(capabilityAddress(id)),
            onExplore: () => draft(EXPLORE_DRAFT),
            onPropose: () => draft(PROPOSE_DRAFT),
            onSeeArchive: () => choose("archive"),
            onApply: (name) => draft(applyDraft(name)),
            onRepair: (name, action) => draft(repairDraft(action, name)),
            onArchiveChange: archiveChangeAction,
            archiveState
          }
        )
      ] });
    }
    function ChangeBody(props) {
      const { tab, name, sessionId, t, draft } = props;
      const archived = props.archived === true;
      useSessionHold(sessionId);
      const [artifact, setArtifact] = (0, import_react.useState)(props.initialArtifact);
      const selected = (0, import_react.useRef)(props.initialArtifact);
      selected.current = artifact ?? props.initialArtifact;
      const sessionRef = (0, import_react.useRef)(sessionId);
      sessionRef.current = sessionId;
      const lifecycle = (0, import_react.useRef)(0);
      (0, import_react.useEffect)(() => {
        const generation = ++lifecycle.current;
        return () => {
          if (lifecycle.current === generation) lifecycle.current += 1;
        };
      }, [sessionId]);
      const read = useChangeRead({
        sessionId,
        fast: (fresh, requested) => requestChangeFast(sessionId, name, archived, fresh, requested ?? selected.current ?? "auto"),
        rest: () => requestChangeRest(sessionId, name, archived),
        bodies: (fresh) => requestChangeBodies(sessionId, name, archived, fresh),
        deltas: (fresh) => requestChangeDeltas(sessionId, name, archived, fresh),
        tasks: (fresh) => requestChangeTasks(sessionId, name, archived, fresh),
        commit: (fresh) => requestChangeCommit(sessionId, name, archived, fresh),
        progress: (fresh) => requestChangeProgress(sessionId, name, archived, fresh),
        ...archived ? {} : { onProgress: (workspace) => notifyRowChanged(sessionId, workspace, name) }
      });
      const [delta, setDelta] = (0, import_react.useState)(void 0);
      const [requirementQuery, setRequirementQuery] = (0, import_react.useState)("");
      (0, import_react.useEffect)(() => {
        if (read.state.phase === "ready") read.ensure(artifact);
      }, [read.state, artifact]);
      const [archiveState, setArchiveState] = (0, import_react.useState)({
        busy: false
      });
      const archive = () => {
        if (archiveState.busy) return;
        setArchiveState({ busy: true });
        const workspace = read.state.phase === "ready" ? read.state.value.workspace : void 0;
        archiveChange(sessionId, name, props.open, workspace).then(
          // Clear busy after success or refusal so the action stays usable.
          () => setArchiveState({ busy: false }),
          (error) => {
            if (error instanceof SessionLostError || error instanceof StaleBindingError) {
              setArchiveState({ busy: false });
              return;
            }
            if (error instanceof AbsentItemError) {
              setArchiveState({ busy: false });
              read.absent(error.message);
              return;
            }
            setArchiveState({
              busy: false,
              reason: error instanceof Error ? error.message : String(error)
            });
          }
        );
      };
      (0, import_react.useEffect)(() => {
        read.reload();
      }, []);
      useTabRefresh(
        tab,
        () => read.reload("verify"),
        () => {
          if (!observationContinuous(addresses)) read.reload("verify");
        }
      );
      const dirty = (0, import_react.useRef)(/* @__PURE__ */ new Map());
      (0, import_react.useEffect)(
        () => () => {
          for (const address of dirty.current.keys()) forgetObservedVersion(address);
        },
        []
      );
      const observation = useObservation(() => notify());
      const notify = useLiveReload(() => {
        observation.confirmed();
        const entries = [...dirty.current.entries()].map(
          ([address, [version, previous]]) => [address, version, previous]
        );
        dirty.current.clear();
        read.reload(entries.length > 0 ? observationFreshness(entries) : true);
      });
      const labels = useMarkdownLabels(t);
      const knownDeltas = (0, import_react.useRef)(/* @__PURE__ */ new Set());
      const knownTaskFiles = (0, import_react.useRef)(/* @__PURE__ */ new Set());
      const knownPathsWorkspace = (0, import_react.useRef)(void 0);
      const confirmedWorkspace = read.state.phase === "ready" && read.state.value.workspace !== void 0 ? read.state.value.workspace : void 0;
      if (confirmedWorkspace !== void 0 && knownPathsWorkspace.current !== void 0 && knownPathsWorkspace.current !== confirmedWorkspace) {
        knownDeltas.current.clear();
        knownTaskFiles.current.clear();
      }
      if (confirmedWorkspace !== void 0) knownPathsWorkspace.current = confirmedWorkspace;
      if (read.state.phase === "ready") {
        for (const spec of read.state.value.specs) knownDeltas.current.add(spec.capability);
        for (const entry of read.state.value.deltas ?? []) knownDeltas.current.add(entry.capability);
        for (const path of read.state.value.taskFilePaths ?? []) knownTaskFiles.current.add(path);
        for (const file of read.state.value.taskFiles ?? []) knownTaskFiles.current.add(file.path);
      }
      const confirmed = read.state.phase === "ready" && (read.state.value.workspace === void 0 || workspaceOf(sessionId) === void 0 || read.state.value.workspace === workspaceOf(sessionId));
      const addresses = archived || !confirmed ? [] : [
        ...changeWatchPaths(name, [...knownDeltas.current], [...knownTaskFiles.current]).map(
          (path) => fileAddress(sessionId, path)
        ),
        fileAddress(sessionId, `openspec/changes/${name}/specs`)
      ];
      observation.add(addresses);
      const useResource = props.useResource ?? noResource;
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
        addresses.map((address) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          FileWatch,
          {
            address,
            useResource,
            settle: observation.settle,
            change: (version, previous) => {
              if (!tab.visible && version === void 0) return;
              dirty.current.set(address, [version, previous]);
              observation.change();
            }
          },
          address
        )),
        readContent(
          read.state,
          t,
          () => read.reload("verify"),
          (change) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            ChangeView,
            {
              change,
              refreshing: read.refreshing,
              artifact: artifact ?? change.initial ?? initialArtifact(change),
              delta: delta ?? capabilityList(change)[0],
              requirementQuery,
              t,
              labels,
              onArtifact: setArtifact,
              onDelta: setDelta,
              onRequirementQuery: setRequirementQuery,
              onApply: () => draft(applyDraft(change.name)),
              onRepairFindings: () => draft(repairDraft("repair-findings", change.name)),
              onReviewAction: (action) => {
                const origin = sessionId;
                const originGeneration = lifecycle.current;
                const stillCurrent = () => sessionRef.current === origin && lifecycle.current === originGeneration;
                void requestReviewAction(sessionId, change.name, action).then(
                  () => {
                    if (!stillCurrent()) return;
                    if (action === "retry-review") {
                      if (props.handoff?.startReview !== void 0) {
                        props.handoff.startReview(origin, reviewPrompt(change.name));
                      } else {
                        draft(reviewPrompt(change.name));
                      }
                    }
                    read.reload("verify");
                  },
                  () => {
                  }
                );
              },
              onArchive: archive,
              archiving: archiveState.busy,
              ...archiveState.reason === void 0 ? {} : { archiveReason: archiveState.reason },
              onOpenCapability: (id) => props.open(capabilityAddress(id))
            }
          ),
          read.failure
        )
      ] });
    }
    function CapabilityBody(props) {
      const { tab, id, sessionId, t, open } = props;
      useSessionHold(sessionId);
      const read = usePartialRead({
        sessionId,
        fast: (fresh) => requestCapabilityFast(sessionId, id, fresh),
        rest: () => requestCapabilityRest(sessionId, id),
        initial: (fast, previous) => {
          const painted = fast.capability;
          if (previous === void 0) return painted;
          if (painted.workspace !== void 0 && previous.workspace !== void 0 && painted.workspace !== previous.workspace) {
            return painted;
          }
          const deferred = new Set(fast.pending);
          const sameFile = painted.modified === previous.modified;
          const sameVersion = painted.version !== void 0 && previous.version !== void 0 ? painted.version === previous.version : true;
          const sameContent = sameFile && sameVersion;
          return {
            ...painted,
            ...deferred.has("requirements") && sameContent && previous.requirements !== void 0 ? { requirements: previous.requirements } : {},
            // History lists archived producers, not the accepted body: it survives a
            // file edit until the extra read replaces it.
            ...deferred.has("history") && previous.history !== void 0 ? { history: previous.history } : {},
            ...deferred.has("purpose") && sameContent && painted.purpose === void 0 && previous.purpose !== void 0 ? { purpose: previous.purpose } : {},
            ...deferred.has("commit") && painted.commit === void 0 && previous.commit !== void 0 ? { commit: previous.commit } : {}
          };
        },
        merge: (fast, rest) => (
          // A second stage read for another binding or an older version cannot
          // describe this header.
          rest.workspace !== void 0 && fast.capability.workspace !== void 0 && rest.workspace !== fast.capability.workspace || rest.version !== void 0 && fast.capability.version !== void 0 && rest.version < fast.capability.version ? fast.capability : mergeCapabilityDetail(fast.capability, rest.extra)
        ),
        needsRest: (fast) => fast.pending.length > 0
      });
      const [section, setSection] = (0, import_react.useState)("requirements");
      const [requirementQuery, setRequirementQuery] = (0, import_react.useState)("");
      (0, import_react.useEffect)(() => {
        read.reload();
      }, []);
      useTabRefresh(
        tab,
        () => read.reload("verify"),
        () => {
          if (!observationContinuous([fileAddress(sessionId, capabilitySpecPath(id))])) {
            read.reload("verify");
          }
        }
      );
      const dirty = (0, import_react.useRef)(/* @__PURE__ */ new Map());
      (0, import_react.useEffect)(
        () => () => {
          for (const address2 of dirty.current.keys()) forgetObservedVersion(address2);
        },
        []
      );
      const confirmed = read.state.phase === "ready" && (read.state.value.workspace === void 0 || workspaceOf(sessionId) === void 0 || read.state.value.workspace === workspaceOf(sessionId));
      const address = confirmed ? fileAddress(sessionId, capabilitySpecPath(id)) : void 0;
      const observation = useObservation(() => notify());
      const notify = useLiveReload(() => {
        observation.confirmed();
        const entries = [...dirty.current.entries()].map(
          ([address2, [version, previous]]) => [address2, version, previous]
        );
        dirty.current.clear();
        read.reload(entries.length > 0 ? observationFreshness(entries) : true);
      });
      const labels = useMarkdownLabels(t);
      observation.add(address === void 0 ? [] : [address]);
      const useResource = props.useResource ?? noResource;
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
        address === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          FileWatch,
          {
            address,
            useResource,
            settle: observation.settle,
            change: (version, previous) => {
              if (!tab.visible && version === void 0) return;
              dirty.current.set(address, [version, previous]);
              observation.change();
            }
          }
        ),
        readContent(
          read.state,
          t,
          () => read.reload("verify"),
          (capability) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            CapabilityView,
            {
              capability,
              refreshing: read.refreshing,
              requirementQuery,
              t,
              labels,
              section,
              onSection: setSection,
              onRequirementQuery: setRequirementQuery,
              onOpenArchived: (name) => open(archivedChangeAddress(name))
            }
          ),
          read.failure
        )
      ] });
    }
    function readContent(state, t, retry, ready, failure) {
      if (state.phase === "loading") {
        return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dsh-openspec-panel", children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dsh-openspec-scroll", children: loadingLine(t) }) });
      }
      if (state.phase === "error") {
        return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dsh-openspec-panel", children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dsh-openspec-scroll", children: errorState({ message: state.message, t, onRetry: retry }) }) });
      }
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
        failure === void 0 ? null : errorState({ message: failure, t, onRetry: retry }),
        ready(state.value)
      ] });
    }
    function loadingLine(t) {
      return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-openspec-state", role: "status", children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(primitives2.TextShimmer, { active: true, children: t("state.loading") }) });
    }
    function Spinner() {
      return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-openspec-spinner", "aria-hidden": "true", children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(primitives2.IconLoadingOutlineRegular, { size: 12 }) });
    }
    function refreshingSpinner(t) {
      return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-openspec-refreshing", role: "status", "aria-label": t("state.refreshing"), children: Spinner() });
    }
    function errorState(props) {
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-openspec-error", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(primitives2.IconWarningTriangleOutlineRegular, { size: 14 }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { role: "alert", children: props.message }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(import_dsh_client_ui_primitives.Button, { type: "button", variant: "outline", size: "sm", onClick: props.onRetry, children: props.t("state.retry") })
      ] });
    }
    function runtimePhaseLabel(phase, t) {
      switch (phase) {
        case "starting":
          return t("status.starting");
        case "installing":
          return t("status.installing");
        case "updating":
          return t("status.updating");
        case "ready":
          return t("status.ready");
        case "unavailable":
          return t("status.unavailable");
        case "unsupported":
          return t("status.unsupported");
        case "configuration-error":
          return t("status.configurationError");
      }
    }
    function workflowLabel(name, t) {
      return name === "explore" ? t("workflow.explore") : name === "propose" ? t("workflow.propose") : t("workflow.applyChange");
    }
    function diagnosticsWarnings(diagnostics, t) {
      const warnings = [];
      const { runtime, workflows } = diagnostics;
      if (runtime !== void 0) {
        if (runtime.phase === "installing" || runtime.phase === "updating" || runtime.phase === "starting") {
          warnings.push(
            `OpenSpec runtime is ${runtimePhaseLabel(runtime.phase, t).toLowerCase()}. Panel reads resume when a validated executable is selected.`
          );
        }
        if (runtime.selection === void 0) {
          if (runtime.phase === "unavailable" || runtime.phase === "unsupported" || runtime.phase === "configuration-error") {
            warnings.push(
              `OpenSpec runtime is unavailable: ${runtime.lastError ?? runtimePhaseLabel(runtime.phase, t)}. Fix the runtime configuration or platform prerequisite, then Retry.`
            );
          }
        } else {
          if (runtime.lastError !== void 0 && runtime.phase === "ready") {
            warnings.push(
              `The last runtime update failed: ${runtime.lastError}. Version ${runtime.selection.version} remains usable; Retry later.`
            );
          }
          if (runtime.exposure === "error") {
            warnings.push(
              `DSH command exposure failed: ${runtime.exposureError ?? "unknown error"}. Panel operations still use the selected executable.`
            );
          } else if (runtime.exposure === "inactive" && runtime.selection.source === "managed") {
            warnings.push(
              "The selected OpenSpec runtime is usable, but new DSH commands do not inherit its PATH entry."
            );
          }
        }
      }
      if (workflows !== void 0) {
        let unknownReported = false;
        for (const name of ["explore", "propose", "applyChange"]) {
          const observation = workflows.workflows[name];
          const label = workflowLabel(name, t);
          if (observation.state === "missing") {
            warnings.push(
              `The official ${label} skill is missing (${observation.skill}). Install the official OpenSpec workflow skills for this workspace, then Retry.`
            );
          } else if (observation.state === "overridden") {
            warnings.push(
              `${label} uses a local skill from ${observation.provider ?? "an unknown provider"} instead of the official ${observation.skill}; it may not include the plugin's guidance.`
            );
          } else if (observation.state === "unknown" && !unknownReported) {
            unknownReported = true;
            warnings.push(
              "Workflow skill availability could not be observed. Retry after the skill catalog is available."
            );
          }
        }
      }
      return warnings;
    }
    function diagnosticsLines(diagnostics, t) {
      const lines = [];
      const { runtime } = diagnostics;
      if (runtime !== void 0) {
        const selection = runtime.selection;
        const parts = [`${t("status.runtime")}: ${runtimePhaseLabel(runtime.phase, t)}`];
        if (selection !== void 0) {
          parts.push(
            `${selection.source === "managed" ? t("status.managed") : t("status.external")} ${selection.version}`
          );
          parts.push(t(`status.exposure.${runtime.exposure}`));
          parts.push(selection.executable);
        }
        lines.push(parts.join(" \xB7 "));
      }
      return lines;
    }
    function panelDiagnostics(props) {
      const warnings = diagnosticsWarnings(props.diagnostics, props.t);
      const lines = diagnosticsLines(props.diagnostics, props.t);
      if (warnings.length === 0 && lines.length === 0) return null;
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-openspec-diagnostics", children: [
        warnings.length === 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-openspec-error", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(primitives2.IconWarningTriangleOutlineRegular, { size: 14 }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { role: "alert", children: warnings.map((warning, index) => /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { children: [
            index === 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("br", {}),
            warning
          ] }, warning)) }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(import_dsh_client_ui_primitives.Button, { type: "button", variant: "outline", size: "sm", onClick: props.onRetry, children: props.t("state.retry") })
        ] }),
        lines.map((line) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-openspec-diagnostics-line", children: line }, line))
      ] });
    }
    function RootView(props) {
      const { t } = props;
      const list = props.changes.phase === "ready" ? props.changes.value : void 0;
      const diagnostics = props.diagnostics ?? (list === void 0 ? void 0 : {
        ...list.runtime === void 0 ? {} : { runtime: list.runtime },
        ...list.workflows === void 0 ? {} : { workflows: list.workflows }
      });
      const inventory = props.capabilities.phase === "ready" ? props.capabilities.value : void 0;
      const archiveRows = props.archive?.phase === "ready" ? props.archive.value : void 0;
      const pending = list?.pending ?? [];
      const labels = {
        changes: t("segment.changes"),
        specs: t("segment.specs"),
        archive: t("segment.archive")
      };
      const archiveFromOwnRead = archiveRows !== void 0 && (list === void 0 || archiveRows.workspace === list.workspace) && (list === void 0 || (archiveRows.version ?? 0) >= (list.version ?? 0));
      const specsFromOwnRead = inventory !== void 0 && (list === void 0 || inventory.workspace === list.workspace) && (list === void 0 || (inventory.version ?? 0) >= (list.version ?? 0));
      const totals = {
        changes: list === void 0 ? void 0 : list.counts.active,
        specs: inventory !== void 0 && specsFromOwnRead ? inventory.capabilities.length : pending.includes("specs") ? "pending" : list?.counts.capabilities,
        archive: archiveFromOwnRead ? archiveRows.counts.archived : pending.includes("archive") ? "pending" : list?.counts.archived
      };
      const options = ROOT_SEGMENTS.map((value) => {
        const total = totals[value];
        return {
          value,
          label: total === void 0 || total === "pending" ? total === "pending" ? `${labels[value]} \u2026` : labels[value] : `${labels[value]} ${String(total)}`
        };
      });
      let body;
      if (props.segment === "changes") {
        body = readContent(
          props.changes,
          t,
          props.onRetry,
          (response) => changesBody(response, props),
          props.failures?.changes
        );
      } else if (props.segment === "specs") {
        body = readContent(
          props.capabilities,
          t,
          props.onRetry,
          (inventoryValue) => specsBody(inventoryValue.capabilities, props, list),
          props.failures?.specs
        );
      } else {
        const state = props.archive ?? props.changes;
        body = readContent(
          state,
          t,
          props.onRetry,
          (response) => archiveBody(response.archived, props),
          props.failures?.archive
        );
      }
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-openspec-panel", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("header", { className: "dsh-openspec-root-header", children: /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-openspec-actions", children: [
          ActionCard({
            icon: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(primitives2.IconBrowseOutlineRegular, { size: 14 }),
            title: t("root.explore"),
            body: t("root.exploreBody"),
            onClick: props.onExplore
          }),
          ActionCard({
            icon: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(primitives2.IconPlusOutlineRegular, { size: 14 }),
            title: t("root.propose"),
            body: t("root.proposeBody"),
            onClick: props.onPropose
          })
        ] }) }),
        diagnostics === void 0 ? null : panelDiagnostics({ diagnostics, t, onRetry: props.onRetry }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          import_dsh_client_ui_primitives.SegmentedControl,
          {
            id: "dsh-openspec-root",
            value: props.segment,
            options,
            onChange: props.onSegment,
            label: t("segment.label"),
            className: "dsh-openspec-segments"
          }
        ),
        props.backgroundError === void 0 ? null : errorState({
          message: props.backgroundError,
          t,
          onRetry: props.onRetryBackground ?? props.onRetry
        }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dsh-openspec-scroll", children: body })
      ] });
    }
    function changesBody(response, props) {
      const active = sortChanges(response.changes).filter((row) => phaseOf(row) !== "archived");
      if (active.length === 0) return changesEmpty(response, props);
      const inProgress = active.filter((row) => phaseOf(row) !== "complete");
      const complete = active.filter((row) => phaseOf(row) === "complete");
      const busy = props.refreshing === true;
      const archiveFacts = (name) => {
        const state = props.archiveState;
        const mine = state?.name === name;
        return {
          archiving: mine && state.busy === true,
          ...mine && state.reason !== void 0 ? { archiveReason: state.reason } : {}
        };
      };
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
        inProgress.length > 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: "dsh-openspec-section", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-openspec-group-label", children: [
            props.t("group.inProgress"),
            busy ? refreshingSpinner(props.t) : null
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dsh-openspec-list", children: inProgress.map(
            (row) => ChangeCard({
              row,
              t: props.t,
              now: props.now,
              onOpen: (name) => props.onOpenChange(name, false),
              onOpenArtifact: (kind) => props.onOpenArtifact(row.name, false, kind),
              onApply: () => props.onApply(row.name),
              onRepair: (action) => props.onRepair(row.name, action)
            })
          ) })
        ] }) : null,
        complete.length > 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: "dsh-openspec-section", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-openspec-group-label", children: [
            props.t("group.complete"),
            busy && inProgress.length === 0 ? refreshingSpinner(props.t) : null
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dsh-openspec-list", children: complete.map(
            (row) => ChangeCard({
              row,
              t: props.t,
              now: props.now,
              onOpen: (name) => props.onOpenChange(name, false),
              onOpenArtifact: (kind) => props.onOpenArtifact(row.name, false, kind),
              onArchive: () => props.onArchiveChange(row.name),
              onRepair: (action) => props.onRepair(row.name, action),
              ...archiveFacts(row.name)
            })
          ) })
        ] }) : null
      ] });
    }
    function changesEmpty(response, props) {
      const recent = sortArchived(response.archived).slice(0, 3);
      return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dsh-openspec-section", children: recent.length > 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: "dsh-openspec-section", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-openspec-group-label", children: props.t("group.recentlyArchived") }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dsh-openspec-list", children: recent.map(
          (row) => ChangeCard({
            row,
            t: props.t,
            now: props.now,
            archived: true,
            onOpen: (name) => props.onOpenChange(name, true),
            onOpenArtifact: (kind) => props.onOpenArtifact(row.name, true, kind)
          })
        ) }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(import_dsh_client_ui_primitives.Button, { type: "button", variant: "ghost", size: "sm", onClick: props.onSeeArchive, children: props.t("actions.seeArchive") })
      ] }) : null });
    }
    function ActionCard(props) {
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("button", { type: "button", className: "dsh-openspec-action-card", onClick: props.onClick, children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-openspec-action-head", children: [
          props.icon,
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-openspec-action-title", children: props.title })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-openspec-action-body", children: props.body })
      ] });
    }
    function specsBody(rows, props, list) {
      if (rows.length === 0) {
        return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-openspec-section", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-openspec-empty-title", children: props.t("specs.emptyTitle") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-openspec-meta", children: props.t("specs.emptyBody") }),
          (list?.counts.archived ?? 0) > 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)(import_dsh_client_ui_primitives.Button, { type: "button", variant: "outline", size: "sm", onClick: props.onSeeArchive, children: props.t("specs.archive") }) : null
        ] });
      }
      const visible = sortCapabilities(
        rows.filter((row) => matchesQuery(props.specQuery, row.id, row.purpose)),
        props.specOrder
      );
      const nextOrder = props.specOrder === "newest" ? "oldest" : "newest";
      const sortLabel = props.t(nextOrder === "newest" ? "specs.orderNewest" : "specs.orderOldest");
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-openspec-section", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-openspec-filter-row", children: [
          FilterField({
            label: props.t("specs.filterLabel"),
            placeholder: props.t("specs.filterPlaceholder"),
            value: props.specQuery,
            onChange: props.onSpecQuery
          }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            import_dsh_client_ui_primitives.Button,
            {
              type: "button",
              variant: "ghost",
              size: "sm",
              className: "dsh-openspec-sort",
              "aria-label": sortLabel,
              title: sortLabel,
              icon: nextOrder === "newest" ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)(primitives2.IconChevronDownOutlineRegular, { size: 14 }) : /* @__PURE__ */ (0, import_jsx_runtime.jsx)(primitives2.IconChevronUpOutlineRegular, { size: 14 }),
              onClick: () => props.onSpecOrder(nextOrder)
            }
          ),
          props.refreshing === true ? refreshingSpinner(props.t) : null
        ] }),
        visible.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-openspec-state", children: props.t("specs.noMatch") }) : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dsh-openspec-list", children: visible.map(
          (row) => CapabilityCard({
            row,
            t: props.t,
            now: props.now,
            onOpen: props.onOpenCapability
          })
        ) })
      ] });
    }
    function archiveBody(rows, props) {
      if (rows.length === 0) {
        return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-openspec-section", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-openspec-empty-title", children: props.t("archive.emptyTitle") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-openspec-meta", children: props.t("archive.emptyBody") })
        ] });
      }
      const visible = sortArchived(rows).filter(
        (row) => matchesQuery(props.archiveQuery, row.name, row.summary)
      );
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-openspec-section", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-openspec-filter-row", children: [
          FilterField({
            label: props.t("archive.filterLabel"),
            placeholder: props.t("archive.filterPlaceholder"),
            value: props.archiveQuery,
            onChange: props.onArchiveQuery
          }),
          props.refreshing === true ? refreshingSpinner(props.t) : null
        ] }),
        visible.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-openspec-state", children: props.t("archive.noMatch") }) : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dsh-openspec-list", children: visible.map(
          (row) => ChangeCard({
            row,
            t: props.t,
            now: props.now,
            archived: true,
            onOpen: (name) => props.onOpenChange(name, true),
            onOpenArtifact: (kind) => props.onOpenArtifact(row.name, true, kind)
          })
        ) })
      ] });
    }
    function capabilityDate(row) {
      const accepted = row.lastChange?.date;
      if (accepted !== void 0 && accepted !== null && accepted !== "") return accepted;
      return isoDate(row.modified) ?? "";
    }
    function sortCapabilities(rows, order) {
      return [...rows].sort((left, right) => {
        const leftDate = capabilityDate(left);
        const rightDate = capabilityDate(right);
        if (leftDate === rightDate) return left.id.localeCompare(right.id);
        if (leftDate === "") return 1;
        if (rightDate === "") return -1;
        return order === "newest" ? rightDate.localeCompare(leftDate) : leftDate.localeCompare(rightDate);
      });
    }
    function FilterField(props) {
      const id = `dsh-openspec-filter-${props.label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("label", { className: "dsh-openspec-filter", htmlFor: id, children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-openspec-filter-label", children: props.label }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          primitives2.Input,
          {
            id,
            type: "search",
            value: props.value,
            placeholder: props.placeholder,
            icon: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(primitives2.IconSearchOutlineRegular, { size: 14 }),
            onChange: (event) => props.onChange(event.target.value)
          }
        )
      ] });
    }
    function ChangeCard(props) {
      if (props.archived === true || props.row.archived === true) return archivedChangeCard(props);
      return activeChangeCard(props);
    }
    function ChangeGutter(props) {
      const { row, t } = props;
      const percent = taskPercent(row);
      const counts = percent === null ? void 0 : `${String(row.completedTasks)}/${String(row.totalTasks)} ${t("change.tasks")}`;
      const state = percent === null ? "empty" : percent === 100 ? "complete" : "progress";
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-openspec-change-gutter", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          "span",
          {
            className: "dsh-openspec-change-percent",
            "data-state": state,
            ...counts === void 0 ? {} : { title: counts },
            "aria-hidden": "true",
            children: percent === null ? "\u2014" : `${String(percent)}%`
          }
        ),
        counts === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-openspec-visually-hidden", children: counts })
      ] });
    }
    function allTasksChecked(change) {
      return change.totalTasks > 0 && change.completedTasks >= change.totalTasks;
    }
    function applyGate(change, t) {
      const delivery = change.delivery;
      if (delivery === void 0 || delivery.mode === "legacy") {
        if (allTasksChecked(change)) return { enabled: false, reason: t("change.applyComplete") };
        if (change.review?.canonical?.state !== "pass") {
          return { enabled: false, reason: t("change.applyNeedsReview") };
        }
        return { enabled: true };
      }
      if (delivery.mode === "invalid") {
        return { enabled: false, reason: `${t("change.deliveryInvalid")}: ${delivery.error}` };
      }
      const record = delivery.record;
      if (record.implementationPr?.state === "merged") {
        return {
          enabled: false,
          reason: allTasksChecked(change) ? t("change.applyComplete") : t("change.applyImplementationMerged")
        };
      }
      if (record.planPr?.state !== "merged") {
        return { enabled: false, reason: t("change.applyPlanNotMerged") };
      }
      if (delivery.planMerge === "mismatch") {
        return { enabled: false, reason: t("change.applyPlanChanged") };
      }
      if (delivery.planMerge !== "current") {
        return { enabled: false, reason: t("change.applyPlanUnverified") };
      }
      if (change.review?.canonical?.state !== "pass") {
        return { enabled: false, reason: t("change.applyNeedsReview") };
      }
      return { enabled: true };
    }
    function archiveGate(change, t) {
      const delivery = change.delivery;
      if (delivery === void 0 || delivery.mode === "legacy") {
        return allTasksChecked(change) ? { enabled: true } : { enabled: false, reason: t("change.archiveIncomplete") };
      }
      if (delivery.mode === "invalid") {
        return { enabled: false, reason: `${t("change.deliveryInvalid")}: ${delivery.error}` };
      }
      if (delivery.record.implementationPr?.state !== "merged") {
        return { enabled: false, reason: t("change.archiveImplementationOpen") };
      }
      return allTasksChecked(change) ? { enabled: true } : { enabled: false, reason: t("change.archiveIncomplete") };
    }
    function activeChangeCard(props) {
      const { row, t } = props;
      const complete = isComplete(row);
      const apply2 = applyGate(row, t);
      const archive = archiveGate(row, t);
      const updated = relativeLabel(row.modified, props.now);
      const purpose = summaryText(row.why ?? row.summary) === null ? null : row.why ?? row.summary;
      const head = /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-openspec-card-head", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-openspec-card-title", children: row.name }),
        updated === null ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-openspec-card-count", children: updated })
      ] });
      const purposeNode = purpose === null ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
        "span",
        {
          className: "dsh-openspec-purpose dsh-openspec-purpose-clamp dsh-openspec-purpose-two",
          title: purpose,
          children: purpose
        }
      );
      const facts = row.totalTasks > 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-openspec-change-facts", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: t("change.tasksNotWritten") }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          "button",
          {
            type: "button",
            className: "dsh-openspec-change-repair-action",
            title: t("change.finishPlanHint"),
            onClick: (event) => {
              event.stopPropagation();
              props.onRepair?.("finish-planning");
            },
            children: t("change.finishPlan")
          }
        )
      ] });
      const nav = /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-openspec-change-nav", children: [
        changeNav({ row, t, onOpenArtifact: props.onOpenArtifact }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-openspec-change-actions", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            import_dsh_client_ui_primitives.Button,
            {
              type: "button",
              variant: complete ? "ghost" : "outline",
              size: "sm",
              disabled: !apply2.enabled || props.onApply === void 0,
              ...apply2.reason === void 0 ? {} : { title: apply2.reason },
              onClick: (event) => {
                event.stopPropagation();
                if (apply2.enabled && props.onApply !== void 0) props.onApply();
              },
              children: t("change.applyShort")
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            import_dsh_client_ui_primitives.Button,
            {
              type: "button",
              variant: complete ? "outline" : "ghost",
              size: "sm",
              disabled: !archive.enabled || props.archiving === true,
              ...archive.reason === void 0 ? {} : { title: archive.reason },
              onClick: (event) => {
                event.stopPropagation();
                if (archive.enabled && props.archiving !== true) props.onArchive?.();
              },
              children: props.archiving === true ? t("change.archiving") : t("change.archive")
            }
          )
        ] })
      ] });
      const refusal = props.archiveReason === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-openspec-action-refusal", role: "alert", children: `${t("change.archiveRefused")}: ${props.archiveReason}` });
      return (
        // biome-ignore lint/a11y/useSemanticElements: the card's own buttons cannot nest inside a <button>; the row keeps Enter/Space.
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
          "div",
          {
            role: "button",
            tabIndex: 0,
            className: "dsh-openspec-change-row",
            onClick: () => props.onOpen(row.name),
            onKeyDown: (event) => {
              if (event.target !== event.currentTarget) return;
              if (event.key !== "Enter" && event.key !== " ") return;
              event.preventDefault();
              props.onOpen(row.name);
            },
            children: [
              ChangeGutter({ row, t }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-openspec-change-body", children: [
                head,
                purposeNode,
                facts,
                nav,
                refusal
              ] })
            ]
          }
        )
      );
    }
    function archivedChangeCard(props) {
      const { row, t } = props;
      const updated = relativeLabel(row.modified, props.now);
      const purpose = row.why ?? row.summary;
      const head = /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-openspec-card-head", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-openspec-card-title", children: row.name }),
        updated === null ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-openspec-card-count", children: `${t("change.updated")} ${updated}` })
      ] });
      const purposeNode = summaryText(purpose) === null ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
        "span",
        {
          className: "dsh-openspec-purpose dsh-openspec-purpose-clamp dsh-openspec-purpose-two",
          title: purpose ?? void 0,
          children: purpose
        }
      );
      const nav = /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-openspec-change-nav", children: [
        changeNav({ row, t, onOpenArtifact: props.onOpenArtifact }),
        row.commit === void 0 || row.commit === null ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-openspec-card-tail", children: CommitFactView({ commit: row.commit }) })
      ] });
      return (
        // biome-ignore lint/a11y/useSemanticElements: the card's own buttons cannot nest inside a <button>; the row keeps Enter/Space.
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
          "div",
          {
            role: "button",
            tabIndex: 0,
            className: "dsh-openspec-change-row dsh-openspec-card-archived",
            onClick: () => props.onOpen(row.name),
            onKeyDown: (event) => {
              if (event.target !== event.currentTarget) return;
              if (event.key !== "Enter" && event.key !== " ") return;
              event.preventDefault();
              props.onOpen(row.name);
            },
            children: [
              ChangeGutter({ row, t }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-openspec-change-body", children: [
                head,
                purposeNode,
                nav
              ] })
            ]
          }
        )
      );
    }
    function changeNav(props) {
      const presence = props.row.presence;
      const facts = [];
      if (presence.proposal) facts.push({ kind: "proposal", label: props.t("presence.proposal") });
      if (presence.design) facts.push({ kind: "design", label: props.t("presence.design") });
      if (presence.specs > 0) {
        const requirements = props.row.requirementCount ?? 0;
        const specs = props.t("presence.specs");
        facts.push({
          kind: "specs",
          label: requirements > 0 ? `${specs} ${String(requirements)}` : specs,
          ...requirements > 0 ? { title: `${String(requirements)} ${props.t("capability.requirements")}` } : {}
        });
      }
      if (presence.tasks) {
        const tasks = props.t("presence.tasks");
        const total = props.row.totalTasks;
        facts.push({ kind: "tasks", label: total > 0 ? `${tasks} ${String(total)}` : tasks });
      }
      return facts.map((fact) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
        "button",
        {
          type: "button",
          className: "dsh-openspec-change-nav-item",
          disabled: props.onOpenArtifact === void 0,
          ...fact.title === void 0 ? {} : { title: fact.title },
          onClick: (event) => {
            event.stopPropagation();
            props.onOpenArtifact?.(fact.kind);
          },
          children: fact.label
        },
        fact.kind
      ));
    }
    function CapabilityCard(props) {
      const provenance = props.row.lastChange;
      const commit = props.row.commit ?? provenance?.commit ?? null;
      const updated = relativeLabel(props.row.modified, props.now);
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("button", { type: "button", className: "dsh-openspec-card", onClick: () => props.onOpen(props.row.id), children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-openspec-card-head", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-openspec-card-title", children: props.row.id }),
          updated === null ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-openspec-card-count", children: `${props.t("change.updated")} ${updated}` })
        ] }),
        summaryText(props.row.purpose) === null ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)(primitives2.Tooltip, { label: props.row.purpose ?? "", portal: true, children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-openspec-purpose dsh-openspec-purpose-clamp dsh-openspec-purpose-one", children: props.row.purpose }) }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-openspec-meta", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-openspec-artifact-count", children: `${String(props.row.requirementCount)} ${props.t("specs.req")}` }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-openspec-tags", children: provenance === void 0 || provenance === null ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: `${props.t("specs.acceptedVia")} ${provenance.name}` }) }),
          commit === null ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-openspec-card-tail", children: CommitFactView({ commit }) })
        ] })
      ] });
    }
    function ProgressBar(props) {
      const ratio = props.total <= 0 ? 0 : Math.min(1, props.done / props.total);
      const bar = /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
        "span",
        {
          className: "dsh-openspec-progress",
          role: "progressbar",
          "aria-valuemin": 0,
          "aria-valuemax": props.total,
          "aria-valuenow": props.done,
          children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-openspec-progress-track", children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-openspec-progress-fill", style: { width: `${String(ratio * 100)}%` } }) }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-openspec-progress-label", children: props.label ?? `${String(props.done)}/${String(props.total)} ${props.t("change.tasks")}` })
          ]
        }
      );
      return props.tooltip === void 0 ? bar : /* @__PURE__ */ (0, import_jsx_runtime.jsx)(primitives2.Tooltip, { label: props.tooltip, portal: true, children: bar });
    }
    function CommitFactView(props) {
      const href = props.commit.url;
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-openspec-commit", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-openspec-commit-ref", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(primitives2.IconBranchOutlineRegular, { size: 14 }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            primitives2.Tooltip,
            {
              label: props.commit.subject === "" ? props.commit.short : props.commit.subject,
              portal: true,
              children: href === void 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: props.commit.short }) : /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
                "a",
                {
                  className: "dsh-openspec-commit-link",
                  href,
                  target: "_blank",
                  rel: "noreferrer",
                  onClick: (event) => event.stopPropagation(),
                  children: props.commit.short
                }
              )
            }
          )
        ] }),
        props.commit.at === "" ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-openspec-meta", children: props.commit.at.slice(0, 10) })
      ] });
    }
    function reviewStateKey(state) {
      if (state === "reviewing") return "review.reviewing";
      if (state === "findings") return "review.findingsState";
      if (state === "pass") return "review.pass";
      if (state === "stale") return "review.stale";
      if (state === "unavailable") return "review.unavailable";
      if (state === "draft") return "review.draftState";
      if (state === "cancelled") return "review.cancelled";
      return "review.pending";
    }
    function ChangeView(props) {
      const { change, artifact, delta, t, labels } = props;
      const archived = change.archived === true;
      const complete = !archived && isComplete(change);
      const reviewPass = change.review?.canonical?.state === "pass";
      const apply2 = applyGate(change, t);
      const archive = archiveGate(change, t);
      const locked = !archived && !reviewPass;
      const reviewState = change.review?.effective ?? change.review?.canonical.state ?? "pending";
      const findings = change.review?.canonical?.findings ?? null;
      const deltas = change.deltas ?? [];
      const baseId = `dsh-openspec-artifacts-${archived ? "archived" : "active"}-${encodeURIComponent(change.name)}`;
      const missingArtifacts = ARTIFACT_KINDS.filter((kind) => !hasArtifact(change, kind)).map(
        (kind) => artifactLabel(kind, change, t)
      );
      const options = ARTIFACT_KINDS.map((kind) => {
        const available = hasArtifact(change, kind);
        const label = artifactLabel(kind, change, t);
        return {
          value: kind,
          label,
          disabled: !available || locked,
          ...available ? {} : { title: t("artifact.notWritten") }
        };
      });
      const updated = relativeLabel(change.modified, props.now);
      const archivedOn = isoDate(change.archivedAt);
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-openspec-panel", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("header", { className: "dsh-openspec-detail-header", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-openspec-card-head", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h2", { className: "dsh-openspec-detail-title", children: change.name }),
            archived ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)(import_dsh_client_ui_primitives.Tag, { tone: "quiet", children: t("phase.archived") }) : null,
            archivedOn === null ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)(import_dsh_client_ui_primitives.Tag, { tone: "quiet", children: archivedOn }),
            props.refreshing === true ? refreshingSpinner(t) : null
          ] }),
          summaryText(change.summary) === null ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-openspec-purpose", children: change.summary }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-openspec-progress-row", children: [
            change.totalTasks > 0 ? ProgressBar({ done: change.completedTasks, total: change.totalTasks, t }) : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-openspec-meta", children: t("change.tasksNotWritten") }),
            archived ? null : complete ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
              import_dsh_client_ui_primitives.Button,
              {
                type: "button",
                variant: "outline",
                size: "sm",
                disabled: !archive.enabled || props.archiving === true,
                ...archive.reason === void 0 ? {} : { title: archive.reason },
                onClick: archive.enabled && props.archiving !== true ? props.onArchive : void 0,
                children: props.archiving === true ? t("change.archiving") : t("change.archive")
              }
            ) : /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
              import_dsh_client_ui_primitives.Button,
              {
                type: "button",
                variant: "outline",
                size: "sm",
                disabled: !apply2.enabled,
                ...apply2.reason === void 0 ? {} : { title: apply2.reason },
                onClick: apply2.enabled ? props.onApply : void 0,
                children: t("change.apply")
              }
            )
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-openspec-meta", children: [
            updated === null ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: `${t("change.updated")} ${updated}` }),
            change.commit === void 0 || change.commit === null ? null : CommitFactView({ commit: change.commit })
          ] }),
          props.archiveReason === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-openspec-action-refusal", role: "alert", children: `${t("change.archiveRefused")}: ${props.archiveReason}` })
        ] }),
        archived ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: "dsh-openspec-gate", "aria-label": t("review.title"), children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-openspec-gate-head", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h3", { children: t("review.title") }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
              import_dsh_client_ui_primitives.Tag,
              {
                tone: reviewState === "pass" ? "info" : reviewState === "findings" ? "danger" : "warning",
                children: t(reviewStateKey(reviewState))
              }
            )
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("ol", { className: "dsh-openspec-gate-steps", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("li", { children: t("review.plan") }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("li", { children: t("review.independent") }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("li", { children: t("review.access") })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-openspec-gate-copy", children: t(
            reviewPass ? complete ? "review.completeCopy" : "review.passCopy" : "review.locked"
          ) }),
          findings === null ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-openspec-gate-findings", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("strong", { children: t("review.findings") }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { children: findings })
          ] }),
          locked ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-openspec-gate-actions", children: [
            reviewState === "reviewing" ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
              import_dsh_client_ui_primitives.Button,
              {
                type: "button",
                variant: "ghost",
                size: "sm",
                onClick: () => props.onReviewAction?.("cancel-review"),
                children: t("review.cancel")
              }
            ) : null,
            reviewState === "findings" ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
              import_dsh_client_ui_primitives.Button,
              {
                type: "button",
                variant: "primary",
                size: "sm",
                disabled: props.onRepairFindings === void 0,
                onClick: props.onRepairFindings,
                children: t("review.repair")
              }
            ) : null,
            reviewState === "unavailable" || reviewState === "draft" ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
              import_dsh_client_ui_primitives.Button,
              {
                type: "button",
                variant: "primary",
                size: "sm",
                onClick: () => props.onReviewAction?.("discuss-draft"),
                children: t("review.draft")
              }
            ) : null,
            reviewState === "pending" || reviewState === "stale" || reviewState === "unavailable" || reviewState === "draft" || reviewState === "cancelled" ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
              import_dsh_client_ui_primitives.Button,
              {
                type: "button",
                variant: "outline",
                size: "sm",
                onClick: () => props.onReviewAction?.("retry-review"),
                children: t("review.retry")
              }
            ) : null,
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
              import_dsh_client_ui_primitives.Button,
              {
                type: "button",
                variant: "outline",
                size: "sm",
                disabled: true,
                title: t("change.applyNeedsReview"),
                children: t("change.apply")
              }
            )
          ] }) : null
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          import_dsh_client_ui_primitives.SegmentedControl,
          {
            id: baseId,
            value: artifact,
            options,
            onChange: (kind) => {
              if (!hasArtifact(change, kind)) return;
              props.onArtifact(kind);
            },
            label: t("change.artifactLabel")
          }
        ),
        missingArtifacts.length === 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-openspec-missing-artifacts", children: `${missingArtifacts.join(", ")}: ${t("artifact.notWritten")}` }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          "div",
          {
            className: "dsh-openspec-scroll",
            id: `${baseId}-${artifact}-panel`,
            role: "tabpanel",
            "aria-labelledby": `${baseId}-${artifact}`,
            children: locked ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dsh-openspec-locked", children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-openspec-gate-copy", children: t("review.locked") }) }) : artifactBody(change, artifact, delta, deltas, t, labels, props)
          }
        )
      ] });
    }
    function capabilityList(change) {
      return [
        .../* @__PURE__ */ new Set([
          ...(change.deltas ?? []).map((entry) => entry.capability),
          ...change.specs.map((spec) => spec.capability)
        ])
      ];
    }
    function artifactLabel(kind, change, t) {
      if (kind !== "specs") return t(`artifact.${kind}`);
      const listed = capabilityList(change).length;
      const count = listed > 0 ? listed : change.presence?.specs ?? 0;
      return `${t("artifact.specs")} (${String(count)})`;
    }
    function artifactKnown(change, kind) {
      if (kind === "specs") return (change.presence?.specs ?? 0) > 0;
      if (kind === "tasks") return hasArtifact(change, "tasks");
      return change.presence?.[kind] === true;
    }
    function artifactBody(change, artifact, delta, deltas, t, labels, props) {
      const deferred = (change.pending ?? []).length > 0;
      if (artifact === "specs") {
        if (capabilityList(change).length === 0) {
          if (deferred && artifactKnown(change, "specs")) {
            return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-openspec-state", children: t("state.loading") });
          }
          return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-openspec-state", children: t("artifact.notWritten") });
        }
        return DeltaView({
          deltas,
          specs: change.specs,
          selected: delta,
          query: props.requirementQuery,
          t,
          labels,
          onDelta: props.onDelta,
          onRequirementQuery: props.onRequirementQuery,
          onOpenCapability: props.onOpenCapability
        });
      }
      if (artifact === "tasks") {
        if (deferred && artifactKnown(change, "tasks") && change.artifacts.tasks === null && (change.taskFiles?.length ?? 0) === 0 && (change.taskFilePaths?.length ?? 0) === 0) {
          return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-openspec-state", children: t("state.loading") });
        }
        return TaskChecklist({
          content: change.artifacts.tasks,
          files: change.taskFiles,
          completedTasks: change.completedTasks,
          totalTasks: change.totalTasks,
          t
        });
      }
      const body = change.artifacts[artifact];
      if (body === null) {
        if (deferred && artifactKnown(change, artifact)) {
          return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-openspec-state", children: t("state.loading") });
        }
        return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-openspec-state", children: t("artifact.notWritten") });
      }
      return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dsh-openspec-body", children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(import_dsh_client_ui_primitives.MarkdownText, { text: body, labels }) });
    }
    function DeltaView(props) {
      const capabilities = [
        .../* @__PURE__ */ new Set([...deltaCapabilities(props.deltas), ...props.specs.map((spec) => spec.capability)])
      ];
      const current = capabilities.find((entry) => entry === props.selected) ?? capabilities[0];
      if (current === void 0) return null;
      const groups = props.deltas.filter((entry) => entry.capability === current);
      const raw = props.specs.find((spec) => spec.capability === current);
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-openspec-section", children: [
        capabilities.length > 1 ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-openspec-deltas", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-openspec-group-label", children: `${String(capabilities.length)} ${props.t("change.deltas")}` }),
          capabilities.map((entry) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)(import_dsh_client_ui_primitives.Pill, { active: entry === current, onClick: () => props.onDelta(entry), children: entry }, entry))
        ] }) : null,
        groups.length === 0 ? raw === void 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-openspec-state", children: props.t("artifact.notWritten") }) : /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-openspec-delta-head", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-openspec-card-title", children: current }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
              import_dsh_client_ui_primitives.Button,
              {
                type: "button",
                variant: "outline",
                size: "sm",
                icon: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(primitives2.IconRightUpOutlineRegular, { size: 14 }),
                onClick: () => props.onOpenCapability(current),
                children: props.t("capability.openAccepted")
              }
            )
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dsh-openspec-body", children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(import_dsh_client_ui_primitives.MarkdownText, { text: raw.body, labels: props.labels }) })
        ] }) : groups.map((entry) => /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-openspec-section", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-openspec-delta-head", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)(import_dsh_client_ui_primitives.Tag, { tone: operationTone(entry.operation), children: entry.operation }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-openspec-card-title", children: entry.capability }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
              import_dsh_client_ui_primitives.Button,
              {
                type: "button",
                variant: "outline",
                size: "sm",
                icon: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(primitives2.IconRightUpOutlineRegular, { size: 14 }),
                onClick: () => props.onOpenCapability(entry.capability),
                children: props.t("capability.openAccepted")
              }
            )
          ] }),
          entry.rename === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-openspec-rename", children: `${props.t("delta.from")} ${entry.rename.from} \u2192 ${props.t("delta.to")} ${entry.rename.to}` }),
          RequirementList({
            requirements: entry.requirements,
            query: props.query,
            t: props.t,
            onQuery: props.onRequirementQuery
          })
        ] }, `${entry.capability}-${entry.operation}`))
      ] });
    }
    function operationTone(operation) {
      if (operation === "ADDED") return "info";
      if (operation === "REMOVED") return "danger";
      if (operation === "RENAMED") return "warning";
      return "neutral";
    }
    function RequirementList(props) {
      const filterable = props.requirements.length > 12;
      const visible = filterable ? props.requirements.filter(
        (requirement) => matchesQuery(props.query, requirement.name, requirement.text)
      ) : props.requirements;
      if (props.requirements.length === 0) return null;
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-openspec-section", children: [
        filterable ? FilterField({
          label: props.t("requirements.filterLabel"),
          placeholder: props.t("requirements.filterPlaceholder"),
          value: props.query,
          onChange: props.onQuery
        }) : null,
        visible.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-openspec-state", children: props.t("requirements.noMatch") }) : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dsh-openspec-list", children: visible.map((requirement) => RequirementCard({ requirement, t: props.t })) })
      ] });
    }
    function RequirementCard(props) {
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("article", { className: "dsh-openspec-requirement", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h4", { className: "dsh-openspec-requirement-title", children: props.requirement.name }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-openspec-requirement-text", children: InlineText({ text: props.requirement.text }) }),
        props.requirement.scenarios.map((scenario) => ScenarioBlock({ scenario, t: props.t }))
      ] });
    }
    function scenarioSteps(rawText) {
      const steps = [];
      for (const rawLine of rawText.split("\n")) {
        const line = rawLine.trim();
        if (line === "") continue;
        const body = line.replace(/^[-*+]\s+/, "");
        const match = /^(?:\*\*)?(WHEN|THEN|AND|BUT)(?:\*\*)?\s*(.*)$/.exec(body);
        if (match === null) {
          steps.push({ label: "", text: body });
        } else {
          steps.push({ label: match[1] ?? "", text: match[2] ?? "" });
        }
      }
      return steps;
    }
    function ScenarioBlock(props) {
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-openspec-scenario", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-openspec-scenario-name", children: `${props.t("scenario.label")} ${props.scenario.name}` }),
        scenarioSteps(props.scenario.rawText).map((step, index) => /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-openspec-step", children: [
          step.label === "" ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-openspec-step-tag", children: props.t(`scenario.${step.label.toLowerCase()}`) }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: InlineText({ text: step.text }) })
        ] }, `${step.label}-${String(index)}`))
      ] });
    }
    var INLINE_PATTERN = /\*\*([^*]+)\*\*|\*([^*]+)\*|\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g;
    var CODE_SLOT = /\uE000(\d+)\uE000/g;
    var KEYWORDS = /* @__PURE__ */ new Set(["SHALL", "MUST", "MUST NOT"]);
    var KEYWORD_PATTERN = /\b(MUST NOT|SHALL|MUST)\b/;
    function InlineText(props) {
      const codes = [];
      const masked = props.text.replace(/`([^`]+)`/g, (_whole, code) => {
        codes.push(code);
        return `\uE000${String(codes.length - 1)}\uE000`;
      });
      return /* @__PURE__ */ (0, import_jsx_runtime.jsx)(import_jsx_runtime.Fragment, { children: inlineNodes(masked, codes) });
    }
    function inlineNodes(text, codes) {
      const nodes = [];
      let last = 0;
      let key = 0;
      for (const match of text.matchAll(INLINE_PATTERN)) {
        const index = match.index ?? 0;
        if (index > last) nodes.push(...plainNodes(text.slice(last, index), codes, key++));
        const strong = match[1];
        const emphasis = match[2];
        const label = match[3];
        const href = match[4];
        if (strong !== void 0) {
          nodes.push(/* @__PURE__ */ (0, import_jsx_runtime.jsx)("strong", { children: inlineNodes(strong, codes) }, `strong-${String(key)}`));
        } else if (emphasis !== void 0) {
          nodes.push(/* @__PURE__ */ (0, import_jsx_runtime.jsx)("em", { children: inlineNodes(emphasis, codes) }, `em-${String(key)}`));
        } else if (label !== void 0 && href !== void 0) {
          nodes.push(
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("a", { href, target: "_blank", rel: "noreferrer", children: inlineNodes(label, codes) }, `link-${String(key)}`)
          );
        }
        key += 1;
        last = index + match[0].length;
      }
      if (last < text.length) nodes.push(...plainNodes(text.slice(last), codes, key));
      return nodes;
    }
    function plainNodes(text, codes, keyBase) {
      const nodes = [];
      let last = 0;
      let key = keyBase;
      for (const match of text.matchAll(CODE_SLOT)) {
        const index = match.index ?? 0;
        if (index > last) {
          for (const node of keywordNodes(text.slice(last, index), key)) nodes.push(node);
          key += 1;
        }
        const code = codes[Number(match[1])] ?? "";
        nodes.push(
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("code", { className: "dsh-openspec-code", children: code }, `code-${String(key)}`)
        );
        key += 1;
        last = index + match[0].length;
      }
      if (last < text.length) {
        for (const node of keywordNodes(text.slice(last), key)) nodes.push(node);
      }
      return nodes;
    }
    function keywordNodes(text, keyBase) {
      const parts = text.split(KEYWORD_PATTERN);
      const nodes = [];
      for (const part of parts) {
        if (part === "") continue;
        if (KEYWORDS.has(part)) {
          nodes.push(
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-openspec-keyword", children: part }, `kw-${String(keyBase)}-${part}`)
          );
        } else {
          nodes.push(part);
        }
        keyBase += 1;
      }
      return nodes;
    }
    function TaskChecklist(props) {
      const sources = props.files !== void 0 && props.files.length > 0 ? props.files : props.content === null ? [] : [{ path: "", body: props.content }];
      if (sources.length === 0) {
        return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-openspec-state", children: props.t("artifact.notWritten") });
      }
      const groups = sources.flatMap((file) => parseTaskGroups(file.body)).filter((group) => group.tasks.length > 0);
      const parsed = sources.flatMap((file) => parseTaskLines(file.body));
      const remainder = props.totalTasks - parsed.length;
      if (groups.length === 0 && props.totalTasks === 0) {
        return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-openspec-state", children: props.t("change.tasksNotWritten") });
      }
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-openspec-section", children: [
        remainder === 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-openspec-meta", children: `${String(Math.abs(remainder))} ${props.t("change.unparsedTasks")}` }),
        groups.map((group, index) => {
          const done = group.tasks.filter((task) => task.done).length;
          return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: "dsh-openspec-task-group", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-openspec-task-group-head", children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-openspec-group-label", children: group.title === "" ? props.t("change.tasks") : group.title }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-openspec-meta", children: `${String(done)}/${String(group.tasks.length)}` })
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-openspec-list", children: group.tasks.map((task, taskIndex) => /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
              "span",
              {
                className: `dsh-openspec-task${task.done ? " dsh-openspec-task-done" : ""}`,
                children: [
                  /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
                    import_dsh_client_ui_primitives.StateDot,
                    {
                      state: task.done ? "done" : "idle",
                      appearance: "step",
                      size: 14,
                      className: "dsh-openspec-task-dot"
                    }
                  ),
                  /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: InlineText({ text: task.description }) })
                ]
              },
              `${task.description}-${String(taskIndex)}`
            )) })
          ] }, `${group.title}-${String(index)}`);
        })
      ] });
    }
    function CapabilityView(props) {
      const { capability, t, labels } = props;
      const section = props.section ?? "requirements";
      const requirements = capability.requirements ?? [];
      const history = sortHistory(capability.history ?? []);
      const requirementCount = capability.requirementCount > 0 ? capability.requirementCount : requirements.length;
      const scenarioCount = requirements.reduce(
        (sum, requirement) => sum + requirement.scenarios.length,
        0
      );
      const producer = history[0];
      const accepted = isoDate(capability.modified);
      const baseId = `dsh-openspec-capability-${encodeURIComponent(capability.id)}`;
      const options = [
        {
          value: "requirements",
          label: `${t("capability.requirementsTab")} (${String(requirementCount)})`
        },
        { value: "history", label: `${t("capability.historyTab")} (${String(history.length)})` }
      ];
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-openspec-panel", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("header", { className: "dsh-openspec-detail-header", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-openspec-card-head", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h2", { className: "dsh-openspec-detail-title", children: capability.id }),
            props.refreshing === true ? refreshingSpinner(t) : null
          ] }),
          summaryText(capability.purpose) === null ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-openspec-purpose", children: capability.purpose }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-openspec-meta", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)(import_dsh_client_ui_primitives.Tag, { tone: "quiet", children: `${String(requirementCount)} ${t("capability.requirements")}` }),
            scenarioCount === 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)(import_dsh_client_ui_primitives.Tag, { tone: "quiet", children: `${String(scenarioCount)} ${t("capability.scenarios")}` }),
            accepted === null ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)(import_dsh_client_ui_primitives.Tag, { tone: "quiet", children: `${t("capability.accepted")} ${accepted}` }),
            producer === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)(import_dsh_client_ui_primitives.Tag, { tone: "quiet", className: "dsh-openspec-producer", children: `${t("capability.via")} ${producer.name}` }),
            capability.commit === void 0 || capability.commit === null ? null : CommitFactView({ commit: capability.commit })
          ] })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          import_dsh_client_ui_primitives.SegmentedControl,
          {
            id: baseId,
            value: section,
            options,
            onChange: props.onSection,
            label: t("capability.sections")
          }
        ),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          "div",
          {
            className: "dsh-openspec-scroll",
            id: `${baseId}-${section}-panel`,
            role: "tabpanel",
            "aria-labelledby": `${baseId}-${section}`,
            children: section === "history" ? HistoryList({ history, t, onOpenArchived: props.onOpenArchived }) : requirements.length > 0 ? RequirementList({
              requirements,
              query: props.requirementQuery,
              t,
              onQuery: props.onRequirementQuery
            }) : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dsh-openspec-body", children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(import_dsh_client_ui_primitives.MarkdownText, { text: capability.body, labels }) })
          }
        )
      ] });
    }
    function HistoryList(props) {
      const history = props.history ?? [];
      if (history.length === 0) {
        return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-openspec-state", children: props.t("capability.historyEmpty") });
      }
      return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dsh-openspec-list", children: history.map((entry) => /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
        "button",
        {
          type: "button",
          className: "dsh-openspec-history-row",
          onClick: () => props.onOpenArchived(entry.name),
          children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-openspec-history-date", children: isoDate(entry.date) ?? entry.date }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-openspec-card-title", children: entry.name }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-openspec-card-count", children: `${String(entry.completedTasks)}/${String(entry.totalTasks)}` }),
            entry.commit === null ? null : CommitFactView({ commit: entry.commit })
          ]
        },
        entry.name
      )) });
    }
    var LIFE_PHASES = [
      "explore",
      "propose",
      "review",
      "apply",
      "verify",
      "complete",
      "archive"
    ];
    function lifeMarks(state) {
      const marks = {
        explore: "future",
        propose: "future",
        review: "future",
        apply: "future",
        verify: "future",
        complete: "future",
        archive: "future"
      };
      if (state === "explore") return { ...marks, explore: "active" };
      if (state === "planning") return { ...marks, explore: "done", propose: "active" };
      if (state === "pending") {
        return { ...marks, explore: "done", propose: "done", review: "active" };
      }
      if (state === "stale") return { ...marks, explore: "done", propose: "done", review: "warn" };
      if (state === "reviewing") {
        return { ...marks, explore: "done", propose: "done", review: "active" };
      }
      if (state === "findings") return { ...marks, explore: "done", propose: "done", review: "bad" };
      if (state === "unavailable" || state === "draft" || state === "cancelled") {
        return { ...marks, explore: "done", propose: "done", review: "warn" };
      }
      if (state === "implementation" || state === "ready") {
        return {
          ...marks,
          explore: "done",
          propose: "done",
          review: "done",
          apply: "active"
        };
      }
      if (state === "verification") {
        return {
          ...marks,
          explore: "done",
          propose: "done",
          review: "done",
          apply: "done",
          verify: "active"
        };
      }
      if (state === "complete") {
        return {
          ...marks,
          explore: "done",
          propose: "done",
          review: "done",
          apply: "done",
          verify: "done",
          complete: "active"
        };
      }
      return {
        explore: "done",
        propose: "done",
        review: "done",
        apply: "done",
        verify: "done",
        complete: "done",
        archive: "done"
      };
    }
    function lifeState(session) {
      if (session.archived) return "archived";
      if (session.change === void 0) {
        return session.mode === "explore" ? "explore" : "planning";
      }
      const review = session.change.review;
      const canonical = review?.canonical.state ?? "incomplete";
      const overlay = review?.overlay;
      if (canonical === "pass") {
        const complete = session.change.totalTasks > 0 && session.change.completedTasks >= session.change.totalTasks;
        if (!complete) {
          return session.change.completedTasks > 0 ? "implementation" : "ready";
        }
        return session.integration?.state === "pass" ? "complete" : "verification";
      }
      if (overlay === "reviewing") return "reviewing";
      if (overlay === "unavailable") return "unavailable";
      if (overlay === "draft") return "draft";
      if (overlay === "cancelled") return "cancelled";
      if (canonical === "incomplete") return "planning";
      if (canonical === "findings") return "findings";
      if (canonical === "stale") return "stale";
      return "pending";
    }
    function lifeStatusKey(state) {
      if (state === "explore") return "life.exploreStatus";
      if (state === "planning") return "life.proposeStatus";
      if (state === "pending") return "life.pendingStatus";
      if (state === "stale") return "life.staleStatus";
      if (state === "reviewing") return "life.reviewingStatus";
      if (state === "findings") return "life.findingsStatus";
      if (state === "unavailable") return "life.unavailableStatus";
      if (state === "draft") return "life.draftStatus";
      if (state === "cancelled") return "life.cancelledStatus";
      if (state === "ready") return "life.readyStatus";
      if (state === "implementation") return "life.applyingStatus";
      if (state === "verification") return "life.verifyingStatus";
      if (state === "complete") return "life.completeStatus";
      if (state === "archived") return "life.archivedStatus";
      return "life.proposeStatus";
    }
    function reviewTechnicalWarning(review, includeIncomplete) {
      const canonical = review?.canonical.state ?? "incomplete";
      const overlay = review?.overlay;
      if (canonical === "pass") return void 0;
      if (overlay === "reviewing") {
        return { statusKey: "life.reviewingStatus", badgeKey: "review.reviewing", mark: "active" };
      }
      if (overlay === "unavailable") {
        return {
          statusKey: "life.unavailableStatus",
          badgeKey: "review.unavailable",
          mark: "warn"
        };
      }
      if (overlay === "draft") {
        return { statusKey: "life.draftStatus", badgeKey: "review.unavailable", mark: "warn" };
      }
      if (overlay === "cancelled") {
        return { statusKey: "life.cancelledStatus", badgeKey: "review.cancelled", mark: "warn" };
      }
      if (canonical === "findings") {
        return { statusKey: "life.findingsStatus", badgeKey: "review.findingsState", mark: "bad" };
      }
      if (canonical === "stale") {
        return { statusKey: "life.staleStatus", badgeKey: "review.stale", mark: "warn" };
      }
      if (canonical === "pending") {
        return { statusKey: "life.pendingStatus", badgeKey: "review.pending", mark: "warn" };
      }
      if (includeIncomplete) {
        return { statusKey: "life.pendingStatus", badgeKey: "review.pending", mark: "warn" };
      }
      return void 0;
    }
    function integrationTechnicalWarning(state, postMerge) {
      if (state === "pass") return void 0;
      if (state === "findings") {
        return {
          statusKey: postMerge ? "life.integrationFindingsMergedStatus" : "life.integrationFindingsStatus",
          badgeKey: "review.findingsState",
          mark: "bad"
        };
      }
      if (state === "stale") {
        return {
          statusKey: postMerge ? "life.integrationStaleMergedStatus" : "life.integrationStaleStatus",
          badgeKey: "life.badge.integrationStale",
          mark: "warn"
        };
      }
      return {
        statusKey: postMerge ? "life.integrationPendingMergedStatus" : "life.integrationPendingStatus",
        badgeKey: "life.badge.integrationPending",
        mark: "warn"
      };
    }
    function milestoneLifeView(session, delivery) {
      if (delivery.mode === "legacy") return void 0;
      const marks = {
        explore: "future",
        propose: "future",
        review: "future",
        apply: "future",
        verify: "future",
        complete: "future",
        archive: "future"
      };
      const change = session.change;
      const archived = session.archived || session.archivedChange !== void 0;
      const started = change !== void 0 || archived || session.mode === "plan";
      const includeIncomplete = change !== void 0;
      if (delivery.mode === "invalid") {
        if (!started) {
          return {
            marks: { ...marks, explore: "active" },
            state: "stale",
            statusKey: "life.recordInvalidStatus",
            badgeKey: "life.badge.invalidRecord",
            warningKeys: ["life.recordInvalidHint"],
            doneDone: false,
            showCounts: false,
            error: delivery.error
          };
        }
        const reviewWarning2 = reviewTechnicalWarning(change?.review, includeIncomplete);
        const integrationWarning2 = session.integration === void 0 ? void 0 : (
          // Archived records no longer await a pre-merge action either.
          integrationTechnicalWarning(session.integration.state, archived)
        );
        const warningKeys2 = [
          ...reviewWarning2 === void 0 ? [] : [reviewWarning2.statusKey],
          ...integrationWarning2 === void 0 ? [] : [integrationWarning2.statusKey],
          ...archived ? ["life.recordArchivedHint"] : [],
          "life.recordInvalidHint"
        ];
        const invalidMark = reviewWarning2?.mark === "bad" || integrationWarning2?.mark === "bad" ? "bad" : "warn";
        return {
          marks: { ...marks, explore: "done", propose: invalidMark },
          state: "stale",
          statusKey: "life.recordInvalidStatus",
          badgeKey: "life.badge.invalidRecord",
          warningKeys: warningKeys2,
          doneDone: false,
          showCounts: change !== void 0 && change.totalTasks > 0,
          error: delivery.error,
          stage: "propose"
        };
      }
      const record = delivery.record;
      const total = change?.totalTasks ?? 0;
      const done = change?.completedTasks ?? 0;
      const allTasks = total > 0 && done >= total;
      const planState = record.planPr?.state;
      const implementationState = record.implementationPr?.state;
      const exploreDone = started;
      const proposeDone = planState === "open" || planState === "merged";
      const reviewDone = planState === "merged";
      const applyDone = implementationState === "open" || implementationState === "merged";
      const verifyDone = implementationState === "merged";
      const completeDone = verifyDone && allTasks;
      const archiveDone = completeDone && archived && record.sync === true;
      const doneDone = archiveDone && record.release?.state === "released";
      const completed = {
        explore: exploreDone,
        propose: proposeDone,
        review: reviewDone,
        apply: applyDone,
        verify: verifyDone,
        complete: completeDone,
        archive: archiveDone
      };
      for (const phase of LIFE_PHASES) {
        if (completed[phase]) marks[phase] = "done";
      }
      const stage = LIFE_PHASES.find((phase) => !completed[phase]);
      const reviewWarning = reviewTechnicalWarning(change?.review, includeIncomplete);
      const integrationWarning = applyDone && (session.integration !== void 0 || !archived) ? integrationTechnicalWarning(
        session.integration?.state ?? "incomplete",
        implementationState === "merged"
      ) : void 0;
      const technicalKeys = [
        ...reviewWarning === void 0 ? [] : [reviewWarning.statusKey],
        ...integrationWarning === void 0 ? [] : [integrationWarning.statusKey]
      ];
      const showCounts = change !== void 0 && total > 0 && (stage === "apply" || stage === "complete");
      if (stage === void 0) {
        return {
          marks,
          state: doneDone ? "done" : "stale",
          statusKey: doneDone ? "life.doneDoneStatus" : "life.releasePendingStatus",
          badgeKey: doneDone ? "life.doneDone" : "life.releasePending",
          warningKeys: technicalKeys,
          doneDone,
          showCounts: false
        };
      }
      let state = stage;
      let statusKey;
      let badgeKey;
      let warningKeys = [];
      let activeMark = "active";
      if (stage === "propose") {
        state = reviewWarning === void 0 ? "planning" : reviewWarning.badgeKey === "review.pending" ? "pending" : reviewWarning.badgeKey === "review.findingsState" ? "findings" : reviewWarning.mark === "active" ? "reviewing" : "stale";
        statusKey = reviewWarning?.statusKey ?? (planState === void 0 && change !== void 0 && change.review?.canonical.state === "pass" ? "life.proposeReadyStatus" : "life.proposeStatus");
        if (change === void 0 && session.mode === "plan") statusKey = "life.proposeStatus";
        badgeKey = reviewWarning?.badgeKey ?? "life.badge.proposing";
        activeMark = reviewWarning?.mark ?? "active";
      } else if (stage === "review") {
        state = reviewWarning === void 0 ? "ready" : reviewWarning.mark === "bad" ? "findings" : reviewWarning.mark === "active" ? "reviewing" : "stale";
        statusKey = reviewWarning?.statusKey ?? "life.reviewStatus";
        badgeKey = reviewWarning?.badgeKey ?? "life.badge.awaitingPlanMerge";
        activeMark = reviewWarning?.mark ?? "active";
      } else if (stage === "apply") {
        if (delivery.planMerge !== "current") {
          state = "stale";
          statusKey = delivery.planMerge === "mismatch" ? "life.applyPlanChangedStatus" : "life.applyPlanUnverifiedStatus";
          badgeKey = delivery.planMerge === "mismatch" ? "life.badge.planChanged" : "life.badge.planUnverified";
          warningKeys = reviewWarning === void 0 ? [] : [reviewWarning.statusKey];
          activeMark = reviewWarning?.mark === "bad" ? "bad" : "warn";
        } else if (reviewWarning !== void 0) {
          state = reviewWarning.mark === "bad" ? "findings" : reviewWarning.mark === "active" ? "reviewing" : "stale";
          statusKey = "life.applyReviewNeededStatus";
          badgeKey = reviewWarning.badgeKey;
          warningKeys = [reviewWarning.statusKey];
          activeMark = reviewWarning.mark === "bad" ? "bad" : "warn";
        } else {
          state = done > 0 ? "implementation" : "ready";
          statusKey = done > 0 ? "life.applyingStatus" : "life.readyStatus";
          badgeKey = done > 0 ? "life.badge.applying" : "life.badge.ready";
        }
      } else if (stage === "verify") {
        state = integrationWarning === void 0 ? "verification" : integrationWarning.mark === "bad" ? "findings" : "stale";
        statusKey = "life.verifyStatus";
        badgeKey = integrationWarning?.badgeKey ?? "life.badge.awaitingImplementationMerge";
        warningKeys = technicalKeys;
        activeMark = integrationWarning?.mark ?? "active";
      } else if (stage === "complete") {
        state = "implementation";
        statusKey = "life.completeTasksStatus";
        badgeKey = "life.badge.tasksRemaining";
        warningKeys = technicalKeys;
      } else {
        if (archived && record.sync !== true) {
          state = "stale";
          statusKey = "life.syncPendingStatus";
          badgeKey = "life.badge.syncPending";
          activeMark = "warn";
        } else {
          state = "verification";
          statusKey = "life.archivePendingStatus";
          badgeKey = "life.badge.archivePending";
        }
        warningKeys = technicalKeys;
      }
      marks[stage] = activeMark;
      return {
        marks,
        state,
        statusKey,
        badgeKey,
        warningKeys,
        doneDone,
        showCounts,
        stage
      };
    }
    function lifeAdmissionSignature(snapshot) {
      const session = snapshot.session;
      const review = session.change?.review;
      return [
        review?.canonical.state ?? "",
        review?.overlay ?? "",
        review?.effective ?? "",
        session.integration?.state ?? "",
        String(session.change?.completedTasks ?? ""),
        String(session.change?.totalTasks ?? ""),
        session.archived ? "1" : "0",
        session.archivedChange ?? "",
        JSON.stringify(session.delivery ?? session.change?.delivery ?? null)
      ].join("|");
    }
    function OpenSpecLifeLine(props) {
      const { sessionId, t, handoff } = props;
      useSessionHold(sessionId);
      const sessionRef = (0, import_react.useRef)(sessionId);
      sessionRef.current = sessionId;
      const [snapshotState, setSnapshotState] = (0, import_react.useState)(void 0);
      const [error, setError] = (0, import_react.useState)(false);
      const lastAdmission = (0, import_react.useRef)(void 0);
      const loadSequence = (0, import_react.useRef)(0);
      const lifecycle = (0, import_react.useRef)(0);
      const publish = (originSession, next) => {
        if (sessionRef.current !== originSession) return;
        const signature = lifeAdmissionSignature(next);
        const previous = lastAdmission.current;
        lastAdmission.current = signature;
        if (previous !== void 0 && previous !== signature) {
          notifyAdmissionChanged(originSession, next.workspace);
        }
        setSnapshotState({ sessionId: originSession, value: next });
        setError(false);
      };
      (0, import_react.useEffect)(() => {
        let disposed = false;
        const generation = ++lifecycle.current;
        lastAdmission.current = void 0;
        loadSequence.current += 1;
        setSnapshotState(void 0);
        setError(false);
        const load = async () => {
          const seq = ++loadSequence.current;
          try {
            const next = await requestLifeLine(sessionId, true);
            if (disposed || lifecycle.current !== generation || seq !== loadSequence.current) return;
            publish(sessionId, next);
          } catch {
            if (!disposed && lifecycle.current === generation && seq === loadSequence.current) {
              setError(true);
            }
          }
        };
        void load();
        const timer = setInterval(() => {
          void load();
        }, 2500);
        return () => {
          disposed = true;
          lifecycle.current += 1;
          loadSequence.current += 1;
          clearInterval(timer);
        };
      }, [sessionId]);
      const snapshot = snapshotState?.sessionId === sessionId ? snapshotState.value : void 0;
      if (snapshot === void 0) return null;
      const session = snapshot.session;
      if (!session.specFlow) return null;
      const delivery = session.delivery ?? session.change?.delivery;
      const milestone = delivery === void 0 ? void 0 : milestoneLifeView(session, delivery);
      const state = milestone?.state ?? lifeState(session);
      const marks = milestone?.marks ?? lifeMarks(state);
      const change = session.change;
      const name = change?.name ?? session.archivedChange ?? session.binding?.change;
      const status = milestone?.statusKey ?? lifeStatusKey(state);
      const startReview = (originSession, originName) => {
        const prompt = reviewPrompt(originName);
        if (handoff?.startReview !== void 0) handoff.startReview(originSession, prompt);
        else handoff?.draft(originSession, prompt);
      };
      const act = (action) => {
        if (name === void 0) return;
        const originSession = sessionId;
        const originName = name;
        const originGeneration = lifecycle.current;
        const current = () => sessionRef.current === originSession && lifecycle.current === originGeneration;
        void requestReviewAction(sessionId, name, action).then(
          () => {
            if (!current()) return;
            if (action === "retry-review") startReview(originSession, originName);
            const seq = ++loadSequence.current;
            requestLifeLine(sessionId, true).then(
              (next) => {
                if (!current() || seq !== loadSequence.current) return;
                publish(originSession, next);
              },
              () => {
              }
            );
          },
          () => {
            if (current()) setError(true);
          }
        );
      };
      const open = (artifact) => {
        if (name === void 0) return;
        handoff?.open(
          session.archived || session.archivedChange !== void 0 ? archivedChangeAddress(name, artifact) : changeAddress(name, artifact)
        );
      };
      const repair = () => {
        if (name === void 0) return;
        handoff?.draft(sessionId, repairDraft("repair-findings", name));
      };
      const legacyBadgeKey = state === "reviewing" ? "review.reviewing" : state === "findings" ? "review.findingsState" : state === "stale" ? "review.stale" : state === "unavailable" || state === "draft" ? "review.unavailable" : state === "cancelled" ? "review.cancelled" : state === "ready" || state === "implementation" || state === "verification" ? "review.pass" : state === "complete" ? "life.phase.complete" : state === "archived" ? "life.phase.archive" : state === "pending" ? "review.pending" : "";
      const badgeKey = milestone?.badgeKey ?? legacyBadgeKey;
      const archivedSession = session.archived || session.archivedChange !== void 0;
      const canonical = change?.review?.canonical.state ?? "incomplete";
      const overlay = change?.review?.overlay;
      const reviewActionState = canonical === "pass" ? "pass" : overlay ?? canonical;
      const canOpenPlan = milestone === void 0 ? state === "ready" || state === "implementation" || state === "verification" || state === "complete" || state === "archived" : archivedSession || change !== void 0 && canonical === "pass";
      const canOpenTasks = milestone === void 0 ? state === "implementation" || state === "verification" : change !== void 0 && (milestone.stage === "apply" || milestone.stage === "verify" || milestone.stage === "complete" || milestone.stage === "archive");
      const actionButton = (label, handler, variant = "ghost") => /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
        "button",
        {
          type: "button",
          className: `dsh-openspec-lifeline-action dsh-openspec-lifeline-${variant}`,
          onClick: handler,
          children: label
        }
      );
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: `dsh-openspec-lifeline dsh-openspec-lifeline-${state}`, children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("style", { children: PANEL_CSS }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-openspec-lifeline-head", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-openspec-lifeline-brand", children: "\u25C7 OpenSpec" }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-openspec-lifeline-context", children: name ?? t(`life.phase.${session.mode === "explore" ? "explore" : "propose"}`) }),
          badgeKey === "" ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-openspec-lifeline-badge", children: t(badgeKey) })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dsh-openspec-lifeline-steps", children: LIFE_PHASES.map((phase) => /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
          "span",
          {
            className: `dsh-openspec-lifeline-step dsh-openspec-life-${marks[phase]}`,
            "data-state": marks[phase],
            children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-openspec-lifeline-mark", "aria-hidden": "true", children: marks[phase] === "done" ? "\u2713" : marks[phase] === "active" ? "\u25CF" : marks[phase] === "warn" || marks[phase] === "bad" ? "!" : "" }),
              t(`life.phase.${phase}`)
            ]
          },
          phase
        )) }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-openspec-lifeline-status", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("p", { children: [
            t(status),
            (milestone === void 0 ? state === "implementation" : milestone.showCounts) && change !== void 0 ? ` ${String(change.completedTasks)} / ${String(change.totalTasks)}` : "",
            milestone?.error === void 0 ? "" : ` ${milestone.error}`,
            milestone === void 0 || milestone.warningKeys.length === 0 ? "" : ` \xB7 ${milestone.warningKeys.map((key) => t(key)).join(" \xB7 ")}`,
            error ? " \xB7 connection unavailable" : ""
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dsh-openspec-lifeline-actions", children: milestone === void 0 ? [
            state === "reviewing" ? actionButton(t("review.cancel"), () => act("cancel-review")) : null,
            state === "findings" ? [
              actionButton(t("life.viewFindings"), () => open()),
              actionButton(t("review.repair"), repair, "primary")
            ] : null,
            state === "unavailable" || state === "draft" ? actionButton(t("review.draft"), () => act("discuss-draft"), "primary") : null,
            state === "pending" || state === "stale" || state === "unavailable" || state === "draft" || state === "cancelled" ? actionButton(
              state === "cancelled" ? t("life.restart") : t("review.retry"),
              () => act("retry-review")
            ) : null,
            state === "ready" || state === "implementation" || state === "verification" || state === "complete" || state === "archived" ? actionButton(t("life.openPlan"), () => open()) : null,
            state === "implementation" || state === "verification" ? actionButton(t("life.openTasks"), () => open("tasks")) : null
          ] : [
            !archivedSession && reviewActionState === "reviewing" ? actionButton(t("review.cancel"), () => act("cancel-review")) : null,
            !archivedSession && reviewActionState === "findings" ? [
              actionButton(t("life.viewFindings"), () => open()),
              actionButton(t("review.repair"), repair, "primary")
            ] : null,
            !archivedSession && (reviewActionState === "unavailable" || reviewActionState === "draft") ? actionButton(t("review.draft"), () => act("discuss-draft"), "primary") : null,
            !archivedSession && (reviewActionState === "pending" || reviewActionState === "stale" || reviewActionState === "unavailable" || reviewActionState === "draft" || reviewActionState === "cancelled") ? actionButton(
              reviewActionState === "cancelled" ? t("life.restart") : t("review.retry"),
              () => act("retry-review")
            ) : null,
            canOpenPlan ? actionButton(t("life.openPlan"), () => open()) : null,
            canOpenTasks ? actionButton(t("life.openTasks"), () => open("tasks")) : null
          ] })
        ] })
      ] });
    }
    var PANEL_CSS = `
    .dsh-openspec-panel {
      display: flex;
      flex-direction: column;
      gap: 12px;
      box-sizing: border-box;
      min-width: 0;
      min-height: 0;
      height: 100%;
      padding: 12px;
      overflow: hidden;
      color: var(--dsw-alias-label-primary);
    }
    .dsh-openspec-root-header {
      display: flex;
      flex-direction: column;
      gap: 8px;
      min-width: 0;
    }
    .dsh-openspec-detail-title {
      margin: 0;
      font: var(--dsw-font-m-18);
      overflow-wrap: anywhere;
    }
    .dsh-openspec-actions {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 8px;
      min-width: 0;
    }
    .dsh-openspec-segments {
      min-width: 0;
    }
    .dsh-openspec-missing-artifacts {
      margin: 0;
      font: var(--dsw-font-xxs-12);
      color: var(--dsw-alias-label-tertiary);
    }
    .dsh-openspec-scroll {
      display: flex;
      flex-direction: column;
      gap: 16px;
      flex: 1;
      min-width: 0;
      min-height: 0;
      overflow-x: hidden;
      overflow-y: auto;
    }
    .dsh-openspec-section {
      display: flex;
      flex-direction: column;
      gap: 8px;
      min-width: 0;
    }
    .dsh-openspec-group-label {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font: var(--dsw-font-xxxs-strong-11);
      letter-spacing: 0.04em;
      text-transform: uppercase;
      color: var(--dsw-alias-label-tertiary);
    }
    .dsh-openspec-refreshing {
      display: inline-flex;
      align-items: center;
      color: var(--dsw-alias-label-tertiary);
    }
    .dsh-openspec-spinner {
      display: inline-flex;
      flex: none;
      align-items: center;
      animation: dsh-openspec-spin 900ms linear infinite;
    }
    @keyframes dsh-openspec-spin {
      to {
        transform: rotate(360deg);
      }
    }
    .dsh-openspec-list {
      display: flex;
      flex-direction: column;
      gap: 8px;
      min-width: 0;
    }
    .dsh-openspec-card {
      display: flex;
      flex-direction: column;
      gap: 6px;
      box-sizing: border-box;
      width: 100%;
      min-width: 0;
      padding: 12px;
      border: 1px solid var(--dsw-alias-border-l2);
      border-radius: var(--dsw-radius-md);
      background: var(--dsw-alias-bg-layer-1);
      color: inherit;
      font: inherit;
      text-align: left;
      cursor: pointer;
      transition: background-color 120ms ease, border-color 120ms ease;
    }
    .dsh-openspec-card:hover {
      background: var(--dsw-alias-interactive-bg-hover);
    }
    .dsh-openspec-card-archived {
      opacity: 0.8;
    }
    .dsh-openspec-card-head {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 6px;
      min-width: 0;
    }
    .dsh-openspec-card-title {
      font: var(--dsw-font-s-strong-14);
      overflow-wrap: anywhere;
    }
    .dsh-openspec-card-count {
      margin-left: auto;
      font: var(--dsw-font-xxs-12);
      color: var(--dsw-alias-label-tertiary);
      white-space: nowrap;
    }
    .dsh-openspec-card-tail {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 6px;
      min-width: 0;
      margin-left: auto;
    }
    .dsh-openspec-card-tail .dsh-openspec-card-count {
      margin-left: 0;
    }
    .dsh-openspec-purpose {
      margin: 0;
      font: var(--dsw-font-xs-13);
      color: var(--dsw-alias-label-secondary);
      overflow-wrap: anywhere;
    }
    /* Cards clamp to three lines; detail headers keep the full purpose. */
    .dsh-openspec-purpose-clamp {
      display: -webkit-box;
      -webkit-box-orient: vertical;
      -webkit-line-clamp: 3;
      overflow: hidden;
    }
    .dsh-openspec-purpose-one {
      -webkit-line-clamp: 1;
    }
    .dsh-openspec-purpose-two {
      -webkit-line-clamp: 2;
    }
    .dsh-openspec-producer {
      max-width: 100%;
      min-width: 0;
      white-space: normal;
      overflow-wrap: anywhere;
    }
    .dsh-openspec-meta {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 6px;
      min-width: 0;
      font: var(--dsw-font-xxs-12);
      color: var(--dsw-alias-label-tertiary);
    }
    .dsh-openspec-tags {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      min-width: 0;
    }
    .dsh-openspec-card-labels {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 6px;
      min-width: 0;
      font: var(--dsw-font-xxs-12);
      color: var(--dsw-alias-label-tertiary);
    }
    .dsh-openspec-artifact-link {
      display: inline-flex;
      align-items: center;
      cursor: pointer;
    }
    .dsh-openspec-artifact-tag {
      gap: 4px;
    }
    .dsh-openspec-artifact-link:hover {
      filter: brightness(1.2);
    }
    .dsh-openspec-artifact-count {
      font: var(--dsw-font-xxs-12);
      color: var(--dsw-alias-label-tertiary);
      white-space: nowrap;
    }
    .dsh-openspec-progress {
      display: flex;
      flex-direction: column;
      gap: 4px;
      min-width: 0;
    }
    /* Two bars side by side; each label stays under its own track and wraps alone. */
    .dsh-openspec-card-progress {
      display: flex;
      flex-wrap: wrap;
      gap: 6px 12px;
      min-width: 0;
    }
    .dsh-openspec-card-progress .dsh-openspec-progress {
      flex: 1 1 120px;
    }
    .dsh-openspec-progress-row .dsh-openspec-progress {
      flex: 1 1 120px;
    }
    .dsh-openspec-progress-track {
      display: block;
      height: 4px;
      border-radius: var(--dsw-radius-sm);
      background: var(--dsw-alias-bg-module-platform);
      overflow: hidden;
    }
    .dsh-openspec-progress-fill {
      display: block;
      height: 100%;
      background: var(--dsw-alias-state-business-primary);
    }
    .dsh-openspec-progress-label {
      font: var(--dsw-font-xxs-12);
      color: var(--dsw-alias-label-tertiary);
    }
    .dsh-openspec-progress-row {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 8px;
      min-width: 0;
    }
    .dsh-openspec-change-row {
      display: grid;
      grid-template-columns: 72px minmax(0, 1fr);
      position: relative;
      box-sizing: border-box;
      width: 100%;
      min-width: 0;
      border: 1px solid var(--dsw-alias-border-l2);
      border-radius: var(--dsw-radius-md);
      background: var(--dsw-alias-bg-layer-1);
      color: inherit;
      cursor: pointer;
      overflow: hidden;
      transition: background-color 120ms ease, border-color 120ms ease;
    }
    .dsh-openspec-change-row:hover {
      background: var(--dsw-alias-interactive-bg-hover);
    }
    /* The numeric margin: one completion percentage per row, aligned down the list. */
    .dsh-openspec-change-gutter {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      min-width: 0;
      padding: 12px 8px;
      text-align: center;
    }
    .dsh-openspec-change-percent {
      display: inline-flex;
      align-items: center;
      font: var(--dsw-font-m-18);
      font-variant-numeric: tabular-nums;
      line-height: 1;
      color: var(--dsw-alias-state-business-primary);
      white-space: nowrap;
    }
    .dsh-openspec-change-percent[data-state='empty'] {
      color: var(--dsw-alias-label-tertiary);
    }
    .dsh-openspec-change-percent[data-state='complete'] {
      color: var(--dsw-alias-state-success-primary);
    }
    .dsh-openspec-visually-hidden {
      position: absolute;
      width: 1px;
      height: 1px;
      margin: -1px;
      padding: 0;
      border: 0;
      overflow: hidden;
      clip: rect(0 0 0 0);
      clip-path: inset(50%);
      white-space: nowrap;
    }
    .dsh-openspec-change-body {
      display: flex;
      flex-direction: column;
      gap: 6px;
      min-width: 0;
      padding: 12px;
      border-left: 1px solid var(--dsw-alias-border-l1);
    }
    .dsh-openspec-change-facts {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 2px 12px;
      min-width: 0;
      font: var(--dsw-font-xxs-12);
      font-variant-numeric: tabular-nums;
      color: var(--dsw-alias-label-tertiary);
    }
    /* The planning repair is one text action beside its note. */
    .dsh-openspec-change-repair-action {
      padding: 0 5px;
      border: 0;
      border-radius: var(--dsw-radius-sm);
      background: none;
      color: var(--dsw-alias-state-warn-label);
      font: inherit;
      cursor: pointer;
    }
    .dsh-openspec-change-repair-action:hover {
      background: var(--dsw-alias-interactive-bg-hover);
      color: var(--dsw-alias-label-primary);
    }
    /* Artifact entries and actions share one navigation row. */
    .dsh-openspec-change-nav {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 2px;
      min-width: 0;
    }
    .dsh-openspec-change-nav-item {
      box-sizing: border-box;
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 0 5px;
      border: 0;
      border-radius: var(--dsw-radius-sm);
      background: none;
      color: var(--dsw-alias-label-tertiary);
      font: var(--dsw-font-xxs-12);
      white-space: nowrap;
      cursor: pointer;
    }
    .dsh-openspec-change-nav-item:hover {
      background: var(--dsw-alias-interactive-bg-hover);
      color: var(--dsw-alias-label-primary);
    }
    .dsh-openspec-change-actions {
      display: flex;
      align-items: center;
      gap: 4px;
      margin-left: auto;
      min-width: 0;
    }
    .dsh-openspec-change-body .dsh-openspec-action-refusal {
      flex: none;
    }
    .dsh-openspec-action-refusal {
      flex: 1 1 160px;
      min-width: 0;
      margin: 0;
      font: var(--dsw-font-xxs-12);
      color: var(--dsw-alias-state-error-primary);
      overflow-wrap: anywhere;
    }
    .dsh-openspec-commit {
      display: inline-flex;
      align-items: center;
      /* The date is a peer fact: two 8px tag paddings plus the tag row's 10px gap. */
      gap: 26px;
      min-width: 0;
      font: var(--dsw-font-xxs-12);
    }
    .dsh-openspec-commit-ref {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      min-width: 0;
    }
    .dsh-openspec-commit-ref > span,
    .dsh-openspec-commit-ref > a {
      overflow-wrap: anywhere;
    }
    .dsh-openspec-commit-link {
      color: inherit;
      text-decoration: none;
    }
    .dsh-openspec-commit-link:hover {
      text-decoration: underline;
    }
    .dsh-openspec-state {
      display: flex;
      align-items: center;
      gap: 8px;
      margin: 0;
      padding: 12px;
      color: var(--dsw-alias-label-tertiary);
      font: var(--dsw-font-xs-13);
    }
    .dsh-openspec-error {
      display: flex;
      align-items: flex-start;
      flex-wrap: wrap;
      gap: 8px;
      padding: 12px;
      border: 1px solid var(--dsw-alias-border-l2);
      border-radius: var(--dsw-radius-md);
      background: var(--dsw-alias-bg-layer-1);
      color: var(--dsw-alias-state-error-primary);
    }
    .dsh-openspec-error p {
      flex: 1 1 160px;
      margin: 0;
      color: var(--dsw-alias-label-primary);
      font: var(--dsw-font-xs-13);
    }
    .dsh-openspec-diagnostics {
      display: flex;
      flex-direction: column;
      gap: 6px;
      min-width: 0;
    }
    .dsh-openspec-diagnostics-line {
      margin: 0;
      color: var(--dsw-alias-label-tertiary);
      font: var(--dsw-font-xxs-12);
      overflow-wrap: anywhere;
    }
    .dsh-openspec-empty-title {
      margin: 0;
      font: var(--dsw-font-s-strong-14);
    }
    .dsh-openspec-action-card {
      display: flex;
      flex-direction: column;
      flex: 1 1 160px;
      gap: 4px;
      box-sizing: border-box;
      min-width: 0;
      padding: 12px;
      border: 1px solid var(--dsw-alias-border-l2);
      border-radius: var(--dsw-radius-md);
      background: var(--dsw-alias-bg-layer-1);
      color: inherit;
      font: inherit;
      text-align: left;
      cursor: pointer;
      transition: background-color 120ms ease, border-color 120ms ease;
    }
    .dsh-openspec-action-card:hover {
      background: var(--dsw-alias-interactive-bg-hover);
    }
    .dsh-openspec-action-head {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .dsh-openspec-action-title {
      font: var(--dsw-font-s-strong-14);
    }
    .dsh-openspec-action-body {
      font: var(--dsw-font-xs-13);
      color: var(--dsw-alias-label-secondary);
    }
    .dsh-openspec-filter {
      display: flex;
      flex-direction: column;
      gap: 4px;
      min-width: 0;
    }
    .dsh-openspec-filter-row {
      display: flex;
      align-items: flex-end;
      gap: 8px;
      min-width: 0;
    }
    .dsh-openspec-filter-row .dsh-openspec-filter {
      flex: 1;
    }
    .dsh-openspec-filter-label {
      font: var(--dsw-font-xxs-12);
      color: var(--dsw-alias-label-tertiary);
    }
    .dsh-openspec-detail-header {
      display: flex;
      flex-direction: column;
      gap: 8px;
      min-width: 0;
    }
    .dsh-openspec-body {
      box-sizing: border-box;
      min-width: 0;
      padding: 12px;
      border: 1px solid var(--dsw-alias-border-l2);
      border-radius: var(--dsw-radius-md);
      background: var(--dsw-alias-bg-layer-1);
      overflow-x: auto;
    }
    .dsh-openspec-deltas {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 6px;
      min-width: 0;
    }
    .dsh-openspec-delta-head {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 8px;
      min-width: 0;
    }
    .dsh-openspec-rename {
      margin: 0;
      font: var(--dsw-font-xs-13);
      color: var(--dsw-alias-label-secondary);
      overflow-wrap: anywhere;
    }
    .dsh-openspec-requirement {
      display: flex;
      flex-direction: column;
      gap: 8px;
      box-sizing: border-box;
      min-width: 0;
      padding: 12px;
      border: 1px solid var(--dsw-alias-border-l2);
      border-radius: var(--dsw-radius-md);
      background: var(--dsw-alias-bg-layer-1);
    }
    .dsh-openspec-requirement-title {
      margin: 0;
      font: var(--dsw-font-s-strong-14);
      overflow-wrap: anywhere;
    }
    .dsh-openspec-requirement-text {
      margin: 0;
      font: var(--dsw-font-xs-13);
      color: var(--dsw-alias-label-secondary);
      overflow-wrap: anywhere;
    }
    .dsh-openspec-keyword {
      color: var(--dsw-alias-state-business-primary);
    }
    .dsh-openspec-code {
      font: var(--dsw-font-markdown-code);
      padding: 0 4px;
      border-radius: var(--dsw-radius-sm);
      background: var(--dsw-alias-bg-module-platform);
    }
    .dsh-openspec-scenario {
      display: flex;
      flex-direction: column;
      gap: 4px;
      padding: 4px 0 4px 8px;
      border-left: 2px solid var(--dsw-alias-state-business-primary);
    }
    .dsh-openspec-scenario-name {
      font: var(--dsw-font-xxs-12);
      color: var(--dsw-alias-label-secondary);
    }
    .dsh-openspec-step {
      display: flex;
      align-items: baseline;
      gap: 6px;
      font: var(--dsw-font-xs-13);
      color: var(--dsw-alias-label-secondary);
      overflow-wrap: anywhere;
    }
    .dsh-openspec-step-tag {
      flex: none;
      font: var(--dsw-font-xxxs-strong-11);
      letter-spacing: 0.04em;
      color: var(--dsw-alias-label-tertiary);
    }
    .dsh-openspec-task-group {
      display: flex;
      flex-direction: column;
      gap: 6px;
      min-width: 0;
    }
    .dsh-openspec-task-group-head {
      display: flex;
      align-items: baseline;
      flex-wrap: wrap;
      gap: 6px;
    }
    .dsh-openspec-task {
      display: flex;
      align-items: flex-start;
      gap: 6px;
      font: var(--dsw-font-xs-13);
      overflow-wrap: anywhere;
    }
    .dsh-openspec-task-dot {
      margin-top: 2px;
    }
    .dsh-openspec-task-done {
      color: var(--dsw-alias-label-tertiary);
    }
    .dsh-openspec-history-row {
      display: flex;
      align-items: baseline;
      flex-wrap: wrap;
      gap: 8px;
      box-sizing: border-box;
      width: 100%;
      min-width: 0;
      padding: 8px 12px;
      border: 1px solid var(--dsw-alias-border-l2);
      border-radius: var(--dsw-radius-md);
      background: var(--dsw-alias-bg-layer-1);
      color: inherit;
      font: inherit;
      text-align: left;
      cursor: pointer;
      transition: background-color 120ms ease;
    }
    .dsh-openspec-history-row:hover {
      background: var(--dsw-alias-interactive-bg-hover);
    }
    .dsh-openspec-history-date {
      flex: none;
      min-width: 84px;
      font: var(--dsw-font-xxs-12);
      color: var(--dsw-alias-label-tertiary);
    }
    .dsh-openspec-reviewers-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
      gap: 12px;
    }
    .dsh-openspec-reviewers-field {
      display: flex;
      flex-direction: column;
      gap: 5px;
      min-width: 0;
      font: var(--dsw-font-xs-13);
    }
    .dsh-openspec-reviewers-field > span {
      color: var(--dsw-alias-label-primary);
      font: var(--dsw-font-xxs-strong-12);
    }
    .dsh-openspec-reviewers-field select {
      box-sizing: border-box;
      width: 100%;
      min-height: 32px;
      padding: 5px 8px;
      border: 1px solid var(--dsw-alias-border-l2);
      border-radius: var(--dsw-radius-sm);
      background: var(--dsw-alias-bg-base);
      color: var(--dsw-alias-label-primary);
      font: inherit;
    }
    .dsh-openspec-reviewers-field select:disabled {
      opacity: .6;
    }
    .dsh-openspec-reviewers-field small {
      color: var(--dsw-alias-label-tertiary);
      font: var(--dsw-font-xxs-12);
    }
    .dsh-openspec-reviewers-actions {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .dsh-openspec-reviewers-facts {
      display: flex;
      flex-direction: column;
      gap: 4px;
      margin: 0;
      padding-left: 18px;
      color: var(--dsw-alias-label-secondary);
      font: var(--dsw-font-xs-13);
    }
    .dsh-openspec-reviewers-unavailable {
      display: flex;
      align-items: flex-start;
      gap: 8px;
      flex-wrap: wrap;
    }
    .dsh-openspec-rulebook {
      display: flex;
      flex-direction: column;
      gap: 16px;
      min-width: 0;
    }
    .dsh-openspec-rulebook-header {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 12px;
    }
    .dsh-openspec-rulebook-header h3 {
      margin: 0 0 4px;
      font: var(--dsw-font-s-strong-14);
    }
    .dsh-openspec-rulebook-header p {
      margin: 0;
      color: var(--dsw-alias-label-tertiary);
      font: var(--dsw-font-xs-13);
    }
    .dsh-openspec-rule-card {
      display: flex;
      flex-direction: column;
      gap: 8px;
      box-sizing: border-box;
      min-width: 0;
      padding: 14px;
      border: 1px solid var(--dsw-alias-border-l2);
      border-radius: var(--dsw-radius-md);
      background: var(--dsw-alias-bg-layer-1);
    }
    .dsh-openspec-rule-card h4 {
      margin: 0;
      font: var(--dsw-font-s-strong-14);
    }
    .dsh-openspec-rule-card h5 {
      margin: 4px 0 0;
      color: var(--dsw-alias-label-secondary);
      font: var(--dsw-font-xxs-strong-12);
    }
    .dsh-openspec-rule-card-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 8px;
    }
    .dsh-openspec-rule-badge {
      display: inline-flex;
      align-items: center;
      padding: 2px 8px;
      border: 1px solid var(--dsw-alias-border-l2);
      border-radius: 999px;
      color: var(--dsw-alias-label-secondary);
      font: var(--dsw-font-xxxs-strong-11);
    }
    .dsh-openspec-rule-badge[data-custom='true'] {
      border-color: var(--dsw-alias-state-business-primary);
      color: var(--dsw-alias-state-business-primary);
    }
    .dsh-openspec-rule-facts {
      display: grid;
      grid-template-columns: minmax(120px, max-content) minmax(0, 1fr);
      gap: 4px 12px;
      margin: 0;
      font: var(--dsw-font-xs-13);
    }
    .dsh-openspec-rule-facts dt {
      color: var(--dsw-alias-label-tertiary);
    }
    .dsh-openspec-rule-facts dd {
      min-width: 0;
      margin: 0;
      overflow-wrap: anywhere;
    }
    .dsh-openspec-rule-code {
      box-sizing: border-box;
      max-height: 420px;
      margin: 0;
      padding: 12px;
      overflow: auto;
      border: 1px solid var(--dsw-alias-border-l1);
      border-radius: var(--dsw-radius-sm);
      background: var(--dsw-alias-bg-module-platform);
      color: var(--dsw-alias-label-primary);
      font: var(--dsw-font-markdown-code);
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
    .dsh-openspec-rule-text {
      margin: 0;
      color: var(--dsw-alias-label-secondary);
      font: var(--dsw-font-xs-13);
    }
    .dsh-openspec-rule-notes {
      display: flex;
      flex-direction: column;
      gap: 4px;
      margin: 0;
      padding-left: 18px;
      color: var(--dsw-alias-label-secondary);
      font: var(--dsw-font-xs-13);
    }
    @media (max-width: 600px) {
      .dsh-openspec-rule-facts {
        grid-template-columns: minmax(0, 1fr);
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .dsh-openspec-card,
      .dsh-openspec-change-row,
      .dsh-openspec-action-card,
      .dsh-openspec-history-row {
        transition: none;
      }
      .dsh-openspec-spinner {
        animation: none;
      }
    }
    .dsh-openspec-gate {
      display: flex;
      flex-direction: column;
      gap: 8px;
      padding: 12px;
      border: 1px solid var(--dsw-alias-border-l2);
      border-radius: var(--dsw-radius-md);
      background: var(--dsw-alias-bg-layer-1);
    }
    .dsh-openspec-gate-head,
    .dsh-openspec-lifeline-head,
    .dsh-openspec-lifeline-status {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      min-width: 0;
    }
    .dsh-openspec-gate-head h3 {
      margin: 0;
      font: var(--dsw-font-m-14);
    }
    .dsh-openspec-gate-steps {
      display: flex;
      flex-direction: column;
      gap: 4px;
      margin: 0;
      padding-left: 18px;
      color: var(--dsw-alias-label-secondary);
    }
    .dsh-openspec-gate-copy {
      margin: 0;
      color: var(--dsw-alias-label-secondary);
    }
    .dsh-openspec-gate-findings p {
      margin: 4px 0 0;
    }
    .dsh-openspec-gate-actions,
    .dsh-openspec-lifeline-actions {
      display: flex;
      gap: 6px;
      flex-wrap: wrap;
      align-items: center;
    }
    .dsh-openspec-locked {
      padding: 16px 12px;
      border: 1px dashed var(--dsw-alias-border-l2);
      border-radius: var(--dsw-radius-md);
    }
    .dsh-openspec-lifeline {
      position: relative;
      isolation: isolate;
      display: flex;
      flex-direction: column;
      gap: 6px;
      box-sizing: border-box;
      width: calc(100% - 2 * var(--dsh-composer-side-clearance) - 4 * var(--dsh-composer-dock-inset));
      max-width: calc(var(--dsh-composer-card-max-width) - 4 * var(--dsh-composer-dock-inset));
      margin: 0 auto;
      padding: 8px 12px;
      border: 0;
      --dsw-elevation-stroke-color: var(--dsw-alias-border-l1);
      border-radius: var(--dsw-radius-md);
      box-shadow: var(--dsw-elevation-panel);
      color: var(--dsw-alias-label-primary);
      font-size: 13px;
      line-height: 20px;
    }
    .dsh-openspec-lifeline::before {
      position: absolute;
      z-index: -1;
      inset: 0;
      border-radius: inherit;
      background: var(--dsw-specific-menu);
      backdrop-filter: var(--dsw-menu-backdrop-filter);
      content: '';
      pointer-events: none;
    }
    .dsh-openspec-lifeline-brand {
      font-weight: 500;
    }
    .dsh-openspec-lifeline-context {
      flex: 1;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      color: var(--dsw-alias-label-secondary);
    }
    .dsh-openspec-lifeline-badge {
      padding: 1px 6px;
      border-radius: 999px;
      background: var(--dsw-alias-bg-module-platform);
      color: var(--dsw-alias-label-secondary);
    }
    .dsh-openspec-lifeline-ready .dsh-openspec-lifeline-badge,
    .dsh-openspec-lifeline-implementation .dsh-openspec-lifeline-badge,
    .dsh-openspec-lifeline-verification .dsh-openspec-lifeline-badge,
    .dsh-openspec-lifeline-done .dsh-openspec-lifeline-badge {
      color: var(--dsw-alias-state-success-primary);
    }
    .dsh-openspec-lifeline-findings .dsh-openspec-lifeline-badge {
      color: var(--dsw-alias-state-error-primary);
    }
    .dsh-openspec-lifeline-pending .dsh-openspec-lifeline-badge,
    .dsh-openspec-lifeline-stale .dsh-openspec-lifeline-badge,
    .dsh-openspec-lifeline-unavailable .dsh-openspec-lifeline-badge,
    .dsh-openspec-lifeline-draft .dsh-openspec-lifeline-badge,
    .dsh-openspec-lifeline-cancelled .dsh-openspec-lifeline-badge {
      color: var(--dsw-alias-state-warn-primary);
    }
    .dsh-openspec-lifeline-reviewing .dsh-openspec-lifeline-badge {
      color: var(--dsw-alias-state-business-primary);
    }
    .dsh-openspec-lifeline-steps {
      display: flex;
      flex-wrap: wrap;
      gap: 4px 10px;
      align-items: center;
    }
    .dsh-openspec-lifeline-step {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      color: var(--dsw-alias-label-tertiary);
    }
    .dsh-openspec-life-done {
      color: var(--dsw-alias-state-success-primary);
    }
    .dsh-openspec-life-active {
      color: var(--dsw-alias-label-primary);
      font-weight: 600;
    }
    .dsh-openspec-life-warn {
      color: var(--dsw-alias-state-warn-primary);
      font-weight: 600;
    }
    .dsh-openspec-life-bad {
      color: var(--dsw-alias-state-error-primary);
      font-weight: 600;
    }
    .dsh-openspec-lifeline-status p {
      margin: 0;
      flex: 1;
      min-width: 160px;
      color: var(--dsw-alias-label-secondary);
    }
    .dsh-openspec-lifeline-action {
      padding: 2px 8px;
      border: 1px solid var(--dsw-alias-border-l2);
      border-radius: var(--dsw-radius-sm);
      background: transparent;
      color: var(--dsw-alias-label-primary);
      cursor: pointer;
      font: inherit;
    }
    .dsh-openspec-lifeline-primary {
      background: var(--dsw-alias-button-primary-fill);
      color: var(--dsw-alias-label-primary-foreground);
    }
    @media (hover: hover) {
      .dsh-openspec-lifeline-primary:hover {
        background: var(--dsw-alias-button-primary-hover);
      }
    }
    `;
    return module.exports;
  },
});
