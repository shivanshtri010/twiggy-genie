"""MCP REST URL patterns"""

from django.urls import path
from twiggy_api.routes.mcp_rest import mcp_tool_proxy

urlpatterns = [
    path("", mcp_tool_proxy, name="mcp_tool_proxy"),
]
