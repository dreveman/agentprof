// SPDX-License-Identifier: Apache-2.0

import m from "mithril";
import {spanAcceleratorPresentation} from "../org.pytorch.PyTorchProfiler/views";
import {disclosureRow, disclosureToggle, keepDisclosureKeysLocal} from "../../core/embedder/agentprof_disclosure";
import {Button, ButtonVariant} from "../../widgets/button";
import {eventLinkIcon, eventLinkTitle, type ViewHost} from "../../core/embedder/agentprof_view_host";
import {isId, viewState, type ViewState} from "../../core/embedder/agentprof_view_state";
import type {SqlValue} from "../../trace_processor/query_result";
import type {QueryState} from "./overview_loader";
import {toolDescription} from "./tool_description";
import {modelDisplayName} from "./model_display";
import {deltaInfo, type DeltaMode} from "./baseline";
import {renderDelta} from "./profile_cells";
import {formatCostUsd, numericOrUndefined} from "./profile_format";
import {intervalPosition, nanoseconds, turnDuration} from "./turns_timeline";
import {InferenceView} from "./inference_view";
import {TURN_PAGE_SIZE} from "./overview_queries";
import "./turns_view.scss";

type Row = Record<string, SqlValue>;
/** Where the turns' events come from. */
export interface TurnSource {
  readonly turnDetails: ReadonlyMap<number, QueryState<Row>>;
  readonly loadingMoreTurns?: boolean;
  readonly turnPageError?: string;
  openTurn(id: number): unknown;
  retryTurn(id: number): void;
  moreTurns(): unknown;
}
interface Attrs {
  host: ViewHost;
  rows: Row[];
  /** Reads the steps of a model response. A report may not include them. */
  read?: (sql: string) => Promise<Row[]>;
  exploreInference?: (spanId: number, messageId: number) => void;
  loader: TurnSource;
  /** Turns that are open at first, by prompt ID. */
  open?: readonly number[];
  clockAligned: boolean;
  systemByPrompt?: Map<number, Row>;
  baselineTurns?: Row[];
  baselineSystemByPrompt?: Map<number, Row>;
  deltaMode?: DeltaMode;
}
const text = (value: SqlValue | undefined) =>
  value === null || value === undefined ? "" : String(value);
const number = (value: SqlValue | undefined) => Number(value ?? 0);
const formatMs = (v: SqlValue | undefined) => {
  if (v === null || v === undefined) return undefined;
  const ms = Number(v);
  if (!Number.isFinite(ms)) return undefined;
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${ms.toFixed(1)} ms`;
};
const formatBytes = (v: SqlValue | undefined) => {
  if (v === null || v === undefined) return undefined;
  const bytes = Number(v);
  if (!Number.isFinite(bytes) || bytes <= 0) return undefined;
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${Math.round(bytes)} B`;
};

function renderTurnSystemSummary(
  sys: Row | undefined,
  baselineSys?: Row,
  deltaMode: DeltaMode = "both",
): m.Children {
  if (!sys) return undefined;
  const parts: m.Children[] = [];
  const harnessMs = sys.harness_cpu_ms !== null && sys.harness_cpu_ms !== undefined ? Number(sys.harness_cpu_ms) : undefined;
  const childMs = sys.child_cpu_ms !== null && sys.child_cpu_ms !== undefined ? Number(sys.child_cpu_ms) : undefined;
  const baseHarnessMs = baselineSys?.harness_cpu_ms !== null && baselineSys?.harness_cpu_ms !== undefined ? Number(baselineSys.harness_cpu_ms) : undefined;
  const baseChildMs = baselineSys?.child_cpu_ms !== null && baselineSys?.child_cpu_ms !== undefined ? Number(baselineSys.child_cpu_ms) : undefined;
  if (harnessMs !== undefined || childMs !== undefined) {
    const total = (harnessMs ?? 0) + (childMs ?? 0);
    const baseTotal = baseHarnessMs !== undefined || baseChildMs !== undefined
      ? (baseHarnessMs ?? 0) + (baseChildMs ?? 0) : undefined;
    parts.push(m("span.ap-turn-system__item",
      `CPU ${formatMs(total)} (${formatMs(harnessMs ?? 0)} harness · ${formatMs(childMs ?? 0)} children)`,
      baseTotal !== undefined && renderDelta(
        deltaInfo(total, baseTotal, "duration", deltaMode, "lower_is_better"),
        `Baseline CPU: ${formatMs(baseTotal)}`,
        "",
      )));
  }
  const runnable = formatMs(sys.runnable_ms);
  if (runnable !== undefined) {
    parts.push(m("span.ap-turn-system__item",
      `Runnable ${runnable}`,
      baselineSys?.runnable_ms != null && renderDelta(
        deltaInfo(sys.runnable_ms, baselineSys.runnable_ms, "duration", deltaMode, "lower_is_better"),
        `Baseline runnable: ${formatMs(baselineSys.runnable_ms)}`,
        "",
      )));
  }
  const dState = formatMs(sys.uninterruptible_ms);
  if (dState !== undefined) {
    parts.push(m("span.ap-turn-system__item",
      `D-state ${dState}`,
      baselineSys?.uninterruptible_ms != null && renderDelta(
        deltaInfo(sys.uninterruptible_ms, baselineSys.uninterruptible_ms, "duration", deltaMode, "lower_is_better"),
        `Baseline D-state: ${formatMs(baselineSys.uninterruptible_ms)}`,
        "",
      )));
  }
  const rss = formatBytes(sys.peak_tree_rss_bytes);
  if (rss !== undefined) {
    parts.push(m("span.ap-turn-system__item",
      `Peak tree RSS ${rss}`,
      baselineSys?.peak_tree_rss_bytes != null && renderDelta(
        deltaInfo(sys.peak_tree_rss_bytes, baselineSys.peak_tree_rss_bytes, "bytes", deltaMode, "lower_is_better"),
        `Baseline peak tree RSS: ${formatBytes(baselineSys.peak_tree_rss_bytes)}`,
        "",
      )));
  }
  const children = number(sys.spawned_children);
  const baseChildren = baselineSys !== undefined ? number(baselineSys.spawned_children) : undefined;
  if (children > 0 || (baseChildren !== undefined && baseChildren > 0)) {
    parts.push(m("span.ap-turn-system__item",
      `${children} child process${children === 1 ? "" : "es"}`,
      baseChildren !== undefined && renderDelta(
        deltaInfo(children, baseChildren, "count", deltaMode, "lower_is_better"),
        `Baseline child processes: ${baseChildren}`,
        "",
      )));
  }
  if (parts.length === 0) return undefined;
  return m(".ap-turn-system", m("strong", "System: "),
    parts.flatMap((part, i) => (i === 0 ? [part] : [" · ", part])));
}

const turnsState = (host: ViewHost) => viewState(host, "agentprof.profile.turns");

/** How many turns were loaded. Open turns can be on any page. */
export const loadedTurns = (host: ViewHost) =>
  turnsState(host).value("loaded", isId, TURN_PAGE_SIZE);

export class TurnsView implements m.ClassComponent<Attrs> {
  private state!: ViewState;

  private get expanded() {return this.state.ids("open");}
  private get expandedResponses() {return this.state.ids("responses");}

  oninit({attrs}: m.CVnode<Attrs>) {
    this.state = turnsState(attrs.host);
    for (const id of attrs.open ?? []) this.expanded.add(id);
  }

  private select(host: ViewHost, id: number) {
    host.open({id});
  }

  private bar(
    start: bigint,
    end: bigint,
    origin: bigint,
    limit: bigint,
    kind: string,
    label: string,
    incomplete: boolean,
  ) {
    const position = intervalPosition(start, end, origin, limit);
    return m(
      ".ap-turn-track",
      {"role": "img", "aria-label": label, "title": label},
      m(".ap-turn-interval", {
        className: `ap-turn-interval--${kind}${position.point ? " ap-turn-interval--point" : ""}${incomplete ? " ap-turn-interval--incomplete" : ""}`,
        style: {left: `${position.left}%`, width: `${position.width}%`},
      }),
    );
  }

  private events(
    row: Row,
    {host, loader, clockAligned, systemByPrompt, baselineSystemByPrompt, deltaMode = "both", read, exploreInference}: Attrs,
    baseTurn?: Row,
  ) {
    const id = number(row.prompt_id);
    const state = loader.turnDetails.get(id);
    if (state?.error) {
      return m(
        ".ap-turn-error",
        {role: "alert"},
        "Could not read this turn. ",
        m(Button, {label: "Retry turn", onclick: () => loader.retryTurn(id)}),
      );
    }
    if (!state?.rows) {
      return m("p.ap-muted", {role: "status"}, "Reading turn activity…");
    }
    const origin = nanoseconds(row.start_ts) ?? 0n;
    const limit = nanoseconds(row.display_end_ts) ?? origin;
    const incomplete = number(row.incomplete) !== 0;
    const eventRows = state.rows.map((event) => {
      const kind = text(event.kind);
      const model = kind === "assistant-message";
      const responseId = number(event.id);
      const inference = model && event.inference_steps != null;
      const reply = typeof event.response_text === "string" ? event.response_text.trim() : "";
      const costUsd = numericOrUndefined(event.cost_usd);
      const costInputUsd = numericOrUndefined(event.cost_input_usd);
      const costCacheWriteUsd = numericOrUndefined(event.cost_cache_write_usd);
      const costCacheReadUsd = numericOrUndefined(event.cost_cache_read_usd);
      const costOutputUsd = numericOrUndefined(event.cost_output_usd);
      const hasCostSplit = model && (
        costInputUsd !== undefined ||
        costCacheWriteUsd !== undefined ||
        costCacheReadUsd !== undefined ||
        costOutputUsd !== undefined
      );
      const expandable = inference || (model && (reply.length > 0 || hasCostSplit));
      const steps = number(event.inference_steps);
      const badge = `SGLang · ${steps} ${steps === 1 ? "step" : "steps"} captured`;
      const hardware = inference ? spanAcceleratorPresentation({
        acceleratorLabels: JSON.parse(text(event.inference_devices) || "[]"),
      }) : undefined;
      const prefill = number(event.inference_prefill);
      const decode = number(event.inference_decode);
      const other = steps - prefill - decode;
      const captured = [
        prefill > 0 && `${prefill} prefill`,
        decode > 0 && `${decode} decode`,
        other > 0 && `${other} other`,
      ].filter(Boolean).join(" · ");
      const open = expandable && this.expandedResponses.has(responseId);
      const toggle = () => this.expandedResponses.toggle(responseId);
      const tool = kind === "tool-execution";
      const duration = nanoseconds(event.measured_ns);
      const label = model
        ? "Model response"
        : kind === "provider-request"
          ? "Provider request"
          : kind === "model-call"
            ? `Model task ${text(event.name)}`
            : text(event.name) || kind;
      let description = "";
      if (tool || kind === "script") {
        try {
          description =
            toolDescription(
              text(event.intent) || undefined,
              text(event.arguments) || undefined,
              kind === "script"
                ? {
                    language: text(event.language) || undefined,
                    lineCount:
                      event.line_count === null
                        ? undefined
                        : number(event.line_count),
                    truncated: number(event.args_truncated) !== 0,
                  }
                : undefined,
            ) || "";
        } catch {
          description = "Recorded arguments could not be read";
        }
      }
      if (model) {
        description = [
          costUsd !== undefined ? formatCostUsd(costUsd) : "",
          event.first_content_ms !== null &&
          event.first_content_ms !== undefined
            ? `first content ${number(event.first_content_ms).toFixed(1)} ms`
            : "",
          event.output_tokens !== null && event.output_tokens !== undefined
            ? `${text(event.output_tokens)} output tokens`
            : "",
        ]
          .filter(Boolean)
          .join(" · ");
      } else if (kind === "model-call" && costUsd !== undefined) {
        description = formatCostUsd(costUsd);
      }
      const start = nanoseconds(event.start_ts) ?? origin;
      const end = nanoseconds(event.observed_end_ts) ?? start;
      const missing = number(event.incomplete) !== 0 || duration === undefined;
      const color = model ? "model" : tool ? "tool" : "other";
      const eventRow = m(
        ".ap-turn-event",
        expandable ? {...disclosureRow(open, toggle), className: "ap-turn-event--inference"} : {},
        m(
          ".ap-turn-event-label",
          {
            className:
              number(event.depth) > 0
                ? "ap-turn-event-label--nested"
                : undefined,
          },
          expandable ? m(".ap-response-actions",
            disclosureToggle(open, inference ? `${label}, ${badge}` : label, toggle, {
              label, className: "ap-turn-event-link",
            }),
            inference && m("span.ap-response-engine", {title: hardware?.hardwareText},
              hardware?.icons, m("span", badge),
            ),
            m(Button, {
              icon: eventLinkIcon(host),
              compact: true,
              "aria-label": eventLinkTitle(host, "model response"),
              title: eventLinkTitle(host, "model response"),
              variant: ButtonVariant.Minimal,
              onclick: () => this.select(host, responseId),
            }),
          ) : m(Button, {
            label,
            className: "ap-turn-event-link",
            variant: ButtonVariant.Minimal,
            icon: model ? "smart_toy" : tool ? "build" : "timeline",
            rightIcon: eventLinkIcon(host),
            "aria-label": label,
            title: eventLinkTitle(host, label),
            onclick: () => this.select(host, responseId),
          }),
          expandable ? m(".ap-response-inference",
            description && m("span", {title: "Reported by the agent harness"}, description),
            captured && m("span", {title: "Captured inference steps"}, captured),
            (event.inference_prompt_tokens != null || event.inference_completion_tokens != null) &&
              m("span", {title: "Server-reported prompt and completion tokens"},
                `Server: ${event.inference_prompt_tokens == null ? "—" : number(event.inference_prompt_tokens).toLocaleString()} in / ` +
                `${event.inference_completion_tokens == null ? "—" : number(event.inference_completion_tokens).toLocaleString()} out`,
              ),
            reply && !inference && m("span", {title: "Expand to read recorded reply"}, "Reply recorded"),
          ) : description && m(
            "span.ap-turn-description",
            {title: description},
            description.replace(/\s+/g, " ").slice(0, 240),
          ),
          number(event.is_error) !== 0 && m("span.ap-turn-badge", "Error"),
          text(event.child_session).length > 0 &&
            m(
              "span.ap-turn-description",
              `Child session: ${text(event.child_session)}`,
            ),
          event.child_prompt_id !== null &&
            event.child_prompt_id !== undefined &&
            m(Button, {
              label: "Open child session",
              variant: ButtonVariant.Minimal,
              onclick: () => this.select(host, number(event.child_prompt_id)),
            }),
        ),
        clockAligned
          ? this.bar(
              start,
              end,
              origin,
              limit,
              color,
              `${label}: ${missing ? "incomplete or unknown duration" : turnDuration(duration)}`,
              missing,
            )
          : m("span.ap-muted", "Position unavailable"),
        m(
          "span.ap-turn-event-duration",
          missing ? "Incomplete / unknown" : turnDuration(duration),
        ),
      );
      if (!expandable) return m.fragment({key: responseId}, [eventRow]);
      return m(".ap-turn-response", {
        key: responseId,
        className: open ? "ap-turn-response--open" : undefined,
      },
      eventRow,
      open && m(".ap-turn-response-body",
        hasCostSplit && m(".ap-inference-metrics",
          costUsd !== undefined && m(".ap-inference-metric",
            m(".ap-label", "Total cost"),
            m("strong", formatCostUsd(costUsd)),
          ),
          costInputUsd !== undefined && m(".ap-inference-metric",
            m(".ap-label", "Uncached input"),
            m("strong", formatCostUsd(costInputUsd)),
          ),
          costCacheWriteUsd !== undefined && m(".ap-inference-metric",
            m(".ap-label", "Cache write"),
            m("strong", formatCostUsd(costCacheWriteUsd)),
          ),
          costCacheReadUsd !== undefined && m(".ap-inference-metric",
            m(".ap-label", "Cache read"),
            m("strong", formatCostUsd(costCacheReadUsd)),
          ),
          costOutputUsd !== undefined && m(".ap-inference-metric",
            m(".ap-label", "Output"),
            m("strong", formatCostUsd(costOutputUsd)),
          ),
        ),
        reply && m(
          ".ap-turn-reply",
          m(".ap-label", "Reply"),
          m("p", reply),
          number(event.response_truncated) !== 0 &&
            m("span.ap-muted", "The recording kept only this start of the reply."),
        ),
        inference && !read && m(
          "p.ap-muted",
          "The steps of this response are not included in this report.",
        ),
        inference && read && m(InferenceView, {
          target: {messageId: responseId}, read, host, state: this.state.part(responseId),
          explore: event.inference_span_ids == null || !exploreInference ? undefined :
            () => exploreInference(Number(text(event.inference_span_ids).split(',')[0]), responseId),
          select: (sliceId: number) => this.select(host, sliceId),
        }),
      ));
    });
    const baseSys = baseTurn ? baselineSystemByPrompt?.get(number(baseTurn.prompt_id)) : undefined;
    const baseOrigin = baseTurn ? (nanoseconds(baseTurn.start_ts) ?? 0n) : undefined;
    const baseEnd = baseTurn ? (nanoseconds(baseTurn.display_end_ts) ?? baseOrigin) : undefined;
    const baseRefParts = baseTurn && baseOrigin !== undefined && baseEnd !== undefined ? [
      turnDuration(baseEnd - baseOrigin),
      `Model ${turnDuration(baseTurn.models_only_ns)}`,
      `Tools ${turnDuration(baseTurn.tools_only_ns)}`,
      `${number(baseTurn.model_calls)} responses · ${number(baseTurn.tools)} tools`,
      numericOrUndefined(baseTurn.cost_usd) !== undefined ? formatCostUsd(baseTurn.cost_usd) : undefined,
    ].filter(Boolean) : [];
    return m(
      ".ap-turn-details",
      baseTurn && baseRefParts.length > 0 && m(
        ".ap-turn-baseline-note",
        m("span.ap-baseline-swatch", {"aria-hidden": "true"}),
        m("strong", `Baseline Turn ${text(baseTurn.turn_number)}: `),
        baseRefParts.join(" · "),
      ),
      renderTurnSystemSummary(systemByPrompt?.get(id), baseSys, deltaMode),
      !clockAligned &&
        m(
          "p.ap-muted",
          "Clock conversion errors were reported; proportional positions are unavailable.",
        ),
      incomplete &&
        m(
          "p.ap-muted",
          "Incomplete interaction. This view shows retained work, not a measured completion time.",
        ),
      m(
        ".ap-turn-axis",
        m("span", "0"),
        m("span", turnDuration(limit - origin)),
      ),
      m(
        ".ap-turn-event.ap-turn-run",
        m(Button, {
          label: incomplete ? "Observed run" : "Run",
          variant: ButtonVariant.Minimal,
          onclick: () => this.select(host, id),
        }),
        clockAligned &&
          this.bar(
            origin,
            limit,
            origin,
            limit,
            "other",
            "Recorded interaction extent",
            incomplete,
          ),
        m("span.ap-turn-event-duration", turnDuration(limit - origin)),
      ),
      eventRows,
      eventRows.length === 0 &&
        m(
          "p.ap-muted",
          "No model or tool work was retained for this interaction.",
        ),
      number(state.rows[0]?.total_events) > state.rows.length &&
        m(
          "p.ap-muted",
          `Showing ${state.rows.length} of ${text(state.rows[0]?.total_events)} operations.${host.live ? " Open the full timeline for the rest." : ""}`,
        ),
      host.live && m(Button, {
        label: "Open turn in timeline",
        icon: "timeline",
        onclick: () => this.select(host, id),
      }),
    );
  }

  view({attrs}: m.CVnode<Attrs>) {
    const {rows, loader, clockAligned, host, baselineTurns, deltaMode = "both"} = attrs;
    if (host.live) loadedTurns(host).set(Math.max(rows.length, TURN_PAGE_SIZE));
    const baselineRootByTurn = new Map<number, Row>();
    for (const candidate of baselineTurns ?? []) {
      if (number(candidate.is_subagent) !== 0) continue;
      const num = number(candidate.turn_number);
      if (!baselineRootByTurn.has(num)) baselineRootByTurn.set(num, candidate);
    }
    return m(
      ".ap-turns",
      {onkeydown: keepDisclosureKeysLocal},
      rows.map((row) => {
        const id = number(row.prompt_id);
        const open = this.expanded.has(id);
        const toggle = () => {
          this.expanded.toggle(id);
          if (!open) loader.openTurn(id);
        };
        const baseTurn = number(row.is_subagent) === 0
          ? baselineRootByTurn.get(number(row.turn_number))
          : undefined;
        const session = text(row.session);
        const sessionLabel = session.replace(
          /^([0-9a-f]{8})-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
          "$1",
        );
        const origin = nanoseconds(row.start_ts) ?? 0n;
        const end = nanoseconds(row.display_end_ts) ?? origin;
        const curDurNs = end > origin ? end - origin : 0n;
        const baseOrigin = baseTurn ? (nanoseconds(baseTurn.start_ts) ?? 0n) : undefined;
        const baseEnd = baseTurn ? (nanoseconds(baseTurn.display_end_ts) ?? baseOrigin) : undefined;
        const baseDurNs = baseOrigin !== undefined && baseEnd !== undefined && baseEnd > baseOrigin
          ? baseEnd - baseOrigin : undefined;
        const curDurMs = Number(curDurNs) / 1e6;
        const baseDurMs = baseDurNs !== undefined ? Number(baseDurNs) / 1e6 : undefined;
        const identities: { provider: SqlValue; model: SqlValue }[] =
          JSON.parse(text(row.model_identities) || "[]");
        const modelTitle = identities
          .map((identity) =>
            [
              text(identity.model) || "Model not recorded",
              text(identity.provider),
            ]
              .filter(Boolean)
              .join(" · "),
          )
          .join(" / ");
        const modelLabel = identities
          .map((identity) =>
            [
              modelDisplayName(text(identity.model) || "Model not recorded"),
              text(identity.provider),
            ]
              .filter(Boolean)
              .join(" · "),
          )
          .join(" / ");
        const parts = [
          ["models_only_ns", "Model", "model"],
          ["tools_only_ns", "Tools", "tool"],
          ["overlap_ns", "Overlap", "overlap"],
          ["unattributed_ns", "Unattributed", "gap"],
        ] as const;
        const renderActivityBar = (
          barRow: Row,
          barOrigin: bigint,
          barEnd: bigint,
          scaleNs?: bigint,
          extraClass?: string,
          ariaPrefix = "",
        ) => {
          const durNs = barEnd > barOrigin ? barEnd - barOrigin : 0n;
          const widthStyle = scaleNs !== undefined && scaleNs > 0n && durNs < scaleNs
            ? {width: `${Math.max(2, Number(durNs) / Number(scaleNs) * 100).toFixed(1)}%`}
            : undefined;
          return m(
            `.ap-turn-activity${extraClass ? ` ${extraClass}` : ""}`,
            {
              "role": "img",
              "aria-label":
                `${ariaPrefix}Measured model/tool occupancy; unclassified gaps are not assumed waiting`,
              "style": widthStyle,
            },
            parts.map(([key, label, color]) => {
              const duration = nanoseconds(barRow[key]) ?? 0n;
              const position = intervalPosition(
                barOrigin,
                barOrigin + duration,
                barOrigin,
                barEnd,
              );
              return m("span", {
                className: `ap-turn-activity--${color}`,
                style: {width: `${position.width}%`},
                title: `${ariaPrefix}${label}: ${turnDuration(duration)}`,
              });
            }),
          );
        };
        const scaleNs = baseDurNs !== undefined
          ? (curDurNs > baseDurNs ? curDurNs : baseDurNs)
          : undefined;
        const curCost = numericOrUndefined(row.cost_usd);
        const baseCost = baseTurn ? numericOrUndefined(baseTurn.cost_usd) : undefined;
        return m(
          "article.ap-turn",
          {key: id},
          m(
            ".ap-turn-summary",
            disclosureRow(open, toggle),
            m(
              "header.ap-turn-header",
              disclosureToggle(
                open,
                `${open ? "Collapse" : "Expand"} turn ${text(row.turn_number)} in ${text(row.session)}`,
                toggle,
                {className: "ap-turn-toggle", controls: `ap-turn-${id}`},
              ),
              m("strong.ap-turn-number", `Turn ${text(row.turn_number)}`),
              m(
                "span.ap-turn-session",
                {title: `Session ${session}`},
                `Session ${sessionLabel}`,
              ),
              m(
                "span.ap-muted",
                {title: "Offset from capture start"},
                `+${turnDuration(origin - (nanoseconds(row.capture_start_ts) ?? origin))}`,
              ),
              modelLabel &&
                m("span.ap-turn-models", {title: modelTitle}, modelLabel),
              m(
                ".ap-turn-duration-group",
                m(
                  "strong.ap-turn-duration",
                  number(row.incomplete) && end <= origin
                    ? "Incomplete · duration unknown"
                    : `${number(row.incomplete) ? "Incomplete · observed " : ""}${turnDuration(end - origin)}`,
                ),
                baseDurMs !== undefined && !number(row.incomplete) && !number(baseTurn?.incomplete) &&
                  renderDelta(
                    deltaInfo(curDurMs, baseDurMs, "duration", deltaMode, "lower_is_better"),
                    `Baseline Turn ${text(baseTurn?.turn_number)}: ${turnDuration(baseDurNs)}`,
                  ),
              ),
            ),
            m(
              "p.ap-turn-prompt",
              {title: text(row.prompt_text)},
              text(row.prompt_text).trim() || "Prompt text not recorded",
            ),
            clockAligned && (
              baseTurn && baseOrigin !== undefined && baseEnd !== undefined && scaleNs !== undefined && scaleNs > 0n
                ? m(".ap-compare-bars-stack.ap-turn-activity-compare",
                  m(".ap-compare-bar-row",
                    m("span.ap-compare-bar-row__label", "Current"),
                    m(".ap-compare-bar-row__track", renderActivityBar(row, origin, end, scaleNs)),
                    m("span.ap-compare-bar-row__value", turnDuration(curDurNs))),
                  m(".ap-compare-bar-row.ap-compare-bar-row--baseline",
                    m("span.ap-compare-bar-row__label", m("span.ap-baseline-swatch", {"aria-hidden": "true"}), "Baseline"),
                    m(".ap-compare-bar-row__track", renderActivityBar(baseTurn, baseOrigin, baseEnd, scaleNs, "ap-turn-activity--baseline", "Baseline: ")),
                    m("span.ap-compare-bar-row__value", turnDuration(baseDurNs))))
                : renderActivityBar(row, origin, end)
            ),
            m(
              ".ap-turn-legend",
              parts.map(([key, label, color]) => {
                const curMs = Number(nanoseconds(row[key]) ?? 0n) / 1e6;
                const baseMs = baseTurn ? Number(nanoseconds(baseTurn[key]) ?? 0n) / 1e6 : undefined;
                return m(
                  "span",
                  m("i", {className: `ap-turn-dot--${color}`}),
                  `${label} ${turnDuration(row[key])}`,
                  baseMs !== undefined && renderDelta(
                    deltaInfo(curMs, baseMs, "duration", deltaMode, "lower_is_better"),
                    `Baseline ${label}: ${turnDuration(baseTurn?.[key])}`,
                    "",
                  ),
                );
              }),
              m(
                "span",
                `${number(row.model_calls)} responses`,
                baseTurn && renderDelta(
                  deltaInfo(row.model_calls, baseTurn.model_calls, "count", deltaMode, "neutral"),
                  `Baseline responses: ${number(baseTurn.model_calls)}`,
                  "",
                ),
                ` · ${number(row.tools)} tools`,
                baseTurn && renderDelta(
                  deltaInfo(row.tools, baseTurn.tools, "count", deltaMode, "neutral"),
                  `Baseline tools: ${number(baseTurn.tools)}`,
                  "",
                ),
              ),
              (curCost !== undefined || baseCost !== undefined) &&
                m(
                  "span",
                  {title: "Recorded USD cost for this turn"},
                  curCost !== undefined ? formatCostUsd(curCost) : "Cost not recorded",
                  curCost !== undefined && baseCost !== undefined && renderDelta(
                    deltaInfo(curCost, baseCost, "cost", deltaMode, "lower_is_better"),
                    `Baseline turn cost: ${formatCostUsd(baseCost)}`,
                    "",
                  ),
                ),
              number(row.unmatched_requests) > 0 &&
                m(
                  "span",
                  `${number(row.unmatched_requests)} unmatched requests`,
                ),
            ),
            (number(row.unknown_models) > 0 || number(row.unknown_tools) > 0) &&
              m(
                "p.ap-muted",
                "Some durations are unknown; activity totals include measured work only.",
              ),
          ),
          open &&
            m(
              "div.ap-turn-body",
              {id: `ap-turn-${id}`},
              this.events(row, attrs, baseTurn),
            ),
        );
      }),
      loader.turnPageError &&
        m(
          "p.ap-turn-error",
          {role: "alert"},
          "Could not load more turns. Try again.",
        ),
      number(rows[0]?.total_turns) > rows.length && !host.live &&
        m("p.ap-muted", `This report includes ${rows.length} of ${number(rows[0]?.total_turns)} turns.`),
      number(rows[0]?.total_turns) > rows.length && host.live &&
        m(Button, {
          label: loader.loadingMoreTurns
            ? "Reading more turns…"
            : "Load more turns",
          disabled: loader.loadingMoreTurns,
          onclick: () => loader.moreTurns(),
        }),
    );
  }
}
