import type {
  CartView,
  ChatStreamEvent,
  City,
  Diet,
  OrderView,
  RestaurantSummary,
  SafetyReceipt
} from "@twiggy/contracts";

export interface UserProfile {
  user_id: string;
  email: string;
  is_eval_user: boolean;
  diet: Diet;
  allergens: string[];
  default_budget_paise: number;
  default_budget: number;
  memory_opt_in: boolean;
  version: number;
  address: {
    id: string;
    label: string;
    city: City;
    address_line: string;
    lat: number;
    lng: number;
    version: number;
  };
  addresses: Array<{
    id: string;
    label: string;
    city: City;
    address_line: string;
    lat: number;
    lng: number;
    is_default: boolean;
    version: number;
  }>;
  preferences?: {
    favorite_cuisines: string[];
    favorite_restaurant_ids: string[];
    typical_budget_paise: number | null;
    order_count: number;
    updated_at: string | null;
  };
}

export interface ConversationSummary {
  id: string;
  title: string;
  state: string;
  updated_at: string;
  created_at: string;
}

export interface McpTokenInfo {
  id: string;
  hash_id: string;
  label: string;
  scopes: string[];
  expires_at: string;
  revoked_at: string | null;
  last_used_at: string | null;
  created_at: string;
}

export interface AuditEvent {
  id: string;
  trace_id: string;
  surface: string;
  action: string;
  decision: "allow" | "block" | "error";
  reason_code: string | null;
  details: Record<string, unknown>;
  created_at: string;
}

export interface AppMeta {
  cities: readonly City[];
  cuisines: readonly string[];
  diets: readonly Diet[];
  allergens: readonly string[];
  mcp_url: string;
  high_spend_threshold_paise: number;
  confirmation_ttl_seconds: number;
  simulator_speed_kph: number;
  llm_configured: boolean;
  eval_token_enabled: boolean;
}

export class ApiError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status: number,
    public readonly details?: Record<string, unknown>
  ) {
    super(message);
  }
}

async function jsonRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {})
    },
    ...init
  });
  const body = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    data?: T;
    confirmation_id?: string;
    error?: { code?: string; message?: string; details?: Record<string, unknown> };
  };
  if (!res.ok || body.ok === false) {
    throw new ApiError(
      body.error?.code ?? "TEMPORARY_FAILURE",
      body.error?.message ?? `Request failed (${res.status})`,
      res.status,
      body.error?.details
    );
  }
  return (body.data !== undefined ? body.data : body) as T;
}

export const api = {
  meta: () => fetch("/api/meta").then((r) => r.json() as Promise<AppMeta>),
  readyz: () => fetch("/readyz").then((r) => r.json()),
  signup: (payload: {
    email: string;
    password: string;
    diet: Diet;
    allergens: string[];
    city: City;
    address_label?: string;
    address_line?: string;
    budget: number;
  }) =>
    jsonRequest<{ user: UserProfile; expires_at: string }>("/api/auth/signup", {
      method: "POST",
      body: JSON.stringify(payload)
    }),
  login: (payload: { email: string; password: string }) =>
    jsonRequest<{ user: UserProfile; expires_at: string }>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify(payload)
    }),
  logout: () => jsonRequest<{ ok: boolean }>("/api/auth/logout", { method: "POST" }),
  me: () => jsonRequest<UserProfile>("/api/me"),
  updateProfile: (payload: {
    diet?: Diet;
    allergens?: string[];
    default_budget?: number;
    memory_opt_in?: boolean;
  }) =>
    jsonRequest<UserProfile>("/api/me/profile", {
      method: "PATCH",
      body: JSON.stringify(payload)
    }),
  createAddress: (payload: {
    label: string;
    city: City;
    address_line: string;
    make_default?: boolean;
  }) =>
    jsonRequest<UserProfile>("/api/me/addresses", {
      method: "POST",
      body: JSON.stringify(payload)
    }),
  clearPreferences: () => jsonRequest<void>("/api/me/preferences", { method: "DELETE" }),
  listMcpTokens: () => jsonRequest<McpTokenInfo[]>("/api/auth/mcp-tokens"),
  createMcpToken: (label: string, ttl_hours = 24) =>
    jsonRequest<{ token: string; label: string; expires_at: string; mcp_url: string }>(
      "/api/auth/mcp-token",
      { method: "POST", body: JSON.stringify({ label, ttl_hours }) }
    ),
  revokeMcpToken: (hashId: string) =>
    jsonRequest<{ revoked: boolean }>(`/api/auth/mcp-token/${encodeURIComponent(hashId)}`, {
      method: "DELETE"
    }),
  searchRestaurants: (params: Record<string, string | number | boolean | undefined>) => {
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== "") sp.set(k, String(v));
    }
    return jsonRequest<{
      restaurants: RestaurantSummary[];
      total: number;
      has_more: boolean;
      next_cursor: string | null;
      match_mode: string;
    }>(`/api/restaurants?${sp.toString()}`);
  },
  getMenu: (restaurantId: string) =>
    jsonRequest<{
      restaurant: {
        restaurant_id: string;
        name: string;
        city: City;
        cuisine: string;
        safe_description: string;
        rating: number;
        open_hours: string;
        is_open: boolean;
      };
      dishes: Array<{
        dish_id: string;
        name: string;
        veg_type: "veg" | "egg" | "nonveg";
        jain_friendly: boolean;
        spice_level: number;
        allergens: string[];
        price: number;
        price_paise: number;
        prep_minutes: number;
        eta_minutes: number;
        rating: number;
        eligible: boolean;
        blocked_reasons: string[];
      }>;
    }>(`/api/restaurants/${encodeURIComponent(restaurantId)}/menu`),
  getCart: () => jsonRequest<CartView>("/api/cart"),
  addToCart: (payload: { dish_id: string; quantity?: number; max_total?: number }) =>
    jsonRequest<CartView>("/api/cart/items", {
      method: "POST",
      body: JSON.stringify(payload)
    }),
  updateCartItem: (dishId: string, quantity: number, expected_cart_version?: number) =>
    jsonRequest<CartView>(`/api/cart/items/${encodeURIComponent(dishId)}`, {
      method: "PATCH",
      body: JSON.stringify({ quantity, expected_cart_version })
    }),
  removeCartItem: (dishId: string) =>
    jsonRequest<CartView>(`/api/cart/items/${encodeURIComponent(dishId)}`, {
      method: "DELETE"
    }),
  clearCart: () => jsonRequest<CartView>("/api/cart/clear", { method: "POST" }),
  previewOrder: (payload?: {
    prior_confirmation_id?: string;
    acknowledge_high_spend?: boolean;
    expected_cart_version?: number;
  }) =>
    jsonRequest<{
      confirmation_id: string;
      expires_at: string;
      cart_id: string;
      cart_version: number;
      total_paise: number;
      total: number;
      eta_minutes: number;
      approval_stage: string;
      requires_extra_confirmation: boolean;
      receipt: SafetyReceipt;
    }>("/api/cart/preview", {
      method: "POST",
      body: JSON.stringify(payload ?? {})
    }),
  placeOrder: (confirmation_id: string) =>
    jsonRequest<OrderView>("/api/orders", {
      method: "POST",
      body: JSON.stringify({ confirmation_id })
    }),
  revokePreview: (confirmation_id: string) =>
    jsonRequest<null>("/api/cart/preview/revoke", {
      method: "POST",
      body: JSON.stringify({ confirmation_id })
    }),
  listOrders: () => jsonRequest<OrderView[]>("/api/orders"),
  cancelOrder: (orderId: string, reason?: string) =>
    jsonRequest<OrderView>(`/api/orders/${encodeURIComponent(orderId)}/cancel`, {
      method: "POST",
      body: JSON.stringify({ reason })
    }),
  listConversations: () => jsonRequest<ConversationSummary[]>("/api/conversations"),
  getConversation: (id: string) =>
    jsonRequest<{
      conversation: ConversationSummary & { pending_clarification: string | null };
      messages: Array<{
        id: string;
        client_message_id: string;
        role: "user" | "assistant" | "system";
        content: string;
        created_at: string;
      }>;
    }>(`/api/conversations/${encodeURIComponent(id)}`),
  auditEvents: () => jsonRequest<AuditEvent[]>("/api/audit/events"),
  evalsLatest: () =>
    jsonRequest<{
      eval_report: Record<string, unknown> | null;
      security_report: Record<string, unknown> | null;
    }>("/api/evals/latest")
};

export async function streamGenieChat(
  payload: {
    conversation_id?: string;
    message_id: string;
    text: string;
    ui_action?:
      | "CONFIRM_PREVIEW"
      | "CONFIRM_HIGH_SPEND"
      | "CANCEL_PREVIEW"
      | "CONFIRM_CANCEL_ORDER"
      | "DECLINE_CANCEL_ORDER";
    ui_confirmation_id?: string;
    ui_order_id?: string;
  },
  onEvent: (event: ChatStreamEvent) => void,
  signal?: AbortSignal
): Promise<void> {
  const res = await fetch("/api/chat", {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal
  });
  if (!res.ok || !res.body) {
    const err = await res.json().catch(() => ({ error: { message: "Chat request failed" } }));
    throw new Error(err.error?.message ?? `Chat failed (${res.status})`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const frames = buffer.split("\n\n");
    buffer = frames.pop() ?? "";
    for (const frame of frames) {
      const lines = frame.split("\n");
      let dataStr = "";
      for (const line of lines) {
        if (line.startsWith("data:")) {
          dataStr += line.slice(5).trim();
        }
      }
      if (!dataStr) continue;
      try {
        const parsed = JSON.parse(dataStr) as ChatStreamEvent;
        onEvent(parsed);
      } catch {
        // ignore malformed chunk
      }
    }
  }
}

export function formatINR(paise: number): string {
  const r = paise / 100;
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: paise % 100 === 0 ? 0 : 2
  }).format(r);
}
