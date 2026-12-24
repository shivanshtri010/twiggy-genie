"""MCP URL patterns"""

from django.urls import path
from twiggy_api.mcp.views import mcp_endpoint

urlpatterns = [
    path("", mcp_endpoint, name="mcp_endpoint"),
]
