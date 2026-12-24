"""Route URLs for the REST API"""

from django.urls import path, include

urlpatterns = [
    path("eval/token", include("twiggy_api.routes.auth_urls")),
    path("mcp/<str:tool_name>", include("twiggy_api.routes.mcp_rest_urls")),
]
