"""twiggy_api URL Configuration"""

from django.contrib import admin
from django.urls import path, include

urlpatterns = [
    path("admin/", admin.site.urls),
    path("api/", include("twiggy_api.routes.urls")),
    path("mcp/", include("twiggy_api.mcp.urls")),
]
