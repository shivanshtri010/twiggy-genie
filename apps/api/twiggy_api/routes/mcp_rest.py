"""MCP REST wrapper routes - POST /api/mcp/:tool_name"""

from django.http import JsonResponse
from django.views.decorators.csrf import csrf_exempt
from django.views.decorators.http import require_http_methods
import json

from twiggy_api.services.auth_service import verify_token
from twiggy_api.mcp.tools import TOOL_HANDLERS


@csrf_exempt
@require_http_methods(["POST"])
def mcp_tool_proxy(request, tool_name):
    """Generic MCP tool endpoint: POST /api/mcp/:tool_name"""
    auth_header = request.headers.get("Authorization", "")
    if not auth_header:
        return JsonResponse({"error": "Missing bearer token"}, status=401)

    parts = auth_header.split(" ")
    if len(parts) != 2 or parts[0].lower() != "bearer":
        return JsonResponse({"error": "Invalid authorization header"}, status=401)

    token = parts[1]

    # Verify token and get user context
    user_id = verify_token(token)
    if not user_id:
        return JsonResponse({"error": "Invalid or expired token"}, status=401)

    # Find the tool handler
    if tool_name not in TOOL_HANDLERS:
        return JsonResponse({"error": "Unknown tool"}, status=404)

    try:
        body = json.loads(request.body) if request.body else {}
    except json.JSONDecodeError:
        body = {}

    try:
        result = TOOL_HANDLERS[tool_name](body, user_id)
        return JsonResponse(result, safe=False)
    except Exception as e:
        # Try to parse structured error
        try:
            error_data = json.loads(str(e))
            return JsonResponse(error_data, status=400, safe=False)
        except (json.JSONDecodeError, TypeError):
            return JsonResponse(
                {"code": "INTERNAL_ERROR", "message": str(e)},
                status=500,
            )
