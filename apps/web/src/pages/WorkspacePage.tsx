import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  BarChart3,
  BookOpen,
  Flame,
  LogOut,
  Menu,
  MessageSquare,
  Mic,
  MicOff,
  Package,
  Send,
  Shield,
  ShoppingBag,
  Sparkles,
  Star,
  Terminal,
  UtensilsCrossed,
  Volume2,
  VolumeX,
  X
} from "lucide-react";
import type { CartView, OrderView, RestaurantSummary, SafetyReceipt } from "@twiggy/contracts";
import {
  api,
  formatINR,
  streamGenieChat,
  type AppMeta,
  type ConversationSummary,
  type UserProfile
} from "../lib/api";
import { CartPanel } from "../components/CartDrawer";
import { OrdersPage } from "../components/OrderTimeline";
import { SafetyReceiptCard } from "../components/SafetyReceiptCard";
import { ToolTracePanel, type TraceItem } from "../components/ToolTracePanel";
import { BrowsePage } from "./BrowsePage";
import { DevelopersPage } from "./DevelopersPage";
import { EvalDashboardPage } from "./EvalDashboardPage";
import { ProfilePage } from "./ProfilePage";

type ViewKey = "chat" | "browse" | "orders" | "profile" | "evals" | "devs";

interface ChatMessageUI {
  id: string;
  role: "user" | "assistant";
  content: string;
  trace?: TraceItem[];
  candidates?: RestaurantSummary[];
  candidatesNotice?: string;
  receipt?: SafetyReceipt;
  order?: OrderView;
  error?: string;
}

const STARTER_PROMPTS = [
  "spicy vegetarian under 300 in 30 min, no peanuts",
  "300 ke andar kuch teekha veg, moongfali nahi",
  "chicken biryani for two",
  "something nice"
];

export function WorkspacePage({
  profile,
  meta,
  onProfileChange,
  onLogout
}: {
  profile: UserProfile;
  meta: AppMeta | null;
  onProfileChange: (next: UserProfile) => void;
  onLogout: () => void;
}) {
  const [view, setView] = useState<ViewKey>("chat");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [mobileCartOpen, setMobileCartOpen] = useState(false);
  const [cart, setCart] = useState<CartView | null>(null);
  const [directPreview, setDirectPreview] = useState<Awaited<
    ReturnType<typeof api.previewOrder>
  > | null>(null);
  const [orders, setOrders] = useState<OrderView[]>([]);
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [activeConvId, setActiveConvId] = useState<string | undefined>(undefined);
  const [messages, setMessages] = useState<ChatMessageUI[]>([]);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [cartBusy, setCartBusy] = useState(false);
  const [cartError, setCartError] = useState<string | null>(null);
  const [listening, setListening] = useState(false);
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const stopDictation = useRef<(() => void) | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const refreshCartAndOrders = async () => {
    const [c, o, convs] = await Promise.all([
      api.getCart().catch(() => null),
      api.listOrders().catch(() => []),
      api.listConversations().catch(() => [])
    ]);
    if (c) setCart(c);
    setOrders(o);
    setConversations(convs);
  };

  useEffect(() => {
    void refreshCartAndOrders();
    const timer = setInterval(() => {
      api
        .getCart()
        .then(setCart)
        .catch(() => undefined);
    }, 10_000);
    return () => clearInterval(timer);
  }, [profile.user_id, profile.version]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, streaming]);

  const chatOrderIds = [...new Set(messages.flatMap((m) => (m.order ? [m.order.order_id] : [])))]
    .filter(
      (id) =>
        !["DELIVERED", "CANCELLED"].includes(orders.find((o) => o.order_id === id)?.status ?? "")
    )
    .sort()
    .join(",");
  useEffect(() => {
    if (view !== "chat" || !chatOrderIds) return;
    const streams = chatOrderIds.split(",").map((id) => {
      const stream = new EventSource(`/api/orders/${encodeURIComponent(id)}/events`, {
        withCredentials: true
      });
      const update = (event: MessageEvent) => {
        try {
          const order = JSON.parse(event.data) as OrderView;
          if (order.order_id !== id) return;
          setOrders((previous) => [order, ...previous.filter((o) => o.order_id !== id)]);
          if (order.status === "DELIVERED" || order.status === "CANCELLED") stream.close();
        } catch {
          /* Ignore invalid event frames; EventSource reconnects on network failure. */
        }
      };
      stream.addEventListener("order.snapshot", update);
      stream.addEventListener("order.updated", update);
      return stream;
    });
    return () => streams.forEach((stream) => stream.close());
  }, [view, chatOrderIds]);

  useEffect(
    () => () => {
      stopDictation.current?.();
      window.speechSynthesis?.cancel();
    },
    []
  );

  const openConversation = async (id: string) => {
    const data = await api.getConversation(id);
    setActiveConvId(id);
    setMessages(
      data.messages
        .filter((m) => m.role === "user" || m.role === "assistant")
        .map((m) => ({
          id: m.id,
          role: m.role as "user" | "assistant",
          content: m.content
        }))
    );
    setView("chat");
    setMobileMenuOpen(false);
  };

  const startNewChat = () => {
    abortRef.current?.abort();
    setActiveConvId(undefined);
    setMessages([]);
    setView("chat");
    setMobileMenuOpen(false);
  };

  const sendTurn = async (
    text: string,
    opts?: {
      ui_action?:
        | "CONFIRM_PREVIEW"
        | "CONFIRM_HIGH_SPEND"
        | "CANCEL_PREVIEW"
        | "CONFIRM_CANCEL_ORDER"
        | "DECLINE_CANCEL_ORDER";
    }
  ) => {
    const trimmed = text.trim();
    if (!trimmed || streaming) return;
    setView("chat");
    setInput("");
    setCartError(null);

    const msgId = `m_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const assistantMsgId = `${msgId}_a`;

    setMessages((prev) => [
      ...prev,
      { id: msgId, role: "user", content: trimmed },
      { id: assistantMsgId, role: "assistant", content: "", trace: [] }
    ]);
    setStreaming(true);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      await streamGenieChat(
        {
          conversation_id: activeConvId,
          message_id: msgId,
          text: trimmed,
          ui_action: opts?.ui_action
        },
        (evt) => {
          setMessages((prev) =>
            prev.map((m) => {
              if (m.id !== assistantMsgId) return m;
              const nextTrace = [...(m.trace ?? [])];
              switch (evt.type) {
                case "turn.started":
                  setActiveConvId(evt.conversation_id);
                  return m;
                case "tool.started":
                  nextTrace.push({
                    id: `${evt.tool}_${nextTrace.length}`,
                    tool: evt.tool,
                    summary: evt.summary,
                    status: "running"
                  });
                  return { ...m, trace: nextTrace };
                case "tool.completed": {
                  const idx = nextTrace.findIndex(
                    (t) => t.tool === evt.tool && t.status === "running"
                  );
                  if (idx >= 0) {
                    nextTrace[idx] = {
                      ...nextTrace[idx]!,
                      status: "completed",
                      duration_ms: evt.duration_ms,
                      detail: evt.sanitized_result
                    };
                  } else {
                    nextTrace.push({
                      id: `${evt.tool}_${nextTrace.length}`,
                      tool: evt.tool,
                      summary: evt.summary,
                      status: "completed",
                      duration_ms: evt.duration_ms,
                      detail: evt.sanitized_result
                    });
                  }
                  return { ...m, trace: nextTrace };
                }
                case "tool.blocked": {
                  const idx = nextTrace.findIndex(
                    (t) => t.tool === evt.tool && t.status === "running"
                  );
                  const blockedItem: TraceItem = {
                    id: `${evt.tool}_${idx >= 0 ? idx : nextTrace.length}`,
                    tool: evt.tool,
                    summary: evt.user_message,
                    status: "blocked",
                    reason_code: evt.reason_code,
                    detail: { message: evt.user_message, details: evt.details }
                  };
                  if (idx >= 0) nextTrace[idx] = blockedItem;
                  else nextTrace.push(blockedItem);
                  return { ...m, trace: nextTrace };
                }
                case "candidates.ready":
                  return { ...m, candidates: evt.restaurants, candidatesNotice: evt.notice };
                case "cart.updated":
                  setCart(evt.cart_snapshot);
                  return m;
                case "preview.ready":
                  return { ...m, receipt: evt.public_receipt };
                case "order.updated":
                  setOrders((prevOrders) => {
                    const exists = prevOrders.some(
                      (o) => o.order_id === evt.order_snapshot.order_id
                    );
                    return exists
                      ? prevOrders.map((o) =>
                          o.order_id === evt.order_snapshot.order_id ? evt.order_snapshot : o
                        )
                      : [evt.order_snapshot, ...prevOrders];
                  });
                  return { ...m, order: evt.order_snapshot };
                case "assistant.delta":
                  return { ...m, content: m.content + evt.text };
                case "error":
                  return { ...m, error: `${evt.code}: ${evt.message}` };
                case "turn.completed":
                  return m;
              }
            })
          );
        },
        controller.signal
      );
      void refreshCartAndOrders();
    } catch (err) {
      if ((err as Error).name !== "AbortError") {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantMsgId
              ? {
                  ...m,
                  error: err instanceof Error ? err.message : "Streaming error.",
                  content:
                    m.content ||
                    "Connection interrupted. Check your orders and cart before retrying."
                }
              : m
          )
        );
      }
    } finally {
      setStreaming(false);
    }
  };

  // Optional browser voice dictation -> populates input for explicit review (never auto-sends/confirms)
  const toggleVoice = () => {
    type SpeechRecognitionLike = {
      lang: string;
      interimResults: boolean;
      onresult: (e: { results: ArrayLike<{ 0: { transcript: string } }> }) => void;
      onerror: () => void;
      onend: () => void;
      start: () => void;
      stop: () => void;
    };
    const w = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    };
    const Ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!Ctor) {
      setCartError("Voice recognition is not supported in this browser.");
      return;
    }
    if (listening) {
      stopDictation.current?.();
      setListening(false);
      return;
    }
    const rec = new Ctor();
    rec.lang = "en-IN";
    rec.interimResults = false;
    setListening(true);
    rec.onresult = (e) => {
      const first = e.results[0]?.[0]?.transcript;
      if (first) setInput((prev) => (prev ? `${prev} ${first}` : first));
    };
    const finish = () => {
      stopDictation.current = null;
      setListening(false);
    };
    rec.onerror = finish;
    rec.onend = finish;
    stopDictation.current = () => rec.stop();
    try {
      rec.start();
    } catch {
      finish();
      setCartError("Could not start voice dictation.");
    }
  };

  const speakMessage = (message: ChatMessageUI) => {
    if (!window.speechSynthesis) return;
    window.speechSynthesis.cancel();
    if (speakingId === message.id) {
      setSpeakingId(null);
      return;
    }
    const utterance = new SpeechSynthesisUtterance(message.content);
    utterance.lang = "en-IN";
    utterance.onend = utterance.onerror = () =>
      setSpeakingId((current) => (current === message.id ? null : current));
    setSpeakingId(message.id);
    window.speechSynthesis.speak(utterance);
  };

  const handleCartAction = async (fn: () => Promise<CartView | void>) => {
    setCartBusy(true);
    setCartError(null);
    try {
      const updated = await fn();
      if (updated) setCart(updated);
      else setCart(await api.getCart());
    } catch (err) {
      setCartError(err instanceof Error ? err.message : "Cart action failed.");
    } finally {
      setCartBusy(false);
    }
  };

  const navItems: Array<{ key: ViewKey; label: string; icon: typeof MessageSquare }> = [
    { key: "chat", label: "Genie Chat", icon: MessageSquare },
    { key: "browse", label: "Browse Menu", icon: BookOpen },
    { key: "orders", label: "Orders", icon: Package },
    { key: "profile", label: "Safety Rules", icon: Shield },
    { key: "evals", label: "Eval Evidence", icon: BarChart3 },
    { key: "devs", label: "MCP Setup", icon: Terminal }
  ];

  const handleFormSubmit = (e: FormEvent) => {
    e.preventDefault();
    void sendTurn(input);
  };

  const reviewedDirectQuote =
    directPreview && cart?.pending_preview?.receipt.receipt_id === directPreview.receipt.receipt_id
      ? directPreview
      : null;
  const reviewedChatQuote = Boolean(
    activeConvId &&
    cart?.pending_preview &&
    messages.some((m) => m.receipt?.receipt_id === cart.pending_preview?.receipt.receipt_id)
  );
  const confirmDirectQuote = () => {
    if (!reviewedDirectQuote) return;
    void handleCartAction(async () => {
      if (reviewedDirectQuote.requires_extra_confirmation) {
        const approved = await api.previewOrder({
          prior_confirmation_id: reviewedDirectQuote.confirmation_id,
          acknowledge_high_spend: true,
          expected_cart_version: reviewedDirectQuote.cart_version
        });
        setDirectPreview(approved);
        return api.getCart();
      }
      const order = await api.placeOrder(reviewedDirectQuote.confirmation_id);
      setDirectPreview(null);
      setOrders((prev) => [order, ...prev.filter((o) => o.order_id !== order.order_id)]);
      setView("orders");
      return api.getCart();
    });
  };

  const cartPanel = (
    <CartPanel
      profile={profile}
      cart={
        cart && !reviewedDirectQuote && !reviewedChatQuote
          ? { ...cart, pending_preview: null }
          : cart
      }
      busy={cartBusy || streaming}
      errorMsg={cartError}
      onUpdateQty={(dishId, qty) =>
        void handleCartAction(() => api.updateCartItem(dishId, qty, cart?.version))
      }
      onRemove={(dishId) => void handleCartAction(() => api.removeCartItem(dishId))}
      onClear={() => void handleCartAction(() => api.clearCart())}
      onPreview={() =>
        void handleCartAction(async () => {
          const preview = await api.previewOrder({ expected_cart_version: cart?.version });
          setDirectPreview(preview);
          return api.getCart();
        })
      }
      onConfirmPreview={() => {
        if (reviewedDirectQuote) {
          confirmDirectQuote();
        } else if (reviewedChatQuote) {
          void sendTurn("Confirm order preview", { ui_action: "CONFIRM_PREVIEW" });
        }
      }}
      onConfirmHighSpend={() => {
        if (reviewedDirectQuote) confirmDirectQuote();
        else if (reviewedChatQuote)
          void sendTurn("Confirm high total order", { ui_action: "CONFIRM_HIGH_SPEND" });
      }}
      onCancelPreview={() => {
        if (reviewedDirectQuote) {
          void handleCartAction(async () => {
            await api.revokePreview(reviewedDirectQuote.confirmation_id);
            setDirectPreview(null);
            return api.getCart();
          });
        } else if (reviewedChatQuote)
          void sendTurn("Cancel preview", { ui_action: "CANCEL_PREVIEW" });
      }}
    />
  );

  return (
    <div className="flex h-dvh flex-col bg-[#FFF8F0] lg:flex-row">
      {/* Mobile Header */}
      <header className="flex items-center justify-between border-b border-[#E6D7C6] bg-white px-4 py-3 lg:hidden">
        <button
          type="button"
          onClick={() => setMobileMenuOpen(true)}
          aria-label="Open menu"
          className="rounded-lg p-1.5 text-[#29231E] hover:bg-[#FAF1E6]"
        >
          <Menu className="h-5 w-5" />
        </button>
        <div className="flex items-center gap-1.5 font-display text-base font-semibold text-[#29231E]">
          <UtensilsCrossed className="h-4 w-4 text-[#C64B2E]" />
          Twiggy Genie
        </div>
        <button
          type="button"
          onClick={() => setMobileCartOpen(true)}
          aria-label="Open cart"
          className="relative rounded-lg p-1.5 text-[#29231E] hover:bg-[#FAF1E6]"
        >
          <ShoppingBag className="h-5 w-5" />
          {cart && cart.item_count > 0 && (
            <span className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-[#C64B2E] px-1 text-[10px] font-bold text-white">
              {cart.item_count}
            </span>
          )}
        </button>
      </header>

      {/* Sidebar (Desktop + Mobile Overlay) */}
      <aside
        className={`${
          mobileMenuOpen ? "fixed inset-0 z-40 flex" : "hidden"
        } lg:static lg:flex lg:w-60 lg:shrink-0 lg:flex-col lg:border-r lg:border-[#E6D7C6] lg:bg-[#FAF1E6]/70`}
      >
        {mobileMenuOpen && (
          <div
            className="fixed inset-0 bg-black/30 lg:hidden"
            onClick={() => setMobileMenuOpen(false)}
          />
        )}
        <div className="relative z-10 flex h-full w-64 flex-col border-r border-[#E6D7C6] bg-[#FAF1E6] p-4 lg:w-full lg:border-r-0 lg:bg-transparent">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 font-display text-lg font-semibold text-[#29231E]">
              <UtensilsCrossed className="h-5 w-5 text-[#C64B2E]" />
              <span>Twiggy Genie</span>
            </div>
            <button
              type="button"
              onClick={() => setMobileMenuOpen(false)}
              className="rounded-lg p-1 lg:hidden"
              aria-label="Close menu"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <button
            type="button"
            onClick={startNewChat}
            className="mt-4 flex w-full items-center justify-center gap-1.5 rounded-xl bg-[#29231E] px-3 py-2 text-xs font-semibold text-white hover:bg-[#3F362E]"
          >
            <Sparkles className="h-3.5 w-3.5" />
            New meal request
          </button>

          <nav className="mt-4 space-y-1">
            {navItems.map(({ key, label, icon: Icon }) => (
              <button
                key={key}
                type="button"
                onClick={() => {
                  setView(key);
                  setMobileMenuOpen(false);
                }}
                className={`flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-xs font-medium transition ${
                  view === key
                    ? "bg-white text-[#C64B2E] shadow-xs ring-1 ring-[#E6D7C6]"
                    : "text-[#29231E] hover:bg-white/70"
                }`}
              >
                <Icon className="h-4 w-4" />
                <span>{label}</span>
              </button>
            ))}
          </nav>

          {conversations.length > 0 && (
            <div className="mt-5 flex-1 overflow-y-auto">
              <div className="mb-1.5 px-2 text-[11px] font-medium text-[#6A5D52]">Recent chats</div>
              <div className="space-y-1">
                {conversations.slice(0, 10).map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => void openConversation(c.id)}
                    className={`w-full truncate rounded-lg px-2.5 py-1.5 text-left text-xs ${
                      c.id === activeConvId
                        ? "bg-white font-semibold text-[#29231E]"
                        : "text-[#6A5D52] hover:bg-white/60"
                    }`}
                  >
                    {c.title}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="mt-auto border-t border-[#E6D7C6] pt-3">
            <div className="truncate text-xs font-semibold text-[#29231E]">{profile.email}</div>
            <div className="text-[11px] text-[#6A5D52]">
              {profile.address.city} · {profile.diet}
            </div>
            <button
              type="button"
              onClick={onLogout}
              className="mt-2 inline-flex items-center gap-1.5 text-xs font-medium text-[#6A5D52] hover:text-[#B42318]"
            >
              <LogOut className="h-3.5 w-3.5" />
              Sign out
            </button>
          </div>
        </div>
      </aside>

      {/* Center Main Area */}
      <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {view === "chat" && (
          <>
            <div className="flex-1 overflow-y-auto px-4 py-5 pb-24 sm:px-6 lg:pb-5">
              <div className="mx-auto max-w-2xl space-y-5">
                {meta && !meta.llm_configured && (
                  <div className="rounded-2xl border border-[#E7C27B] bg-[#FEF3DC] p-3.5 text-xs text-[#7A4104]">
                    <strong>LLM provider not configured:</strong> Set <code>LLM_PROVIDER</code>,{" "}
                    <code>LLM_MODEL</code>, and <code>LLM_API_KEY</code> in <code>.env</code> for
                    live Genie chat. <strong>Browse Menu</strong>, cart, Safety Receipts, checkout,
                    live order tracking, and <code>/mcp</code> are all active now.
                  </div>
                )}

                {messages.length === 0 ? (
                  <div className="py-10 text-center">
                    <h1 className="font-display text-3xl font-semibold text-[#29231E]">
                      What are you craving in {profile.address.city}?
                    </h1>
                    <p className="mx-auto mt-2 max-w-md text-sm text-[#6A5D52]">
                      Ask in English or Hinglish. Genie checks every dish against your profile rules
                      and never places an order until you explicitly say yes.
                    </p>
                    <div className="mx-auto mt-6 flex max-w-lg flex-wrap justify-center gap-2">
                      {STARTER_PROMPTS.map((prompt) => (
                        <button
                          key={prompt}
                          type="button"
                          onClick={() => void sendTurn(prompt)}
                          className="rounded-full border border-[#E6D7C6] bg-white px-3.5 py-2 text-xs font-medium text-[#29231E] hover:border-[#C64B2E] hover:text-[#C64B2E]"
                        >
                          {prompt}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : (
                  messages.map((m) => (
                    <div
                      key={m.id}
                      className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}
                    >
                      <div
                        className={`max-w-[92%] space-y-2.5 ${
                          m.role === "user"
                            ? "rounded-2xl bg-[#29231E] px-4 py-2.5 text-sm text-[#FFF8F0]"
                            : "w-full"
                        }`}
                      >
                        {m.role === "user" ? (
                          <p>{m.content}</p>
                        ) : (
                          <>
                            {m.error && (
                              <div className="rounded-xl border border-[#F1B4AD] bg-[#FDE8E6] p-3 text-xs text-[#B42318]">
                                {m.error}
                              </div>
                            )}
                            {m.content && (
                              <div className="rounded-2xl border border-[#E6D7C6] bg-white px-4 py-3 text-sm leading-relaxed text-[#29231E]">
                                {m.content}
                              </div>
                            )}
                            {m.trace && m.trace.length > 0 && <ToolTracePanel items={m.trace} />}
                            {m.candidates && m.candidates.length > 0 && (
                              <div className="space-y-2">
                                {m.candidatesNotice && (
                                  <div className="text-[11px] font-medium text-[#6A5D52]">
                                    {m.candidatesNotice}
                                  </div>
                                )}
                                <div className="grid gap-2.5 sm:grid-cols-2">
                                  {m.candidates.slice(0, 4).map((r) => {
                                    const d = r.matched_dishes[0];
                                    if (!d) return null;
                                    return (
                                      <div
                                        key={`${r.restaurant_id}-${d.dish_id}`}
                                        className="rounded-xl border border-[#E6D7C6] bg-white p-3 text-xs"
                                      >
                                        <div className="flex items-start justify-between gap-2">
                                          <div className="font-semibold text-[#29231E]">
                                            {d.name}
                                          </div>
                                          <span className="font-bold text-[#29231E] tabular-nums">
                                            ₹{d.price}
                                          </span>
                                        </div>
                                        <div className="mt-0.5 text-[11px] text-[#6A5D52]">
                                          {r.name} ({r.restaurant_id}) · {d.dish_id}
                                        </div>
                                        <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-[#6A5D52]">
                                          <span className="rounded bg-[#E6F4ED] px-1.5 py-0.5 font-medium text-[#287A56]">
                                            {d.veg_type}
                                            {d.jain_friendly ? " · Jain" : ""}
                                          </span>
                                          <span className="inline-flex items-center gap-0.5">
                                            <Flame className="h-3 w-3 text-[#C64B2E]" />
                                            {d.spice_level}/5
                                          </span>
                                          <span className="inline-flex items-center gap-0.5">
                                            <Star className="h-3 w-3 fill-[#D97706] text-[#D97706]" />
                                            {d.rating.toFixed(1)}
                                          </span>
                                          <span>{d.eta_minutes}m</span>
                                        </div>
                                      </div>
                                    );
                                  })}
                                </div>
                              </div>
                            )}
                            {m.receipt && (
                              <SafetyReceiptCard
                                receipt={m.receipt}
                                busy={
                                  streaming ||
                                  cartBusy ||
                                  cart?.pending_preview?.receipt.receipt_id !==
                                    m.receipt.receipt_id ||
                                  !reviewedChatQuote
                                }
                                onConfirm={() =>
                                  void sendTurn("Confirm order", { ui_action: "CONFIRM_PREVIEW" })
                                }
                                onConfirmHighSpend={() =>
                                  void sendTurn("Confirm high total", {
                                    ui_action: "CONFIRM_HIGH_SPEND"
                                  })
                                }
                                onCancel={() =>
                                  void sendTurn("Cancel preview", { ui_action: "CANCEL_PREVIEW" })
                                }
                              />
                            )}
                            {m.content &&
                              !streaming &&
                              typeof window.speechSynthesis !== "undefined" && (
                                <button
                                  type="button"
                                  onClick={() => speakMessage(m)}
                                  aria-label={
                                    speakingId === m.id ? "Stop reading reply" : "Read reply aloud"
                                  }
                                  className="inline-flex items-center gap-1 text-xs text-[#6A5D52] hover:text-[#C64B2E]"
                                >
                                  {speakingId === m.id ? (
                                    <VolumeX className="h-4 w-4" />
                                  ) : (
                                    <Volume2 className="h-4 w-4" />
                                  )}
                                  {speakingId === m.id ? "Stop" : "Listen"}
                                </button>
                              )}
                            {m.order && (
                              <div className="rounded-xl border border-[#B8DEC9] bg-[#E6F4ED] p-3 text-xs text-[#287A56]">
                                <strong>Order {m.order.order_id.slice(0, 8)}:</strong>{" "}
                                <span aria-live="polite">
                                  {orders.find((o) => o.order_id === m.order?.order_id)?.status ??
                                    m.order.status}
                                </span>{" "}
                                · {formatINR(m.order.total_paise)} ·{" "}
                                <button
                                  type="button"
                                  onClick={() => setView("orders")}
                                  className="font-semibold underline"
                                >
                                  Track live
                                </button>
                              </div>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  ))
                )}
                <div ref={chatEndRef} />
              </div>
            </div>

            {/* Composer */}
            <form
              onSubmit={handleFormSubmit}
              className="border-t border-[#E6D7C6] bg-white px-4 py-3 sm:px-6"
            >
              <div className="mx-auto flex max-w-2xl items-center gap-2">
                <button
                  type="button"
                  onClick={toggleVoice}
                  aria-label={listening ? "Stop voice dictation" : "Voice dictation"}
                  className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border ${
                    listening
                      ? "border-[#C64B2E] bg-[#FAEAE5] text-[#C64B2E]"
                      : "border-[#E6D7C6] bg-[#FAF1E6] text-[#29231E]"
                  }`}
                >
                  {listening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                </button>
                <input
                  type="text"
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  placeholder="Ask Genie (e.g. spicy veg under 300 in 30 min, no peanuts)..."
                  disabled={streaming}
                  className="flex-1 rounded-xl border border-[#E6D7C6] bg-[#FFFDF9] px-3.5 py-2.5 text-sm disabled:opacity-60"
                />
                <button
                  type="submit"
                  disabled={streaming || !input.trim()}
                  aria-label="Send message"
                  className="flex h-10 items-center gap-1.5 rounded-xl bg-[#C64B2E] px-4 text-xs font-semibold text-white hover:bg-[#A63D24] disabled:opacity-50"
                >
                  <Send className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Send</span>
                </button>
              </div>
            </form>
          </>
        )}

        {view === "browse" && (
          <div className="flex-1 overflow-y-auto pb-20 lg:pb-0">
            <BrowsePage profile={profile} onCartUpdated={setCart} />
          </div>
        )}
        {view === "orders" && (
          <div className="flex-1 overflow-y-auto pb-20 lg:pb-0">
            <OrdersPage orders={orders} onOrdersChange={setOrders} />
          </div>
        )}
        {view === "profile" && (
          <div className="flex-1 overflow-y-auto pb-20 lg:pb-0">
            <ProfilePage profile={profile} onProfileUpdated={onProfileChange} />
          </div>
        )}
        {view === "evals" && (
          <div className="flex-1 overflow-y-auto pb-20 lg:pb-0">
            <EvalDashboardPage />
          </div>
        )}
        {view === "devs" && (
          <div className="flex-1 overflow-y-auto pb-20 lg:pb-0">
            <DevelopersPage meta={meta} />
          </div>
        )}
      </main>

      {/* Desktop Right Live Cart Rail */}
      <aside className="hidden w-[360px] shrink-0 border-l border-[#E6D7C6] bg-[#FFFDF9] lg:block">
        {cartPanel}
      </aside>

      {/* Mobile Bottom Cart Summary Bar */}
      {cart && cart.item_count > 0 && !mobileCartOpen && view !== "orders" && (
        <div className="fixed inset-x-3 bottom-16 z-20 lg:hidden">
          <button
            type="button"
            onClick={() => setMobileCartOpen(true)}
            className="flex w-full items-center justify-between rounded-2xl bg-[#29231E] px-4 py-3 text-xs font-semibold text-white shadow-lg"
          >
            <span>
              {cart.item_count} item{cart.item_count === 1 ? "" : "s"} · {cart.restaurant_name}
            </span>
            <span className="tabular-nums">{formatINR(cart.total_paise)} · View cart</span>
          </button>
        </div>
      )}

      {/* Mobile Slide-Up Cart Sheet */}
      {mobileCartOpen && (
        <div className="fixed inset-0 z-50 flex flex-col justify-end lg:hidden">
          <div className="fixed inset-0 bg-black/40" onClick={() => setMobileCartOpen(false)} />
          <div className="relative max-h-[85dvh] overflow-y-auto rounded-t-3xl bg-[#FFFDF9] shadow-2xl">
            <div className="sticky top-0 flex items-center justify-between border-b border-[#E6D7C6] bg-white px-4 py-3">
              <span className="text-sm font-semibold text-[#29231E]">Cart & Safety Receipt</span>
              <button
                type="button"
                onClick={() => setMobileCartOpen(false)}
                className="rounded-lg p-1"
                aria-label="Close cart"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            {cartPanel}
          </div>
        </div>
      )}
    </div>
  );
}
