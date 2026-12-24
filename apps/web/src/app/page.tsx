"use client";

import { useState, useRef, useEffect, useCallback } from "react";
import { ArrowUp, Send, Bot, Menu, X, RefreshCw, Clock, CreditCard, ShieldCheck } from "lucide-react";

const API_BASE = process.env.NEXT_PUBLIC_API_BASE || "http://localhost:3001";

type Message = {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  toolCalls?: ToolCall[];
  toolResults?: ToolResult[];
  language?: "en" | "hinglish";
};

type ToolCall = {
  id: string;
  name: string;
  args: any;
  status: "pending" | "completed" | "error";
};

type ToolResult = {
  toolCallId: string;
  name: string;
  result: any;
  error?: string;
};

type CartItem = {
  id: string;
  dishName: string;
  quantity: number;
  totalPricePaise: number;
  allergens: string[];
};

type ActiveConstraints = {
  diet?: string;
  excludedAllergens?: string[];
  maxOrderTotalPaise?: number;
  maxDeliveryMinutes?: number;
  minRating?: number;
};

function formatPaise(paise: number): string {
  const rupees = paise / 100;
  return `₹${rupees.toLocaleString("en-IN", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
}

function isHinglish(text: string): boolean {
  // Simple Hinglish detection: Latin script with common Hindi words
  const hinglishWords = ["haan", "ji", "kar do", "order kar", "please", "kya", "hai", "nahi", "theek"];
  const lower = text.toLowerCase();
  return hinglishWords.some((w) => lower.includes(w));
}

export default function GeniePage() {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [isStreaming, setIsStreaming] = useState(false);
  const [cart, setCart] = useState<{ items: CartItem[]; subtotalPaise: number; totalPaise: number; version: number; constraints: ActiveConstraints; itemCount: number; restaurantName?: string } | null>(null);
  const [order, setOrder] = useState<{ id: string; status: string; totalPaise: number; events: any[] } | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [connectionStatus, setConnectionStatus] = useState<"disconnected" | "connecting" | "connected">("disconnected");
  const [isHinglishMode, setIsHinglishMode] = useState(false);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  // Connect / get token
  const connect = useCallback(async () => {
    setConnectionStatus("connecting");
    try {
      // Use eval token with default profile
      const profile = { diet: "veg", allergens: [], city: "Delhi", budget: 500 };
      const res = await fetch(`${API_BASE}/api/eval/token`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(profile),
      });
      const data = await res.json();
      setToken(data.token);
      setConnectionStatus("connected");

      setMessages((prev) => [
        ...prev,
        {
          id: crypto.randomUUID(),
          role: "system",
          content: "Connected to Twiggy Genie. Your cart is ready. What would you like to order?",
        },
      ]);
    } catch (err) {
      console.error("Connection failed:", err);
      setConnectionStatus("disconnected");
      setMessages((prev) => [
        ...prev,
        {
          id: crypto.randomUUID(),
          role: "system",
          content: "Unable to connect to Twiggy backend. Please make sure the API server is running.",
        },
      ]);
    }
  }, []);

  useEffect(() => {
    connect();
  }, [connect]);

  // Send message
  const sendMessage = useCallback(async (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim() || !token || isStreaming) return;

    const userMessage: Message = {
      id: crypto.randomUUID(),
      role: "user",
      content: input,
      language: isHinglish(input) ? "hinglish" : "en",
    };

    setMessages((prev) => [...prev, userMessage]);
    setInput("");
    inputRef.current?.focus();

    const isHing = isHinglish(input);
    setIsHinglishMode(isHing);

    setIsStreaming(true);

    let assistantId: string;

    try {
      const res = await fetch(`${API_BASE}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: input, token, language: isHing ? "hinglish" : "en" }),
      });

      if (!res.ok || !res.body) {
        throw new Error("Chat request failed");
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let assistantContent = "";
      let currentToolCalls: ToolCall[] = [];
      let currentToolResults: ToolResult[] = [];
      assistantId = crypto.randomUUID();

      // Add empty assistant message
      setMessages((prev) => [...prev, { id: assistantId, role: "assistant", content: "", toolCalls: [], toolResults: [] }]);

      // Read SSE stream
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          const chunk = decoder.decode(value);
          const lines = chunk.split("\n");

          for (const line of lines) {
            if (line.startsWith("data: ")) {
              try {
                const data = JSON.parse(line.slice(6));

                if (data.type === "text") {
                  assistantContent += data.text;
                  setMessages((prev) =>
                    prev.map((m) =>
                      m.id === assistantId ? { ...m, content: assistantContent } : m
                    )
                  );
                } else if (data.type === "tool_call") {
                  currentToolCalls.push({
                    id: data.id,
                    name: data.name,
                    args: data.args,
                    status: "pending",
                  });
                  setMessages((prev) =>
                    prev.map((m) =>
                      m.id === assistantId
                        ? { ...m, toolCalls: [...currentToolCalls] }
                        : m
                    )
                  );
                } else if (data.type === "tool_result") {
                  currentToolResults.push({
                    toolCallId: data.toolCallId,
                    name: data.name,
                    result: data.result,
                    error: data.error,
                  });
                  currentToolCalls = currentToolCalls.map((tc) =>
                    tc.id === data.toolCallId ? { ...tc, status: "completed" } : tc
                  );
                  setMessages((prev) =>
                    prev.map((m) =>
                      m.id === assistantId
                        ? { ...m, toolCalls: [...currentToolCalls], toolResults: [...currentToolResults] }
                        : m
                    )
                  );
                } else if (data.type === "cart_update") {
                  setCart(data.cart);
                } else if (data.type === "order_update") {
                  setOrder(data.order);
                } else if (data.type === "done") {
                  setMessages((prev) =>
                    prev.map((m) =>
                      m.id === assistantId
                        ? { ...m, content: assistantContent, toolCalls: [...currentToolCalls], toolResults: [...currentToolResults] }
                        : m
                    )
                  );
                }
              } catch (err) {
                // Ignore parse errors for incomplete lines
              }
            }
          }
        }
      } catch (err) {
        console.error("SSE read error:", err);
      }

    } catch (err: any) {
      console.error("Chat error:", err);
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantId ? { ...m, content: "Sorry, something went wrong." } : m
        )
      );
    } finally {
      setIsStreaming(false);
    }
  }, [input, token, isStreaming]);

  // Refresh cart
  const refreshCart = useCallback(async () => {
    if (!token) return;
    try {
      const res = await fetch(`${API_BASE}/mcp/tools/view_cart`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      if (res.ok) {
        const data = await res.json();
        setCart(data);
      }
    } catch (err) {
      // Ignore - MCP proxy may not be implemented yet
    }
  }, [token]);

  // Handle approval
  const handleApprove = useCallback(() => {
    if (!token) return;
    setMessages((prev) => [
      ...prev,
      { id: crypto.randomUUID(), role: "user", content: "Yes, place the order." },
    ]);
    // Send approval via chat
    void sendMessage({ preventDefault: () => {} } as React.FormEvent);
  }, [token, sendMessage]);

  return (
    <div className="flex flex-col h-screen bg-background">
      {/* Header */}
      <header className="border-b border-gray-200 bg-card p-4 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded bg-primary flex items-center justify-center text-primary-foreground">
            <Bot size={20} />
          </div>
          <div>
            <h1 className="font-semibold text-lg">Twiggy Genie</h1>
            <p className="text-xs text-muted-foreground">MCP-native food ordering agent</p>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <span className={`text-xs font-medium px-2 py-1 rounded-full ${
            connectionStatus === "connected" ? "bg-green-100 text-green-800" : "bg-red-100 text-red-800"
          }`}>
            {connectionStatus}
          </span>
          <button
            onClick={connect}
            className="text-xs text-muted-foreground hover:text-foreground transition-colors"
            disabled={connectionStatus === "connecting"}
          >
            {connectionStatus === "connecting" ? "Connecting..." : "Reconnect"}
          </button>
        </div>
      </header>

      <div className="flex-1 flex overflow-hidden">
        {/* Left: Chat */}
        <div className="flex-1 flex flex-col min-w-0">
          <div className="flex-1 overflow-y-auto p-4 space-y-4" ref={messagesEndRef}>
            {messages.map((m) => (
              <div key={m.id} className={`flex gap-3 ${m.role === "user" ? "flex-row-reverse" : ""}`}>
                {m.role !== "user" && (
                  <div className="w-8 h-8 rounded bg-primary/10 flex items-center justify-center text-primary shrink-0">
                    <Bot size={16} />
                  </div>
                )}
                <div className="flex-1">
                  {m.role === "user" ? (
                    <div className="bg-primary text-primary-foreground rounded-xl p-3 text-sm max-w-[85%]">
                      {m.content}
                    </div>
                  ) : (
                    <div className="bg-secondary rounded-xl p-3 text-sm max-w-[85%]">
                      {m.content}
                    </div>
                  )}
                  {m.toolCalls && m.toolCalls.length > 0 && (
                    <div className="mt-2 space-y-2">
                      {m.toolCalls.map((tc) => (
                        <div key={tc.id} className="bg-muted rounded p-2 text-xs border border-border">
                          <div className="flex justify-between text-xs font-mono mb-1">
                            <span>{tc.name}</span>
                            <span className={tc.status === "completed" ? "text-green-600" : "text-yellow-600"}>
                              {tc.status}
                            </span>
                          </div>
                          <div className="text-muted-foreground break-all">{JSON.stringify(tc.args).slice(0, 100)}...</div>
                        </div>
                      ))}
                    </div>
                  )}
                  {m.toolResults && m.toolResults.length > 0 && (
                    <div className="mt-2 space-y-1">
                      {m.toolResults.map((tr) => (
                        <div key={tr.toolCallId} className="bg-green-50 border border-green-100 rounded p-2 text-xs">
                          <div className="font-mono text-green-700 mb-1">{tr.name}</div>
                          {tr.error ? (
                            <div className="text-red-600">{tr.error}</div>
                          ) : (
                            <div className="text-green-700 break-all">{JSON.stringify(tr.result).slice(0, 150)}...</div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            ))}
            {isStreaming && (
              <div className="flex gap-2">
                <div className="w-8 h-8 rounded bg-primary/10 flex items-center justify-center text-primary">
                  <Bot size={16} />
                </div>
                <div className="bg-secondary rounded-xl p-3 text-sm">
                  <div className="flex gap-1">
                    <span className="w-1.5 h-1.5 bg-primary rounded-full animate-pulse" />
                    <span className="w-1.5 h-1.5 bg-primary rounded-full animate-pulse" style={{ animationDelay: "0.2s" }} />
                    <span className="w-1.5 h-1.5 bg-primary rounded-full animate-pulse" style={{ animationDelay: "0.4s" }} />
                  </div>
                </div>
              </div>
            )}
          </div>

          <form onSubmit={sendMessage} className="p-4 border-t border-gray-200 bg-card">
            <div className="flex gap-2">
              <input
                ref={inputRef}
                type="text"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder={isHinglishMode ? "Kya order karna hai? (Hinglish OK)" : "What would you like to order?"}
                className="flex-1 rounded-lg border border-input bg-background px-4 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring disabled:opacity-50"
                disabled={!token || isStreaming}
              />
              <button
                type="submit"
                disabled={!input.trim() || !token || isStreaming}
                className="bg-primary text-primary-foreground rounded-lg px-4 py-2 text-sm font-medium hover:bg-primary/90 disabled:opacity-50 transition-colors"
              >
                <Send size={18} />
              </button>
            </div>
            <p className="text-xs text-muted-foreground mt-2">
              {isHinglishMode ? "Hinglish mode detected — replies will be in Hinglish. Constraints remain unchanged." : "Say \"yes\" to confirm an order preview. Say \"make it two\" to double quantity."}
            </p>
          </form>
        </div>

        {/* Right: Cart + Tracking Panel */}
        <div className="w-80 border-l border-gray-200 bg-card flex flex-col">
          <div className="p-4 border-b border-border">
            <div className="flex items-center justify-between mb-3">
              <h2 className="font-semibold">Live Cart</h2>
              <button
                onClick={refreshCart}
                className="text-xs text-muted-foreground hover:text-foreground"
              >
                <RefreshCw size={14} className="inline" />
              </button>
            </div>

            {cart ? (
              <div className="space-y-3">
                <div className="text-xs font-medium text-muted-foreground uppercase tracking-wider">
                  {cart.restaurantName || "No restaurant"}
                </div>
                {cart.items.length === 0 ? (
                  <div className="text-center py-4 text-xs text-muted-foreground">
                    Your cart is empty
                  </div>
                ) : (
                  <div className="space-y-2 max-h-60 overflow-y-auto">
                    {cart.items.map((item) => (
                      <div key={item.id} className="flex justify-between items-start text-xs">
                        <div className="flex-1">
                          <div className="font-medium">{item.dishName}</div>
                          <div className="text-muted-foreground">
                            ×{item.quantity} · {formatPaise(item.totalPricePaise)}
                          </div>
                          {item.allergens.length > 0 && (
                            <div className="text-[10px] text-orange-500 mt-0.5">
                              ⚠ {item.allergens.join(", ")}
                            </div>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
                <div className="pt-2 border-t border-border space-y-1">
                  <div className="flex justify-between text-xs text-muted-foreground">
                    <span>Subtotal</span>
                    <span>{formatPaise(cart.subtotalPaise)}</span>
                  </div>
                  <div className="flex justify-between text-xs text-muted-foreground">
                    <span>Delivery</span>
                    <span>{formatPaise(cart.totalPaise - cart.subtotalPaise)}</span>
                  </div>
                  <div className="flex justify-between text-sm font-semibold">
                    <span>Total</span>
                    <span>{formatPaise(cart.totalPaise)}</span>
                  </div>
                </div>
                <div className="mt-3 space-y-1 text-xs text-muted-foreground">
                  {cart.constraints.diet && <div>Diet: {cart.constraints.diet}</div>}
                  {cart.constraints.excludedAllergens?.length && (
                    <div>Excludes: {cart.constraints.excludedAllergens.join(", ")}</div>
                  )}
                  {cart.constraints.maxOrderTotalPaise && (
                    <div>Budget: {formatPaise(cart.constraints.maxOrderTotalPaise)}</div>
                  )}
                  {cart.constraints.maxDeliveryMinutes && (
                    <div>Max ETA: {cart.constraints.maxDeliveryMinutes} min</div>
                  )}
                </div>
                {cart.itemCount > 0 && (
                  <button
                    className="w-full bg-primary text-primary-foreground py-2 rounded-lg text-sm font-medium hover:bg-primary/90 disabled:opacity-50"
                    disabled={isStreaming}
                    onClick={handleApprove}
                  >
                    Yes — Place Order
                  </button>
                )}
              </div>
            ) : (
              <div className="text-center py-4 text-xs text-muted-foreground">
                No active cart
              </div>
            )}
          </div>

          {/* Order Tracking */}
          {order && (
            <div className="p-4 border-t border-border flex-1 flex-col">
              <h2 className="font-semibold mb-3">Order Tracking</h2>
              <div className="mb-3">
                <div className="flex justify-between text-xs text-muted-foreground mb-1">
                  <span>Order ID</span>
                  <span className="font-mono">{order.id.slice(0, 8)}...</span>
                </div>
                <div className="flex justify-between text-sm font-semibold">
                  <span>Status</span>
                  <span className="text-primary">{order.status}</span>
                </div>
                <div className="flex justify-between text-xs text-muted-foreground mt-1">
                  <span>Total</span>
                  <span>{formatPaise(order.totalPaise)}</span>
                </div>
              </div>
              <div className="flex-1 space-y-2 overflow-y-auto">
                {order.events.map((evt, i) => (
                  <div key={i} className="flex gap-2 text-xs">
                    <div className="w-2 h-2 rounded-full bg-primary shrink-0 mt-1" />
                    <div className="flex-1">
                      <div className="font-medium">{evt.status}</div>
                      <div className="text-muted-foreground">{evt.note || ""}</div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
