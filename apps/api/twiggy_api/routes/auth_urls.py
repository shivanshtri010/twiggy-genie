"""Auth URL patterns"""

from django.urls import path
from twiggy_api.routes.auth import eval_token

urlpatterns = [
    path("", eval_token, name="eval_token"),
]
