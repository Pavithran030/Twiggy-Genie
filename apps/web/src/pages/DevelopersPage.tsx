import { Terminal } from "lucide-react";
import type { AppMeta } from "../lib/api";

const TOOLS = [
  [
    "search_restaurants",
    "Read-only",
    "Filter open restaurants and eligible dishes in the user's city."
  ],
  ["get_menu", "Read-only", "Fetch menu items with eligibility flags and blocked reasons."],
  [
    "add_to_cart",
    "Write",
    "Add a verified dish ID while enforcing diet, allergens, budget, ETA, and open status."
  ],
  [
    "view_cart",
    "Read-only",
    "Return authoritative cart totals, ETA, active rules, and violations."
  ],
  [
    "preview_order",
    "Write",
    "Freeze single-use expiring quote + Safety Receipt (2-stage above ₹2,000)."
  ],
  ["place_order", "Write", "Atomically consume valid confirmation_id to place an immutable order."],
  ["track_order", "Read-only", "Read owned order status and persisted transition timeline."],
  ["cancel_order", "Write", "Cancel owned order while in PLACED or ACCEPTED status."],
  [
    "update_cart",
    "Write (extension)",
    "Atomically SET_QUANTITY, REMOVE, SWAP, or CLEAR active cart."
  ]
];

export function DevelopersPage({ meta }: { meta: AppMeta | null }) {
  const mcpUrl = meta?.mcp_url ?? "http://localhost:3001/mcp";
  const baseUrl = mcpUrl.replace(/\/mcp$/, "");
  const curlCmd = `curl -sS -X POST ${baseUrl}/api/eval/token \\
  -H 'Content-Type: application/json' \\
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'`;

  return (
    <div className="mx-auto max-w-4xl space-y-6 p-4 sm:p-6">
      <div>
        <h1 className="font-display text-2xl font-semibold text-[#29231E]">
          MCP server & evaluator guide
        </h1>
        <p className="text-xs text-[#6A5D52]">
          Remote Streamable HTTP server powered by the official TypeScript MCP SDK v2 (
          <code>@modelcontextprotocol/server</code>). Supports 2025-era and 2026-07-28 clients.
        </p>
      </div>

      <div className="rounded-2xl border border-[#E6D7C6] bg-white p-5 space-y-3">
        <div className="flex items-center gap-2 text-sm font-semibold text-[#29231E]">
          <Terminal className="h-4 w-4 text-[#C64B2E]" />
          <span>Endpoint & token provisioning</span>
        </div>
        <div className="text-xs text-[#6A5D52]">
          Streamable HTTP URL:{" "}
          <code className="rounded bg-[#FAF1E6] px-2 py-0.5 font-semibold text-[#29231E]">
            {mcpUrl}
          </code>
        </div>
        <pre className="overflow-x-auto rounded-xl bg-[#29231E] p-4 text-xs text-[#FFF8F0]">
          {curlCmd}
        </pre>
        <p className="text-xs text-[#6A5D52]">
          Connect with <code>npx @modelcontextprotocol/inspector</code> → choose{" "}
          <strong>Streamable HTTP</strong> → enter <code>{mcpUrl}</code> → add header{" "}
          <code>Authorization: Bearer &lt;token&gt;</code>.
        </p>
      </div>

      <div className="rounded-2xl border border-[#E6D7C6] bg-white p-5">
        <h2 className="text-sm font-semibold text-[#29231E]">Registered typed tools (9)</h2>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[#E6D7C6] text-[#6A5D52]">
              <tr>
                <th className="py-2 pr-4">Tool</th>
                <th className="py-2 pr-4">Access</th>
                <th className="py-2">Behavior</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E6D7C6]/50">
              {TOOLS.map(([name, kind, desc]) => (
                <tr key={name}>
                  <td className="py-2.5 pr-4 font-mono text-[11px] font-semibold text-[#C64B2E]">
                    {name}
                  </td>
                  <td className="py-2.5 pr-4 text-[#6A5D52]">{kind}</td>
                  <td className="py-2.5 text-[#29231E]">{desc}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="rounded-2xl border border-[#E6D7C6] bg-[#FAF1E6] p-4 text-xs text-[#6A5D52]">
        <strong>Auth boundary note:</strong> Manual bearer tokens satisfy the challenge evaluator
        contract. For consumer connectors requiring OAuth discovery/PKCE, add an OAuth authorization
        server in front of <code>requireBearerAuth</code>. Possession of a confirmation ID proves a
        valid recent preview; Genie enforces fresh human approval in-app separately.
      </div>
    </div>
  );
}
