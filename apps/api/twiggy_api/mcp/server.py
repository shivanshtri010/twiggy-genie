"""
MCP Server setup for Twiggy - Django/Python version

Creates an McpServer with all 12 tools and manages per-user transports.
"""

import asyncio
import secrets
from typing import Dict, Optional

from mcp.server.mcp import McpServer
from mcp.server.streamable_http import StreamableHTTPServerTransport

from twiggy_api.mcp.tools import (
    search_restaurants, get_menu, add_to_cart, view_cart,
    update_cart_item, remove_from_cart, clear_cart, set_cart_constraints,
    preview_order, place_order, track_order, cancel_order,
)

# Per-user MCP servers and transports
_mcp_servers: Dict[str, McpServer] = {}
_user_transports: Dict[str, StreamableHTTPServerTransport] = {}


def get_or_create_mcp_server(user_id: str) -> McpServer:
    """Get or create an MCP server instance for a user"""
    if user_id not in _mcp_servers:
        server = McpServer(name="twiggy", version="1.0.0")
        _register_tools(server)
        _mcp_servers[user_id] = server
    return _mcp_servers[user_id]


def close_mcp_server(user_id: str):
    """Close and remove MCP server for a user"""
    if user_id in _user_transports:
        try:
            _user_transports[user_id].close()
        except Exception:
            pass
        del _user_transports[user_id]
    if user_id in _mcp_servers:
        try:
            _mcp_servers[user_id].close()
        except Exception:
            pass
        del _mcp_servers[user_id]


def _register_tools(server: McpServer):
    """Register all 12 MCP tools with the server"""

    def make_handler(tool_func):
        async def handler(args):
            # tool_func signature: (args_dict, user_id) -> dict
            # We need user_id from context, but McpServer doesn't pass it directly
            # We'll store user_id in the tool call context
            from twiggy_api.mcp.server import _current_user_id
            user_id = _current_user_id.get()
            return tool_func(args, user_id)
        return handler

    # Note: The actual user_id handling is done via the transport adapter
    # which sets the current user context before calling the tool

    server.register_tool(
        name="search_restaurants",
        description="Search restaurants with filters: cuisine, veg, price, rating, ETA, and request constraints",
        input_schema={
            "type": "object",
            "properties": {
                "cuisine": {"type": "array", "items": {"type": "string"}},
                "veg": {"type": "boolean"},
                "maxPricePaise": {"type": "number"},
                "minRating": {"type": "number", "minimum": 0, "maximum": 5},
                "maxDeliveryMinutes": {"type": "number"},
                "diet": {"type": "string", "enum": ["veg", "jain", "eggetarian", "nonveg"]},
                "excludedAllergens": {"type": "array", "items": {"type": "string"}},
                "maxOrderTotalPaise": {"type": "number"},
                "budgetComparison": {"type": "string", "enum": ["LT", "LTE"]},
                "preferredCuisine": {"type": "array", "items": {"type": "string"}},
                "spicePreference": {"type": "string", "enum": ["low", "medium", "high"]},
            },
        },
        handler=make_handler(search_restaurants),
    )

    server.register_tool(
        name="get_menu",
        description="Get structured menu data for a restaurant",
        input_schema={
            "type": "object",
            "properties": {
                "restaurantId": {"type": "string"},
            },
            "required": ["restaurantId"],
        },
        handler=make_handler(get_menu),
    )

    server.register_tool(
        name="add_to_cart",
        description="Add a dish to the cart. Accepts and saves constraints. One restaurant per cart.",
        input_schema={
            "type": "object",
            "properties": {
                "dishId": {"type": "string"},
                "quantity": {"type": "number", "minimum": 1, "default": 1},
                "diet": {"type": "string", "enum": ["veg", "jain", "eggetarian", "nonveg"]},
                "excludedAllergens": {"type": "array", "items": {"type": "string"}},
                "maxOrderTotalPaise": {"type": "number"},
                "budgetComparison": {"type": "string", "enum": ["LT", "LTE"]},
                "maxDeliveryMinutes": {"type": "number"},
                "minRating": {"type": "number"},
                "preferredCuisine": {"type": "array", "items": {"type": "string"}},
                "spicePreference": {"type": "string", "enum": ["low", "medium", "high"]},
            },
            "required": ["dishId"],
        },
        handler=make_handler(add_to_cart),
    )

    server.register_tool(
        name="view_cart",
        description="View cart items, totals, active constraints, and version",
        input_schema={"type": "object", "properties": {}},
        handler=make_handler(view_cart),
    )

    server.register_tool(
        name="update_cart_item",
        description="Change quantity or replace a dish atomically",
        input_schema={
            "type": "object",
            "properties": {
                "cartItemId": {"type": "string"},
                "quantity": {"type": "number", "minimum": 1},
                "dishId": {"type": "string"},
            },
            "required": ["cartItemId"],
        },
        handler=make_handler(update_cart_item),
    )

    server.register_tool(
        name="remove_from_cart",
        description="Remove an item from the cart. Constraints are kept.",
        input_schema={
            "type": "object",
            "properties": {
                "cartItemId": {"type": "string"},
            },
            "required": ["cartItemId"],
        },
        handler=make_handler(remove_from_cart),
    )

    server.register_tool(
        name="clear_cart",
        description="Remove all items and request constraints from the cart",
        input_schema={"type": "object", "properties": {}},
        handler=make_handler(clear_cart),
    )

    server.register_tool(
        name="set_cart_constraints",
        description="Change flexible limits. Diet and allergen additions are merged.",
        input_schema={
            "type": "object",
            "properties": {
                "diet": {"type": "string", "enum": ["veg", "jain", "eggetarian", "nonveg"]},
                "excludedAllergens": {"type": "array", "items": {"type": "string"}},
                "maxOrderTotalPaise": {"type": "number"},
                "budgetComparison": {"type": "string", "enum": ["LT", "LTE"]},
                "maxDeliveryMinutes": {"type": "number"},
                "minRating": {"type": "number"},
                "preferredCuisine": {"type": "array", "items": {"type": "string"}},
                "spicePreference": {"type": "string", "enum": ["low", "medium", "high"]},
                "clearDietAndAllergens": {"type": "boolean", "default": False},
            },
        },
        handler=make_handler(set_cart_constraints),
    )

    server.register_tool(
        name="preview_order",
        description="Revalidate the cart, return a confirmation ID and total",
        input_schema={"type": "object", "properties": {}},
        handler=make_handler(preview_order),
    )

    server.register_tool(
        name="place_order",
        description="Place the order using a confirmation ID",
        input_schema={
            "type": "object",
            "properties": {
                "confirmationId": {"type": "string"},
                "acknowledgedTotalPaisa": {"type": "number"},
            },
            "required": ["confirmationId"],
        },
        handler=make_handler(place_order),
    )

    server.register_tool(
        name="track_order",
        description="Get order status and history",
        input_schema={
            "type": "object",
            "properties": {
                "orderId": {"type": "string"},
            },
            "required": ["orderId"],
        },
        handler=make_handler(track_order),
    )

    server.register_tool(
        name="cancel_order",
        description="Cancel an order. Allowed in PLACED or ACCEPTED states.",
        input_schema={
            "type": "object",
            "properties": {
                "orderId": {"type": "string"},
            },
            "required": ["orderId"],
        },
        handler=make_handler(cancel_order),
    )


# Context variable for current user ID during tool execution
import contextvars

_current_user_id = contextvars.ContextVar("current_user_id", default=None)


# Transport registry (one per user)
user_transports: Dict[str, StreamableHTTPServerTransport] = {}


def create_transport_for_user(user_id: str, session_id: Optional[str] = None) -> StreamableHTTPServerTransport:
    """Create a StreamableHTTP transport for a user"""
    transport = StreamableHTTPServerTransport(
        session_id=session_id,
    )
    _user_transports[user_id] = transport
    return transport
