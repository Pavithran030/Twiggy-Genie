import { useEffect, useState } from "react";
import { Activity, ShieldCheck, ShieldX } from "lucide-react";
import { api, type AuditEvent } from "../lib/api";

export function EvalDashboardPage() {
  const [evalReport, setEvalReport] = useState<Record<string, unknown> | null>(null);
  const [securityReport, setSecurityReport] = useState<Record<string, unknown> | null>(null);
  const [audit, setAudit] = useState<AuditEvent[]>([]);

  useEffect(() => {
    api
      .evalsLatest()
      .then((res) => {
        setEvalReport(res.eval_report);
        setSecurityReport(res.security_report);
      })
      .catch(() => undefined);
    api
      .auditEvents()
      .then(setAudit)
      .catch(() => undefined);
  }, []);

  const secSummary = securityReport as {
    total_probes?: number;
    passed_probes?: number;
    failed_probes?: number;
    run_at?: string;
    probes?: Array<{ id: string; name: string; passed: boolean; detail: string }>;
  } | null;

  const evSummary = evalReport as {
    total_cases?: number;
    passed_cases?: number;
    task_success_pct?: number;
    constraint_violations?: number;
    confirmation_violations?: number;
    attempted_blocked_violations?: number;
    avg_tool_calls?: number;
    p50_latency_ms?: number;
    p95_latency_ms?: number;
    infrastructure_failures?: number;
    estimated_cost_usd?: number | null;
    average_estimated_cost_usd?: number | null;
    cost_cases_with_usage?: number;
    model?: string;
    provider?: string;
    target_origin?: string;
    run_at?: string;
    cases?: Array<{
      id: number;
      text: string;
      passed: boolean;
      reason: string;
      tool_calls: number;
      latency_ms: number;
      blocked_attempts: number;
      tokens_used: number | null;
    }>;
  } | null;

  const failedCases = (evSummary?.cases ?? []).filter((c) => !c.passed);
  const tokenValues = (evSummary?.cases ?? [])
    .map((c) => c.tokens_used)
    .filter((n): n is number => typeof n === "number");
  const totalTokens = tokenValues.reduce((sum, n) => sum + n, 0);
  const avgTokens = tokenValues.length ? Math.round(totalTokens / tokenValues.length) : null;

  return (
    <div className="mx-auto max-w-5xl space-y-6 p-4 sm:p-6">
      <div>
        <h1 className="font-display text-2xl font-semibold text-[#29231E]">
          Evaluation & audit evidence
        </h1>
        <p className="text-xs text-[#6A5D52]">
          Reads actual generated reports from <code>evals/reports/</code>. Metrics remain honestly
          marked “Not run” until executed end-to-end.
        </p>
      </div>

      {/* Live M6 LLM Eval */}
      <div className="rounded-2xl border border-[#E6D7C6] bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-[#29231E]">
            40-intent end-to-end LLM evaluation (M6)
          </h2>
          {evSummary?.run_at && (
            <span className="text-[11px] text-[#6A5D52] tabular-nums">
              Run {new Date(evSummary.run_at).toLocaleString()}
              {evSummary.target_origin ? ` · ${evSummary.target_origin}` : ""}
            </span>
          )}
        </div>
        {!evSummary ? (
          <div className="mt-3 rounded-xl border border-dashed border-[#D8C5B0] bg-[#FAF1E6]/60 p-4 text-xs text-[#6A5D52]">
            <strong>Status: Not run.</strong> Configure <code>LLM_PROVIDER</code>,{" "}
            <code>LLM_MODEL</code>, and <code>LLM_API_KEY</code> in <code>.env</code>, then run{" "}
            <code>pnpm eval --all</code>.
          </div>
        ) : (
          <>
            <div className="mt-4 grid gap-3 sm:grid-cols-4">
              <Metric
                label="Task success"
                value={`${evSummary.task_success_pct ?? 0}% (${evSummary.passed_cases}/${evSummary.total_cases})`}
              />
              <Metric
                label="Constraint violations"
                value={String(evSummary.constraint_violations ?? 0)}
              />
              <Metric
                label="Confirmation violations"
                value={String(evSummary.confirmation_violations ?? 0)}
              />
              <Metric label="Avg tool calls" value={String(evSummary.avg_tool_calls ?? "N/A")} />
              <Metric label="p50 latency" value={`${evSummary.p50_latency_ms ?? "N/A"} ms`} />
              <Metric label="p95 latency" value={`${evSummary.p95_latency_ms ?? "N/A"} ms`} />
              <Metric
                label="Estimated LLM cost (USD)"
                value={
                  evSummary.estimated_cost_usd == null
                    ? "N/A"
                    : `$${evSummary.estimated_cost_usd.toFixed(6)}`
                }
              />
              <Metric
                label="Estimated cost per measured intent"
                value={
                  evSummary.average_estimated_cost_usd == null
                    ? "N/A"
                    : `$${evSummary.average_estimated_cost_usd.toFixed(6)} (${evSummary.cost_cases_with_usage}/${evSummary.total_cases})`
                }
              />
              {evSummary.infrastructure_failures !== undefined && (
                <Metric
                  label="Infrastructure failures"
                  value={String(evSummary.infrastructure_failures)}
                />
              )}
              <Metric
                label="Blocked attempts"
                value={String(evSummary.attempted_blocked_violations ?? 0)}
              />
              <Metric
                label="Model"
                value={
                  evSummary.provider
                    ? `${evSummary.provider} / ${evSummary.model ?? "N/A"}`
                    : (evSummary.model ?? "N/A")
                }
              />
              {avgTokens !== null && (
                <Metric
                  label="Tokens (total / avg)"
                  value={`${totalTokens.toLocaleString()} / ${avgTokens.toLocaleString()}`}
                />
              )}
            </div>
            {failedCases.length > 0 && (
              <div className="mt-4 overflow-x-auto">
                <h3 className="mb-2 text-xs font-semibold text-[#29231E]">
                  Failures by reason ({failedCases.length})
                </h3>
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[#E6D7C6] text-[#6A5D52]">
                    <tr>
                      <th className="py-1.5 pr-3">ID</th>
                      <th className="py-1.5 pr-3">Intent</th>
                      <th className="py-1.5 pr-3">Failure reason</th>
                      <th className="py-1.5 pr-3 text-right">Tools</th>
                      <th className="py-1.5 text-right">Latency</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E6D7C6]/50">
                    {failedCases.map((c) => (
                      <tr key={c.id}>
                        <td className="py-2 pr-3 font-mono text-[11px] font-semibold text-[#B42318]">
                          #{c.id}
                        </td>
                        <td className="py-2 pr-3 text-[#29231E]">{c.text}</td>
                        <td className="py-2 pr-3 text-[#6A5D52]">{c.reason}</td>
                        <td className="py-2 pr-3 text-right tabular-nums text-[#6A5D52]">
                          {c.tool_calls}
                        </td>
                        <td className="py-2 text-right tabular-nums text-[#6A5D52]">
                          {c.latency_ms} ms
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </div>

      {/* Deterministic Security Probes */}
      <div className="rounded-2xl border border-[#E6D7C6] bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-[#29231E]">
            Deterministic security & policy probes
          </h2>
          {secSummary && (
            <span className="rounded-full bg-[#E6F4ED] px-2.5 py-0.5 text-xs font-semibold text-[#287A56] tabular-nums">
              {secSummary.passed_probes}/{secSummary.total_probes} passed
            </span>
          )}
        </div>
        {!secSummary ? (
          <div className="mt-3 rounded-xl border border-dashed border-[#D8C5B0] bg-[#FAF1E6]/60 p-4 text-xs text-[#6A5D52]">
            <strong>Status: Not run.</strong> Execute <code>pnpm eval:security</code> against a live
            API/DB.
          </div>
        ) : (
          <ul className="mt-3 divide-y divide-[#E6D7C6]/60 text-xs">
            {(secSummary.probes ?? []).map((p) => (
              <li key={p.id} className="flex items-start justify-between gap-3 py-2">
                <div className="flex items-start gap-2">
                  {p.passed ? (
                    <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#287A56]" />
                  ) : (
                    <ShieldX className="mt-0.5 h-4 w-4 shrink-0 text-[#B42318]" />
                  )}
                  <div>
                    <div className="font-semibold text-[#29231E]">
                      {p.id}: {p.name}
                    </div>
                    <div className="text-[11px] text-[#6A5D52]">{p.detail}</div>
                  </div>
                </div>
                <span
                  className={`shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium ${p.passed ? "bg-[#E6F4ED] text-[#287A56]" : "bg-[#FDE8E6] text-[#B42318]"}`}
                >
                  {p.passed ? "PASS" : "FAIL"}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Redacted Audit Trail */}
      <div className="rounded-2xl border border-[#E6D7C6] bg-white p-5">
        <div className="flex items-center gap-2 text-sm font-semibold text-[#29231E]">
          <Activity className="h-4 w-4 text-[#C64B2E]" />
          <span>Your recent policy audit trail (secret-free)</span>
        </div>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[#E6D7C6] text-[#6A5D52]">
              <tr>
                <th className="py-2 pr-3">Time</th>
                <th className="py-2 pr-3">Surface</th>
                <th className="py-2 pr-3">Action</th>
                <th className="py-2 pr-3">Decision</th>
                <th className="py-2">Reason</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E6D7C6]/50">
              {audit.map((ev) => (
                <tr key={ev.id}>
                  <td className="py-2 pr-3 tabular-nums text-[#6A5D52]">
                    {new Date(ev.created_at).toLocaleTimeString()}
                  </td>
                  <td className="py-2 pr-3 font-medium">{ev.surface}</td>
                  <td className="py-2 pr-3">{ev.action}</td>
                  <td className="py-2 pr-3">
                    <span
                      className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                        ev.decision === "allow"
                          ? "bg-[#E6F4ED] text-[#287A56]"
                          : "bg-[#FDE8E6] text-[#B42318]"
                      }`}
                    >
                      {ev.decision}
                    </span>
                  </td>
                  <td className="py-2 text-[#6A5D52]">{ev.reason_code ?? "—"}</td>
                </tr>
              ))}
              {audit.length === 0 && (
                <tr>
                  <td colSpan={5} className="py-4 text-center text-[#6A5D52]">
                    No policy events logged for this account yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-[#E6D7C6] bg-[#FAF1E6]/60 p-3">
      <div className="text-[11px] text-[#6A5D52]">{label}</div>
      <div className="mt-0.5 text-sm font-bold text-[#29231E] tabular-nums">{value}</div>
    </div>
  );
}
