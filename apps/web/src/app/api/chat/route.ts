import { NextRequest, NextResponse } from "next/server";
import { isApproval, normalizeApproval } from "@twiggy/shared";

const API_BASE = process.env.NEXT_PUBLIC_API_BASE || "http://localhost:3001";

type CartState = {
  items: any[];
  subtotalPaise: number;
  totalPaise: number;
  version: number;
  constraints: any;
  restaurantName?: string;
  restaurantId?: string;
};

type OrderState = {
  id: string;
  status: string;
  totalPaise: number;
  events: any[];
};

function formatPaise(paise: number): string {
  const rupees = paise / 100;
  return `₹${rupees.toLocaleString("en-IN", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
}

/* ------------------------------------------------------------------ */
/*  Simple constraint parser (rule-based, no LLM needed for eval)     */
/* ------------------------------------------------------------------ */

function parseConstraints(message: string, language: "en" | "hinglish"): any {
  const lower = message.toLowerCase();
  const constraints: any = {};

  // Diet
  if (lower.includes("jain")) constraints.diet = "jain";
  else if (lower.includes("veg") || lower.includes("vegetarian")) constraints.diet = "veg";
  else if (lower.includes("eggetarian")) constraints.diet = "eggetarian";
  else if (lower.includes("nonveg") || lower.includes("non-veg") || lower.includes("meat")) constraints.diet = "nonveg";

  // Allergens
  const allergenMatch = lower.match(/(no|without|not|allergy to|allergic to)\s+(\w+)/);
  if (allergenMatch) {
    constraints.excludedAllergens = [allergenMatch[2]];
  }

  // Budget
  const budgetMatch = lower.match(/under\s*₹?(\d+)|under\s*(\d+)\s*rupee|budget\s*₹?(\d+)/);
  if (budgetMatch) {
    const amount = parseInt(budgetMatch[1] || budgetMatch[2] || budgetMatch[3]);
    constraints.maxOrderTotalPaise = amount * 100;
    constraints.budgetComparison = "LT";
  }
  const uptoMatch = lower.match(/up to\s*₹?(\d+)|upto\s*₹?(\d+)/);
  if (uptoMatch) {
    const amount = parseInt(uptoMatch[1] || uptoMatch[2]);
    constraints.maxOrderTotalPaise = amount * 100;
    constraints.budgetComparison = "LTE";
  }

  // ETA
  const etaMatch = lower.match(/(\d+)\s*min|(\d+)\s*minute|in\s*(\d+)\s*min/);
  if (etaMatch) {
    const mins = parseInt(etaMatch[1] || etaMatch[2] || etaMatch[3]);
    constraints.maxDeliveryMinutes = mins;
  }

  // Rating
  const ratingMatch = lower.match(/rating\s*(above|over|of)?\s*(\d)/);
  if (ratingMatch) {
    constraints.minRating = parseInt(ratingMatch[2]);
  }

  // Quantity
  const qtyMatch = lower.match(/make it (\d+)|(\d+)x|(\d+) (pieces|plates|items)/);
  if (qtyMatch) {
    constraints.quantity = parseInt(qtyMatch[1] || qtyMatch[2] || qtyMatch[3]);
  }

  return constraints;
}

/* ------------------------------------------------------------------ */
/*  MCP call helper                                                   */
/* ------------------------------------------------------------------ */

async function mcpCall(token: string, tool: string, args: any): Promise<any> {
  const res = await fetch(`${API_BASE}/api/mcp/${tool}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(args),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`MCP ${tool} failed (${res.status}): ${text}`);
  }
  return res.json();
}

/* ------------------------------------------------------------------ */
/*  SSE stream helper                                                 */
/* ------------------------------------------------------------------ */

function sendEvent(data: any): string {
  return `data: ${JSON.stringify(data)}\n\n`;
}

/* ------------------------------------------------------------------ */
/*  Route handler                                                     */
/* ------------------------------------------------------------------ */

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const { message, token, language = "en" } = await req.json();

    if (!message || !token) {
      return NextResponse.json({ error: "Missing message or token" }, { status: 400 });
    }

    const isHing = language === "hinglish";
    const constraints = parseConstraints(message, language as any);

    // Check if this is an approval message
    const isApproving = isApproval(message);

    // Encoder for SSE
    const encoder = new TextEncoder();

    const stream = new ReadableStream({
      async start(controller) {
        const send = (type: string, data: any) => {
          controller.enqueue(encoder.encode(sendEvent({ type, ...data })));
        };

        try {
          if (isApproving) {
            // User is approving - try to place order
            // We need to find the latest preview confirmation
            // For now, tell user to use the cart panel "Yes" button
            send("text", {
              text: isHing
                ? "Order place karne ke liye, please cart panel mein 'Yes — Place Order' dabayein."
                : "Please click 'Yes — Place Order' in the cart panel to confirm.",
            });
            send("done", {});
            controller.close();
            return;
          }

          // Step 1: Search restaurants
          send("text", {
            text: isHing
              ? "Maine aapki request samajh li. Main restaurants search kar raha hoon..."
              : "I understand your request. Let me search for restaurants...",
          });

          const searchRes = await mcpCall(token, "search_restaurants", constraints);
          send("tool_call", { id: "search_1", name: "search_restaurants", args: constraints });
          send("tool_result", {
            toolCallId: "search_1",
            name: "search_restaurants",
            result: { count: searchRes.restaurants.length },
          });

          if (searchRes.restaurants.length === 0) {
            send("text", {
              text: isHing
                ? "Maaf kijiye, aapki constraints ke mutabiq koi restaurant nahi mila. Kya aap budget ya ETA badhana chahenge?"
                : "Sorry, no restaurants match your constraints. Would you like to adjust your budget or ETA?",
            });
            send("done", {});
            controller.close();
            return;
          }

          // Step 2: Get menu of first matching restaurant
          const firstRest = searchRes.restaurants[0];
          send("text", {
            text: isHing
              ? `Mainne ${firstRest.name} dhund liya. Menu dekh raha hoon...`
              : `I found ${firstRest.name}. Let me check the menu...`,
          });

          const menuRes = await mcpCall(token, "get_menu", { restaurantId: firstRest.id });
          send("tool_call", { id: "menu_1", name: "get_menu", args: { restaurantId: firstRest.id } });
          send("tool_result", {
            toolCallId: "menu_1",
            name: "get_menu",
            result: { dishCount: menuRes.dishes.length },
          });

          if (menuRes.dishes.length === 0) {
            send("text", {
              text: isHing
                ? "Is restaurant mein koi suitable dish nahi hai."
                : "No suitable dishes at this restaurant.",
            });
            send("done", {});
            controller.close();
            return;
          }

          // Step 3: Add first suitable dish to cart
          const firstDish = menuRes.dishes[0];
          const quantity = constraints.quantity || 1;

          send("text", {
            text: isHing
              ? `Main ${firstDish.name} ({formatPaise(firstDish.pricePaise * quantity)}) aapke cart mein daal raha hoon...`
              : `Adding ${firstDish.name} ({formatPaise(firstDish.pricePaise * quantity)}) to your cart...`,
          });

          const addRes = await mcpCall(token, "add_to_cart", {
            dishId: firstDish.id,
            quantity,
            ...constraints,
          });
          send("tool_call", {
            id: "add_1",
            name: "add_to_cart",
            args: { dishId: firstDish.id, quantity, ...constraints },
          });
          send("tool_result", {
            toolCallId: "add_1",
            name: "add_to_cart",
            result: addRes,
          });

          send("cart_update", { cart: addRes });

          // Step 4: Preview order
          send("text", {
            text: isHing
              ? "Main order preview taiyar kar raha hoon..."
              : "Preparing your order preview...",
          });

          const preview = await mcpCall(token, "preview_order", {});
          send("tool_call", { id: "preview_1", name: "preview_order", args: {} });
          send("tool_result", {
            toolCallId: "preview_1",
            name: "preview_order",
            result: preview,
          });

          // Step 5: Ask for confirmation
          const requiresAck = preview.requiresAck;
          const totalStr = formatPaise(preview.totalPaise);

          if (requiresAck) {
            send("text", {
              text: isHing
                ? `Aapka order total ${totalStr} banta hai. Ye ₹2,000 se upar hai, please amount confirm karein aur phir 'Yes' dein.`
                : `Your order total is ${totalStr}. This is above ₹2,000, please acknowledge the amount and then say 'Yes'.`,
              requiresAck: true,
              confirmationId: preview.confirmationId,
            });
          } else {
            send("text", {
              text: isHing
                ? `Aapka order total ${totalStr} banta hai. Please 'Yes' boliye taaki main order place kar sakoon.`
                : `Your order total is ${totalStr}. Please say 'Yes' to place the order.`,
              requiresAck: false,
              confirmationId: preview.confirmationId,
            });
          }

          send("done", {});
          controller.close();

        } catch (err: any) {
          send("text", {
            text: isHing
              ? `Maaf kijiye, koi error aa gaya: ${err.message}`
              : `Sorry, an error occurred: ${err.message}`,
          });
          send("done", {});
          controller.close();
        }
      },
    });

    return new NextResponse(stream, {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        "Connection": "keep-alive",
      },
    });

  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
