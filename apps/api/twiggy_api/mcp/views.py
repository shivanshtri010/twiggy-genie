"""
MCP Server views for Twiggy - Django/Python version

Implements Streamable HTTP transport at /mcp with bearer token auth per user.
Self-contained MCP implementation (does not rely on MCP SDK transport).
"""

import asyncio
import json
import uuid
from typing import Dict

from django.http import JsonResponse, HttpResponse, StreamingHttpResponse
from django.views.decorators.csrf import csrf_exempt

from twiggy_api.services.auth_service import verify_token
from twiggy_api.mcp.tools import TOOL_HANDLERS, TOOL_SCHEMAS

# ---------------------------------------------------------------------------
# Session management (per-user MCP sessions)
# ---------------------------------------------------------------------------

_user_sessions: Dict[str, dict] = {}
_user_tool_handlers: Dict[str, dict] = {}


def get_user_tool_handlers(user_id: str) -> dict:
    """Get tool handlers for a user, creating if needed"""
    if user_id not in _user_tool_handlers:
        _user_tool_handlers[user_id] = {}
        for name, handler in TOOL_HANDLERS.items():
            def make_bound_handler(h, uid):
                async def bound(args=None):
                    if args is None:
                        args = {}
                    return h(args, uid)
                return bound
            _user_tool_handlers[user_id][name] = make_bound_handler(handler, user_id)
    return _user_tool_handlers[user_id]


def get_or_create_session(user_id: str, session_id: str = None) -> dict:
    """Get or create an MCP session for a user"""
    if session_id and session_id in _user_sessions:
        return _user_sessions[session_id]

    if not session_id:
        session_id = str(uuid.uuid4())

    session = {
        "id": session_id,
        "user_id": user_id,
        "initialized": False,
        "subscribers": [],  # List of asyncio.Queue for SSE
        "messages": [],  # Pending messages for SSE
    }
    _user_sessions[session_id] = session
    return session


def close_session(session_id: str):
    """Close an MCP session"""
    if session_id in _user_sessions:
        session = _user_sessions[session_id]
        for q in session["subscribers"]:
            try:
                q.put_nowait(None)  # Sentinel to stop
            except Exception:
                pass
        del _user_sessions[session_id]


def get_sessions_for_user(user_id: str) -> list:
    """Get all sessions for a user"""
    return [s for s in _user_sessions.values() if s["user_id"] == user_id]


# ---------------------------------------------------------------------------
# MCP method handlers
# ---------------------------------------------------------------------------

async def handle_mcp_initialize(session: dict, params: dict) -> dict:
    """Handle MCP initialize request"""
    session["initialized"] = True
    return {
        "protocolVersion": "2024-11-05",
        "capabilities": {
            "tools": {"listChanged": True},
        },
        "serverInfo": {
            "name": "twiggy",
            "version": "1.0.0",
        },
    }


async def handle_mcp_tools_list(session: dict, params: dict) -> dict:
    """Handle MCP tools/list request"""
    return {"tools": TOOL_SCHEMAS}


async def handle_mcp_tools_call(session: dict, params: dict) -> dict:
    """Handle MCP tools/call request"""
    name = params.get("name")
    arguments = params.get("arguments", {})

    handlers = get_user_tool_handlers(session["user_id"])
    if name not in handlers:
        raise Exception(json.dumps({
            "code": "METHOD_NOT_FOUND",
            "message": f"Unknown tool: {name}",
        }))

    handler = handlers[name]
    result = await handler(arguments)
    return {
        "content": [{"type": "text", "text": json.dumps(result)}],
        "structuredContent": result,
    }


async def process_mcp_message(session: dict, message: dict) -> dict:
    """Process an MCP JSON-RPC message"""
    jsonrpc = message.get("jsonrpc", "2.0")
    method = message.get("method")
    params = message.get("params", {})
    msg_id = message.get("id")

    try:
        if method == "initialize":
            result = await handle_mcp_initialize(session, params)
        elif method == "initialized":
            return None  # Notification, no response
        elif method == "tools/list":
            result = await handle_mcp_tools_list(session, params)
        elif method == "tools/call":
            result = await handle_mcp_tools_call(session, params)
        else:
            raise Exception(json.dumps({
                "code": "METHOD_NOT_FOUND",
                "message": f"Unknown method: {method}",
            }))

        if msg_id is not None:
            return {"jsonrpc": "2.0", "id": msg_id, "result": result}
        return None

    except Exception as e:
        if msg_id is not None:
            try:
                error_data = json.loads(str(e))
                return {"jsonrpc": "2.0", "id": msg_id, "error": error_data}
            except (json.JSONDecodeError, TypeError):
                return {"jsonrpc": "2.0", "id": msg_id, "error": {"code": -32603, "message": str(e)}}
        raise


def _format_sse(data: dict) -> str:
    """Format data as an SSE event"""
    return f"data: {json.dumps(data)}\n\n"


# ---------------------------------------------------------------------------
# Django view
# ---------------------------------------------------------------------------

def _extract_bearer_token(request):
    """Extract Bearer token from Authorization header"""
    auth_header = request.headers.get("Authorization", "")
    if not auth_header:
        return None
    parts = auth_header.split(" ")
    if len(parts) != 2 or parts[0].lower() != "bearer":
        return None
    return parts[1]


@csrf_exempt
async def mcp_endpoint(request):
    """MCP Streamable HTTP endpoint at /mcp"""

    # Handle CORS preflight
    if request.method == "OPTIONS":
        response = HttpResponse(status=200)
        response["Access-Control-Allow-Origin"] = "*"
        response["Access-Control-Allow-Methods"] = "GET, POST, DELETE, OPTIONS"
        response["Access-Control-Allow-Headers"] = "Content-Type, Authorization, mcp-session-id"
        response["Access-Control-Allow-Credentials"] = "true"
        return response

    # Extract and verify bearer token
    token = _extract_bearer_token(request)
    if not token:
        return JsonResponse({"error": "Missing bearer token"}, status=401)

    user_id = verify_token(token)
    if not user_id:
        return JsonResponse({"error": "Invalid or expired token"}, status=401)

    if request.method == "DELETE":
        # Close all sessions for this user
        for session in get_sessions_for_user(user_id):
            close_session(session["id"])
        return JsonResponse({"ok": True})

    if request.method == "GET":
        # SSE stream establishment
        session_id = request.headers.get("mcp-session-id")
        session = get_or_create_session(user_id, session_id)

        async def event_stream():
            queue = asyncio.Queue()
            session["subscribers"].append(queue)

            try:
                # Send session established notification
                yield _format_sse({
                    "jsonrpc": "2.0",
                    "method": "notifications/initialized",
                    "params": {},
                })

                while True:
                    try:
                        message = await asyncio.wait_for(queue.get(), timeout=30.0)
                        if message is None:
                            break
                        yield _format_sse(message)
                    except asyncio.TimeoutError:
                        yield ": ping\n\n"
            finally:
                if queue in session["subscribers"]:
                    session["subscribers"].remove(queue)

        response = StreamingHttpResponse(
            event_stream(),
            content_type="text/event-stream",
        )
        response["Cache-Control"] = "no-cache"
        response["Connection"] = "keep-alive"
        response["X-Accel-Buffering"] = "no"
        response["mcp-session-id"] = session["id"]
        return response

    if request.method == "POST":
        # JSON-RPC message
        session_id = request.headers.get("mcp-session-id")
        if not session_id or session_id not in _user_sessions:
            return JsonResponse(
                {"error": "No active MCP session. Connect via GET /mcp first."},
                status=400,
            )

        session = _user_sessions[session_id]
        if session["user_id"] != user_id:
            return JsonResponse(
                {"error": "Session does not belong to this user"}, status=403
            )

        try:
            body = json.loads(request.body) if request.body else {}
        except json.JSONDecodeError:
            return JsonResponse({"error": "Invalid JSON"}, status=400)

        response_msg = await process_mcp_message(session, body)

        if response_msg is None:
            return HttpResponse(status=204)

        if session["subscribers"]:
            for q in session["subscribers"]:
                try:
                    q.put_nowait(response_msg)
                except Exception:
                    pass
            return HttpResponse(status=202)
        else:
            return JsonResponse(response_msg)

    return JsonResponse({"error": "Method not allowed"}, status=405)
