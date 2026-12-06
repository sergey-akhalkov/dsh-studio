window.__ModuleLoader__.load({
  id: "@dsh-studio/plugin-observability",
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

    // packages/plugin-observability/src/client/index.tsx
    var index_exports = {};
    __export(index_exports, {
      ActivityPanel: () => ActivityPanel,
      BaselineStrip: () => BaselineStrip,
      BlindSpots: () => BlindSpots,
      DataQualityStrip: () => DataQualityStrip,
      DataSufficiency: () => DataSufficiency,
      EN: () => EN,
      EPISODE_TABLE_LIMIT: () => EPISODE_TABLE_LIMIT,
      ERRORS_PANEL_ID: () => ERRORS_PANEL_ID,
      EpisodeDetail: () => EpisodeDetail,
      ErrorsDetail: () => ErrorsDetail,
      ErrorsVerdict: () => ErrorsVerdict,
      ErrorsView: () => ErrorsView,
      FindingsStrip: () => FindingsStrip,
      GroupActionBar: () => GroupActionBar,
      GroupRow: () => GroupRow,
      HypothesesView: () => HypothesesView,
      KpiStrip: () => KpiStrip,
      MAX_FIX_ENTRY_CHARS: () => MAX_FIX_ENTRY_CHARS,
      MAX_FIX_PROMPT_CHARS: () => MAX_FIX_PROMPT_CHARS,
      MAX_FIX_PROMPT_ENTRIES: () => MAX_FIX_PROMPT_ENTRIES,
      MIN_EPISODES: () => MIN_EPISODES,
      OCCURRENCE_BUCKETS: () => OCCURRENCE_BUCKETS,
      ObservabilityPanel: () => ObservabilityPanel,
      ObservabilityView: () => ObservabilityView,
      OccurrenceBlock: () => OccurrenceBlock,
      OccurrenceStrip: () => OccurrenceStrip,
      OutcomeTiles: () => OutcomeTiles,
      OverviewView: () => OverviewView,
      PLUGINS_PANEL_ID: () => PLUGINS_PANEL_ID,
      PlanPanel: () => PlanPanel,
      PluginDetail: () => PluginDetail,
      PluginStatusPill: () => PluginStatusPill,
      PluginTable: () => PluginTable,
      PluginsVerdict: () => PluginsVerdict,
      PluginsView: () => PluginsView,
      ProcessPanel: () => ProcessPanel,
      ProcessSummaryTable: () => ProcessSummaryTable,
      ProcessTimeline: () => ProcessTimeline,
      READINESS_KEYS: () => READINESS_KEYS,
      REPORT_PATH: () => REPORT_PATH,
      RangeSelector: () => RangeSelector,
      RangeSeries: () => RangeSeries,
      SEVERITY_KEYS: () => SEVERITY_KEYS,
      SEVERITY_ORDER: () => SEVERITY_ORDER,
      SUB_VIEWS: () => SUB_VIEWS,
      ScorecardCard: () => ScorecardCard,
      ScorecardList: () => ScorecardList,
      SessionTimeline: () => SessionTimeline,
      SignalsPanel: () => SignalsPanel,
      SubViewTabs: () => SubViewTabs,
      TabBar: () => TabBar,
      TasksView: () => TasksView,
      TokenMix: () => TokenMix,
      ToolsPanel: () => ToolsPanel,
      TraceList: () => TraceList,
      WindowLine: () => WindowLine,
      apply: () => apply,
      categoryBand: () => categoryBand,
      chartWidth: () => chartWidth,
      copyText: () => copyText,
      counted: () => counted,
      durationText: () => durationText,
      failureCopyText: () => failureCopyText,
      failureFacts: () => failureFacts,
      failureFixPrompt: () => failureFixPrompt,
      failureOf: () => failureOf,
      formatAge: () => formatAge,
      formatClock: () => formatClock,
      formatTime: () => formatTime,
      groupCopyText: () => groupCopyText,
      groupOwner: () => groupOwner,
      groupTitle: () => groupTitle,
      hypothesisCopyText: () => hypothesisCopyText,
      inject: () => inject,
      reportUrl: () => reportUrl,
      scorecardStatus: () => scorecardStatus,
      sessionLabel: () => sessionLabel,
      severityLabel: () => severityLabel,
      sufficiency: () => sufficiency,
      timeScale: () => timeScale,
      traceEventText: () => traceEventText,
      useChartWidth: () => useChartWidth,
      visibleEpisodes: () => visibleEpisodes
    });
    module.exports = __toCommonJS(index_exports);
    var import_react4 = require("react");

    // packages/plugin-observability/src/client/detail.tsx
    var import_react = require("react");
    var import_jsx_runtime = require("react/jsx-runtime");
    var PLUGINS_PANEL_ID = "dsh-obs-panel-plugins";
    var ERRORS_PANEL_ID = "dsh-obs-panel-errors";
    var SEVERITY_ORDER = [
      "turn failure",
      "turn cut",
      "tool failure"
    ];
    var SEVERITY_KEYS = {
      "turn failure": "severity.turnFailure",
      "turn cut": "severity.turnCut",
      "tool failure": "severity.toolFailure"
    };
    var READINESS_KEYS = {
      mounted: "readiness.mounted",
      "not mounted": "readiness.notMounted",
      "readiness unknown": "readiness.unknown"
    };
    function severityLabel(severity, t) {
      return t(SEVERITY_KEYS[severity]);
    }
    var MAX_FIX_PROMPT_CHARS = 1200;
    var MAX_FIX_PROMPT_ENTRIES = 10;
    var MAX_FIX_ENTRY_CHARS = 300;
    function formatTime(time) {
      return new Date(time).toLocaleString();
    }
    function formatClock(time) {
      const date = new Date(time);
      const two = (value) => String(value).padStart(2, "0");
      const ms = String(date.getMilliseconds()).padStart(3, "0");
      return `${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}.${ms}`;
    }
    function formatAge(time, now, t) {
      const diff = Math.max(0, now - time);
      if (diff < 6e4) return t("time.now");
      if (diff < 36e5) return `${String(Math.floor(diff / 6e4))}${t("time.minute")}`;
      if (diff < 864e5) return `${String(Math.floor(diff / 36e5))}${t("time.hour")}`;
      return `${String(Math.floor(diff / 864e5))}${t("time.day")}`;
    }
    function counted(count, one, many = `${one}s`) {
      return `${String(count)} ${count === 1 ? one : many}`;
    }
    function chartWidth(entryWidth, fallback) {
      return entryWidth !== void 0 && Number.isFinite(entryWidth) && entryWidth > 0 ? entryWidth : fallback;
    }
    function useChartWidth(fallback = 640) {
      const [node, setNode] = (0, import_react.useState)(null);
      const [width, setWidth] = (0, import_react.useState)(fallback);
      (0, import_react.useEffect)(() => {
        if (node === null || typeof ResizeObserver === "undefined") return void 0;
        const observer = new ResizeObserver((entries) => {
          setWidth(chartWidth(entries[0]?.contentRect.width, fallback));
        });
        observer.observe(node);
        return () => observer.disconnect();
      }, [node, fallback]);
      return { ref: setNode, width };
    }
    function timeScale(from, to, width) {
      if (from === to || width <= 0) return () => 0;
      return (time) => Math.max(0, Math.min(width, (time - from) / (to - from) * width));
    }
    function categoryBand(count, width, maxBarWidth) {
      if (count <= 0 || width <= 0) return { band: 0, bar: 0, offset: 0 };
      const band = width / count;
      const bar = Math.min(maxBarWidth, band * 0.62);
      return { band, bar, offset: (band - bar) / 2 };
    }
    function sessionLabel(sessionId, sessionTitle) {
      return sessionTitle ?? sessionId.slice(0, 8);
    }
    function sessionName(failure) {
      return sessionLabel(failure.sessionId, failure.sessionTitle);
    }
    function failureFacts(failure, t) {
      const facts = [formatTime(failure.time), t(SEVERITY_KEYS[failure.severity])];
      facts.push(sessionName(failure));
      if (failure.turn !== void 0) facts.push(`${t("detail.turn")} ${String(failure.turn)}`);
      if (failure.step !== void 0) facts.push(`${t("detail.step")} ${String(failure.step)}`);
      if (failure.tool !== void 0) facts.push(failure.tool);
      const identity = [failure.errorName, failure.errorCode].filter((value) => value !== void 0).join("/");
      if (identity !== "") facts.push(identity);
      if (failure.recovered) facts.push(t("entry.recovered"));
      return facts;
    }
    function failureCopyText(failures, t) {
      return failures.map((failure) => failureFacts(failure, t).join(" \xB7 ")).join("\n");
    }
    function fixEntry(failure, t) {
      const locator = `${t("fix.event")} ${String(failure.seq)} \xB7 session ${failure.sessionId}`;
      const text = `- ${locator} \xB7 ${failureFacts(failure, t).join(" \xB7 ")}`;
      if (text.length <= MAX_FIX_ENTRY_CHARS) return text;
      return `${text.slice(0, MAX_FIX_ENTRY_CHARS - 1)}\u2026`;
    }
    function failureFixPrompt(failures, t) {
      const assemble = (shown2) => {
        const lines = [t("fix.head")];
        for (const failure of shown2) lines.push(fixEntry(failure, t));
        if (failures.length > shown2.length) {
          lines.push(`- ${String(failures.length - shown2.length)} ${t("fix.omitted")}`);
        }
        lines.push(t("fix.instructions"));
        return lines.join("\n");
      };
      let shown = failures.slice(0, MAX_FIX_PROMPT_ENTRIES);
      let text = assemble(shown);
      while (text.length > MAX_FIX_PROMPT_CHARS && shown.length > 1) {
        shown = shown.slice(0, -1);
        text = assemble(shown);
      }
      if (text.length <= MAX_FIX_PROMPT_CHARS) return text;
      const boundary = MAX_FIX_PROMPT_CHARS - t("fix.truncated").length - 1;
      return `${text.slice(0, Math.max(0, boundary))}\u2026${t("fix.truncated")}`;
    }
    function copyText(text) {
      const clipboard = typeof navigator === "undefined" ? void 0 : navigator.clipboard;
      if (clipboard === void 0) return;
      void clipboard.writeText(text).catch(() => {
      });
    }
    function failureOf(group) {
      const latest = group.latest;
      return {
        seq: latest.seq,
        time: latest.time,
        sessionId: latest.sessionId,
        ...latest.sessionTitle === void 0 ? {} : { sessionTitle: latest.sessionTitle },
        severity: group.severity,
        recovered: latest.recovered,
        ...latest.turn === void 0 ? {} : { turn: latest.turn },
        ...latest.step === void 0 ? {} : { step: latest.step },
        ...latest.tool === void 0 ? {} : { tool: latest.tool },
        ...latest.callId === void 0 ? {} : { callId: latest.callId },
        ...group.errorName === void 0 ? {} : { errorName: group.errorName },
        ...group.errorCode === void 0 ? {} : { errorCode: group.errorCode }
      };
    }
    function groupTitle(group, t) {
      const identity = [group.errorName, group.errorCode].filter((value) => value !== void 0).join(" \xB7 ");
      return identity === "" ? t(SEVERITY_KEYS[group.severity]) : identity;
    }
    function groupOwner(group, t) {
      return group.ownerLabel ?? t("owner.unowned");
    }
    function durationText(durationMs) {
      if (durationMs === void 0) return "\u2014";
      if (durationMs < 1e3) return `${String(durationMs)}ms`;
      return `${(durationMs / 1e3).toFixed(1)}s`;
    }
    function traceEventText(event, t) {
      if (event.eventType === "tool/call") {
        return `tool/call ${event.tool ?? ""}`.trim();
      }
      if (event.eventType === "tool/result") {
        if (event.outcome === "failed") {
          const identity = [event.errorName, event.errorCode].filter((value) => value !== void 0).join(" \xB7 ");
          return `tool/result ${identity === "" ? "" : identity} \u2014 ${t("trace.failed")}`.trim();
        }
        return `tool/result ${event.tool ?? ""} \u2014 ${t("trace.completed")}`.trim();
      }
      if (event.eventType === "turn/end") {
        if (event.turnEnd === "max-tokens" || event.turnEnd === "interrupted") {
          return `turn/end \u2014 ${event.turnEnd}`;
        }
        return event.outcome === "failed" ? `turn/end \u2014 ${t("trace.failed")}` : `turn/end \u2014 ${event.turnEnd ?? t("trace.completed")}`;
      }
      if (event.eventType === "step/start") {
        return `step/start${event.turn === void 0 ? "" : ` \xB7 ${t("detail.turn")} ${String(event.turn)}`}${event.step === void 0 ? "" : ` \xB7 ${t("detail.step")} ${String(event.step)}`}`;
      }
      if (event.eventType === "command/run") return `command/run ${event.command ?? ""}`.trim();
      return event.eventType;
    }
    function TraceList({
      events,
      t
    }) {
      if (events.length === 0) return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-obs-muted", children: t("detail.traceEmpty") });
      return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("ol", { className: "dsh-obs-trace", "aria-label": t("detail.trace"), children: events.map((event) => /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
        "li",
        {
          ...event.failed === true ? { "data-fail": "true" } : {},
          ...event.ok === true ? { "data-ok": "true" } : {},
          children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-obs-trace-time", children: formatClock(event.time) }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-obs-trace-event", children: traceEventText(event, t) })
          ]
        },
        `${String(event.time)}:${event.eventType}:${event.callId ?? ""}`
      )) });
    }
    function OccurrenceBlock({
      group,
      t,
      hideMessage = false
    }) {
      const latest = group.latest;
      const toolFailure = group.severity === "tool failure";
      const cut = group.severity === "turn cut";
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-obs-occ", children: [
        latest.message === void 0 || hideMessage ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-obs-msg", children: latest.message }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("dl", { className: "dsh-obs-facts", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: t("detail.session") }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("dd", { children: [
              sessionLabel(latest.sessionId, latest.sessionTitle),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("br", {}),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-obs-muted", children: latest.sessionId.slice(0, 8) })
            ] })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: t("detail.turnStep") }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("dd", { children: [
              latest.turn === void 0 ? "\u2014" : String(latest.turn),
              latest.step === void 0 ? "" : ` / ${String(latest.step)}`
            ] })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: toolFailure ? t("detail.tool") : t("detail.source") }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dd", { children: toolFailure ? latest.tool ?? t("detail.unknownTool") : "turn/end" })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: t("detail.call") }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dd", { children: latest.callId ?? "\u2014" })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: t("detail.duration") }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dd", { children: durationText(latest.durationMs) })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: t("detail.recovered") }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dd", { children: latest.recovered ? t("detail.recoveredYes") : t("detail.recoveredNo") })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: t("detail.owner") }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dd", { children: groupOwner(group, t) })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: t("detail.stack") }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dd", { className: "dsh-obs-muted", children: t("detail.stackNotRecorded") })
          ] })
        ] }),
        latest.argumentsExcerpt === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: "dsh-obs-sec", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h4", { children: t("detail.args") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("pre", { className: "dsh-obs-args", children: latest.argumentsExcerpt })
        ] }),
        latest.truncated === true ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-obs-muted", children: t("detail.truncated") }) : null,
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: "dsh-obs-sec", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-obs-sec-head", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h4", { children: t("detail.trace") }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-obs-muted", children: t("detail.events") })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(TraceList, { events: latest.trace, t })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-obs-note", children: toolFailure ? t("detail.stackNote") : cut ? `${t("detail.stopNote")} ${latest.turnEnd ?? t("detail.unknownReason")}` : t("detail.stackNoteProvider") })
      ] });
    }
    function groupCopyText(group, t) {
      const latest = group.latest;
      const lines = [
        groupTitle(group, t),
        `${t("detail.owner")}: ${groupOwner(group, t)}`,
        `${t("detail.session")}: ${sessionLabel(latest.sessionId, latest.sessionTitle)} (${latest.sessionId})`,
        `${t("detail.turn")}: ${latest.turn === void 0 ? "\u2014" : String(latest.turn)} \xB7 ${t("detail.step")}: ${latest.step === void 0 ? "\u2014" : String(latest.step)}`,
        `${t("detail.tool")}: ${latest.tool ?? "\u2014"} \xB7 ${t("detail.call")}: ${latest.callId ?? "\u2014"}`,
        `${t("detail.duration")}: ${durationText(latest.durationMs)}`,
        `${t("detail.recovered")}: ${latest.recovered ? t("detail.recoveredYes") : t("detail.recoveredNo")}`
      ];
      if (latest.message !== void 0) lines.push(`${t("detail.message")}: ${latest.message}`);
      if (latest.argumentsExcerpt !== void 0) {
        lines.push(`${t("detail.args")}: ${latest.argumentsExcerpt}`);
      }
      lines.push(`${t("detail.trace")}:`);
      for (const event of latest.trace) {
        lines.push(`  ${formatClock(event.time)} ${traceEventText(event, t)}`);
      }
      return lines.join("\n");
    }
    function GroupActionBar({
      group,
      t,
      actions
    }) {
      const canOpen = actions.onOpen !== void 0 && (actions.canOpen?.(group) ?? true);
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-obs-actions", children: [
        canOpen ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          "button",
          {
            type: "button",
            className: "dsh-obs-btn dsh-obs-btn-primary",
            onClick: () => actions.onOpen?.(group),
            children: actions.openLabel?.(group) ?? t("detail.openSession")
          }
        ) : null,
        actions.onFix === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", className: "dsh-obs-btn", onClick: () => actions.onFix?.(group), children: t("detail.fix") }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          "button",
          {
            type: "button",
            className: "dsh-obs-btn",
            onClick: () => copyText(groupCopyText(group, t)),
            children: t("detail.copy")
          }
        ),
        actions.degraded === true ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-obs-muted", children: t("detail.degraded") }) : null
      ] });
    }

    // packages/plugin-observability/src/client/errors.tsx
    var import_react2 = require("react");
    var import_jsx_runtime2 = require("react/jsx-runtime");
    var OCCURRENCE_BUCKETS = 12;
    function ErrorsVerdict({
      report,
      t,
      onOpenPlugins
    }) {
      const groupCount = report.failureGroupTotals.groups;
      const errors = report.failureTotals.total - report.failureTotals.turnCuts;
      return /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("section", { className: "dsh-obs-verdict", role: "status", children: [
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("strong", { children: counted(groupCount, t("errors.verdict.group"), t("errors.verdict.groups")) }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: "dsh-obs-sep", children: "\xB7" }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { children: `${counted(errors, t("errors.verdict.error"), t("errors.verdict.errors"))} ${t("errors.verdict.in")} ${counted(report.failureGroupTotals.sessions, t("errors.verdict.session"))}` }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: "dsh-obs-sep", children: "\xB7" }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { children: `${String(report.failureGroupTotals.fullyRecovered)} ${t("errors.verdict.of")} ${String(groupCount)} ${t("errors.verdict.recovered")}` }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("button", { type: "button", className: "dsh-obs-link", onClick: onOpenPlugins, children: t("errors.verdict.back") })
      ] });
    }
    function OccurrenceStrip({
      group,
      t,
      now
    }) {
      if (group.recent.length === 0) return null;
      const from = group.firstSeen;
      const to = Math.max(group.lastSeen, from + 1);
      const width = Math.max(1, to - from);
      const counts = new Array(OCCURRENCE_BUCKETS).fill(0);
      for (const time of group.recent) {
        const index = Math.min(
          OCCURRENCE_BUCKETS - 1,
          Math.max(0, Math.floor((time - from) / width * OCCURRENCE_BUCKETS))
        );
        counts[index] = (counts[index] ?? 0) + 1;
      }
      const max = Math.max(1, ...counts);
      return /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "dsh-obs-strip", role: "img", "aria-label": t("errors.detail.strip"), children: [
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: "dsh-obs-strip-bars", "aria-hidden": "true", children: counts.map((count, index) => /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
          "i",
          {
            "data-count": count,
            style: { height: `${String(Math.max(2, Math.round(count / max * 30)))}px` }
          },
          `${String(index)}:${String(count)}`
        )) }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("span", { className: "dsh-obs-axis", children: [
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { children: formatAge(from, now, t) }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { children: t("time.now") })
        ] })
      ] });
    }
    function ExceptionRow({
      group,
      t,
      now,
      selected,
      onSelect
    }) {
      return /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(
        "tr",
        {
          className: "dsh-obs-issue-row",
          id: `dsh-obs-issue-${group.id}`,
          "data-selected": selected ? "true" : void 0,
          children: [
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("td", { children: /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(
              "button",
              {
                type: "button",
                className: "dsh-obs-issue-btn",
                "aria-pressed": selected,
                onClick: () => {
                  onSelect(group.id);
                  if (typeof document !== "undefined") {
                    document.getElementById(`dsh-obs-issue-${group.id}`)?.focus();
                  }
                },
                children: [
                  /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: "dsh-obs-ex-name", children: groupTitle(group, t) }),
                  /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: "dsh-obs-ex-msg", children: group.latest.message ?? severityLabel(group.severity, t) })
                ]
              }
            ) }),
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("td", { children: group.ownerLabel === void 0 ? /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: "dsh-obs-muted", children: t("owner.unowned") }) : /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("span", { className: "dsh-obs-plugin-cell", children: [
              group.ownerLabel,
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("small", { children: t("issue.pluginOwned") })
            ] }) }),
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("td", { className: "dsh-obs-num", children: group.events }),
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("td", { className: "dsh-obs-num", children: group.sessions }),
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("td", { className: "dsh-obs-num", children: `${String(group.recovered)} / ${String(group.events)}` }),
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("td", { className: "dsh-obs-num dsh-obs-last", children: formatAge(group.lastSeen, now, t) })
          ]
        }
      );
    }
    function ErrorsDetail({
      group,
      t,
      now,
      actions
    }) {
      const cut = group.severity === "turn cut";
      return /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "dsh-obs-issue-card", children: [
        /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "dsh-obs-issue-head", children: [
          /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "dsh-obs-crumb", children: [
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: "dsh-obs-pill", "data-tone": "plugin", children: groupOwner(group, t) }),
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { children: t("errors.detail.group") }),
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: "dsh-obs-pill", "data-tone": cut ? "muted" : "error", children: severityLabel(group.severity, t) })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("h3", { children: groupTitle(group, t) }),
          group.latest.message === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("p", { className: "dsh-obs-msg", children: group.latest.message })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(GroupActionBar, { group, t, actions }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "dsh-obs-issue-body", children: [
          /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "dsh-obs-stats", children: [
            /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("span", { children: [
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("strong", { children: group.events }),
              " ",
              t("errors.detail.events")
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("span", { children: [
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("strong", { children: group.sessions }),
              " ",
              t("errors.detail.sessions")
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("span", { children: [
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("strong", { children: `${String(group.recovered)} / ${String(group.events)}` }),
              " ",
              t("errors.detail.recovered")
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { children: `${t("errors.detail.firstSeen")} ${formatAge(group.firstSeen, now, t)}` }),
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { children: `${t("errors.detail.lastSeen")} ${formatAge(group.lastSeen, now, t)}` })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(OccurrenceStrip, { group, t, now }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("section", { className: "dsh-obs-sec", children: [
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("h4", { children: t("errors.detail.occurrence") }),
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(OccurrenceBlock, { group, t, hideMessage: true })
          ] }),
          group.sessionList.length === 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("section", { className: "dsh-obs-sec", children: [
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("h4", { children: t("errors.detail.sessionsHeader") }),
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("ul", { className: "dsh-obs-also", children: group.sessionList.map((session) => /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("li", { children: [
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { children: session.sessionTitle ?? session.sessionId.slice(0, 8) }),
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: "dsh-obs-muted", children: `${counted(session.events, t("errors.detail.event"), t("errors.detail.events"))} \xB7 ${formatAge(session.lastSeen, now, t)}` })
            ] }, session.sessionId)) })
          ] })
        ] })
      ] });
    }
    function ErrorsView({
      report,
      t,
      now,
      pluginFilter,
      onPluginFilter,
      actions,
      onOpenPlugins,
      focusGroup
    }) {
      const [search, setSearch] = (0, import_react2.useState)("");
      const [scope, setScope] = (0, import_react2.useState)("all");
      const [cutsOnly, setCutsOnly] = (0, import_react2.useState)(false);
      const [selected, setSelected] = (0, import_react2.useState)(focusGroup);
      const groups = [...report.failureGroups].sort(
        (left, right) => right.lastSeen - left.lastSeen || right.events - left.events
      );
      const owners = /* @__PURE__ */ new Map();
      for (const group of groups) {
        if (group.ownerId !== void 0 && group.ownerLabel !== void 0) {
          owners.set(group.ownerId, group.ownerLabel);
        }
      }
      for (const row of report.plugins) {
        if (row.group === "plugin" && row.errors > 0) owners.set(row.id, row.label);
      }
      const ownerOptions = [...owners.entries()].sort(
        ([, left], [, right]) => left.localeCompare(right)
      );
      const text = search.trim().toLowerCase();
      const matchesText = (group) => text === "" || `${groupTitle(group, t)} ${group.latest.message ?? ""} ${groupOwner(group, t)}`.toLowerCase().includes(text);
      const matchesPlugin = (group) => {
        if (pluginFilter === void 0) return true;
        if (pluginFilter === "none") return group.ownerId === void 0;
        return group.ownerId === pluginFilter;
      };
      const matchesScope = (group) => scope === "all" || (scope === "plugin" ? group.ownerId !== void 0 : group.ownerId === void 0);
      const base = groups.filter((group) => matchesPlugin(group) && matchesText(group));
      const visible = base.filter(
        (group) => matchesScope(group) && (!cutsOnly || group.severity === "turn cut")
      );
      const effectiveSelected = visible.find((group) => group.id === selected)?.id ?? visible[0]?.id;
      const selectedGroup = visible.find((group) => group.id === effectiveSelected);
      const count = (value) => base.filter(
        (group) => value === "all" || (value === "plugin" ? group.ownerId !== void 0 : group.ownerId === void 0)
      ).length;
      return /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(import_jsx_runtime2.Fragment, { children: [
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(ErrorsVerdict, { report, t, onOpenPlugins }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "dsh-obs-toolbar", children: [
          /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("label", { className: "dsh-obs-search", children: [
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { "aria-hidden": "true", children: "\u2315" }),
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
              "input",
              {
                type: "search",
                value: search,
                placeholder: t("errors.search"),
                "aria-label": t("errors.searchLabel"),
                onChange: (event) => setSearch(event.currentTarget.value)
              }
            )
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(
            "select",
            {
              className: "dsh-obs-select",
              "aria-label": t("errors.filter.plugin"),
              value: pluginFilter ?? "all",
              onChange: (event) => onPluginFilter(
                event.currentTarget.value === "all" ? void 0 : event.currentTarget.value
              ),
              children: [
                /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("option", { value: "all", children: t("errors.filter.allPlugins") }),
                ownerOptions.map(([id, label]) => /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("option", { value: id, children: label }, id)),
                /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("option", { value: "none", children: t("owner.unowned") })
              ]
            }
          ),
          [
            ["all", "errors.scope.all"],
            ["plugin", "errors.scope.plugin"],
            ["none", "errors.scope.none"]
          ].map(([value, key]) => /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(
            "button",
            {
              type: "button",
              className: "dsh-obs-fchip",
              "aria-pressed": scope === value,
              onClick: () => setScope(value),
              children: [
                t(key),
                /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: "dsh-obs-n", children: count(value) })
              ]
            },
            value
          )),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
            "button",
            {
              type: "button",
              className: "dsh-obs-fchip",
              "aria-pressed": cutsOnly,
              onClick: () => setCutsOnly(!cutsOnly),
              children: t("errors.filter.cuts")
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: "dsh-obs-sort", children: t("errors.sorted") })
        ] }),
        report.failureGroupTotals.groups > report.failureGroups.length ? /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("p", { className: "dsh-obs-muted", children: `${t("errors.bounded")} ${String(report.failureGroups.length)} ${t("errors.verdict.of")} ${String(report.failureGroupTotals.groups)}` }) : null,
        groups.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("p", { className: "dsh-obs-empty", children: t("errors.empty") }) : visible.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("p", { className: "dsh-obs-empty", children: t("errors.filteredEmpty") }) : /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "dsh-obs-split", children: [
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("div", { className: "dsh-obs-card", children: /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("table", { className: "dsh-obs-table", "aria-label": t("errors.table.label"), children: [
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("thead", { children: /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("tr", { children: [
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("th", { scope: "col", children: t("errors.column.exception") }),
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("th", { scope: "col", children: t("errors.column.plugin") }),
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("th", { scope: "col", className: "dsh-obs-num", children: t("errors.column.events") }),
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("th", { scope: "col", className: "dsh-obs-num", children: t("errors.column.sessions") }),
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("th", { scope: "col", className: "dsh-obs-num", children: t("errors.column.recovered") }),
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("th", { scope: "col", className: "dsh-obs-num", children: t("errors.column.lastSeen") })
            ] }) }),
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("tbody", { id: "dsh-obs-issue-rows", children: visible.map((group) => /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
              ExceptionRow,
              {
                group,
                t,
                now,
                selected: group.id === effectiveSelected,
                onSelect: setSelected
              },
              group.id
            )) })
          ] }) }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("aside", { className: "dsh-obs-side", "aria-label": t("errors.detail.selected"), children: selectedGroup === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(ErrorsDetail, { group: selectedGroup, t, now, actions }) })
        ] })
      ] });
    }

    // packages/plugin-observability/src/client/legacy.tsx
    var import_jsx_runtime3 = require("react/jsx-runtime");
    var SUB_VIEWS = ["overview", "plugins", "tasks", "hypotheses"];
    var EPISODE_TABLE_LIMIT = 200;
    var MIN_EPISODES = 10;
    var SUB_VIEW_KEYS = {
      overview: "tab.overview",
      plugins: "tab.plugins",
      tasks: "tab.tasks",
      hypotheses: "tab.hypotheses"
    };
    var OUTCOME_KEYS = {
      completed: "outcome.completed",
      failed: "outcome.failed",
      cut: "outcome.cut",
      blocked: "outcome.blocked",
      other: "outcome.other",
      open: "outcome.open"
    };
    var SCORECARD_STATUS_KEYS = {
      "not applicable": "scorecard.notApplicable",
      insufficient: "scorecard.insufficient",
      error: "scorecard.error",
      silent: "scorecard.silent",
      active: "scorecard.active"
    };
    var METRIC_KEYS = {
      "verified-completion-rate": "hypothesis.metric.verifiedCompletionRate",
      "tokens-per-episode": "hypothesis.metric.tokensPerEpisode",
      "context-tokens-per-step": "hypothesis.metric.contextTokensPerStep",
      "active-minutes-per-episode": "hypothesis.metric.activeMinutesPerEpisode",
      "steps-per-human-message": "hypothesis.metric.stepsPerHumanMessage",
      "human-messages-per-completed-goal": "hypothesis.metric.humanMessagesPerCompletedGoal",
      "delegate-rate": "hypothesis.metric.delegateRate",
      "checkpoint-coverage": "hypothesis.metric.checkpointCoverage",
      "parallel-share": "hypothesis.metric.parallelShare",
      "remedy-resolution": "hypothesis.metric.remedyResolution",
      "failure-rate": "hypothesis.metric.failureRate"
    };
    var HYPOTHESIS_STATUS_KEYS = {
      collecting: "hypothesis.status.collecting",
      supported: "hypothesis.status.supported",
      refuted: "hypothesis.status.refuted",
      inconclusive: "hypothesis.status.inconclusive"
    };
    function KpiStrip({
      report,
      t,
      onRevealFailures
    }) {
      const cards = [
        { key: "turns", value: report.totals.turns },
        { key: "steps", value: report.totals.steps },
        { key: "toolCalls", value: report.totals.toolCalls },
        {
          key: "failures",
          value: report.failureTotals.total,
          ...report.failureTotals.total > 0 ? { tone: "error" } : {}
        }
      ];
      return /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("section", { className: "dsh-obs-kpis", children: cards.map((card) => {
        const content = /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)(import_jsx_runtime3.Fragment, { children: [
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "dsh-obs-kpi-label", children: t(`kpi.${card.key}`) }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "dsh-obs-kpi-value", children: card.value })
        ] });
        return card.key === "failures" && onRevealFailures !== void 0 ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
          "button",
          {
            type: "button",
            className: "dsh-obs-kpi",
            "data-kpi": card.key,
            "data-tone": card.tone,
            "aria-controls": ERRORS_PANEL_ID,
            onClick: onRevealFailures,
            children: content
          },
          card.key
        ) : /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("div", { className: "dsh-obs-kpi", "data-kpi": card.key, "data-tone": card.tone, children: content }, card.key);
      }) });
    }
    function clock(time) {
      return new Date(time).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    }
    function formatDuration(ms, t) {
      const total = Math.max(0, Math.round(ms / 1e3));
      const minutes = Math.floor(total / 60);
      const seconds = total % 60;
      return minutes === 0 ? `${String(seconds)}${t("timeline.second")}` : `${String(minutes)}${t("timeline.minute")} ${String(seconds)}${t("timeline.second")}`;
    }
    function SessionTimeline({
      from,
      to,
      turns,
      width,
      t
    }) {
      const measured = useChartWidth();
      const chartWidthPx = width ?? measured.width;
      const height = 96;
      const pad = { left: 46, right: 8, top: 4, bottom: 18 };
      const plotWidth = Math.max(0, chartWidthPx - pad.left - pad.right);
      const laneHeight = (height - pad.top - pad.bottom) / 4;
      const scale = timeScale(from, to, plotWidth);
      const at = (time) => pad.left + scale(time);
      const laneY = (index) => pad.top + laneHeight * (index + 0.5);
      const visible = (span) => span.to >= from && span.from <= to;
      const barLength = (span) => Math.max(1, at(span.to) - at(span.from));
      const timeVisible = (time) => time >= from && time <= to;
      const laneLabels = [
        t("timeline.laneSteps"),
        t("timeline.laneTools"),
        t("timeline.laneHuman"),
        t("timeline.laneErrors")
      ];
      const ticks = [.../* @__PURE__ */ new Set([from, from + (to - from) / 2, to])];
      const activity = turns.some(
        (turn) => turn.steps.length > 0 || turn.tools.length > 0 || turn.human.length > 0 || turn.errors.length > 0 || (turn.stepsCount ?? 0) > 0 || (turn.callsCount ?? 0) > 0
      );
      return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("section", { className: "dsh-obs-panel", children: [
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("header", { className: "dsh-obs-panel-head", children: /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("h2", { children: t("timeline.title") }) }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)(
          "svg",
          {
            ref: width === void 0 ? measured.ref : void 0,
            className: "dsh-obs-timeline-chart",
            viewBox: `0 0 ${String(chartWidthPx)} ${String(height)}`,
            role: "img",
            "aria-label": t("timeline.title"),
            children: [
              laneLabels.map((label, index) => /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
                "text",
                {
                  className: "dsh-obs-tl-label",
                  x: 2,
                  y: laneY(index) + 4,
                  children: label
                },
                `lane-${String(index)}`
              )),
              turns.flatMap((turn, turnIndex) => [
                ...turn.steps.filter(visible).map((span, index) => /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
                  "rect",
                  {
                    className: "dsh-obs-tl-bar",
                    "data-tone": "steps",
                    x: at(span.from),
                    y: laneY(0) - 3,
                    width: barLength(span),
                    height: 6,
                    children: /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("title", { children: `${clock(span.from)}\u2013${clock(span.to)} \xB7 ${counted(1, t("timeline.step"))}` })
                  },
                  `${String(turnIndex)}:step:${String(index)}`
                )),
                ...turn.tools.filter(visible).map((span, index) => /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
                  "rect",
                  {
                    className: "dsh-obs-tl-bar",
                    "data-tone": "tools",
                    x: at(span.from),
                    y: laneY(1) - 3,
                    width: barLength(span),
                    height: 6,
                    children: /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("title", { children: `${clock(span.from)}\u2013${clock(span.to)} \xB7 ${counted(1, t("timeline.call"))}` })
                  },
                  `${String(turnIndex)}:tool:${String(index)}`
                )),
                ...turn.human.filter(timeVisible).map((time, index) => /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
                  "line",
                  {
                    className: "dsh-obs-tl-tick",
                    "data-tone": "human",
                    x1: at(time),
                    x2: at(time),
                    y1: laneY(2) - 5,
                    y2: laneY(2) + 5,
                    children: /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("title", { children: `${clock(time)} \xB7 ${counted(1, t("timeline.humanMessage"))}` })
                  },
                  `${String(turnIndex)}:human:${String(index)}`
                )),
                ...turn.errors.filter(timeVisible).map((time, index) => /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
                  "line",
                  {
                    className: "dsh-obs-tl-tick",
                    "data-tone": "errors",
                    x1: at(time),
                    x2: at(time),
                    y1: laneY(3) - 5,
                    y2: laneY(3) + 5,
                    children: /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("title", { children: `${clock(time)} \xB7 ${counted(1, t("timeline.error"))}` })
                  },
                  `${String(turnIndex)}:error:${String(index)}`
                ))
              ]),
              ticks.map((time, index) => /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
                "text",
                {
                  className: "dsh-obs-axis",
                  x: at(time),
                  y: height - 5,
                  textAnchor: index === 0 ? "start" : index === ticks.length - 1 ? "end" : "middle",
                  children: clock(time)
                },
                `axis-${String(time)}`
              )),
              activity ? null : /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
                "text",
                {
                  className: "dsh-obs-chart-empty",
                  x: pad.left + plotWidth / 2,
                  y: laneY(1.5),
                  textAnchor: "middle",
                  children: t("timeline.empty")
                }
              )
            ]
          }
        ),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("ol", { className: "dsh-obs-turn-rows", children: turns.map((turn, index) => /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)(
          "li",
          {
            className: "dsh-obs-turn-row",
            "data-turn": turn.turn,
            children: [
              /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { children: turn.rowLabel ?? `${t("timeline.turn")} ${String(turn.turn)}` }),
              /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { children: formatDuration(turn.end - turn.start, t) }),
              /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { children: counted(turn.stepsCount ?? turn.steps.length, t("timeline.step")) }),
              /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { children: counted(turn.callsCount ?? turn.tools.length, t("timeline.call")) }),
              /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { ...turn.errors.length > 0 ? { "data-tone": "error" } : {}, children: counted(turn.errors.length, t("timeline.error")) })
            ]
          },
          `${String(turn.turn)}:${String(index)}`
        )) })
      ] });
    }
    function RangeSeries({
      labels,
      counts,
      errors,
      t
    }) {
      const { ref: measureRef, width } = useChartWidth();
      const height = 140;
      const pad = { left: 28, right: 10, top: 10, bottom: 22 };
      const plotWidth = Math.max(0, width - pad.left - pad.right);
      const plotHeight = height - pad.top - pad.bottom;
      const baseline = pad.top + plotHeight;
      const values = counts.map((count) => Math.max(0, count));
      const max = Math.max(1, ...values);
      const { band, bar, offset } = categoryBand(values.length, plotWidth, 24);
      const labelIndexes = [
        .../* @__PURE__ */ new Set([0, Math.floor((labels.length - 1) / 2), labels.length - 1])
      ].filter((index) => index >= 0 && index < labels.length);
      const empty = values.length === 0 || values.every((value) => value === 0);
      return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("section", { className: "dsh-obs-panel", children: [
        /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("header", { className: "dsh-obs-panel-head", children: [
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("h2", { children: t("series.title") }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "dsh-obs-legend", children: [
            /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("span", { className: "dsh-obs-legend-item", children: [
              /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("i", { className: "dsh-obs-swatch", "data-tone": "events", "aria-hidden": "true" }),
              t("legend.events")
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("span", { className: "dsh-obs-legend-item", children: [
              /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("i", { className: "dsh-obs-swatch", "data-tone": "errors", "aria-hidden": "true" }),
              t("legend.errors")
            ] })
          ] })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)(
          "svg",
          {
            ref: measureRef,
            className: "dsh-obs-series-chart",
            viewBox: `0 0 ${String(width)} ${String(height)}`,
            role: "img",
            "aria-label": t("series.title"),
            children: [
              values.map((count, index) => {
                const failed = Math.min(count, Math.max(0, errors[index] ?? 0));
                const totalHeight = count / max * plotHeight;
                const errorHeight = failed / max * plotHeight;
                const label = labels[index] ?? String(index + 1);
                const x = pad.left + index * band + offset;
                return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("g", { children: [
                  /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("title", { children: `${label}: ${String(count)} ${t("chart.events")} \xB7 ${String(failed)} ${t("chart.errors")}` }),
                  count > failed ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
                    "rect",
                    {
                      className: "dsh-obs-bar",
                      "data-tone": "events",
                      x,
                      y: baseline - totalHeight + errorHeight,
                      width: bar,
                      height: totalHeight - errorHeight
                    }
                  ) : null,
                  errorHeight > 0 ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
                    "rect",
                    {
                      className: "dsh-obs-bar",
                      "data-tone": "errors",
                      x,
                      y: baseline - totalHeight,
                      width: bar,
                      height: errorHeight
                    }
                  ) : null
                ] }, `${label}:${String(index)}`);
              }),
              labelIndexes.map((index) => /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
                "text",
                {
                  className: "dsh-obs-axis",
                  x: pad.left + index * band + band / 2,
                  y: height - 6,
                  textAnchor: index === 0 ? "start" : index === values.length - 1 ? "end" : "middle",
                  children: labels[index] ?? ""
                },
                `label-${String(index)}`
              )),
              empty ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
                "text",
                {
                  className: "dsh-obs-chart-empty",
                  x: pad.left + plotWidth / 2,
                  y: pad.top + plotHeight / 2,
                  textAnchor: "middle",
                  children: t("series.empty")
                }
              ) : null
            ]
          }
        )
      ] });
    }
    function processDistributionText(distribution, kind, t) {
      if (distribution.n === 0) return "\u2014";
      const show = (value) => kind === "minutes" ? minutesText(value / 6e4, t) : `${String(Math.round(value))} ${t("unit.steps")}`;
      return `${t("process.p50")} ${show(distribution.p50)} \xB7 ${t("process.p90")} ${show(distribution.p90)} \xB7 ${t("process.n")} ${String(distribution.n)}`;
    }
    function processMetricRows(t) {
      return [
        {
          key: "workers",
          label: "process.workers",
          value: (summary) => String(summary.workers)
        },
        {
          key: "episodesWithWorker",
          label: "process.episodesWithWorker",
          value: (summary) => String(summary.episodesWithWorker)
        },
        {
          key: "activations",
          label: "process.activations",
          value: (summary) => String(summary.activations)
        },
        {
          key: "maxConcurrency",
          label: "process.maxConcurrency",
          value: (summary) => String(summary.maxConcurrency)
        },
        {
          key: "timeToFirst",
          label: "process.timeToFirst",
          value: (summary) => processDistributionText(summary.timeToFirstWorker, "minutes", t)
        },
        {
          key: "stepsBetween",
          label: "process.stepsBetween",
          value: (summary) => processDistributionText(summary.stepsBetweenReflections, "steps", t)
        },
        {
          key: "reflectionsPerEpisode",
          label: "process.reflectionsPerEpisode",
          value: (summary) => summary.reflectionsPerEpisode === void 0 ? "\u2014" : summary.reflectionsPerEpisode.toFixed(1)
        },
        {
          key: "reflectionCoverage",
          label: "process.reflectionCoverage",
          value: (summary) => summary.reflectionCoverage === void 0 ? "\u2014" : percent(summary.reflectionCoverage)
        }
      ];
    }
    function processBasisLabel(basis, t) {
      if (basis === "intervention date") return t("process.basisIntervention");
      return t(
        basis === "previous equal window" ? "baseline.previousWindow" : "baseline.previousSession"
      );
    }
    function formatIntervention(time) {
      return new Date(time).toLocaleDateString();
    }
    function ProcessTimeline({
      process,
      labels,
      t
    }) {
      const measured = useChartWidth();
      const width = measured.width;
      const height = 170;
      const pad = { left: 44, right: 8, top: 8, bottom: 18 };
      const plotWidth = Math.max(0, width - pad.left - pad.right);
      const scale = timeScale(process.from, process.to, plotWidth);
      const at = (time) => pad.left + scale(time);
      const concurrencyTop = pad.top;
      const concurrencyBottom = 98;
      const stripTop = 116;
      const stripBottom = 140;
      const peak = Math.max(0, ...process.concurrency.map((point) => point.active));
      const maxActive = Math.max(1, peak);
      const activeY = (active) => concurrencyBottom - Math.max(0, active) / maxActive * (concurrencyBottom - concurrencyTop);
      const ordered = [...process.concurrency].sort((left, right) => left.time - right.time);
      const stepPath = ordered.length === 0 ? void 0 : `M ${String(at(process.from))} ${String(activeY(0))}${ordered.map((point) => ` H ${String(at(point.time))} V ${String(activeY(point.active))}`).join("")} H ${String(at(process.to))}`;
      const maxSteps = Math.max(1, ...process.stepRate.map((bucket) => bucket.steps));
      const band = process.stepRate.length === 0 ? 0 : plotWidth / process.stepRate.length;
      const ticks = [
        .../* @__PURE__ */ new Set([process.from, process.from + (process.to - process.from) / 2, process.to])
      ];
      return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)(
        "svg",
        {
          ref: measured.ref,
          className: "dsh-obs-process-chart",
          viewBox: `0 0 ${String(width)} ${String(height)}`,
          role: "img",
          "aria-label": t("process.title"),
          children: [
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("text", { className: "dsh-obs-tl-label", x: 2, y: concurrencyTop + 10, children: t("process.activeWorkers") }),
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("text", { className: "dsh-obs-tl-label", x: 2, y: stripTop + 16, children: t("process.stepRate") }),
            Array.from({ length: peak + 1 }, (_unused, workers) => /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
              "text",
              {
                className: "dsh-obs-axis dsh-obs-process-tick",
                x: pad.left - 4,
                y: activeY(workers) + 4,
                textAnchor: "end",
                children: String(workers)
              },
              `workers-${String(workers)}`
            )),
            stepPath === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("path", { className: "dsh-obs-process-line", d: stepPath, children: /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("title", { children: `${t("process.activeWorkers")}: ${t("process.maxConcurrency")} ${String(peak)}` }) }),
            process.decomposition.map((marker, index) => /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
              "line",
              {
                className: "dsh-obs-process-marker",
                "data-tone": "decomposition",
                x1: at(marker.time),
                x2: at(marker.time),
                y1: concurrencyTop,
                y2: concurrencyBottom,
                children: /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("title", { children: `${formatTime(marker.time)} \xB7 ${t("process.decomposition")} \xB7 ${String(marker.workers)} ${t("process.workers")} \xB7 ${marker.episodeId}` })
              },
              `decomposition-${String(index)}`
            )),
            process.reflections.map((marker, index) => /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
              "line",
              {
                className: "dsh-obs-process-marker",
                "data-tone": "reflection",
                x1: at(marker.time),
                x2: at(marker.time),
                y1: concurrencyTop,
                y2: concurrencyBottom,
                children: /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("title", { children: `${formatTime(marker.time)} \xB7 ${t("process.reflection")} \xB7 ${marker.outcome} \xB7 ${String(marker.stepsSince)} ${t("process.stepsSince")} \xB7 ${marker.episodeId}` })
              },
              `reflection-${String(index)}`
            )),
            process.stepRate.map((bucket, index) => {
              const timed = bucket.from > 0 && bucket.to > 0;
              const x = timed ? at(bucket.from) : pad.left + index * band;
              const width2 = timed ? Math.max(1, at(bucket.to) - x - 1) : Math.max(1, band - 1);
              const top = stripBottom - Math.max(0, bucket.steps) / maxSteps * (stripBottom - stripTop);
              return /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
                "rect",
                {
                  className: "dsh-obs-process-step",
                  x,
                  y: top,
                  width: width2,
                  height: stripBottom - top,
                  children: /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("title", { children: `${labels[index] ?? String(index + 1)}: ${String(bucket.steps)} ${t("unit.steps")}` })
                },
                `bucket-${String(index)}`
              );
            }),
            ticks.map((time, index) => /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
              "text",
              {
                className: "dsh-obs-axis",
                x: at(time),
                y: height - 5,
                textAnchor: index === 0 ? "start" : index === ticks.length - 1 ? "end" : "middle",
                children: clock(time)
              },
              `axis-${String(time)}`
            )),
            process.summary.workers === 0 ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
              "text",
              {
                className: "dsh-obs-chart-empty",
                x: pad.left + plotWidth / 2,
                y: (concurrencyTop + concurrencyBottom) / 2,
                textAnchor: "middle",
                children: t("process.noWorkers")
              }
            ) : null
          ]
        }
      );
    }
    function ProcessSummaryTable({
      process,
      t
    }) {
      const comparison = process.comparison;
      const rows = processMetricRows(t);
      const episodes = (summary) => `${String(summary.episodes)} ${t("process.episodes")}`;
      return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)(
        "table",
        {
          className: "dsh-obs-table dsh-obs-process-summary",
          "data-insufficient": comparison?.status === "insufficient" ? "true" : void 0,
          children: [
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("thead", { children: /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("tr", { children: [
              /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("th", { children: t("process.metric") }),
              comparison === void 0 ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("th", { children: `${t("process.value")} (${episodes(process.summary)})` }) : /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)(import_jsx_runtime3.Fragment, { children: [
                /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("th", { children: `${t("process.after")} (${episodes(comparison.after.summary)})` }),
                /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("th", { children: `${t("process.before")} (${episodes(comparison.before.summary)})` })
              ] })
            ] }) }),
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("tbody", { children: rows.map((row) => /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("tr", { "data-process-metric": row.key, children: [
              /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("td", { children: t(row.label) }),
              comparison === void 0 ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("td", { children: row.value(process.summary) }) : /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)(import_jsx_runtime3.Fragment, { children: [
                /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("td", { children: row.value(comparison.after.summary) }),
                /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("td", { children: row.value(comparison.before.summary) })
              ] })
            ] }, row.key)) })
          ]
        }
      );
    }
    function ProcessPanel({
      process,
      labels,
      t
    }) {
      const comparison = process.comparison;
      const intervention = comparison?.interventionAt === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dsh-obs-muted", "data-process-intervention": "true", children: `${t("process.interventionAt")}: ${formatIntervention(comparison.interventionAt)}` });
      if (process.summary.episodes === 0) {
        return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("section", { className: "dsh-obs-panel", "aria-label": t("process.title"), "data-process": "empty", children: [
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("header", { className: "dsh-obs-panel-head", children: /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("h2", { children: t("process.title") }) }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dsh-obs-muted", children: t("process.empty") }),
          intervention
        ] });
      }
      return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("section", { className: "dsh-obs-panel", "aria-label": t("process.title"), "data-process": "timeline", children: [
        /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("header", { className: "dsh-obs-panel-head", children: [
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("h2", { children: t("process.title") }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "dsh-obs-legend", children: [
            /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("span", { className: "dsh-obs-legend-item", children: [
              /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("i", { className: "dsh-obs-swatch", "data-tone": "workers", "aria-hidden": "true" }),
              t("process.activeWorkers")
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("span", { className: "dsh-obs-legend-item", children: [
              /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("i", { className: "dsh-obs-swatch", "data-tone": "decomposition", "aria-hidden": "true" }),
              t("process.decomposition")
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("span", { className: "dsh-obs-legend-item", children: [
              /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("i", { className: "dsh-obs-swatch", "data-tone": "reflection", "aria-hidden": "true" }),
              t("process.reflection")
            ] })
          ] })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(ProcessTimeline, { process, labels, t }),
        comparison === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
          "p",
          {
            className: "dsh-obs-muted",
            "data-process-comparison": comparison.basis,
            "data-process-status": comparison.status,
            children: `${t("process.comparison")} ${processBasisLabel(comparison.basis, t)} \xB7 ${comparison.label}`
          }
        ),
        intervention,
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(ProcessSummaryTable, { process, t }),
        process.summary.decompositionObserved ? null : /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dsh-obs-muted", children: t("process.noDecomposition") })
      ] });
    }
    function TokenMix({
      cacheRead,
      input,
      output,
      t
    }) {
      const parts = [
        { key: "cacheRead", label: t("tokens.cacheRead"), value: Math.max(0, cacheRead) },
        { key: "input", label: t("tokens.input"), value: Math.max(0, input) },
        { key: "output", label: t("tokens.output"), value: Math.max(0, output) }
      ];
      const total = parts.reduce((sum, part) => sum + part.value, 0);
      const share = (value) => total === 0 ? 0 : value * 100 / total;
      let filled = 0;
      const segments = parts.map((part) => {
        const before = filled;
        filled += share(part.value);
        return { ...part, x: before, width: share(part.value) };
      });
      const caption = parts.map((part) => `${part.label} ${String(Math.round(share(part.value)))}%`).join(" \xB7 ");
      return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("section", { className: "dsh-obs-panel", children: [
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("header", { className: "dsh-obs-panel-head", children: /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("h2", { children: t("tokens.title") }) }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("div", { className: "dsh-obs-token-track", children: /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
          "svg",
          {
            className: "dsh-obs-token-bar",
            height: 10,
            role: "img",
            "aria-label": `${t("tokens.title")}: ${caption}`,
            children: segments.map(
              (segment) => segment.width > 0 ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
                "rect",
                {
                  "data-tone": segment.key,
                  x: `${String(segment.x)}%`,
                  y: 0,
                  width: `${String(segment.width)}%`,
                  height: 10
                },
                segment.key
              ) : null
            )
          }
        ) }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dsh-obs-token-caption", children: parts.map((part, index) => /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("span", { className: "dsh-obs-token-key", children: [
          index > 0 ? " \xB7 " : "",
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("i", { className: "dsh-obs-swatch", "data-tone": part.key, "aria-hidden": "true" }),
          `${part.label} ${String(Math.round(share(part.value)))}%`
        ] }, part.key)) }),
        total === 0 ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dsh-obs-muted", children: t("tokens.empty") }) : null
      ] });
    }
    var EPISODE_OUTCOMES = [
      "completed",
      "failed",
      "cut",
      "blocked",
      "other",
      "open"
    ];
    function shortSessionId(sessionId) {
      return sessionId.slice(0, 8);
    }
    function percent(value) {
      return value === void 0 ? "\u2014" : `${String(Math.round(value * 100))}%`;
    }
    function minutesText(value, t) {
      return `${value.toFixed(1)} ${t("unit.minutes")}`;
    }
    function SubViewTabs({
      view,
      t,
      onView
    }) {
      const index = SUB_VIEWS.indexOf(view);
      const select = (next) => {
        const option = SUB_VIEWS[(next + SUB_VIEWS.length) % SUB_VIEWS.length];
        if (option === void 0) return;
        onView(option);
        if (typeof document !== "undefined") document.getElementById(`dsh-obs-tab-${option}`)?.focus();
      };
      return /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("div", { className: "dsh-obs-tabs", role: "tablist", "aria-label": t("tab.label"), children: SUB_VIEWS.map((option) => /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
        "button",
        {
          type: "button",
          role: "tab",
          id: `dsh-obs-tab-${option}`,
          className: "dsh-obs-tab",
          "aria-selected": option === view,
          "aria-controls": `dsh-obs-panel-${option}`,
          tabIndex: option === view ? 0 : -1,
          onClick: () => onView(option),
          onKeyDown: (event) => {
            if (event.key === "ArrowRight" || event.key === "ArrowDown") {
              event.preventDefault();
              select(index + 1);
            } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
              event.preventDefault();
              select(index - 1);
            } else if (event.key === "Home") {
              event.preventDefault();
              select(0);
            } else if (event.key === "End") {
              event.preventDefault();
              select(SUB_VIEWS.length - 1);
            }
          },
          children: t(SUB_VIEW_KEYS[option])
        },
        option
      )) });
    }
    function sufficiency(report) {
      const data = report.dataQuality;
      if (report.quality.episodes < report.minEpisodes) return "insufficient";
      const silent = report.rows.filter((row) => row.group === "plugin" && row.status === "silent");
      const emptyEligibility = silent.some((row) => {
        const card = report.scorecards.find((entry) => entry.rowId === row.id);
        return card?.eligibilityDeclared && card.eligible === 0;
      });
      if (emptyEligibility) return "insufficient";
      if (data.steps === 0 || data.messages === 0) return "partial";
      if (data.stepsWithUsage < data.steps || data.messagesWithUsage < data.messages) return "partial";
      if (data.unlinkedChildren > 0 || data.unmappedClosers > 0) return "partial";
      return "sufficient";
    }
    function DataSufficiency({ report, t }) {
      const status = sufficiency(report);
      const data = report.dataQuality;
      return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)(
        "section",
        {
          className: "dsh-obs-health",
          "data-tone": status === "sufficient" ? "ok" : "attention",
          "data-sufficiency": status,
          "aria-label": t("verdict.title"),
          children: [
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "dsh-obs-health-dot", "aria-hidden": "true" }),
            /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "dsh-obs-health-text", children: [
              /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("strong", { children: t(`verdict.${status}`) }),
              /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { children: `${String(report.quality.episodes)} ${t("verdict.episodes")} ${t("verdict.of")} ${String(report.minEpisodes)}` }),
              /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { children: `${String(Math.round(data.usageCoverage * 100))}% ${t("verdict.coverage")}` }),
              /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { children: counted(report.failureTotals.total, t("health.failure"), t("health.failures")) })
            ] })
          ]
        }
      );
    }
    function OutcomeTiles({ report, t }) {
      const quality = report.quality;
      const cost = report.cost;
      const speed = report.speed;
      const autonomy = report.autonomy;
      const tiles = [
        {
          key: "quality",
          label: t("tile.quality"),
          n: quality.episodes,
          values: [
            { label: t("tile.verified"), value: percent(quality.verifiedShare) },
            { label: t("tile.failed"), value: percent(quality.failureRate) },
            { label: t("tile.completed"), value: String(quality.completed) },
            {
              label: t("tile.p50"),
              value: quality.stepsToCompletion.n === 0 ? "\u2014" : `${String(Math.round(quality.stepsToCompletion.p50))} ${t("unit.steps")}`
            },
            {
              label: t("tile.p90"),
              value: quality.stepsToCompletion.n === 0 ? "\u2014" : `${String(Math.round(quality.stepsToCompletion.p90))} ${t("unit.steps")}`
            }
          ],
          note: `${t("tile.n")} ${String(quality.stepsToCompletion.n)} ${t("tile.completed")}`
        },
        {
          key: "cost",
          label: t("tile.cost"),
          n: cost.tokensPerEpisode.n,
          values: [
            { label: t("tile.p50"), value: String(Math.round(cost.tokensPerEpisode.p50)) },
            { label: t("tile.p90"), value: String(Math.round(cost.tokensPerEpisode.p90)) },
            { label: t("tile.cacheHit"), value: percent(cost.cacheHitRatio) },
            { label: t("tile.contextPerStep"), value: String(Math.round(cost.contextPerStep)) }
          ],
          note: `${t("tile.cutoff")}: ${t(cost.cutoffLabel === "through cutoff" ? "cutoff.through" : "cutoff.full")}`
        },
        {
          key: "speed",
          label: t("tile.speed"),
          n: speed.n,
          values: [
            { label: t("tile.p50"), value: minutesText(speed.activeMinutes.p50, t) },
            { label: t("tile.p90"), value: minutesText(speed.activeMinutes.p90, t) }
          ]
        },
        {
          key: "autonomy",
          label: t("tile.autonomy"),
          n: autonomy.episodes,
          values: [
            {
              label: t("tile.p50"),
              value: `${autonomy.stepsPerHumanMessage.p50.toFixed(1)} ${t("unit.steps")}`
            },
            {
              label: t("tile.p90"),
              value: `${autonomy.stepsPerHumanMessage.p90.toFixed(1)} ${t("unit.steps")}`
            }
          ],
          note: `${String(autonomy.humanMessages)} ${t("tile.humanMessages")}`
        }
      ];
      return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("section", { className: "dsh-obs-section", "aria-label": t("tiles.title"), children: [
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("h2", { children: t("tiles.title") }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("div", { className: "dsh-obs-tiles", children: tiles.map((tile) => /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("article", { className: "dsh-obs-tile", "data-tile": tile.key, children: [
          /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("header", { className: "dsh-obs-tile-head", children: [
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { children: tile.label }),
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "dsh-obs-muted", children: `${t("tile.n")} ${String(tile.n)}` })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("dl", { children: tile.values.map((value) => /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { children: [
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("dt", { children: value.label }),
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("dd", { children: value.value })
          ] }, value.label)) }),
          tile.note === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dsh-obs-muted dsh-obs-tile-note", children: tile.note })
        ] }, tile.key)) })
      ] });
    }
    function BaselineStrip({ report, t }) {
      const baseline = report.baseline;
      const format = (value, kind) => {
        if (value === void 0) return "\u2014";
        if (kind === "percent") return percent(value);
        if (kind === "minutes") return minutesText(value, t);
        if (kind === "decimal") return value.toFixed(1);
        return String(Math.round(value));
      };
      if (baseline === void 0) {
        return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("section", { className: "dsh-obs-panel", "aria-label": t("baseline.title"), "data-baseline": "none", children: [
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("header", { className: "dsh-obs-panel-head", children: /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("h2", { children: t("baseline.title") }) }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dsh-obs-muted", children: t("baseline.none") })
        ] });
      }
      const rows = [
        {
          key: "verified",
          label: t("baseline.verified"),
          current: report.quality.verifiedShare,
          previous: baseline.quality.verifiedShare,
          kind: "percent"
        },
        {
          key: "failure",
          label: t("baseline.failure"),
          current: report.quality.failureRate,
          previous: baseline.quality.failureRate,
          kind: "percent"
        },
        {
          key: "tokens",
          label: t("baseline.tokens"),
          current: report.cost.tokensPerEpisode.p50,
          previous: baseline.cost.tokensPerEpisode.p50,
          kind: "number"
        },
        {
          key: "active",
          label: t("baseline.active"),
          current: report.speed.activeMinutes.p50,
          previous: baseline.speed.activeMinutes.p50,
          kind: "minutes"
        },
        {
          key: "steps",
          label: t("baseline.steps"),
          current: report.autonomy.stepsPerHumanMessage.p50,
          previous: baseline.autonomy.stepsPerHumanMessage.p50,
          kind: "decimal"
        }
      ];
      const insufficient = report.quality.episodes < report.minEpisodes || baseline.episodes < report.minEpisodes;
      const deltaText = (row) => {
        if (row.current === void 0 || row.previous === void 0) return void 0;
        const diff = row.current - row.previous;
        const sign = diff >= 0 ? "+" : "\u2212";
        const value = row.kind === "percent" ? `${sign}${String(Math.round(Math.abs(diff) * 100))} ${t("scorecard.points")}` : row.kind === "number" ? `${sign}${String(Math.round(Math.abs(diff)))}` : row.kind === "minutes" ? `${sign}${Math.abs(diff).toFixed(1)} ${t("unit.minutes")}` : `${sign}${Math.abs(diff).toFixed(1)}`;
        return `${t("baseline.delta")} ${value}`;
      };
      return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)(
        "section",
        {
          className: "dsh-obs-panel",
          "aria-label": t("baseline.title"),
          "data-baseline": baseline.kind,
          "data-insufficient": insufficient ? "true" : void 0,
          children: [
            /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("header", { className: "dsh-obs-panel-head", children: [
              /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("h2", { children: t("baseline.title") }),
              /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "dsh-obs-muted", children: t(
                baseline.kind === "previous equal window" ? "baseline.previousWindow" : "baseline.previousSession"
              ) })
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dsh-obs-muted", children: `${t("baseline.n")} ${String(report.quality.episodes)} ${t("baseline.current")} \xB7 ${String(baseline.episodes)} ${t("baseline.previous")}` }),
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("dl", { className: "dsh-obs-compare", children: rows.map((row) => {
              const delta = deltaText(row);
              return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { children: [
                /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("dt", { children: row.label }),
                /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("dd", { children: `${format(row.current, row.kind)} ${t("baseline.current")} \xB7 ${format(row.previous, row.kind)} ${t("baseline.previous")}${delta === void 0 ? "" : ` \xB7 ${delta}`}` })
              ] }, row.key);
            }) }),
            insufficient ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dsh-obs-muted", children: t("scorecard.insufficientNote") }) : null,
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dsh-obs-muted", children: t("baseline.association") })
          ]
        }
      );
    }
    function ActivityPanel({ report, t }) {
      if (report.range === "session" && report.timeline !== void 0) {
        const timeline = report.timeline;
        return /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
          SessionTimeline,
          {
            from: timeline.from,
            to: timeline.to,
            turns: timeline.turns.map((turn) => ({
              turn: turn.turn,
              start: turn.start,
              end: turn.end,
              steps: turn.steps,
              tools: turn.tools,
              human: turn.human,
              errors: turn.errors,
              stepsCount: turn.stepsCount,
              callsCount: turn.callsCount
            })),
            t
          }
        );
      }
      return /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
        RangeSeries,
        {
          labels: report.bucketLabels,
          counts: report.activity,
          errors: report.errorSeries,
          t
        }
      );
    }
    function DataQualityStrip({ report, t }) {
      const data = report.dataQuality;
      const facts = [
        { label: t("dq.steps"), value: `${String(data.stepsWithUsage)}/${String(data.steps)}` },
        {
          label: t("dq.messages"),
          value: `${String(data.messagesWithUsage)}/${String(data.messages)}`
        },
        { label: t("dq.episodes"), value: String(data.episodes) },
        { label: t("dq.children"), value: String(data.linkedChildren) },
        { label: t("dq.unlinked"), value: String(data.unlinkedChildren) },
        { label: t("dq.goals"), value: String(data.goalEvents) },
        { label: t("dq.checkpoints"), value: String(data.checkpoints) },
        { label: t("dq.unmapped"), value: String(data.unmappedClosers) },
        { label: t("dq.comparison"), value: String(data.comparisonSample) }
      ];
      const partial = data.stepsWithUsage < data.steps || data.messagesWithUsage < data.messages || data.unlinkedChildren > 0 || data.unmappedClosers > 0;
      return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("section", { className: "dsh-obs-panel", "aria-label": t("dq.title"), children: [
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("header", { className: "dsh-obs-panel-head", children: /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("h2", { children: t("dq.title") }) }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("ul", { className: "dsh-obs-dq", children: facts.map((fact) => /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("li", { children: [
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { children: fact.label }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { children: fact.value })
        ] }, fact.label)) }),
        partial ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dsh-obs-muted", children: t("dq.partial") }) : null
      ] });
    }
    function PlanPanel({ report, t }) {
      const plan = report.plan;
      if (plan === void 0) {
        return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("section", { className: "dsh-obs-panel", "aria-label": t("plan.title"), "data-plan": "not-applicable", children: [
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("header", { className: "dsh-obs-panel-head", children: /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("h2", { children: t("plan.title") }) }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dsh-obs-muted", children: t("plan.notApplicable") })
        ] });
      }
      const share = (value) => value === void 0 ? t("plan.none") : `${String(Math.round(value * 100))}%`;
      const facts = [
        {
          key: "parallel-share",
          label: t("plan.parallelShare"),
          value: `${String(plan.parallelCheckpoints)}/${String(plan.checkpoints)} (${share(plan.parallelShare)})`
        },
        {
          key: "blocked-lane-rate",
          label: t("plan.blockedLaneRate"),
          value: plan.blockedLaneRate === void 0 ? t("plan.none") : `${String(plan.blockedLanes)}/${String(plan.lanes)} (${share(plan.blockedLaneRate)})`
        },
        {
          key: "remedy-resolution",
          label: t("plan.remedyResolution"),
          value: plan.remedyResolution === void 0 ? t("plan.none") : `${String(plan.resolvedContinue)}/${String(plan.continueCheckpoints)} (${share(plan.remedyResolution)})`
        },
        {
          key: "dispatch",
          label: t("plan.dispatches"),
          value: plan.dispatches.length === 0 ? t("plan.none") : plan.dispatches.join(", ")
        }
      ];
      return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("section", { className: "dsh-obs-panel", "aria-label": t("plan.title"), "data-plan": "present", children: [
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("header", { className: "dsh-obs-panel-head", children: /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("h2", { children: t("plan.title") }) }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("dl", { className: "dsh-obs-facts", children: facts.map((fact) => /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { "data-plan-metric": fact.key, children: [
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("dt", { children: fact.label }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("dd", { children: fact.value })
        ] }, fact.key)) })
      ] });
    }
    function scorecardStatus(card) {
      if (card.eligible === 0) return "not applicable";
      if (card.fired === 0) return "silent";
      if ((card.errorRate ?? 0) > 0) return "error";
      if (card.insufficient) return "insufficient";
      return "active";
    }
    function ScoreBars({
      treated,
      control,
      t
    }) {
      if (treated === void 0 || control === void 0) {
        return /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dsh-obs-muted", children: t("scorecard.unavailable") });
      }
      const values = [control, treated];
      const labels = [t("bar.control"), t("bar.treated")];
      const max = Math.max(1, ...values);
      return /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
        "svg",
        {
          className: "dsh-obs-spark",
          viewBox: "0 0 120 24",
          role: "img",
          "aria-label": t("scorecard.primary"),
          children: values.map((value, index) => /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("g", { children: [
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("title", { children: `${labels[index] ?? ""}: ${percent(value)}` }),
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
              "rect",
              {
                x: index * 60 + 8,
                y: 24 - value / max * 22,
                width: 44,
                height: value / max * 22
              }
            )
          ] }, labels[index] ?? String(index)))
        }
      );
    }
    function ScorecardCard({
      card,
      t,
      onOpenRow
    }) {
      const status = scorecardStatus(card);
      const treated = card.treated.verifiedShare;
      const control = card.control.verifiedShare;
      const delta = treated === void 0 || control === void 0 ? void 0 : treated - control;
      const activation = card.activation === void 0 ? "\u2014" : percent(card.activation);
      return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("article", { className: "dsh-obs-card", "data-card": card.rowId, "data-status": status, children: [
        /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("header", { className: "dsh-obs-card-head", children: [
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "dsh-obs-card-name", children: card.label }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "dsh-obs-pill", "data-status": status, children: t(SCORECARD_STATUS_KEYS[status]) })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dsh-obs-score-goal", children: `${t("scorecard.goal")}: ${card.goal ?? t("scorecard.noGoal")}` }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "dsh-obs-card-metrics", children: [
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { children: `${t("scorecard.activation")} ${activation}` }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { children: `${String(card.fired)} ${t("scorecard.of")} ${String(card.eligible)} ${t("scorecard.eligible")}` }),
          card.errorRate === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "dsh-obs-err", children: `${t("scorecard.errorRate")} ${percent(card.errorRate)}` })
        ] }),
        card.firedOutside > 0 ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dsh-obs-err", children: `${String(card.firedOutside)} ${t("scorecard.firedOutside")}` }) : null,
        /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "dsh-obs-card-metrics", children: [
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { children: t("scorecard.primary") }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { children: treated === void 0 ? t("scorecard.primaryNone") : `${percent(treated)} ${t("scorecard.of")} ${percent(control)}` }),
          delta === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { children: `${t("scorecard.delta")} ${delta >= 0 ? "+" : "\u2212"}${String(Math.round(Math.abs(delta) * 100))} ${t("scorecard.points")}` })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(ScoreBars, { treated, control, t }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dsh-obs-muted", children: `${t("scorecard.n")} ${String(card.treated.n)} ${t("scorecard.treated")} \xB7 ${String(card.control.n)} ${t("scorecard.control")}` }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dsh-obs-muted", children: `${t("scorecard.matching")}${card.weekRelaxed ? ` \xB7 ${t("scorecard.relaxed")}` : ""}` }),
        card.insufficient ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dsh-obs-muted", children: t("scorecard.insufficientNote") }) : null,
        card.eligibilityDeclared ? null : /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dsh-obs-muted", children: t("scorecard.noEligibility") }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dsh-obs-muted", children: card.association }),
        onOpenRow === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("button", { type: "button", className: "dsh-obs-link", onClick: () => onOpenRow(card.rowId), children: t("scorecard.rowDetail") })
      ] });
    }
    function ScorecardList({
      scorecards,
      t,
      onOpenRow
    }) {
      if (scorecards.length === 0) {
        return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("section", { className: "dsh-obs-section", children: [
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("h2", { children: t("scorecards.title") }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dsh-obs-muted", children: t("scorecards.empty") })
        ] });
      }
      return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("section", { className: "dsh-obs-section", "aria-label": t("scorecards.title"), children: [
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("h2", { children: t("scorecards.title") }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("div", { className: "dsh-obs-grid", children: scorecards.map((card) => /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(ScorecardCard, { card, t, onOpenRow }, card.rowId)) })
      ] });
    }
    var TASK_COLUMNS = [
      { key: "start", label: "tasks.columnDate" },
      { key: "stepsPerHuman", label: "tasks.columnStepsPerHuman" },
      { key: "steps", label: "tasks.columnSteps" },
      { key: "tokens", label: "tasks.columnTokens" },
      { key: "active", label: "tasks.columnActive" },
      { key: "outcome", label: "tasks.columnOutcome" },
      { key: "verified", label: "tasks.columnVerified" },
      { key: "subagents", label: "tasks.columnSubagents" },
      { key: "goal", label: "tasks.columnGoal" },
      { key: "failures", label: "tasks.columnFailures" }
    ];
    function stepsPerHuman(episode) {
      return episode.humanMessages === 0 ? 0 : episode.steps / episode.humanMessages;
    }
    function taskSortValue(episode, key) {
      switch (key) {
        case "stepsPerHuman":
          return stepsPerHuman(episode);
        case "steps":
          return episode.steps;
        case "tokens":
          return episode.throughCutoffUsage.total;
        case "active":
          return episode.activeMs;
        case "outcome":
          return episode.outcome;
        case "verified":
          return episode.verified ? 1 : 0;
        case "subagents":
          return episode.children.length;
        case "goal":
          return episode.goals.created;
        case "failures":
          return episode.failures;
        default:
          return episode.start;
      }
    }
    function visibleEpisodes(episodes, outcome, plugin, sort) {
      const filtered = episodes.filter((episode) => outcome === "all" || episode.outcome === outcome).filter((episode) => plugin === "all" || episode.firedRows.includes(plugin));
      filtered.sort((left, right) => {
        const a = taskSortValue(left, sort.key);
        const b = taskSortValue(right, sort.key);
        const order = typeof a === "string" && typeof b === "string" ? a.localeCompare(b) : Number(a) - Number(b);
        return order * sort.direction || left.start - right.start;
      });
      return filtered.slice(0, EPISODE_TABLE_LIMIT);
    }
    function EpisodeDetail({
      episode,
      t,
      onClose
    }) {
      const lane = episode.timeline;
      const turns = [
        {
          turn: 1,
          start: lane.from,
          end: lane.to,
          steps: lane.steps,
          tools: lane.tools,
          human: lane.human,
          errors: lane.errors,
          stepsCount: lane.stepsCount,
          callsCount: lane.callsCount,
          rowLabel: t("tasks.episodeSpan")
        }
      ];
      const perStep = episode.steps === 0 ? 0 : Math.round(episode.usage.total / Math.max(1, episode.steps));
      return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)(
        "section",
        {
          className: "dsh-obs-panel",
          "aria-label": t("tasks.detail"),
          "data-episode-detail": episode.id,
          children: [
            /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("header", { className: "dsh-obs-panel-head", children: [
              /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("h2", { children: `${t("tasks.detail")} \xB7 ${episode.sessionTitle ?? shortSessionId(episode.sessionId)}` }),
              /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("button", { type: "button", className: "dsh-obs-link", onClick: onClose, children: t("tasks.close") })
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dsh-obs-muted", children: `${formatTime(episode.start)} \u2013 ${formatTime(episode.end)} \xB7 ${formatDuration(episode.durationMs, t)}` }),
            /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("dl", { className: "dsh-obs-facts", children: [
              /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { children: [
                /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("dt", { children: t("tasks.span") }),
                /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("dd", { children: formatDuration(episode.durationMs, t) })
              ] }),
              /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { children: [
                /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("dt", { children: t("tasks.tokenPerStep") }),
                /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("dd", { children: String(perStep) })
              ] }),
              /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { children: [
                /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("dt", { children: `${t("tasks.throughCutoff")} (${t("cutoff.through")})` }),
                /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("dd", { children: String(episode.throughCutoffUsage.total) })
              ] }),
              /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { children: [
                /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("dt", { children: `${t("tasks.fullEpisode")} (${t("cutoff.full")})` }),
                /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("dd", { children: String(episode.fullUsage.total) })
              ] }),
              /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { children: [
                /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("dt", { children: t("tasks.delegateCalls") }),
                /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("dd", { children: String(episode.delegateCalls) })
              ] }),
              /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { children: [
                /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("dt", { children: t("tasks.parallelWidth") }),
                /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("dd", { children: String(episode.parallelWidth) })
              ] }),
              /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { children: [
                /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("dt", { children: t("tasks.parentWait") }),
                /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("dd", { children: formatDuration(episode.parentWaitMs, t) })
              ] }),
              /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { children: [
                /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("dt", { children: t("tasks.goalsRow") }),
                /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("dd", { children: `${String(episode.goals.created)} ${t("tasks.created")} \xB7 ${String(episode.goals.completed)} ${t("tasks.completed")} \xB7 ${String(episode.goals.rounds)} ${t("tasks.rounds")}${episode.goals.phase === void 0 ? "" : ` \xB7 ${episode.goals.phase}`}` })
              ] }),
              /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { children: [
                /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("dt", { children: t("tasks.checkpoints") }),
                /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("dd", { children: `${String(episode.checkpoints.total)} ${t("tasks.checkpointTotal")} \xB7 ${String(episode.checkpoints.closes)} ${t("tasks.checkpointCloses")} \xB7 ${String(episode.checkpoints.verified)} ${t("tasks.checkpointVerified")}` })
              ] })
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("h3", { children: t("tasks.subagents") }),
            episode.children.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dsh-obs-muted", children: t("tasks.noChildren") }) : /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("ul", { className: "dsh-obs-dq", children: episode.children.map((child) => /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("li", { children: [
              /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { children: `${child.sessionTitle ?? shortSessionId(child.sessionId)} \xB7 ${t(OUTCOME_KEYS[child.outcome])}${child.verified ? ` \xB7 ${t("tasks.verifiedYes")}` : ""}` }),
              /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { children: `${String(child.toolCalls)} ${t("kpi.toolCall")} \xB7 ${String(child.usage.total)} ${t("unit.tokens")}` })
            ] }, child.sessionId)) }),
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(SessionTimeline, { from: lane.from, to: lane.to, turns, t })
          ]
        }
      );
    }
    function TasksView({
      report,
      t,
      sort,
      outcome,
      plugin,
      selectedId,
      onSort,
      onOutcome,
      onPlugin,
      onSelect
    }) {
      const rows = visibleEpisodes(report.episodes, outcome, plugin, sort);
      const selected = selectedId === void 0 ? void 0 : report.episodes.find((episode) => episode.id === selectedId);
      return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)(import_jsx_runtime3.Fragment, { children: [
        /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("section", { className: "dsh-obs-panel", "aria-label": t("tasks.title"), children: [
          /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("header", { className: "dsh-obs-panel-head", children: [
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("h2", { children: t("tasks.title") }),
            report.episodes.length > EPISODE_TABLE_LIMIT || report.episodeCount > EPISODE_TABLE_LIMIT ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "dsh-obs-muted", children: `${t("tasks.capped")} ${String(rows.length)} ${t("failure.of")} ${String(report.episodeCount)}` }) : /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "dsh-obs-muted", children: `${String(rows.length)} ${t("failure.of")} ${String(report.episodeCount)}` })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "dsh-obs-task-controls", children: [
            /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("label", { children: [
              t("tasks.outcome"),
              /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)(
                "select",
                {
                  value: outcome,
                  onChange: (event) => onOutcome(event.currentTarget.value),
                  children: [
                    /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("option", { value: "all", children: t("tasks.allOutcomes") }),
                    EPISODE_OUTCOMES.map((option) => /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("option", { value: option, children: t(OUTCOME_KEYS[option]) }, option))
                  ]
                }
              )
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("label", { children: [
              t("tasks.plugin"),
              /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("select", { value: plugin, onChange: (event) => onPlugin(event.currentTarget.value), children: [
                /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("option", { value: "all", children: t("tasks.allPlugins") }),
                report.scorecards.map((card) => /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("option", { value: card.rowId, children: card.label }, card.rowId))
              ] })
            ] })
          ] }),
          rows.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dsh-obs-muted", children: t("tasks.empty") }) : /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("div", { className: "dsh-obs-table-wrap", children: /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("table", { className: "dsh-obs-table", children: [
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("thead", { children: /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("tr", { children: TASK_COLUMNS.map((column) => /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
              "th",
              {
                "aria-sort": sort.key === column.key ? sort.direction === 1 ? "ascending" : "descending" : "none",
                children: /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("button", { type: "button", onClick: () => onSort(column.key), children: t(column.label) })
              },
              column.key
            )) }) }),
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("tbody", { children: rows.map((episode) => /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)(
              "tr",
              {
                "data-episode": episode.id,
                "data-outcome": episode.outcome,
                "data-selected": selectedId === episode.id ? "true" : void 0,
                children: [
                  /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("td", { children: /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
                    "button",
                    {
                      type: "button",
                      className: "dsh-obs-link",
                      onClick: () => onSelect(episode.id),
                      children: `${new Date(episode.start).toLocaleDateString()} \xB7 ${episode.sessionTitle ?? shortSessionId(episode.sessionId)}`
                    }
                  ) }),
                  /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("td", { children: stepsPerHuman(episode).toFixed(1) }),
                  /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("td", { children: String(episode.steps) }),
                  /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("td", { children: String(episode.throughCutoffUsage.total) }),
                  /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("td", { children: minutesText(episode.activeMs / 6e4, t) }),
                  /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("td", { children: t(OUTCOME_KEYS[episode.outcome]) }),
                  /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("td", { children: episode.verified ? t("tasks.verifiedYes") : t("tasks.verifiedNo") }),
                  /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("td", { children: String(episode.children.length) }),
                  /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("td", { children: episode.goals.created === 0 ? "\u2014" : `${String(episode.goals.created)} \xB7 ${episode.goals.phase ?? t("tasks.phase")}` }),
                  /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("td", { children: String(episode.failures) })
                ]
              },
              episode.id
            )) })
          ] }) })
        ] }),
        selected === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(EpisodeDetail, { episode: selected, t, onClose: () => onSelect(void 0) })
      ] });
    }
    function metricText(metric, value, t) {
      if (value === void 0) return "\u2014";
      switch (metric) {
        case "verified-completion-rate":
        case "delegate-rate":
        case "checkpoint-coverage":
        case "parallel-share":
        case "remedy-resolution":
        case "failure-rate":
          return `${String(Math.round(value * 100))}%`;
        case "active-minutes-per-episode":
          return minutesText(value, t);
        case "tokens-per-episode":
        case "context-tokens-per-step":
          return String(Math.round(value));
        default:
          return value.toFixed(1);
      }
    }
    function hypothesisCopyText(results, t) {
      return results.map((result) => {
        const parts = [
          t(METRIC_KEYS[result.metric]),
          t(HYPOTHESIS_STATUS_KEYS[result.status]),
          `${t("hypothesis.baseline")} ${metricText(result.metric, result.baseline, t)}`,
          `${t("hypothesis.current")} ${metricText(result.metric, result.current, t)}`,
          `${t("hypothesis.threshold")} ${metricText(result.metric, result.threshold, t)}`,
          `${t("hypothesis.samples")} ${String(result.samples)}/${String(result.minSamples)}`,
          `${t("hypothesis.window")} ${t(`range.${result.window}`)}`
        ];
        if (result.guardrail !== void 0) {
          parts.push(
            `${t("hypothesis.guardrail")} ${t(METRIC_KEYS[result.guardrail.metric])}${result.guardrail.regressed ? ` \xB7 ${t("hypothesis.regressed")}` : ""}`
          );
        }
        parts.push(t("hypothesis.association"));
        return parts.join(" \xB7 ");
      }).join("\n");
    }
    function HypothesisCard({ result, t }) {
      const guardrail = result.guardrail;
      return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("article", { className: "dsh-obs-hypo", "data-status": result.status, "data-hypothesis": result.index, children: [
        /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("header", { className: "dsh-obs-card-head", children: [
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "dsh-obs-card-name", children: result.description ?? t(METRIC_KEYS[result.metric]) }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "dsh-obs-pill", "data-status": result.status, children: t(HYPOTHESIS_STATUS_KEYS[result.status]) })
        ] }),
        result.description === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dsh-obs-muted", children: t(METRIC_KEYS[result.metric]) }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("dl", { className: "dsh-obs-facts", children: [
          /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { children: [
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("dt", { children: t("hypothesis.baseline") }),
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("dd", { children: result.baseline === void 0 ? t("hypothesis.noBaseline") : metricText(result.metric, result.baseline, t) })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { children: [
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("dt", { children: t("hypothesis.current") }),
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("dd", { children: metricText(result.metric, result.current, t) })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { children: [
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("dt", { children: t("hypothesis.threshold") }),
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("dd", { children: metricText(result.metric, result.threshold, t) })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { children: [
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("dt", { children: t("hypothesis.samples") }),
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("dd", { children: `${String(result.samples)}/${String(result.minSamples)}` })
          ] }),
          result.baselineSamples === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { children: [
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("dt", { children: `${t("hypothesis.samples")} (${t("baseline.previous")})` }),
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("dd", { children: `${String(result.baselineSamples)}/${String(result.minSamples)}` })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { children: [
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("dt", { children: t("hypothesis.window") }),
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("dd", { children: t(`range.${result.window}`) })
          ] }),
          guardrail === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { children: [
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("dt", { children: t("hypothesis.guardrail") }),
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("dd", { children: `${t(METRIC_KEYS[guardrail.metric])} ${metricText(guardrail.metric, guardrail.current, t)}${guardrail.regressed ? ` \xB7 ${t("hypothesis.regressed")}` : ""}` })
          ] })
        ] }),
        result.status === "collecting" ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dsh-obs-muted", children: `${t("hypothesis.collecting")} \xB7 ${String(result.samples)} ${t("verdict.of")} ${String(result.minSamples)}` }) : null,
        guardrail?.regressed === true ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dsh-obs-err", children: t("hypothesis.regressedBlock") }) : null,
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dsh-obs-muted", children: t("hypothesis.association") })
      ] });
    }
    function HypothesesView({ report, t }) {
      const results = report.hypotheses;
      if (results.length === 0) {
        return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("section", { className: "dsh-obs-panel", "aria-label": t("hypothesis.title"), children: [
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("header", { className: "dsh-obs-panel-head", children: /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("h2", { children: t("hypothesis.title") }) }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dsh-obs-muted", children: t("hypothesis.empty") })
        ] });
      }
      return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("section", { className: "dsh-obs-section", "aria-label": t("hypothesis.title"), children: [
        /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("header", { className: "dsh-obs-panel-head", children: [
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("h2", { children: t("hypothesis.title") }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
            "button",
            {
              type: "button",
              className: "dsh-obs-link",
              onClick: () => copyText(hypothesisCopyText(results, t)),
              children: t("hypothesis.copy")
            }
          )
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("div", { className: "dsh-obs-hypo-list", children: results.map((result) => /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(HypothesisCard, { result, t }, result.index)) })
      ] });
    }
    function FindingsStrip({
      findings,
      t
    }) {
      if (findings.length === 0) return null;
      return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("section", { className: "dsh-obs-findings", "aria-label": t("findings.title"), children: [
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("h2", { children: t("findings.title") }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("ul", { children: findings.map((finding) => /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("li", { "data-finding": finding.id, children: [
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("strong", { children: finding.title }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { children: finding.evidence }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "dsh-obs-muted", children: finding.nextAction })
        ] }, finding.id)) })
      ] });
    }
    function SilentRows({
      rows,
      report,
      t
    }) {
      if (rows.length === 0) return null;
      const byRow = new Map(report.scorecards.map((card) => [card.rowId, card]));
      return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("section", { className: "dsh-obs-section", children: [
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("h2", { children: `${t("section.silent")} (${String(rows.length)})` }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dsh-obs-muted", children: t("section.absence") }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("ul", { className: "dsh-obs-silent", children: rows.map((row) => {
          const card = byRow.get(row.id);
          return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("li", { "data-status": "silent", children: [
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "dsh-obs-silent-name", children: row.label }),
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "dsh-obs-pill", "data-status": "silent", children: t("status.silent") }),
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "dsh-obs-muted", children: row.trigger ?? t("card.never") }),
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "dsh-obs-muted", children: card === void 0 || !card.eligibilityDeclared ? t("scorecard.noEligibility") : `${String(card.fired)} ${t("scorecard.of")} ${String(card.eligible)} ${t("scorecard.eligible")}` }),
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "dsh-obs-muted", children: `0 ${t("failure.of")} ${counted(report.totals.turns, t("kpi.turn"))} \xB7 0 ${t("failure.of")} ${counted(report.totals.toolCalls, t("kpi.toolCall"))} \xB7 0 ${t("failure.of")} ${counted(report.totals.sessions, t("kpi.session"))}` })
          ] }, row.id);
        }) })
      ] });
    }
    function ToolsPanel({
      outcomes,
      t
    }) {
      const max = Math.max(1, ...outcomes.map((outcome) => outcome.calls));
      return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("section", { className: "dsh-obs-panel", children: [
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("header", { className: "dsh-obs-panel-head", children: /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("h2", { children: t("tools.title") }) }),
        outcomes.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dsh-obs-muted", children: t("tools.empty") }) : /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("ul", { className: "dsh-obs-bars", children: outcomes.map((outcome) => {
          const percent2 = outcome.calls === 0 ? 0 : Math.round(outcome.failed / outcome.calls * 100);
          return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("li", { children: [
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "dsh-obs-bars-label", children: outcome.tool }),
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "dsh-obs-bars-track", children: /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
              "span",
              {
                className: "dsh-obs-bars-fill",
                style: { width: `${String(outcome.calls / max * 100)}%` },
                children: outcome.failed > 0 ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
                  "span",
                  {
                    className: "dsh-obs-bars-fail",
                    style: { width: `${String(percent2)}%` },
                    title: `${String(outcome.failed)} ${t("tools.share")}`
                  }
                ) : null
              }
            ) }),
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "dsh-obs-bars-value", children: `${String(outcome.failed)} ${t("failure.of")} ${String(outcome.calls)} \xB7 ${String(percent2)}%` })
          ] }, outcome.tool);
        }) })
      ] });
    }
    function SignalsPanel({ rows, t }) {
      const signals = rows.filter((row) => row.group === "sources" || row.group === "aborts");
      if (signals.length === 0) return null;
      return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("section", { className: "dsh-obs-panel", children: [
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("header", { className: "dsh-obs-panel-head", children: /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("h2", { children: t("signals.title") }) }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("div", { className: "dsh-obs-chips", children: signals.map((row) => /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
          "span",
          {
            className: "dsh-obs-chip",
            "data-tone": row.errors > 0 ? "errors" : void 0,
            children: `${row.label} \xB7 ${String(row.traces)}`
          },
          row.id
        )) })
      ] });
    }
    function BlindSpots({ report, t }) {
      return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("details", { className: "dsh-obs-blind", children: [
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("summary", { children: t("blind.title") }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("ul", { children: report.blindSpots.map((text) => /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("li", { children: text }, text)) })
      ] });
    }
    function OverviewView({
      report,
      t,
      onOpenErrors,
      onOpenRow
    }) {
      const silent = report.rows.filter((row) => row.group === "plugin" && row.status === "silent");
      const silentIds = new Set(silent.map((row) => row.id));
      return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)(import_jsx_runtime3.Fragment, { children: [
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(DataSufficiency, { report, t }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(FindingsStrip, { findings: report.findings, t }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
          KpiStrip,
          {
            report,
            t,
            onRevealFailures: report.failureTotals.total === 0 ? void 0 : onOpenErrors
          }
        ),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "dsh-obs-columns", children: [
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(OutcomeTiles, { report, t }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(BaselineStrip, { report, t }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
            TokenMix,
            {
              cacheRead: report.cost.cacheRead,
              input: report.cost.input,
              output: report.cost.output,
              t
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(ActivityPanel, { report, t }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(ProcessPanel, { process: report.process, labels: report.bucketLabels, t }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(DataQualityStrip, { report, t }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(PlanPanel, { report, t }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
            ScorecardList,
            {
              scorecards: report.scorecards.filter((card) => !silentIds.has(card.rowId)),
              t,
              ...onOpenRow === void 0 ? {} : { onOpenRow }
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(SilentRows, { rows: silent, report, t }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(ToolsPanel, { outcomes: report.toolOutcomes, t }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(SignalsPanel, { rows: report.rows, t })
        ] })
      ] });
    }

    // packages/plugin-observability/src/client/plugins.tsx
    var import_react3 = require("react");
    var import_jsx_runtime4 = require("react/jsx-runtime");
    var STATUS_KEYS = {
      error: "status.error",
      active: "status.active",
      silent: "status.silent",
      "not loaded": "status.not loaded",
      guidance: "status.guidance",
      "not instrumented": "status.notInstrumented",
      "not installed": "status.notInstalled"
    };
    function PluginStatusPill({ row, t }) {
      if (row.group === "guidance") {
        return /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { className: "dsh-obs-pill", "data-status": "guidance", "data-readiness": row.readiness, children: row.readiness === void 0 ? t("status.guidance") : t(READINESS_KEYS[row.readiness] ?? "status.guidance") });
      }
      return /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { className: "dsh-obs-pill", "data-status": row.status, children: t(STATUS_KEYS[row.status]) });
    }
    function PluginsVerdict({
      report,
      t,
      onOpenErrors
    }) {
      const plugins = report.plugins.filter((row) => row.group === "plugin");
      const failing = plugins.filter((row) => row.unrecoveredErrors > 0);
      const notLoaded = plugins.filter((row) => row.status === "not loaded");
      const notMounted = report.plugins.filter(
        (row) => row.group === "guidance" && row.readiness === "not mounted"
      );
      const totals = report.failureGroupTotals;
      const unownedUnrecovered = totals.unownedUnrecoveredEvents;
      const attention = failing.length > 0 || notLoaded.length > 0 || notMounted.length > 0 || unownedUnrecovered > 0;
      return /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("section", { className: "dsh-obs-verdict", role: "status", "data-tone": attention ? "attention" : "ok", children: [
        /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { className: "dsh-obs-dot", "aria-hidden": "true" }),
        attention ? /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)(import_jsx_runtime4.Fragment, { children: [
          /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("strong", { children: failing.length > 0 ? counted(
            failing.length,
            t("plugins.verdict.pluginHasErrors"),
            t("plugins.verdict.pluginsHaveErrors")
          ) : t("plugins.verdict.attention") }),
          totals.ownedEvents === 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)(import_jsx_runtime4.Fragment, { children: [
            /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { className: "dsh-obs-sep", children: "\xB7" }),
            /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { children: `${counted(totals.ownedEvents, t("plugins.verdict.error"), t("plugins.verdict.errors"))} ${t("plugins.verdict.in")} ${counted(totals.ownedSessions, t("plugins.verdict.session"), t("plugins.verdict.sessions"))}` })
          ] }),
          notLoaded.length === 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)(import_jsx_runtime4.Fragment, { children: [
            /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { className: "dsh-obs-sep", children: "\xB7" }),
            /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { children: counted(
              notLoaded.length,
              t("plugins.verdict.missingTool"),
              t("plugins.verdict.missingTools")
            ) })
          ] }),
          notMounted.length === 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)(import_jsx_runtime4.Fragment, { children: [
            /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { className: "dsh-obs-sep", children: "\xB7" }),
            /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { children: counted(
              notMounted.length,
              t("plugins.verdict.notMounted"),
              t("plugins.verdict.notMountedPlural")
            ) })
          ] })
        ] }) : /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("strong", { children: t("plugins.verdict.calm") }),
        unownedUnrecovered > 0 ? /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("button", { type: "button", className: "dsh-obs-link", onClick: () => onOpenErrors(), children: `${String(unownedUnrecovered)} ${t("plugins.verdict.unowned")} \u2192` }) : null
      ] });
    }
    function statusRank(row) {
      if (row.status === "error") return 0;
      if (row.status === "active") return 1;
      if (row.status === "not loaded") return 2;
      return 3;
    }
    function groupsOf(report, row) {
      return report.failureGroups.filter((group) => group.ownerId === row.id);
    }
    function GroupRow({
      group,
      t,
      now,
      expanded,
      onToggle,
      actions
    }) {
      const panelId = `dsh-obs-group-${group.id.replaceAll(/[^a-zA-Z0-9_-]/gu, "-")}`;
      return /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("div", { className: "dsh-obs-group", children: [
        /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)(
          "button",
          {
            type: "button",
            className: "dsh-obs-group-btn",
            "aria-expanded": expanded,
            "aria-controls": panelId,
            onClick: onToggle,
            children: [
              /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("span", { className: "dsh-obs-ex", children: [
                /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("strong", { children: groupTitle(group, t) }),
                /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { children: group.latest.message ?? severityLabel(group.severity, t) })
              ] }),
              /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("span", { className: "dsh-obs-c", children: [
                group.events,
                /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("small", { children: t("plugins.group.events") })
              ] }),
              /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("span", { className: "dsh-obs-c dsh-obs-hidable", children: [
                group.sessions,
                /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("small", { children: t("plugins.group.sessions") })
              ] }),
              /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("span", { className: "dsh-obs-c dsh-obs-hidable", children: [
                `${String(group.recovered)} / ${String(group.events)}`,
                /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("small", { children: t("plugins.group.recovered") })
              ] }),
              /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("span", { className: "dsh-obs-c dsh-obs-hidable", children: [
                formatAge(group.lastSeen, now, t),
                /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("small", { children: t("plugins.group.lastSeen") })
              ] })
            ]
          }
        ),
        expanded ? /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("div", { className: "dsh-obs-group-in", id: panelId, children: [
          /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(GroupActionBar, { group, t, actions }),
          /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(OccurrenceBlock, { group, t })
        ] }) : null
      ] });
    }
    function PluginDetail({
      row,
      report,
      t,
      now,
      actions,
      onOpenErrors
    }) {
      const groups = groupsOf(report, row);
      const [selected, setSelected] = (0, import_react3.useState)(groups[0]?.id);
      const totalGroups = row.groups;
      const capped = totalGroups > groups.length;
      return /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("div", { className: "dsh-obs-detail-in", children: [
        /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("div", { className: "dsh-obs-detail-head", children: [
          /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("h3", { children: row.label }),
          /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(PluginStatusPill, { row, t }),
          /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { className: "dsh-obs-muted", children: `${counted(row.errors, t("plugins.group.event"), t("plugins.group.events"))} ${t("plugins.detail.in")} ${counted(row.sessions, t("plugins.group.session"), t("plugins.group.sessions"))} \xB7 ${String(row.unrecoveredErrors)} ${t("plugins.detail.unrecovered")}` }),
          row.errors === 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("button", { type: "button", className: "dsh-obs-link", onClick: () => onOpenErrors(row.id), children: t("plugins.detail.viewInErrors") })
        ] }),
        row.goal === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("p", { className: "dsh-obs-detail-goal", children: row.goal }),
        /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("p", { className: "dsh-obs-muted", children: [
          `${t("plugins.detail.observedThrough")} ${row.tools.length === 0 ? t("plugins.detail.noTools") : row.tools.join(", ")}`,
          row.trigger === void 0 ? "" : ` \xB7 ${t("plugins.detail.trigger")}: ${row.trigger}`
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("div", { className: "dsh-obs-section-line", children: [
          /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("h4", { children: capped ? `${t("plugins.detail.groups")} (${String(groups.length)} ${t("plugins.detail.of")} ${String(totalGroups)})` : `${t("plugins.detail.groups")} (${String(groups.length)})` }),
          /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { className: "dsh-obs-muted", children: t("plugins.detail.groupHint") })
        ] }),
        groups.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("p", { className: "dsh-obs-muted", children: row.errors > 0 ? t("plugins.detail.groupsCapped") : t("plugins.detail.noGroups") }) : /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("div", { className: "dsh-obs-groups", children: groups.map((group) => /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(
          GroupRow,
          {
            group,
            t,
            now,
            expanded: selected === group.id,
            onToggle: () => setSelected(selected === group.id ? void 0 : group.id),
            actions
          },
          group.id
        )) })
      ] });
    }
    function PluginTable({
      report,
      rows,
      t,
      now,
      expandedId,
      onToggleRow,
      onOpenErrors,
      actions
    }) {
      return /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("table", { className: "dsh-obs-table", "aria-label": t("plugins.table.label"), children: [
        /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("thead", { children: /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("tr", { children: [
          /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("th", { scope: "col", children: t("plugins.column.plugin") }),
          /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("th", { scope: "col", children: t("plugins.column.status") }),
          /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("th", { scope: "col", className: "dsh-obs-num", children: t("plugins.column.observed") }),
          /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("th", { scope: "col", className: "dsh-obs-num", children: t("plugins.column.errors") }),
          /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("th", { scope: "col", className: "dsh-obs-num", children: t("plugins.column.errorRate") }),
          /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("th", { scope: "col", className: "dsh-obs-num", children: t("plugins.column.lastError") }),
          /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("th", { scope: "col", className: "dsh-obs-num", children: t("plugins.column.lastActivity") })
        ] }) }),
        /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("tbody", { children: rows.map((row) => {
          const expanded = expandedId === row.id;
          const detailId = `dsh-obs-plugin-${row.id.replaceAll(/[^a-zA-Z0-9_-]/gu, "-")}`;
          return /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(
            RowFragment,
            {
              row,
              report,
              t,
              now,
              expanded,
              detailId,
              onToggleRow,
              onOpenErrors,
              actions
            },
            row.id
          );
        }) })
      ] });
    }
    function RowFragment({
      row,
      report,
      t,
      now,
      expanded,
      detailId,
      onToggleRow,
      onOpenErrors,
      actions
    }) {
      const rate = row.errorRate;
      return /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)(import_jsx_runtime4.Fragment, { children: [
        /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)(
          "tr",
          {
            className: "dsh-obs-row",
            "data-status": row.status,
            "data-open": expanded ? "true" : void 0,
            children: [
              /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("td", { children: /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)(
                "button",
                {
                  type: "button",
                  className: "dsh-obs-row-btn",
                  "aria-expanded": expanded,
                  "aria-controls": detailId,
                  onClick: () => onToggleRow(row.id),
                  children: [
                    /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { className: "dsh-obs-chev", "aria-hidden": "true", children: "\u203A" }),
                    /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("span", { children: [
                      /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { className: "dsh-obs-name", children: row.label }),
                      /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("span", { className: "dsh-obs-sub", children: [
                        row.tools.length === 0 ? row.note : row.tools.join(" \xB7 "),
                        row.installed === false ? ` \xB7 ${t("status.notInstalled")}` : ""
                      ] })
                    ] })
                  ]
                }
              ) }),
              /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("td", { children: /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(PluginStatusPill, { row, t }) }),
              /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("td", { className: "dsh-obs-num", children: row.observedCalls === 0 ? "0" : counted(row.observedCalls, t("plugins.calls")) }),
              /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("td", { className: "dsh-obs-num", children: row.errors === 0 ? /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { className: "dsh-obs-muted", children: "0" }) : /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(
                "button",
                {
                  type: "button",
                  className: "dsh-obs-link dsh-obs-err",
                  onClick: () => onOpenErrors(row.id),
                  children: row.errors
                }
              ) }),
              /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("td", { className: "dsh-obs-num", children: rate === void 0 ? /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { className: "dsh-obs-muted", children: t("plugins.rate.none") }) : /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("span", { className: "dsh-obs-rate", children: [
                `${String(Math.round(rate * 100))}%`,
                /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { className: "dsh-obs-bar", "aria-hidden": "true", children: /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("i", { style: { width: `${String(Math.round(rate * 100))}%` } }) })
              ] }) }),
              /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("td", { className: "dsh-obs-num", children: row.lastError === void 0 ? /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { className: "dsh-obs-muted", children: "\u2014" }) : formatAge(row.lastError, now, t) }),
              /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("td", { className: "dsh-obs-num dsh-obs-muted", children: row.lastActivity === void 0 ? "\u2014" : formatAge(row.lastActivity, now, t) })
            ]
          }
        ),
        expanded ? /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("tr", { className: "dsh-obs-detail-row", children: /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("td", { colSpan: 7, id: detailId, children: /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(
          PluginDetail,
          {
            row,
            report,
            t,
            now,
            actions,
            onOpenErrors
          }
        ) }) }) : null
      ] });
    }
    function SilentRows2({
      rows,
      t,
      now
    }) {
      if (rows.length === 0) return null;
      return /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("details", { className: "dsh-obs-silent-group", children: [
        /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("summary", { children: `${t("plugins.silent.title")} \xB7 ${String(rows.length)}` }),
        /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("ul", { children: rows.map((row) => /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("li", { children: [
          /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { className: "dsh-obs-name", children: row.label }),
          /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(PluginStatusPill, { row, t }),
          /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { className: "dsh-obs-muted", children: row.trigger ?? row.note }),
          /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { className: "dsh-obs-muted", children: row.lastActivity === void 0 ? "\u2014" : formatAge(row.lastActivity, now, t) })
        ] }, row.id)) })
      ] });
    }
    function PluginsView({
      report,
      t,
      now,
      onOpenErrors,
      actions,
      focusPlugin
    }) {
      const [search, setSearch] = (0, import_react3.useState)("");
      const [filter, setFilter] = (0, import_react3.useState)("all");
      const [expanded, setExpanded] = (0, import_react3.useState)(focusPlugin);
      const configured = report.plugins.filter((row) => row.group === "plugin");
      const guidance = report.plugins.filter((row) => row.group === "guidance");
      const notInstrumented = report.plugins.filter((row) => row.group === "not instrumented");
      const sorted = [...configured].sort(
        (left, right) => statusRank(left) - statusRank(right) || right.errors - left.errors || left.label.localeCompare(right.label)
      );
      const text = search.trim().toLowerCase();
      const matchesText = (row) => text === "" || `${row.label} ${row.tools.join(" ")} ${row.note}`.toLowerCase().includes(text);
      const matchesFilter = (row) => filter === "all" || row.status === filter;
      const visible = sorted.filter((row) => matchesFilter(row) && matchesText(row));
      const silentRows = sorted.filter(
        (row) => row.status === "silent" && matchesText(row) && filter === "all"
      );
      const tableRows = filter === "all" ? visible.filter((row) => row.status !== "silent") : visible;
      const count = (value) => sorted.filter((row) => value === "all" || row.status === value).length;
      const unownedGroups = report.failureGroups.filter((group) => group.ownerId === void 0);
      return /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)(import_jsx_runtime4.Fragment, { children: [
        /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(PluginsVerdict, { report, t, onOpenErrors }),
        /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("div", { className: "dsh-obs-toolbar", children: [
          /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("label", { className: "dsh-obs-search", children: [
            /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { "aria-hidden": "true", children: "\u2315" }),
            /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(
              "input",
              {
                type: "search",
                value: search,
                placeholder: t("plugins.search"),
                "aria-label": t("plugins.searchLabel"),
                onChange: (event) => setSearch(event.currentTarget.value)
              }
            )
          ] }),
          [
            ["all", "plugins.filter.all"],
            ["error", "plugins.filter.errors"],
            ["silent", "plugins.filter.silent"],
            ["not loaded", "plugins.filter.notLoaded"]
          ].map(([value, key]) => /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)(
            "button",
            {
              type: "button",
              className: "dsh-obs-fchip",
              "aria-pressed": filter === value,
              onClick: () => setFilter(value),
              children: [
                t(key),
                /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { className: "dsh-obs-n", children: count(value) })
              ]
            },
            value
          )),
          /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { className: "dsh-obs-sort", children: t("plugins.sorted") })
        ] }),
        sorted.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("p", { className: "dsh-obs-empty", children: t("plugins.empty") }) : tableRows.length === 0 && silentRows.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("p", { className: "dsh-obs-empty", children: t("plugins.filteredEmpty") }) : tableRows.length > 0 && /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(
          PluginTable,
          {
            report,
            rows: tableRows,
            t,
            now,
            ...expanded === void 0 ? {} : { expandedId: expanded },
            onToggleRow: (id) => setExpanded(expanded === id ? void 0 : id),
            onOpenErrors,
            actions
          }
        ),
        /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(SilentRows2, { rows: silentRows, t, now }),
        guidance.length > 0 ? /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("section", { className: "dsh-obs-foot-card", "aria-label": t("plugins.guidance.title"), children: [
          /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("div", { className: "dsh-obs-foot-head", children: [
            /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("h3", { children: `${t("plugins.guidance.title")} \xB7 ${String(guidance.length)}` }),
            /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { children: t("plugins.guidance.sub") })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("div", { className: "dsh-obs-tags", children: guidance.map((row) => /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { className: "dsh-obs-tag", "data-readiness": row.readiness, children: `${row.label} \xB7 ${row.readiness === void 0 ? t("status.guidance") : t(READINESS_KEYS[row.readiness] ?? "status.guidance")}${row.installed === false ? ` \xB7 ${t("status.notInstalled")}` : ""}` }, row.id)) }),
          /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("p", { children: t("plugins.guidance.note") })
        ] }) : null,
        report.pluginListStatus === "unavailable" ? /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("p", { className: "dsh-obs-foot-card dsh-obs-muted", children: t("plugins.unavailable") }) : /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("section", { className: "dsh-obs-foot-card", "aria-label": t("plugins.notInstrumented.title"), children: [
          /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("div", { className: "dsh-obs-foot-head", children: [
            /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("h3", { children: `${t("plugins.notInstrumented.title")} \xB7 ${String(notInstrumented.length)}` }),
            /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { children: t("plugins.notInstrumented.sub") })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("div", { className: "dsh-obs-tags", children: notInstrumented.map((row) => /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { className: "dsh-obs-tag", children: `${row.label} \xB7 ${t("status.notInstrumented")}` }, row.id)) }),
          /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("p", { children: t("plugins.notInstrumented.note") })
        ] }),
        report.failureGroupTotals.unownedEvents === 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("section", { className: "dsh-obs-foot-card", "aria-label": t("plugins.unowned.title"), children: [
          /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("div", { className: "dsh-obs-foot-head", children: [
            /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("h3", { children: `${t("plugins.unowned.title")} \xB7 ${String(report.failureGroupTotals.unownedEvents)}` }),
            /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("button", { type: "button", className: "dsh-obs-link", onClick: () => onOpenErrors(), children: t("plugins.viewInErrors") })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("p", { children: unownedGroups.length === 0 ? t("plugins.unowned.beyondCap") : unownedGroups.slice(0, 3).map((group) => `${groupTitle(group, t)} ${String(group.events)}`).join(" \xB7 ") })
        ] })
      ] });
    }

    // packages/plugin-observability/src/client/index.tsx
    var import_jsx_runtime5 = require("react/jsx-runtime");
    var inject = ["slots", "locale"];
    var NS = "dsh-studio-observability";
    var REPORT_PATH = "/plugins/dsh-studio-observability/report";
    var RANGE_OPTIONS = ["session", "day", "week", "month", "all"];
    var LEGACY_VIEWS = ["overview", "tasks", "hypotheses"];
    var LEGACY_KEYS = {
      overview: "tab.overview",
      plugins: "tab.plugins",
      tasks: "tab.tasks",
      hypotheses: "tab.hypotheses"
    };
    var REPORT_CACHE_MS = 3e4;
    var reportCache = /* @__PURE__ */ new Map();
    var EN = {
      "view.label": "Observability",
      "range.label": "Range",
      "range.session": "Session",
      "range.day": "Day",
      "range.week": "Week",
      "range.month": "Month",
      "window.events": "events",
      "window.plugins": "plugins",
      "kpi.turns": "Turns",
      "kpi.steps": "Steps",
      "kpi.toolCalls": "Tool calls",
      "kpi.failures": "Failures",
      "kpi.turn": "turn",
      "kpi.toolCall": "tool call",
      "kpi.session": "session",
      "chart.events": "events",
      "chart.errors": "errors",
      "legend.events": "Events",
      "legend.errors": "Errors",
      "timeline.title": "Session timeline",
      "timeline.empty": "No activity in this session.",
      "timeline.laneSteps": "Steps",
      "timeline.laneTools": "Tools",
      "timeline.laneHuman": "Human",
      "timeline.laneErrors": "Errors",
      "timeline.turn": "Turn",
      "timeline.step": "step",
      "timeline.call": "call",
      "timeline.error": "error",
      "timeline.humanMessage": "human message",
      "timeline.minute": "m",
      "timeline.second": "s",
      "process.title": "Process",
      "process.empty": "No episodes in this window.",
      "process.noWorkers": "No worker was observed; this is not evidence that decomposition ran.",
      "process.noDecomposition": "No decomposition was observed in this window.",
      "process.activeWorkers": "Active workers",
      "process.decomposition": "Decomposition",
      "process.reflection": "Reflection",
      "process.stepRate": "Steps per bucket",
      "process.workers": "workers",
      "process.episodes": "episodes",
      "process.activations": "worker activations",
      "process.episodesWithWorker": "episodes with a worker",
      "process.maxConcurrency": "maximum concurrent workers",
      "process.timeToFirst": "time to first worker",
      "process.stepsBetween": "steps between reflections",
      "process.reflectionsPerEpisode": "reflections per episode",
      "process.reflectionCoverage": "reflection coverage",
      "process.stepsSince": "steps since the previous reflection",
      "process.metric": "Metric",
      "process.value": "Value",
      "process.p50": "p50",
      "process.p90": "p90",
      "process.n": "n",
      "process.after": "after",
      "process.before": "before",
      "process.comparison": "Compared with",
      "process.interventionAt": "Configured intervention date",
      "process.basisIntervention": "the configured intervention date",
      "series.title": "Activity in the range",
      "series.empty": "No activity in this range.",
      "tokens.title": "Token mix",
      "tokens.cacheRead": "Cache read",
      "tokens.input": "Input",
      "tokens.output": "Output",
      "tokens.empty": "No tokens recorded in this scope.",
      "section.silent": "Silent",
      "section.absence": "No traces in this period; absence is not evidence of a fault.",
      "health.failure": "failure",
      "health.failures": "failures",
      "card.never": "no traces",
      "failure.of": "of",
      "severity.turnFailure": "turn failure",
      "severity.turnCut": "turn cut",
      "severity.toolFailure": "tool failure",
      "entry.recovered": "recovered",
      "readiness.mounted": "mounted",
      "readiness.notMounted": "not mounted",
      "readiness.unknown": "readiness unknown",
      "fix.head": "Investigate and fix these failures recorded by the Observability view.",
      "fix.instructions": "Read the events of each session with the session tools, find the root cause of every failure, and fix it. Add a test that would have caught it. Do not simply retry the failed call.",
      "fix.omitted": "older failures are omitted from this draft.",
      "fix.truncated": "[draft truncated to fit the size bound]",
      "fix.event": "event",
      "tools.title": "Tool calls",
      "tools.empty": "No tool calls in this range.",
      "tools.share": "failed",
      "signals.title": "Injected messages and aborts",
      "status.guidance": "guidance only",
      "status.active": "active",
      "status.error": "error",
      "status.silent": "silent",
      "status.not loaded": "not loaded",
      "tab.label": "Sections",
      "tab.overview": "Dashboard",
      "tab.plugins": "Plugins",
      "tab.tasks": "Episodes",
      "tab.hypotheses": "Hypotheses",
      "findings.title": "Attention findings",
      "verdict.title": "Data sufficiency",
      "verdict.insufficient": "Insufficient data",
      "verdict.partial": "Partial coverage",
      "verdict.sufficient": "Sufficient for the observed window",
      "verdict.episodes": "episodes",
      "verdict.of": "of",
      "verdict.coverage": "usage coverage",
      "tiles.title": "Outcomes",
      "tile.quality": "Quality",
      "tile.cost": "Cost",
      "tile.speed": "Speed",
      "tile.autonomy": "Autonomy",
      "tile.n": "n",
      "tile.p50": "p50",
      "tile.p90": "p90",
      "tile.verified": "verified",
      "tile.failed": "failed",
      "tile.cutoff": "cutoff",
      "tile.cacheHit": "cache hit",
      "tile.contextPerStep": "context / step",
      "baseline.title": "Compared with",
      "baseline.previousWindow": "previous equal window",
      "baseline.previousSession": "previous completed session",
      "baseline.none": "No baseline data for the previous window.",
      "baseline.n": "episodes",
      "baseline.current": "current",
      "baseline.previous": "baseline",
      "baseline.delta": "delta",
      "baseline.association": "association, not proof",
      "baseline.verified": "verified completions",
      "baseline.failure": "failure rate",
      "baseline.tokens": "tokens per episode",
      "baseline.active": "active minutes",
      "baseline.steps": "steps per human message",
      "tile.humanMessages": "human messages",
      "tile.completed": "completed",
      "cutoff.through": "through cutoff",
      "cutoff.full": "full episode",
      "unit.minutes": "min",
      "unit.tokens": "tokens",
      "unit.steps": "steps",
      "dq.title": "Data quality",
      "dq.steps": "steps with usage",
      "dq.messages": "messages with usage",
      "dq.episodes": "episodes",
      "dq.children": "linked children",
      "dq.unlinked": "unlinked children",
      "dq.goals": "goal events",
      "dq.checkpoints": "checkpoints",
      "dq.unmapped": "unmapped closers",
      "dq.comparison": "comparison sample",
      "dq.partial": "Partial coverage; the metrics above are lower bounds.",
      "plan.title": "Checkpoint plan",
      "plan.parallelShare": "parallel share",
      "plan.blockedLaneRate": "blocked-lane rate",
      "plan.remedyResolution": "remedy resolution",
      "plan.dispatches": "dispatch per checkpoint",
      "plan.notApplicable": "Not applicable: no checkpoint in this range.",
      "plan.none": "\u2014",
      "scorecards.title": "Plugin scorecards",
      "scorecards.empty": "No signal rows are configured.",
      "scorecard.notApplicable": "not applicable",
      "scorecard.insufficient": "insufficient data",
      "scorecard.error": "error",
      "scorecard.silent": "silent",
      "scorecard.active": "active",
      "scorecard.goal": "Goal",
      "scorecard.noGoal": "No goal declared",
      "scorecard.activation": "Activation",
      "scorecard.of": "of",
      "scorecard.eligible": "eligible",
      "scorecard.firedOutside": "fired outside eligibility; excluded from activation and cohorts",
      "scorecard.primary": "Verified completion",
      "scorecard.errorRate": "error rate",
      "scorecard.primaryNone": "No completed episodes to compare",
      "scorecard.delta": "delta",
      "scorecard.unavailable": "No completed comparison sample",
      "scorecard.matching": "Matched by tool-call bin and local week",
      "scorecard.relaxed": "a size bin was compared across weeks",
      "scorecard.points": "points",
      "scorecard.n": "n",
      "scorecard.insufficientNote": "Below the comparison minimum; no improvement or regression is claimed.",
      "scorecard.noEligibility": "Eligibility is not declared; every episode is eligible.",
      "scorecard.rowDetail": "View plugin row",
      "bar.treated": "treated episodes",
      "bar.control": "control episodes",
      "tasks.title": "Tasks",
      "tasks.outcome": "Outcome",
      "tasks.allOutcomes": "All outcomes",
      "tasks.plugin": "Plugin",
      "tasks.allPlugins": "All plugins",
      "tasks.episodeSpan": "Episode",
      "tasks.empty": "No episodes in this range.",
      "tasks.capped": "Showing the newest",
      "tasks.columnDate": "Date and title",
      "tasks.columnStepsPerHuman": "Steps per human message",
      "tasks.columnSteps": "Steps",
      "tasks.columnTokens": "Tokens (through cutoff)",
      "tasks.columnActive": "Active time",
      "tasks.columnOutcome": "Outcome",
      "tasks.columnVerified": "Verified",
      "tasks.columnSubagents": "Subagents",
      "tasks.columnGoal": "Goal",
      "tasks.columnFailures": "Failures",
      "tasks.verifiedYes": "yes",
      "tasks.verifiedNo": "no",
      "tasks.detail": "Episode detail",
      "tasks.close": "Close",
      "tasks.span": "Span",
      "tasks.tokenPerStep": "Tokens per step",
      "tasks.throughCutoff": "Window cost",
      "tasks.fullEpisode": "Full episode cost",
      "tasks.subagents": "Subagents",
      "tasks.delegateCalls": "Delegate calls",
      "tasks.parallelWidth": "Parallel width",
      "tasks.parentWait": "Parent wait",
      "tasks.goalsRow": "Goals",
      "tasks.checkpoints": "Checkpoints",
      "tasks.checkpointTotal": "total",
      "tasks.checkpointCloses": "closes",
      "tasks.checkpointVerified": "verified",
      "tasks.noChildren": "No child sessions.",
      "tasks.created": "created",
      "tasks.completed": "completed",
      "tasks.rounds": "rounds",
      "tasks.phase": "phase",
      "outcome.completed": "completed",
      "outcome.failed": "failed",
      "outcome.cut": "cut",
      "outcome.blocked": "blocked",
      "outcome.other": "other",
      "outcome.open": "open",
      "hypothesis.title": "Hypotheses",
      "hypothesis.empty": "No hypotheses are configured.",
      "hypothesis.loading": "Reading the comparison windows\u2026",
      "hypothesis.copy": "Copy summary",
      "hypothesis.baseline": "Baseline",
      "hypothesis.current": "Current",
      "hypothesis.threshold": "Threshold",
      "hypothesis.samples": "Samples",
      "hypothesis.window": "Window",
      "hypothesis.guardrail": "Guardrail",
      "hypothesis.regressed": "guardrail regressed",
      "hypothesis.regressedBlock": "Guardrail regressed; support is blocked.",
      "hypothesis.collecting": "Collecting more samples",
      "hypothesis.noBaseline": "no baseline",
      "hypothesis.association": "association, not proof",
      "hypothesis.status.collecting": "collecting",
      "hypothesis.status.supported": "supported in the observed window",
      "hypothesis.status.refuted": "refuted in the observed window",
      "hypothesis.status.inconclusive": "inconclusive in the observed window",
      "hypothesis.metric.verifiedCompletionRate": "Verified completion rate",
      "hypothesis.metric.tokensPerEpisode": "Tokens per episode",
      "hypothesis.metric.contextTokensPerStep": "Context tokens per step",
      "hypothesis.metric.activeMinutesPerEpisode": "Active minutes per episode",
      "hypothesis.metric.stepsPerHumanMessage": "Steps per human message",
      "hypothesis.metric.humanMessagesPerCompletedGoal": "Human messages per completed goal",
      "hypothesis.metric.delegateRate": "Delegate rate",
      "hypothesis.metric.checkpointCoverage": "Checkpoint coverage",
      "hypothesis.metric.parallelShare": "Parallel share",
      "hypothesis.metric.remedyResolution": "Remedy resolution",
      "hypothesis.metric.failureRate": "Failure rate",
      "state.loading": "Reading session logs\u2026",
      "state.empty": "No sessions recorded activity in this range.",
      "state.error": "The report could not be loaded.",
      "detail.turn": "turn",
      "detail.step": "step",
      "blind.title": "What this view cannot see",
      "time.minute": "m ago",
      "time.hour": "h ago",
      "time.day": "d ago",
      "time.now": "just now",
      "range.all": "All",
      "window.sessions": "sessions",
      "window.observedOf": "observed of",
      "window.observed": "observed",
      "window.installed": "installed",
      "tab.more": "More",
      "tab.errors": "Errors",
      "status.notInstrumented": "not instrumented",
      "status.notInstalled": "not installed",
      "owner.unowned": "Not owned by a plugin",
      "plugins.search": "Filter plugins\u2026",
      "plugins.searchLabel": "Filter plugins",
      "plugins.filter.all": "All",
      "plugins.filter.errors": "Errors",
      "plugins.filter.silent": "Silent",
      "plugins.filter.notLoaded": "Not loaded",
      "plugins.sorted": "Sorted by errors \u2193",
      "plugins.table.label": "Plugin health",
      "plugins.column.plugin": "Plugin",
      "plugins.column.status": "Status",
      "plugins.column.observed": "Observed",
      "plugins.column.errors": "Errors",
      "plugins.column.errorRate": "Error rate",
      "plugins.column.lastError": "Last error",
      "plugins.column.lastActivity": "Last activity",
      "plugins.calls": "calls",
      "plugins.rate.none": "\u2014",
      "plugins.empty": "No configured plugin row is available for this window.",
      "plugins.filteredEmpty": "Nothing matches these filters.",
      "plugins.verdict.pluginHasErrors": "plugin has errors",
      "plugins.verdict.pluginsHaveErrors": "plugins have errors",
      "plugins.verdict.noPluginErrors": "No plugin has an unrecovered error",
      "plugins.verdict.error": "error",
      "plugins.verdict.errors": "errors",
      "plugins.verdict.in": "in",
      "plugins.verdict.session": "session",
      "plugins.verdict.missingTool": "configured tool is missing",
      "plugins.verdict.missingTools": "configured tools are missing",
      "plugins.verdict.calm": "No plugin has an unrecovered error in this window.",
      "plugins.verdict.attention": "Something needs attention",
      "plugins.verdict.notMounted": "prompt contribution is not mounted",
      "plugins.verdict.notMountedPlural": "prompt contributions are not mounted",
      "plugins.verdict.sessions": "sessions",
      "plugins.verdict.unowned": "errors not owned by a plugin",
      "plugins.group.event": "event",
      "plugins.group.events": "events",
      "plugins.group.session": "session",
      "plugins.group.sessions": "sessions",
      "plugins.group.recovered": "recovered",
      "plugins.group.lastSeen": "last seen",
      "plugins.detail.in": "in",
      "plugins.detail.of": "of",
      "plugins.detail.recovered": "recovered",
      "plugins.detail.viewInErrors": "View in Errors",
      "plugins.detail.observedThrough": "Observed through",
      "plugins.detail.noTools": "no configured tool",
      "plugins.detail.trigger": "trigger",
      "plugins.detail.groups": "Exception groups",
      "plugins.detail.groupHint": "click a group to see its trace",
      "plugins.detail.noGroups": "No grouped exception in this window.",
      "plugins.detail.groupsCapped": "These groups are beyond the rendered bound; the whole-window counts stay on the row.",
      "plugins.detail.unrecovered": "unrecovered",
      "plugins.silent.title": "Silent",
      "plugins.guidance.title": "Guidance plugins",
      "plugins.guidance.sub": "prompt-only, no tool calls to fail",
      "plugins.guidance.note": "A guidance plugin registers prompt text or skills, so it has no error rate. \u201CNot mounted\u201D means the declared section or skill is missing from the live registries.",
      "plugins.notInstrumented.title": "Installed, no signal row",
      "plugins.notInstrumented.sub": "invisible to this view until a row maps them",
      "plugins.notInstrumented.note": "Their activity exists in session logs but cannot be attributed to them. A row is declarative config \u2014 adding one costs no code.",
      "plugins.unowned.title": "Not owned by a plugin",
      "plugins.unowned.beyondCap": "Their groups are beyond the rendered bound; open Errors for the counts.",
      "plugins.viewInErrors": "View in Errors \u2192",
      "plugins.unavailable": "The installed plugin list is unavailable; only configured rows are shown. Missing plugins are not inferred.",
      "trace.failed": "failed",
      "trace.completed": "completed",
      "errors.verdict.group": "exception group",
      "errors.verdict.groups": "exception groups",
      "errors.verdict.error": "error",
      "errors.verdict.errors": "errors",
      "errors.verdict.in": "in",
      "errors.verdict.session": "session",
      "errors.verdict.of": "of",
      "errors.verdict.recovered": "fully recovered",
      "errors.verdict.back": "Back to plugins \u2192",
      "errors.search": "Filter exceptions\u2026",
      "errors.searchLabel": "Filter exceptions",
      "errors.filter.plugin": "Filter by plugin",
      "errors.filter.allPlugins": "All plugins",
      "errors.filter.cuts": "Turn cuts",
      "errors.scope.all": "All",
      "errors.scope.plugin": "Plugin-owned",
      "errors.scope.none": "Unattributed",
      "errors.sorted": "Last seen \u2193",
      "errors.bounded": "Showing the newest",
      "errors.table.label": "Exception groups",
      "errors.column.exception": "Exception",
      "errors.column.plugin": "Plugin",
      "errors.column.events": "Events",
      "errors.column.sessions": "Sessions",
      "errors.column.recovered": "Recovered",
      "errors.column.lastSeen": "Last seen",
      "errors.empty": "No failures in this range.",
      "errors.filteredEmpty": "Nothing matches these filters.",
      "errors.detail.group": "exception group",
      "errors.detail.event": "event",
      "errors.detail.events": "events",
      "errors.detail.sessions": "sessions",
      "errors.detail.recovered": "recovered",
      "errors.detail.firstSeen": "first seen",
      "errors.detail.lastSeen": "last seen",
      "errors.detail.strip": "Occurrences in this group over time",
      "errors.detail.occurrence": "Latest occurrence",
      "errors.detail.sessionsHeader": "Sessions in this group",
      "errors.detail.selected": "Selected exception",
      "issue.pluginOwned": "plugin",
      "detail.session": "Session",
      "detail.turnStep": "Turn / step",
      "detail.source": "Source",
      "detail.tool": "Tool",
      "detail.call": "Call",
      "detail.duration": "Duration",
      "detail.recovered": "Recovered",
      "detail.recoveredYes": "yes",
      "detail.recoveredNo": "no",
      "detail.owner": "Owner",
      "detail.stack": "Stack",
      "detail.unknownTool": "unknown tool",
      "detail.unknownReason": "unknown",
      "detail.stopNote": "The turn stopped without completing; the recorded stop reason is",
      "detail.stackNotRecorded": "not recorded for tool failures",
      "detail.message": "Message",
      "detail.args": "Arguments \xB7 excerpt",
      "detail.trace": "Trace \xB7 recorded events",
      "detail.events": "recorded events",
      "detail.traceEmpty": "No events were recorded around this failure.",
      "detail.truncated": "The excerpt was truncated to its bound; the full value is in the session log.",
      "detail.stackNote": "Stack trace is not recorded for tool failures. This trace is the session event sequence; open it in Trajectory for the full call.",
      "detail.stackNoteProvider": "A provider failure records the failure facts, not a JavaScript stack. The session log carries the turn boundary.",
      "detail.open": "Open in Trajectory",
      "detail.openSession": "Open session",
      "detail.fix": "Fix in new session",
      "detail.copy": "Copy event",
      "detail.degraded": "Opening a call or session is unavailable in this client.",
      "state.retry": "Retry"
    };
    function reportUrl(range, sessionId, includeHypotheses = false) {
      const session = sessionId === void 0 || sessionId === "" ? "" : `&session=${encodeURIComponent(sessionId)}`;
      const hypotheses = includeHypotheses ? "&hypotheses=1" : "";
      return `${REPORT_PATH}?range=${range}${session}${hypotheses}`;
    }
    function optionalWorkspace(ctx) {
      try {
        return ctx.reflect?.get("uiWorkspace") ?? void 0;
      } catch {
        return void 0;
      }
    }
    function RangeSelector({
      range,
      t,
      onRange
    }) {
      return /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("fieldset", { className: "dsh-obs-ranges", "aria-label": t("range.label"), children: RANGE_OPTIONS.map((option) => /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(
        "button",
        {
          type: "button",
          "aria-pressed": option === range,
          onClick: () => onRange(option),
          children: t(`range.${option}`)
        },
        option
      )) });
    }
    function WindowLine({ report, t }) {
      const observed = report.plugins.filter(
        (row) => row.group === "plugin" || row.group === "guidance"
      ).length;
      const installed = report.pluginListStatus === "available" ? `${observed} ${t("window.observedOf")} ${String(report.plugins.filter((row) => row.installed === true).length)} ${t("window.installed")}` : `${observed} ${t("window.observed")}`;
      return /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("span", { className: "dsh-obs-window", children: `${report.totals.sessions} ${t("window.sessions")} \xB7 ${report.totals.records} ${t("window.events")} \xB7 ${installed}` });
    }
    var TAB_KEYS = { plugins: "tab.plugins", errors: "tab.errors" };
    function TabBar({
      tab,
      legacy,
      t,
      onTab,
      onLegacy
    }) {
      const tabs = ["plugins", "errors"];
      const onKeyDown = (event, index) => {
        const key = event.key;
        let next;
        if (key === "ArrowRight") next = (index + 1) % tabs.length;
        else if (key === "ArrowLeft") next = (index - 1 + tabs.length) % tabs.length;
        else if (key === "Home") next = 0;
        else if (key === "End") next = tabs.length - 1;
        if (next === void 0) return;
        event.preventDefault();
        const target = tabs[next];
        if (target === void 0) return;
        onTab(target);
        if (typeof document !== "undefined") document.getElementById(`dsh-obs-tab-${target}`)?.focus();
      };
      return /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)("div", { className: "dsh-obs-tabrow", children: [
        /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("div", { className: "dsh-obs-tabs", role: "tablist", "aria-label": t("tab.label"), children: tabs.map((value, index) => /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(
          "button",
          {
            type: "button",
            role: "tab",
            id: `dsh-obs-tab-${value}`,
            className: "dsh-obs-tab",
            "aria-selected": legacy === void 0 && tab === value,
            "aria-controls": value === "plugins" ? PLUGINS_PANEL_ID : ERRORS_PANEL_ID,
            tabIndex: tab === value ? 0 : -1,
            onClick: () => onTab(value),
            onKeyDown: (event) => onKeyDown(event, index),
            children: t(TAB_KEYS[value])
          },
          value
        )) }),
        /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)("details", { className: "dsh-obs-more", children: [
          /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("summary", { className: "dsh-obs-more-summary", children: legacy === void 0 ? t("tab.more") : t(LEGACY_KEYS[legacy]) }),
          /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("ul", { className: "dsh-obs-more-list", "aria-label": t("tab.more"), children: LEGACY_VIEWS.map((view) => /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("li", { children: /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(
            "button",
            {
              type: "button",
              "aria-current": legacy === view ? "page" : void 0,
              onClick: () => onLegacy(view),
              children: t(LEGACY_KEYS[view])
            }
          ) }, view)) })
        ] })
      ] });
    }
    function ObservabilityPanel({
      range,
      report,
      error,
      t,
      onRange,
      now,
      sessionId,
      workspace,
      inspectCall,
      openView,
      onSubView,
      hypothesesLoading = false,
      onRetry
    }) {
      const [tab, setTab] = (0, import_react4.useState)("plugins");
      const [legacy, setLegacy] = (0, import_react4.useState)(void 0);
      const [errorsPlugin, setErrorsPlugin] = (0, import_react4.useState)(void 0);
      const [pluginFocus, setPluginFocus] = (0, import_react4.useState)(void 0);
      const [tasksSort, setTasksSort] = (0, import_react4.useState)({ key: "start", direction: -1 });
      const [tasksOutcome, setTasksOutcome] = (0, import_react4.useState)("all");
      const [tasksPlugin, setTasksPlugin] = (0, import_react4.useState)("all");
      const [tasksSelected, setTasksSelected] = (0, import_react4.useState)(void 0);
      const openTab = (next) => {
        setLegacy(void 0);
        setTab(next);
      };
      const openLegacy = (view) => {
        setLegacy(view);
        onSubView?.(view);
      };
      const openErrors = (pluginId) => {
        setErrorsPlugin(pluginId);
        openTab("errors");
        if (typeof document !== "undefined") document.getElementById("dsh-obs-tab-errors")?.focus();
      };
      const sortTasks = (key) => {
        setTasksSort(
          (current) => current.key === key ? { key, direction: current.direction === 1 ? -1 : 1 } : { key, direction: key === "start" ? -1 : 1 }
        );
      };
      const canOpenCall = inspectCall !== void 0 || openView !== void 0;
      const canOpen = (group) => group.latest.sessionId === sessionId && canOpenCall && group.latest.callId !== void 0 ? true : workspace !== void 0 && group.latest.sessionId !== sessionId;
      const openGroup = (group) => {
        if (group.latest.sessionId === sessionId) {
          const callId = group.latest.callId;
          if (callId === void 0) return;
          if (inspectCall !== void 0) inspectCall(callId);
          else openView?.("trajectory", callId);
          return;
        }
        workspace?.openSession(group.latest.sessionId);
      };
      const actions = {
        ...canOpenCall || workspace !== void 0 ? { onOpen: openGroup, canOpen } : { degraded: true },
        ...workspace === void 0 ? {} : {
          onFix: (group) => {
            workspace.startSession(void 0, {
              prompt: failureFixPrompt([failureOf(group)], t),
              whenDraftExists: "append"
            });
          }
        },
        openLabel: (group) => group.latest.sessionId === sessionId ? t("detail.open") : t("detail.openSession")
      };
      return /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)("div", { className: "dsh-obs", children: [
        /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("style", { children: CSS }),
        /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)("header", { className: "dsh-obs-header", children: [
          /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)("div", { className: "dsh-obs-title-row", children: [
            /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)("div", { children: [
              /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("h2", { className: "dsh-obs-title", children: t("view.label") }),
              report === null ? null : /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(WindowLine, { report, t })
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(RangeSelector, { range, t, onRange })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(TabBar, { tab, legacy, t, onTab: openTab, onLegacy: openLegacy })
        ] }),
        error !== null ? /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)("div", { className: "dsh-obs-error", role: "alert", children: [
          /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("span", { children: `${t("state.error")} ${error}` }),
          onRetry === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("button", { type: "button", className: "dsh-obs-btn", onClick: onRetry, children: t("state.retry") })
        ] }) : report === null ? /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("p", { className: "dsh-obs-loading", children: t("state.loading") }) : /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)(import_jsx_runtime5.Fragment, { children: [
          legacy !== void 0 ? /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("section", { className: "dsh-obs-legacy", "aria-label": t(LEGACY_KEYS[legacy]), children: legacy === "overview" ? /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(
            OverviewView,
            {
              report,
              t,
              onOpenErrors: () => openErrors(),
              onOpenRow: (rowId) => {
                setPluginFocus(rowId);
                openTab("plugins");
              }
            }
          ) : legacy === "tasks" ? /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(
            TasksView,
            {
              report,
              t,
              sort: tasksSort,
              outcome: tasksOutcome,
              plugin: tasksPlugin,
              ...tasksSelected === void 0 ? {} : { selectedId: tasksSelected },
              onSort: sortTasks,
              onOutcome: setTasksOutcome,
              onPlugin: setTasksPlugin,
              onSelect: setTasksSelected
            }
          ) : hypothesesLoading ? /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("p", { className: "dsh-obs-loading", children: t("hypothesis.loading") }) : /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(HypothesesView, { report, t }) }) : /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(
            "section",
            {
              className: "dsh-obs-tabpanel",
              role: "tabpanel",
              id: tab === "plugins" ? PLUGINS_PANEL_ID : ERRORS_PANEL_ID,
              "aria-labelledby": `dsh-obs-tab-${tab}`,
              children: report.totals.sessions === 0 ? /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("p", { className: "dsh-obs-empty", children: t("state.empty") }) : tab === "plugins" ? /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(
                PluginsView,
                {
                  report,
                  t,
                  now,
                  onOpenErrors: openErrors,
                  actions,
                  ...pluginFocus === void 0 ? {} : { focusPlugin: pluginFocus }
                }
              ) : /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(
                ErrorsView,
                {
                  report,
                  t,
                  now,
                  ...errorsPlugin === void 0 ? {} : { pluginFilter: errorsPlugin },
                  onPluginFilter: setErrorsPlugin,
                  actions,
                  onOpenPlugins: () => openTab("plugins")
                }
              )
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(BlindSpots, { report, t })
        ] })
      ] });
    }
    function ObservabilityView({
      t,
      sessionId,
      workspace,
      inspectCall,
      openView
    }) {
      const [range, setRange] = (0, import_react4.useState)("session");
      const [report, setReport] = (0, import_react4.useState)(null);
      const [error, setError] = (0, import_react4.useState)(null);
      const [now, setNow] = (0, import_react4.useState)(() => Date.now());
      const [needsHypotheses, setNeedsHypotheses] = (0, import_react4.useState)(false);
      const [hypothesesLoading, setHypothesesLoading] = (0, import_react4.useState)(false);
      const [nonce, setNonce] = (0, import_react4.useState)(0);
      (0, import_react4.useEffect)(() => {
        let active = true;
        const key = `${range}|${sessionId ?? ""}|${needsHypotheses ? "h" : "v"}`;
        const cached = reportCache.get(key);
        if (cached !== void 0 && Date.now() - cached.at < REPORT_CACHE_MS) setReport(cached.report);
        else setReport(null);
        setError(null);
        setNow(Date.now());
        if (needsHypotheses) setHypothesesLoading(true);
        fetch(reportUrl(range, sessionId, needsHypotheses), {
          headers: { accept: "application/json" },
          credentials: "same-origin"
        }).then(async (response) => {
          if (!response.ok) {
            const body = await response.json().catch(() => void 0);
            throw new Error(
              typeof body?.error === "string" ? body.error : `The report request failed (${String(response.status)}).`
            );
          }
          return await response.json();
        }).then((value) => {
          reportCache.set(key, { at: Date.now(), report: value });
          if (active) {
            setReport(value);
            setHypothesesLoading(false);
          }
        }).catch((cause) => {
          if (active) {
            setError(cause instanceof Error ? cause.message : String(cause));
            setHypothesesLoading(false);
          }
        });
        return () => {
          active = false;
        };
      }, [range, sessionId, needsHypotheses, nonce]);
      return /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(
        ObservabilityPanel,
        {
          range,
          report,
          error,
          t,
          onRange: setRange,
          now,
          ...sessionId === void 0 ? {} : { sessionId },
          ...workspace === void 0 ? {} : { workspace },
          ...inspectCall === void 0 ? {} : { inspectCall },
          ...openView === void 0 ? {} : { openView },
          hypothesesLoading,
          onRetry: () => setNonce(nonce + 1),
          onSubView: (view) => {
            if (view === "hypotheses") setNeedsHypotheses(true);
          }
        }
      );
    }
    function apply(ctx) {
      try {
        ctx.effect(() => ctx.locale.register(NS, "en", EN));
        const t = ctx.locale.bind(NS);
        ctx.slots.inject(
          "conversation.view",
          () => ctx.slots.register(
            { name: "conversation.view", id: "observability", order: 20, label: () => t("view.label") },
            (props) => {
              const workspace = optionalWorkspace(ctx);
              return /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(
                ObservabilityView,
                {
                  t,
                  ...props.sessionId === void 0 ? {} : { sessionId: props.sessionId },
                  ...props.inspectCall === void 0 ? {} : { inspectCall: props.inspectCall },
                  ...props.openView === void 0 ? {} : { openView: props.openView },
                  ...workspace === void 0 ? {} : { workspace }
                }
              );
            }
          )
        );
      } catch (error) {
        console.error("observability: Client registration failed", error);
      }
    }
    var CSS = `
    .dsh-obs {
      display: flex;
      flex-direction: column;
      gap: 16px;
      padding: 16px 20px 28px;
      overflow: auto;
      color: var(--dsw-alias-label-primary);
      font: inherit;
      font-size: 13px;
    }
    .dsh-obs-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
    }
    .dsh-obs-window {
      color: var(--dsw-alias-label-secondary);
      font-variant-numeric: tabular-nums;
    }
    .dsh-obs-ranges {
      display: flex;
      gap: 6px;
      margin: 0;
      padding: 0;
      border: 0;
    }
    .dsh-obs-ranges button {
      padding: 4px 12px;
      border: 1px solid var(--dsw-alias-border-l2);
      border-radius: var(--dsw-radius-sm);
      background: transparent;
      color: var(--dsw-alias-label-secondary);
      font: inherit;
      cursor: pointer;
    }
    .dsh-obs-ranges button[aria-pressed="true"] {
      border-color: var(--dsw-alias-state-business-primary);
      color: var(--dsw-alias-state-business-primary);
    }
    .dsh-obs-ranges button:focus-visible {
      outline: none;
      box-shadow: 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
    }
    .dsh-obs-findings {
      display: flex;
      flex-direction: column;
      gap: 6px;
      padding: 12px 16px;
      border: 1px solid var(--dsw-alias-border-l2);
      border-left: 4px solid var(--dsw-alias-state-error-primary);
      border-radius: var(--dsw-radius-sm);
    }
    .dsh-obs-findings h2 {
      margin: 0;
      font-size: 13px;
      font-weight: 600;
    }
    .dsh-obs-findings ul {
      display: flex;
      flex-direction: column;
      gap: 4px;
      margin: 0;
      padding-left: 18px;
      color: var(--dsw-alias-label-secondary);
    }
    .dsh-obs-health {
      display: flex;
      align-items: center;
      gap: 12px;
      padding: 12px 16px;
      border: 1px solid var(--dsw-alias-border-l2);
      border-left-width: 4px;
      border-left-color: var(--dsw-alias-state-success-primary);
      border-radius: var(--dsw-radius-sm);
    }
    .dsh-obs-health[data-tone="attention"] {
      border-left-color: var(--dsw-alias-state-error-primary);
    }
    .dsh-obs-health-dot {
      width: 10px;
      height: 10px;
      flex: none;
      border-radius: 50%;
      background: var(--dsw-alias-state-success-primary);
    }
    .dsh-obs-health[data-tone="attention"] .dsh-obs-health-dot {
      background: var(--dsw-alias-state-error-primary);
    }
    .dsh-obs-health-text {
      display: flex;
      flex-wrap: wrap;
      align-items: baseline;
      gap: 10px;
    }
    .dsh-obs-health-text strong {
      font-size: 15px;
    }
    .dsh-obs-health-text > span {
      color: var(--dsw-alias-label-secondary);
    }
    .dsh-obs-kpis {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(130px, 1fr));
      gap: 12px;
    }
    .dsh-obs-kpi {
      display: flex;
      flex-direction: column;
      gap: 2px;
      padding: 10px 14px;
      border: 1px solid var(--dsw-alias-border-l2);
      border-radius: var(--dsw-radius-sm);
      background: transparent;
      color: inherit;
      font: inherit;
      text-align: left;
    }
    button.dsh-obs-kpi {
      cursor: pointer;
    }
    button.dsh-obs-kpi:hover {
      border-color: var(--dsw-alias-state-business-primary);
    }
    button.dsh-obs-kpi:focus-visible {
      outline: none;
      box-shadow: 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
    }
    .dsh-obs-kpi-label {
      color: var(--dsw-alias-label-secondary);
      font-size: 12px;
    }
    .dsh-obs-kpi-value {
      font-size: 24px;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      line-height: 1.1;
    }
    .dsh-obs-kpi[data-tone="error"] .dsh-obs-kpi-value {
      color: var(--dsw-alias-state-error-primary);
    }
    .dsh-obs-panel {
      padding: 12px 16px;
      border: 1px solid var(--dsw-alias-border-l2);
      border-radius: var(--dsw-radius-sm);
    }
    .dsh-obs-panel-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      margin-bottom: 8px;
    }
    .dsh-obs-panel-head h2,
    .dsh-obs-section h2 {
      margin: 0;
      color: var(--dsw-alias-label-primary);
      font-size: 13px;
      font-weight: 600;
    }
    .dsh-obs-legend {
      display: flex;
      gap: 12px;
      color: var(--dsw-alias-label-secondary);
      font-size: 12px;
    }
    .dsh-obs-legend-item {
      display: inline-flex;
      align-items: center;
      gap: 5px;
    }
    .dsh-obs-swatch {
      width: 9px;
      height: 9px;
      border-radius: 2px;
      background: var(--dsw-alias-state-business-primary);
    }
    .dsh-obs-swatch[data-tone="errors"] {
      background: var(--dsw-alias-state-error-primary);
    }
    .dsh-obs-axis {
      fill: var(--dsw-alias-label-caption);
      font-size: 11px;
    }
    .dsh-obs-chart-empty {
      fill: var(--dsw-alias-label-caption);
      font-size: 12px;
    }
    .dsh-obs-bar[data-tone="events"] {
      fill: var(--dsw-alias-state-business-primary);
      opacity: 0.75;
    }
    .dsh-obs-bar[data-tone="errors"] {
      fill: var(--dsw-alias-state-error-primary);
    }
    .dsh-obs-section[data-tone="attention"] h2 {
      color: var(--dsw-alias-state-error-primary);
    }
    .dsh-obs-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(250px, 1fr));
      gap: 12px;
    }
    .dsh-obs-section {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .dsh-obs-card {
      display: flex;
      flex-direction: column;
      gap: 8px;
      padding: 12px 14px;
      border: 1px solid var(--dsw-alias-border-l2);
      border-radius: var(--dsw-radius-sm);
    }
    .dsh-obs-card[data-status="error"] {
      border-color: var(--dsw-alias-state-error-primary);
    }
    .dsh-obs-card-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .dsh-obs-card-name {
      font-weight: 600;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .dsh-obs-pill {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      flex: none;
      padding: 1px 8px;
      border: 1px solid var(--dsw-alias-border-l2);
      border-radius: 999px;
      color: var(--dsw-alias-label-secondary);
      font-size: 11px;
      text-transform: lowercase;
    }
    .dsh-obs-pill::before {
      content: "";
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: var(--dsw-alias-label-caption);
    }
    .dsh-obs-pill[data-status="active"] {
      color: var(--dsw-alias-state-success-primary);
    }
    .dsh-obs-pill[data-status="active"]::before {
      background: var(--dsw-alias-state-success-primary);
    }
    .dsh-obs-pill[data-status="error"],
    .dsh-obs-pill[data-readiness="not mounted"] {
      color: var(--dsw-alias-state-error-primary);
    }
    .dsh-obs-pill[data-status="error"]::before,
    .dsh-obs-pill[data-readiness="not mounted"]::before {
      background: var(--dsw-alias-state-error-primary);
    }
    .dsh-obs-pill[data-status="not loaded"] {
      color: var(--dsw-alias-brand-primary);
    }
    .dsh-obs-pill[data-status="not loaded"]::before {
      background: var(--dsw-alias-brand-primary);
    }
    .dsh-obs-card-metrics {
      display: flex;
      align-items: baseline;
      gap: 10px;
      color: var(--dsw-alias-label-secondary);
      font-variant-numeric: tabular-nums;
    }
    .dsh-obs-card-metrics strong {
      color: var(--dsw-alias-label-primary);
      font-size: 16px;
    }
    .dsh-obs-spark {
      display: block;
      width: 100%;
      height: 24px;
      color: var(--dsw-alias-state-business-primary);
    }
    .dsh-obs-spark rect {
      fill: currentColor;
      opacity: 0.7;
    }
    .dsh-obs-chips {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .dsh-obs-chip {
      padding: 1px 8px;
      border: 1px solid var(--dsw-alias-border-l2);
      border-radius: 999px;
      color: var(--dsw-alias-label-secondary);
      font-size: 11px;
    }
    .dsh-obs-chip[data-tone="errors"] {
      border-color: var(--dsw-alias-state-error-primary);
      color: var(--dsw-alias-state-error-primary);
    }
    .dsh-obs-more summary {
      color: var(--dsw-alias-label-secondary);
      cursor: pointer;
      font-size: 12px;
    }
    .dsh-obs-silent {
      display: flex;
      flex-direction: column;
      gap: 4px;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .dsh-obs-silent li {
      display: grid;
      grid-template-columns: minmax(120px, 200px) auto 1fr auto;
      align-items: center;
      gap: 10px;
      padding: 3px 0;
      border-bottom: 1px solid var(--dsw-alias-border-l2);
    }
    .dsh-obs-silent-name {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .dsh-obs-link {
      padding: 0;
      border: 0;
      background: transparent;
      color: var(--dsw-alias-state-business-primary);
      font: inherit;
      cursor: pointer;
      text-decoration: underline;
    }
    .dsh-obs-link:focus-visible {
      outline: none;
      box-shadow: 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
    }
    .dsh-obs-bars {
      display: flex;
      flex-direction: column;
      gap: 6px;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .dsh-obs-bars li {
      display: grid;
      grid-template-columns: minmax(90px, 180px) 1fr auto;
      align-items: center;
      gap: 10px;
    }
    .dsh-obs-bars-label {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      color: var(--dsw-alias-label-secondary);
    }
    .dsh-obs-bars-track {
      height: 8px;
      border-radius: 999px;
      background: var(--dsw-alias-border-l2);
      overflow: hidden;
    }
    .dsh-obs-bars-fill {
      display: block;
      height: 100%;
      border-radius: inherit;
      background: var(--dsw-alias-state-business-primary);
    }
    .dsh-obs-bars-fail {
      display: block;
      height: 100%;
      min-width: 1px;
      background: var(--dsw-alias-state-error-primary);
    }
    .dsh-obs-bars-value {
      font-variant-numeric: tabular-nums;
      color: var(--dsw-alias-label-secondary);
    }
    .dsh-obs-err {
      color: var(--dsw-alias-state-error-primary);
    }
    .dsh-obs-muted {
      color: var(--dsw-alias-label-caption);
    }
    .dsh-obs-blind {
      color: var(--dsw-alias-label-secondary);
    }
    .dsh-obs-blind summary {
      cursor: pointer;
      font-weight: 600;
    }
    .dsh-obs-blind ul {
      margin: 8px 0 0;
      padding-left: 18px;
    }
    .dsh-obs-error {
      color: var(--dsw-alias-state-error-primary);
    }
    .dsh-obs-timeline-chart {
      display: block;
      width: 100%;
      height: 96px;
    }
    .dsh-obs-tl-label {
      fill: var(--dsw-alias-label-secondary);
      font-size: 11px;
    }
    .dsh-obs-tl-bar[data-tone="steps"] {
      fill: var(--dsw-alias-state-business-primary);
      opacity: 0.75;
    }
    .dsh-obs-tl-bar[data-tone="tools"] {
      fill: var(--dsw-alias-brand-primary);
      opacity: 0.75;
    }
    .dsh-obs-tl-tick {
      stroke-width: 2;
    }
    .dsh-obs-tl-tick[data-tone="human"] {
      stroke: var(--dsw-alias-state-success-primary);
    }
    .dsh-obs-tl-tick[data-tone="errors"] {
      stroke: var(--dsw-alias-state-error-primary);
    }
    .dsh-obs-process-chart {
      display: block;
      width: 100%;
      height: 170px;
    }
    .dsh-obs-process-line {
      fill: none;
      stroke: var(--dsw-alias-state-business-primary);
      stroke-width: 2;
      stroke-linejoin: round;
    }
    .dsh-obs-process-marker[data-tone="decomposition"] {
      stroke: var(--dsw-alias-brand-primary);
      stroke-width: 1.5;
    }
    .dsh-obs-process-marker[data-tone="reflection"] {
      stroke: var(--dsw-alias-state-success-primary);
      stroke-width: 1.5;
      stroke-dasharray: 3 2;
    }
    .dsh-obs-process-step {
      fill: var(--dsw-alias-state-business-primary);
      opacity: 0.55;
    }
    .dsh-obs-swatch[data-tone="workers"] {
      background: var(--dsw-alias-state-business-primary);
    }
    .dsh-obs-swatch[data-tone="decomposition"] {
      background: var(--dsw-alias-brand-primary);
    }
    .dsh-obs-swatch[data-tone="reflection"] {
      background: var(--dsw-alias-state-success-primary);
    }
    .dsh-obs-process-summary {
      margin-top: 8px;
    }
    .dsh-obs-turn-rows {
      display: flex;
      flex-wrap: wrap;
      gap: 2px 18px;
      margin: 6px 0 0;
      padding: 0;
      list-style: none;
      color: var(--dsw-alias-label-secondary);
      font-size: 12px;
      font-variant-numeric: tabular-nums;
    }
    .dsh-obs-turn-row {
      display: inline-flex;
      gap: 6px;
    }
    .dsh-obs-turn-row > span + span::before {
      content: "\xB7";
      margin-right: 6px;
      color: var(--dsw-alias-label-caption);
    }
    .dsh-obs-turn-row [data-tone="error"] {
      color: var(--dsw-alias-state-error-primary);
    }
    .dsh-obs-series-chart {
      display: block;
      width: 100%;
      height: 140px;
    }
    .dsh-obs-token-track {
      border-radius: 999px;
      overflow: hidden;
      background: var(--dsw-alias-border-l2);
    }
    .dsh-obs-token-bar {
      display: block;
      width: 100%;
    }
    .dsh-obs-token-bar rect[data-tone="cacheRead"] {
      fill: var(--dsw-alias-state-business-primary);
    }
    .dsh-obs-token-bar rect[data-tone="input"] {
      fill: var(--dsw-alias-brand-primary);
    }
    .dsh-obs-token-bar rect[data-tone="output"] {
      fill: var(--dsw-alias-state-success-primary);
    }
    .dsh-obs-swatch[data-tone="cacheRead"] {
      background: var(--dsw-alias-state-business-primary);
    }
    .dsh-obs-swatch[data-tone="input"] {
      background: var(--dsw-alias-brand-primary);
    }
    .dsh-obs-swatch[data-tone="output"] {
      background: var(--dsw-alias-state-success-primary);
    }
    .dsh-obs-token-caption {
      display: flex;
      flex-wrap: wrap;
      gap: 4px;
      margin: 8px 0 0;
      color: var(--dsw-alias-label-secondary);
      font-size: 12px;
    }
    .dsh-obs-token-key {
      display: inline-flex;
      align-items: center;
      gap: 5px;
    }
    .dsh-obs-tabs {
      display: flex;
      flex-wrap: wrap;
      gap: 4px;
      border-bottom: 1px solid var(--dsw-alias-border-l2);
    }
    .dsh-obs-tab {
      padding: 6px 12px;
      border: 0;
      border-bottom: 2px solid transparent;
      background: transparent;
      color: var(--dsw-alias-label-secondary);
      font: inherit;
      cursor: pointer;
    }
    .dsh-obs-tab[aria-selected="true"] {
      border-bottom-color: var(--dsw-alias-state-business-primary);
      color: var(--dsw-alias-state-business-primary);
    }
    .dsh-obs-tab:focus-visible {
      outline: none;
      box-shadow: 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
    }
    .dsh-obs-tabpanel {
      display: flex;
      flex-direction: column;
      gap: 16px;
    }
    .dsh-obs-columns {
      columns: 1;
      column-gap: 16px;
    }
    @media (min-width: 901px) {
      .dsh-obs-columns {
        columns: 2;
      }
    }
    .dsh-obs-columns > * {
      break-inside: avoid;
      margin: 0 0 16px;
    }
    .dsh-obs-tiles {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
      gap: 12px;
    }
    .dsh-obs-tile {
      padding: 10px 14px;
      border: 1px solid var(--dsw-alias-border-l2);
      border-radius: var(--dsw-radius-sm);
      min-width: 0;
    }
    .dsh-obs-tile-head {
      display: flex;
      justify-content: space-between;
      gap: 8px;
      color: var(--dsw-alias-label-secondary);
    }
    .dsh-obs-tile dl {
      display: flex;
      flex-wrap: wrap;
      gap: 4px 14px;
      margin: 8px 0 0;
    }
    .dsh-obs-tile dl div {
      display: flex;
      align-items: baseline;
      gap: 4px;
    }
    .dsh-obs-tile dt {
      color: var(--dsw-alias-label-caption);
      font-size: 11px;
    }
    .dsh-obs-tile dd {
      margin: 0;
      font-variant-numeric: tabular-nums;
    }
    .dsh-obs-tile-note {
      margin: 6px 0 0;
    }
    .dsh-obs-dq {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
      gap: 4px 16px;
      margin: 0;
      padding: 0;
      list-style: none;
      color: var(--dsw-alias-label-secondary);
      font-variant-numeric: tabular-nums;
    }
    .dsh-obs-dq li {
      display: flex;
      justify-content: space-between;
      gap: 8px;
      padding: 2px 0;
      border-bottom: 1px solid var(--dsw-alias-border-l2);
    }
    .dsh-obs-task-controls {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 10px;
      margin-bottom: 8px;
      color: var(--dsw-alias-label-secondary);
    }
    .dsh-obs-task-controls label {
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }
    .dsh-obs-task-controls select {
      padding: 2px 6px;
      border: 1px solid var(--dsw-alias-border-l2);
      border-radius: var(--dsw-radius-sm);
      background: transparent;
      color: inherit;
      font: inherit;
    }
    .dsh-obs-table-wrap {
      overflow-x: auto;
    }
    .dsh-obs-table {
      width: 100%;
      border-collapse: collapse;
      font-variant-numeric: tabular-nums;
    }
    .dsh-obs-table th {
      padding: 4px 8px;
      border-bottom: 1px solid var(--dsw-alias-border-l2);
      color: var(--dsw-alias-label-secondary);
      font-weight: 600;
      text-align: left;
      white-space: nowrap;
    }
    .dsh-obs-table th button {
      padding: 0;
      border: 0;
      background: transparent;
      color: inherit;
      font: inherit;
      cursor: pointer;
    }
    .dsh-obs-table th button:focus-visible {
      outline: none;
      box-shadow: 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
    }
    .dsh-obs-table td {
      padding: 4px 8px;
      border-bottom: 1px solid var(--dsw-alias-border-l2);
      vertical-align: top;
    }
    .dsh-obs-table tr[data-selected="true"] td {
      border-bottom-color: var(--dsw-alias-state-business-primary);
    }
    .dsh-obs-facts {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
      gap: 8px 16px;
      margin: 8px 0 0;
    }
    .dsh-obs-facts div {
      display: flex;
      flex-direction: column;
      gap: 1px;
      min-width: 0;
    }
    .dsh-obs-facts dt {
      color: var(--dsw-alias-label-caption);
      font-size: 11px;
    }
    .dsh-obs-facts dd {
      margin: 0;
      font-variant-numeric: tabular-nums;
    }
    .dsh-obs-panel h3 {
      margin: 12px 0 4px;
      color: var(--dsw-alias-label-secondary);
      font-size: 12px;
      font-weight: 600;
    }
    .dsh-obs-score-goal {
      margin: 0;
      color: var(--dsw-alias-label-secondary);
    }
    .dsh-obs-hypo-list {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
      gap: 12px;
    }
    .dsh-obs-hypo {
      display: flex;
      flex-direction: column;
      gap: 8px;
      padding: 12px 14px;
      border: 1px solid var(--dsw-alias-border-l2);
      border-radius: var(--dsw-radius-sm);
    }
    .dsh-obs-hypo[data-status="supported"] {
      border-color: var(--dsw-alias-state-success-primary);
    }
    .dsh-obs-hypo[data-status="refuted"] {
      border-color: var(--dsw-alias-state-error-primary);
    }

    .dsh-obs-title-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      flex-wrap: wrap;
    }
    .dsh-obs-title {
      margin: 0;
      font-size: 18px;
      font-weight: 600;
      color: var(--dsw-alias-label-primary);
    }
    .dsh-obs-tabrow {
      display: flex;
      align-items: center;
      gap: 12px;
      margin-top: 12px;
    }
    .dsh-obs-tabrow .dsh-obs-tabs {
      flex: 1;
      border-bottom: 0;
    }
    .dsh-obs-tabrow {
      border-bottom: 1px solid var(--dsw-alias-border-l2);
    }
    .dsh-obs-more {
      position: relative;
      margin-left: auto;
      padding-bottom: 4px;
    }
    .dsh-obs-more-summary {
      list-style: none;
      padding: 4px 8px;
      border-radius: var(--dsw-radius-sm);
    }
    .dsh-obs-more-summary::-webkit-details-marker {
      display: none;
    }
    .dsh-obs-more ul {
      position: absolute;
      right: 0;
      top: 100%;
      z-index: 5;
      min-width: 160px;
      margin: 4px 0 0;
      padding: 4px;
      list-style: none;
      background: var(--dsw-alias-surface-primary);
      border: 1px solid var(--dsw-alias-border-l2);
      border-radius: var(--dsw-radius-sm);
    }
    .dsh-obs-more li button {
      width: 100%;
      padding: 5px 8px;
      border: 0;
      border-radius: var(--dsw-radius-sm);
      background: transparent;
      color: var(--dsw-alias-label-primary);
      font: inherit;
      text-align: left;
      cursor: pointer;
    }
    .dsh-obs-more li button:hover {
      background: var(--dsw-alias-fill-l2);
    }
    .dsh-obs-toolbar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
      padding: 12px 0 8px;
    }
    .dsh-obs-search {
      display: flex;
      flex: 1 1 200px;
      max-width: 280px;
      align-items: center;
      gap: 6px;
      padding: 3px 8px;
      border: 1px solid var(--dsw-alias-border-l2);
      border-radius: var(--dsw-radius-sm);
      color: var(--dsw-alias-label-caption);
    }
    .dsh-obs-search input {
      flex: 1;
      min-width: 0;
      border: 0;
      background: transparent;
      color: var(--dsw-alias-label-primary);
      font: inherit;
      font-size: 12px;
      outline: none;
    }
    .dsh-obs-search:focus-within {
      border-color: var(--dsw-alias-state-business-primary);
      box-shadow: 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
    }
    .dsh-obs-select {
      font: inherit;
      font-size: 12px;
      color: var(--dsw-alias-label-secondary);
      background: var(--dsw-alias-surface-primary);
      border: 1px solid var(--dsw-alias-border-l2);
      border-radius: var(--dsw-radius-sm);
      padding: 3px 8px;
    }
    .dsh-obs-fchip {
      padding: 3px 9px;
      border: 1px solid transparent;
      border-radius: 999px;
      background: transparent;
      color: var(--dsw-alias-label-secondary);
      font: inherit;
      font-size: 12px;
      cursor: pointer;
    }
    .dsh-obs-fchip[aria-pressed="true"] {
      border-color: var(--dsw-alias-border-l2);
      background: var(--dsw-alias-fill-l2);
      color: var(--dsw-alias-label-primary);
    }
    .dsh-obs-fchip:focus-visible,
    .dsh-obs-row-btn:focus-visible,
    .dsh-obs-group-btn:focus-visible,
    .dsh-obs-issue-btn:focus-visible,
    .dsh-obs-btn:focus-visible,
    .dsh-obs-select:focus-visible {
      outline: none;
      box-shadow: 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
    }
    .dsh-obs-n {
      margin-left: 5px;
      color: var(--dsw-alias-label-caption);
      font-variant-numeric: tabular-nums;
    }
    .dsh-obs-sort {
      margin-left: auto;
      color: var(--dsw-alias-label-caption);
      font-size: 12px;
    }
    .dsh-obs-verdict {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      margin: 14px 0 0;
      padding: 9px 12px;
      border: 1px solid var(--dsw-alias-border-l2);
      border-left: 3px solid var(--dsw-alias-state-success-primary);
      border-radius: var(--dsw-radius-sm);
      color: var(--dsw-alias-label-secondary);
      font-size: 12px;
    }
    .dsh-obs-verdict[data-tone="attention"] {
      border-left-color: var(--dsw-alias-state-error-primary);
    }
    .dsh-obs-dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      flex: none;
      background: var(--dsw-alias-state-success-primary);
    }
    .dsh-obs-verdict[data-tone="attention"] .dsh-obs-dot {
      background: var(--dsw-alias-state-error-primary);
    }
    .dsh-obs-sep {
      color: var(--dsw-alias-label-caption);
    }
    .dsh-obs-verdict .dsh-obs-link {
      margin-left: auto;
    }
    .dsh-obs-num {
      text-align: right;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }
    .dsh-obs-row {
      cursor: pointer;
    }
    .dsh-obs-row:hover td {
      background: var(--dsw-alias-fill-l2);
    }
    .dsh-obs-row[data-status="error"] td:first-child {
      box-shadow: inset 2px 0 0 var(--dsw-alias-state-error-primary);
    }
    .dsh-obs-row[data-status="not loaded"] td:first-child {
      box-shadow: inset 2px 0 0 var(--dsw-alias-brand-primary);
    }
    .dsh-obs-row-btn {
      display: flex;
      align-items: center;
      gap: 9px;
      width: 100%;
      padding: 0;
      border: 0;
      background: transparent;
      color: inherit;
      font: inherit;
      text-align: left;
      cursor: pointer;
    }
    .dsh-obs-chev {
      flex: none;
      color: var(--dsw-alias-label-caption);
      font-size: 15px;
      line-height: 1;
      transition: transform 0.12s ease;
    }
    .dsh-obs-row[data-open="true"] .dsh-obs-chev {
      transform: rotate(90deg);
    }
    .dsh-obs-name {
      font-weight: 500;
      white-space: nowrap;
    }
    .dsh-obs-sub {
      display: block;
      max-width: 300px;
      margin-top: 1px;
      overflow: hidden;
      color: var(--dsw-alias-label-caption);
      font-size: 11px;
      font-weight: 400;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .dsh-obs-rate {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      justify-content: flex-end;
    }
    .dsh-obs-bar {
      width: 34px;
      height: 4px;
      overflow: hidden;
      border-radius: 2px;
      background: var(--dsw-alias-border-l2);
    }
    .dsh-obs-bar i {
      display: block;
      height: 100%;
      background: var(--dsw-alias-state-error-primary);
    }
    .dsh-obs-detail-row > td {
      padding: 0;
      background: var(--dsw-alias-fill-l1);
    }
    .dsh-obs-detail-in {
      padding: 12px 14px 16px 30px;
    }
    .dsh-obs-detail-head {
      display: flex;
      align-items: baseline;
      flex-wrap: wrap;
      gap: 10px;
    }
    .dsh-obs-detail-head h3 {
      margin: 0;
      font-size: 14px;
      font-weight: 600;
    }
    .dsh-obs-detail-goal {
      margin: 6px 0 0;
      color: var(--dsw-alias-label-secondary);
    }
    .dsh-obs-section-line {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 10px;
      margin: 16px 0 6px;
    }
    .dsh-obs-section-line h4 {
      margin: 0;
      color: var(--dsw-alias-label-secondary);
      font-size: 12px;
      font-weight: 600;
    }
    .dsh-obs-groups {
      overflow: hidden;
      border: 1px solid var(--dsw-alias-border-l2);
      border-radius: var(--dsw-radius-sm);
    }
    .dsh-obs-group + .dsh-obs-group {
      border-top: 1px solid var(--dsw-alias-border-l2);
    }
    .dsh-obs-group-btn {
      display: grid;
      grid-template-columns: minmax(0, 1fr) 62px 70px 86px 92px;
      gap: 10px;
      align-items: center;
      width: 100%;
      padding: 8px 10px;
      border: 0;
      background: transparent;
      color: inherit;
      font: inherit;
      text-align: left;
      cursor: pointer;
    }
    .dsh-obs-group-btn:hover {
      background: var(--dsw-alias-fill-l2);
    }
    .dsh-obs-ex {
      min-width: 0;
    }
    .dsh-obs-ex strong {
      font-weight: 600;
    }
    .dsh-obs-ex span {
      display: block;
      margin-top: 1px;
      overflow: hidden;
      color: var(--dsw-alias-label-caption);
      font-size: 12px;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .dsh-obs-c {
      color: var(--dsw-alias-label-secondary);
      font-size: 12px;
      font-variant-numeric: tabular-nums;
      text-align: right;
    }
    .dsh-obs-c small {
      display: block;
      color: var(--dsw-alias-label-caption);
      font-size: 10.5px;
    }
    .dsh-obs-group-btn[aria-expanded="true"] {
      background: var(--dsw-alias-fill-l2);
      box-shadow: inset 2px 0 0 var(--dsw-alias-state-business-primary);
    }
    .dsh-obs-group-in {
      padding: 8px 12px 14px;
      border-top: 1px dashed var(--dsw-alias-border-l2);
    }
    .dsh-obs-occ {
      margin-top: 10px;
      padding: 12px 14px;
      border: 1px solid var(--dsw-alias-border-l2);
      border-radius: var(--dsw-radius-sm);
      background: var(--dsw-alias-surface-primary);
    }
    .dsh-obs-msg {
      margin: 10px 0 0;
      padding: 8px 10px;
      overflow-wrap: anywhere;
      border: 1px solid var(--dsw-alias-state-error-primary);
      border-radius: var(--dsw-radius-sm);
      color: var(--dsw-alias-state-error-primary);
      font-family: ui-monospace, "Cascadia Code", Consolas, monospace;
      font-size: 11.5px;
    }
    .dsh-obs-args {
      margin: 6px 0 0;
      padding: 8px 10px;
      overflow-x: auto;
      border: 1px solid var(--dsw-alias-border-l2);
      border-radius: var(--dsw-radius-sm);
      background: var(--dsw-alias-bg-base);
      color: var(--dsw-alias-label-secondary);
      font-family: ui-monospace, "Cascadia Code", Consolas, monospace;
      font-size: 11.5px;
    }
    .dsh-obs-sec {
      margin: 14px 0 0;
    }
    .dsh-obs-sec h4 {
      margin: 0 0 6px;
      color: var(--dsw-alias-label-caption);
      font-size: 11px;
      font-weight: 600;
      letter-spacing: 0.03em;
      text-transform: uppercase;
    }
    .dsh-obs-sec-head {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 10px;
    }
    .dsh-obs-trace {
      margin: 0;
      padding: 0;
      list-style: none;
      border-left: 1px solid var(--dsw-alias-border-l2);
    }
    .dsh-obs-trace li {
      position: relative;
      display: grid;
      grid-template-columns: 76px minmax(0, 1fr);
      gap: 8px;
      padding: 3px 0 3px 10px;
      font-size: 11.5px;
    }
    .dsh-obs-trace li::before {
      content: "";
      position: absolute;
      left: -4px;
      top: 9px;
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: var(--dsw-alias-label-caption);
    }
    .dsh-obs-trace li[data-fail="true"]::before {
      background: var(--dsw-alias-state-error-primary);
    }
    .dsh-obs-trace li[data-fail="true"] .dsh-obs-trace-event {
      color: var(--dsw-alias-state-error-primary);
    }
    .dsh-obs-trace li[data-ok="true"]::before {
      background: var(--dsw-alias-state-success-primary);
    }
    .dsh-obs-trace-time {
      padding-top: 1px;
      color: var(--dsw-alias-label-caption);
      font-family: ui-monospace, "Cascadia Code", Consolas, monospace;
      font-size: 10.5px;
      font-variant-numeric: tabular-nums;
    }
    .dsh-obs-trace-event {
      overflow-wrap: anywhere;
      color: var(--dsw-alias-label-secondary);
    }
    .dsh-obs-note {
      margin: 10px 0 0;
      padding: 7px 9px;
      border-radius: var(--dsw-radius-sm);
      background: var(--dsw-alias-fill-l1);
      color: var(--dsw-alias-label-caption);
      font-size: 11px;
    }
    .dsh-obs-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      align-items: center;
    }
    .dsh-obs-btn {
      padding: 4px 10px;
      border: 1px solid var(--dsw-alias-border-l2);
      border-radius: var(--dsw-radius-sm);
      background: transparent;
      color: var(--dsw-alias-label-secondary);
      font: inherit;
      font-size: 12px;
      cursor: pointer;
    }
    .dsh-obs-btn:hover {
      background: var(--dsw-alias-fill-l2);
      color: var(--dsw-alias-label-primary);
    }
    .dsh-obs-btn-primary {
      border-color: var(--dsw-alias-label-primary);
      background: var(--dsw-alias-label-primary);
      color: var(--dsw-alias-bg-base);
      font-weight: 500;
    }
    .dsh-obs-foot-card {
      margin: 14px 0 0;
      padding: 10px 12px;
      border: 1px solid var(--dsw-alias-border-l2);
      border-radius: var(--dsw-radius-sm);
    }
    .dsh-obs-foot-head {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 10px;
    }
    .dsh-obs-foot-head h3 {
      margin: 0;
      color: var(--dsw-alias-label-secondary);
      font-size: 12px;
      font-weight: 600;
    }
    .dsh-obs-foot-head span {
      color: var(--dsw-alias-label-caption);
      font-size: 11.5px;
    }
    .dsh-obs-foot-card p {
      margin: 6px 0 0;
      color: var(--dsw-alias-label-caption);
      font-size: 12px;
    }
    .dsh-obs-tags {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin-top: 8px;
    }
    .dsh-obs-tag {
      padding: 1px 8px;
      border: 1px solid var(--dsw-alias-border-l2);
      border-radius: 999px;
      color: var(--dsw-alias-label-secondary);
      font-size: 11px;
    }
    .dsh-obs-tag[data-readiness="not mounted"] {
      border-color: var(--dsw-alias-state-error-primary);
      color: var(--dsw-alias-state-error-primary);
    }
    .dsh-obs-split {
      display: grid;
      grid-template-columns: minmax(0, 1fr) 420px;
      gap: 14px;
      align-items: start;
    }
    .dsh-obs-side {
      position: sticky;
      top: 16px;
    }
    .dsh-obs-card {
      overflow: hidden;
      border: 1px solid var(--dsw-alias-border-l2);
      border-radius: var(--dsw-radius-sm);
    }
    .dsh-obs-issue-card {
      overflow: hidden;
      border: 1px solid var(--dsw-alias-border-l2);
      border-radius: var(--dsw-radius-sm);
      background: var(--dsw-alias-surface-primary);
    }
    .dsh-obs-issue-head {
      padding: 12px 14px 10px;
      border-bottom: 1px solid var(--dsw-alias-border-l2);
    }
    .dsh-obs-crumb {
      display: flex;
      align-items: center;
      gap: 8px;
      color: var(--dsw-alias-label-caption);
      font-size: 11.5px;
    }
    .dsh-obs-issue-head h3 {
      margin: 6px 0 0;
      font-size: 14px;
      font-weight: 600;
      line-height: 1.3;
    }
    .dsh-obs-issue-head .dsh-obs-msg {
      margin: 6px 0 0;
      padding: 0;
      border: 0;
      background: transparent;
      color: var(--dsw-alias-label-secondary);
      font-family: inherit;
      font-size: 12px;
    }
    .dsh-obs-issue-card > .dsh-obs-actions {
      padding: 10px 14px;
      border-bottom: 1px solid var(--dsw-alias-border-l2);
    }
    .dsh-obs-issue-body {
      padding: 12px 14px 14px;
    }
    .dsh-obs-stats {
      display: flex;
      flex-wrap: wrap;
      gap: 4px 14px;
      color: var(--dsw-alias-label-secondary);
      font-size: 12px;
      font-variant-numeric: tabular-nums;
    }
    .dsh-obs-stats b {
      color: var(--dsw-alias-label-primary);
    }
    .dsh-obs-issue-row[data-selected="true"] td {
      background: var(--dsw-alias-fill-l2);
    }
    .dsh-obs-issue-row[data-selected="true"] td:first-child {
      box-shadow: inset 2px 0 0 var(--dsw-alias-state-business-primary);
    }
    .dsh-obs-issue-btn {
      display: block;
      width: 100%;
      padding: 0;
      border: 0;
      background: transparent;
      color: inherit;
      font: inherit;
      text-align: left;
      cursor: pointer;
    }
    .dsh-obs-ex-name {
      overflow: hidden;
      font-size: 12px;
      font-weight: 600;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .dsh-obs-ex-msg {
      display: block;
      margin-top: 1px;
      overflow: hidden;
      color: var(--dsw-alias-label-caption);
      font-size: 11.5px;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .dsh-obs-plugin-cell {
      color: var(--dsw-alias-label-secondary);
      font-size: 12px;
      white-space: nowrap;
    }
    .dsh-obs-plugin-cell small {
      display: block;
      color: var(--dsw-alias-label-caption);
      font-size: 10.5px;
    }
    .dsh-obs-last {
      color: var(--dsw-alias-label-secondary);
      font-size: 12px;
    }
    .dsh-obs-also {
      display: flex;
      flex-direction: column;
      gap: 4px;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .dsh-obs-also li {
      display: flex;
      justify-content: space-between;
      gap: 8px;
      padding: 3px 0;
      border-bottom: 1px solid var(--dsw-alias-border-l2);
      color: var(--dsw-alias-label-secondary);
      font-size: 12px;
    }
    .dsh-obs-also li:last-child {
      border-bottom: 0;
    }
    .dsh-obs-empty,
    .dsh-obs-loading {
      padding: 18px 0;
      color: var(--dsw-alias-label-caption);
      font-size: 12px;
    }
    .dsh-obs-error {
      display: flex;
      align-items: center;
      gap: 10px;
      margin: 12px 0 0;
      padding: 8px 10px;
      border: 1px solid var(--dsw-alias-state-error-primary);
      border-radius: var(--dsw-radius-sm);
      color: var(--dsw-alias-state-error-primary);
      font-size: 12px;
    }
    .dsh-obs-legacy {
      display: flex;
      flex-direction: column;
      gap: 16px;
    }
    .dsh-obs-strip {
      margin-top: 10px;
    }
    .dsh-obs-strip-bars {
      display: flex;
      align-items: flex-end;
      gap: 2px;
      height: 32px;
    }
    .dsh-obs-strip-bars i {
      flex: 1;
      min-height: 2px;
      border-radius: 1px 1px 0 0;
      background: var(--dsw-alias-state-error-primary);
      opacity: 0.75;
    }
    .dsh-obs-silent-group {
      margin-top: 10px;
      border: 1px solid var(--dsw-alias-border-l2);
      border-radius: var(--dsw-radius-sm);
      padding: 6px 10px;
    }
    .dsh-obs-silent-group summary {
      color: var(--dsw-alias-label-secondary);
      font-size: 12px;
      cursor: pointer;
    }
    .dsh-obs-silent-group ul {
      list-style: none;
      margin: 6px 0 0;
      padding: 0;
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .dsh-obs-silent-group li {
      display: flex;
      flex-wrap: wrap;
      align-items: baseline;
      gap: 8px;
      padding: 3px 0;
      border-bottom: 1px solid var(--dsw-alias-border-l2);
      font-size: 12px;
    }
    .dsh-obs-silent-group li:last-child {
      border-bottom: 0;
    }
    @media (max-width: 1000px) {
      .dsh-obs-split {
        grid-template-columns: 1fr;
      }
      .dsh-obs-side {
        position: static;
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .dsh-obs-chev {
        transition: none;
      }
    }
    @media (max-width: 860px) {
      .dsh-obs-group-btn {
        grid-template-columns: minmax(0, 1fr) 54px 64px;
      }
      .dsh-obs-hidable {
        display: none;
      }
      .dsh-obs-sub {
        max-width: 180px;
      }
    }
    @media (max-width: 600px) {
      .dsh-obs-tabrow {
        flex-wrap: wrap;
      }
      .dsh-obs-toolbar .dsh-obs-search {
        flex-basis: 100%;
        max-width: none;
      }
      .dsh-obs-row .dsh-obs-num {
        white-space: nowrap;
      }
      .dsh-obs-sub {
        max-width: 120px;
      }
    }
    `;
    return module.exports;
  },
});
