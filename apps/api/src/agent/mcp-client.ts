import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

export interface McpToolEnvelope<T = unknown> {
  ok: boolean;
  confirmation_id?: string;
  data?: T;
  error?: {
    code: string;
    message: string;
    details?: Record<string, unknown>;
    suggested_action?: string;
  };
  trace_id?: string;
}

export interface AgentMcpSession {
  callTool<T = unknown>(
    name: string,
    args?: Record<string, unknown>
  ): Promise<{ envelope: McpToolEnvelope<T>; isError: boolean; durationMs: number }>;
  listToolNames(): Promise<string[]>;
  close(): Promise<void>;
}

/**
 * Opens a real MCP Streamable HTTP client bound strictly to the authenticated user's bearer token.
 * Auth identity is NEVER placed in tool arguments.
 */
export async function connectAgentMcpClient(
  mcpUrl: string,
  bearerToken: string
): Promise<AgentMcpSession> {
  const transport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
    requestInit: {
      headers: {
        Authorization: `Bearer ${bearerToken}`
      }
    }
  });
  const client = new Client({
    name: "twiggy-genie-agent",
    version: "1.0.0"
  });

  await client.connect(transport);

  return {
    async listToolNames() {
      const res = await client.listTools();
      return res.tools.map((t) => t.name);
    },
    async callTool<T = unknown>(name: string, args: Record<string, unknown> = {}) {
      const start = Date.now();
      const result = await client.callTool({ name, arguments: args });
      const durationMs = Date.now() - start;

      const structured = (result as { structuredContent?: unknown }).structuredContent;
      let envelope: McpToolEnvelope<T>;
      if (structured && typeof structured === "object" && "ok" in structured) {
        envelope = structured as McpToolEnvelope<T>;
      } else {
        const textBlock = Array.isArray(result.content)
          ? (result.content.find(
              (c): c is { type: "text"; text: string } =>
                typeof c === "object" && c !== null && "type" in c && c.type === "text"
            )?.text ?? "")
          : "";
        try {
          envelope = JSON.parse(textBlock) as McpToolEnvelope<T>;
        } catch {
          envelope = {
            ok: !result.isError,
            ...(result.isError
              ? { error: { code: "TEMPORARY_FAILURE", message: textBlock || "Tool call failed." } }
              : { data: textBlock as unknown as T })
          };
        }
      }
      return {
        envelope,
        isError: Boolean(result.isError) || !envelope.ok,
        durationMs
      };
    },
    async close() {
      await client.close().catch(() => undefined);
    }
  };
}
