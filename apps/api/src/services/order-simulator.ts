// Order Status Simulator
// Transitions orders through the lifecycle:
// PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED
// Streams transitions over SSE for live tracking.

import { prisma } from "../lib/prisma";

const ORDER_STATUSES: string[] = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
];

const STATUS_NOTES: Record<string, string> = {
  PLACED: "Order placed successfully",
  ACCEPTED: "Restaurant has accepted your order",
  PREPARING: "Your food is being prepared",
  OUT_FOR_DELIVERY: "Out for delivery",
  DELIVERED: "Order delivered",
};

// SSE clients subscribed to an order
type SSEClient = {
  orderId: string;
  res: any; // Node.js ServerResponse
};

const sseClients: SSEClient[] = [];

/* ------------------------------------------------------------------ */
/*  Subscribe to order status updates                                 */
/* ------------------------------------------------------------------ */

export async function subscribeToOrder(orderId: string, res: any): Promise<() => void> {
  sseClients.push({ orderId, res });

  // Send current status immediately
  const currentStatus = await getOrderStatus(orderId);
  if (currentStatus) {
    sendEvent(res, {
      type: "order_status",
      orderId,
      status: currentStatus,
      note: STATUS_NOTES[currentStatus] || "",
    });
  }

  return () => {
    const idx = sseClients.findIndex((c) => c.orderId === orderId && c.res === res);
    if (idx >= 0) sseClients.splice(idx, 1);
  };
}

function sendEvent(res: any, data: any): void {
  try {
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  } catch {
    // Response may be closed
  }
}

/* ------------------------------------------------------------------ */
/*  Get current order status                                          */
/* ------------------------------------------------------------------ */

async function getOrderStatus(orderId: string): Promise<string | null> {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: { status: true },
  });
  return order ? order.status : null;
}

/* ------------------------------------------------------------------ */
/*  Advance an order to the next status                               */
/* ------------------------------------------------------------------ */

export async function advanceOrder(orderId: string): Promise<{ status: string; note: string } | null> {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: { status: true, userId: true },
  });

  if (!order) return null;

  const currentIdx = ORDER_STATUSES.indexOf(order.status);
  if (currentIdx < 0 || currentIdx >= ORDER_STATUSES.length - 1) {
    return null; // Already DELIVERED or invalid
  }

  const nextStatus = ORDER_STATUSES[currentIdx + 1];

  await prisma.$transaction(async (tx) => {
    await tx.order.update({
      where: { id: orderId },
      data: { status: nextStatus },
    });

    await tx.orderEvent.create({
      data: {
        orderId,
        status: nextStatus,
        note: STATUS_NOTES[nextStatus] || "",
      },
    });
  });

  // Notify SSE clients
  const event = {
    type: "order_status",
    orderId,
    status: nextStatus,
    note: STATUS_NOTES[nextStatus] || "",
    timestamp: new Date().toISOString(),
  };

  const clients = sseClients.filter((c) => c.orderId === orderId);
  for (const client of clients) {
    sendEvent(client.res, event);
  }

  return { status: nextStatus, note: STATUS_NOTES[nextStatus] || "" };
}

/* ------------------------------------------------------------------ */
/*  Start simulator for a newly placed order                          */
/* ------------------------------------------------------------------ */

const runningSimulators: Map<string, NodeJS.Timeout> = new Map();

export function startOrderSimulator(orderId: string, delaysMs: number[] = [5000, 15000, 20000, 30000]): void {
  // Clear any existing simulator for this order
  stopOrderSimulator(orderId);

  let step = 0;

  const tick = async () => {
    if (step >= delaysMs.length) {
      stopOrderSimulator(orderId);
      return;
    }

    const result = await advanceOrder(orderId);

    if (!result) {
      stopOrderSimulator(orderId);
      return;
    }

    step++;
    if (step < delaysMs.length) {
      runningSimulators.set(orderId, setTimeout(tick, delaysMs[step]));
    } else {
      stopOrderSimulator(orderId);
    }
  };

  // First transition after initial delay
  runningSimulators.set(orderId, setTimeout(tick, delaysMs[0]));
}

export function stopOrderSimulator(orderId: string): void {
  const timer = runningSimulators.get(orderId);
  if (timer) {
    clearTimeout(timer);
    runningSimulators.delete(orderId);
  }
}

export function getSimulatorStatus(orderId: string): boolean {
  return runningSimulators.has(orderId);
}
