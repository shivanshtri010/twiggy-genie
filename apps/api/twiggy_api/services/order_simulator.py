"""
Order Status Simulator - Django/Python version

Transitions orders through the lifecycle:
PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED
CANCELLED allowed from PLACED or ACCEPTED
"""

import threading
import time
from typing import Dict, Optional

from twiggy_api.models import Order, OrderEvent

ORDER_STATUSES = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]

STATUS_NOTES = {
    "PLACED": "Order placed successfully",
    "ACCEPTED": "Restaurant has accepted your order",
    "PREPARING": "Your food is being prepared",
    "OUT_FOR_DELIVERY": "Out for delivery",
    "DELIVERED": "Order delivered",
}

# SSE clients subscribed to an order
_sse_clients: Dict[str, list] = {}

# Running simulators
_running_simulators: Dict[str, threading.Timer] = {}


def subscribe_to_order(order_id: str, callback):
    """Subscribe to order status updates. callback is called with event dict."""
    if order_id not in _sse_clients:
        _sse_clients[order_id] = []
    _sse_clients[order_id].append(callback)

    # Send current status immediately
    try:
        order = Order.objects.get(id=order_id)
        callback({
            "type": "order_status",
            "orderId": order_id,
            "status": order.status,
            "note": STATUS_NOTES.get(order.status, ""),
        })
    except Order.DoesNotExist:
        pass

    return lambda: unsubscribe_from_order(order_id, callback)


def unsubscribe_from_order(order_id: str, callback):
    """Unsubscribe a callback from order updates"""
    if order_id in _sse_clients:
        _sse_clients[order_id] = [
            c for c in _sse_clients[order_id] if c != callback
        ]


def _notify_clients(order_id: str, event: dict):
    """Send event to all subscribed clients"""
    for callback in _sse_clients.get(order_id, []):
        try:
            callback(event)
        except Exception:
            pass


def get_order_status(order_id: str) -> Optional[str]:
    """Get current order status"""
    try:
        order = Order.objects.get(id=order_id)
        return order.status
    except Order.DoesNotExist:
        return None


def advance_order(order_id: str) -> Optional[dict]:
    """Advance an order to the next status"""
    try:
        order = Order.objects.get(id=order_id)
    except Order.DoesNotExist:
        return None

    current_idx = ORDER_STATUSES.index(order.status) if order.status in ORDER_STATUSES else -1
    if current_idx < 0 or current_idx >= len(ORDER_STATUSES) - 1:
        return None  # Already DELIVERED or invalid

    next_status = ORDER_STATUSES[current_idx + 1]

    from django.db import transaction

    with transaction.atomic():
        order.status = next_status
        order.save()

        OrderEvent.objects.create(
            id=str(uuid.uuid4()),
            order=order,
            status=next_status,
            note=STATUS_NOTES.get(next_status, ""),
        )

    # Notify SSE clients
    event = {
        "type": "order_status",
        "orderId": order_id,
        "status": next_status,
        "note": STATUS_NOTES.get(next_status, ""),
    }
    _notify_clients(order_id, event)

    return {"status": next_status, "note": STATUS_NOTES.get(next_status, "")}


def start_order_simulator(order_id: str, delays_ms: list = None):
    """Start simulator for a newly placed order"""
    if delays_ms is None:
        delays_ms = [5000, 15000, 20000, 30000]

    stop_order_simulator(order_id)

    step = [0]

    def tick():
        result = advance_order(order_id)
        if not result:
            stop_order_simulator(order_id)
            return

        step[0] += 1
        if step[0] < len(delays_ms):
            _running_simulators[order_id] = threading.Timer(
                delays_ms[step[0]] / 1000.0, tick
            )
            _running_simulators[order_id].start()
        else:
            stop_order_simulator(order_id)

    _running_simulators[order_id] = threading.Timer(
        delays_ms[0] / 1000.0, tick
    )
    _running_simulators[order_id].start()


def stop_order_simulator(order_id: str):
    """Stop the simulator for an order"""
    timer = _running_simulators.pop(order_id, None)
    if timer:
        timer.cancel()


def get_simulator_status(order_id: str) -> bool:
    """Check if simulator is running for an order"""
    return order_id in _running_simulators


import uuid
