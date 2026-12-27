"""Auth routes - POST /api/eval/token"""

from django.http import JsonResponse
from django.views.decorators.csrf import csrf_exempt
from django.views.decorators.http import require_http_methods
from django.db import connection
import json
import uuid
import hashlib
import secrets
from datetime import datetime, timedelta

from twiggy_api.services.auth_service import create_access_token, hash_token
from twiggy_api.models import User, Address, AccessToken

CITY_COORDS = {
    "delhi": {"lat": 28.6139, "lon": 77.209},
    "mumbai": {"lat": 19.076, "lon": 72.8777},
    "bangalore": {"lat": 12.9716, "lon": 77.5946},
    "bengaluru": {"lat": 12.9716, "lon": 77.5946},
    "hyderabad": {"lat": 17.385, "lon": 78.4867},
    "chennai": {"lat": 13.0827, "lon": 80.2707},
    "pune": {"lat": 18.5204, "lon": 73.8567},
}


@csrf_exempt
@require_http_methods(["POST"])
def eval_token(request):
    """POST /api/eval/token - creates a fresh eval user with a profile"""
    try:
        body = json.loads(request.body)
    except json.JSONDecodeError:
        return JsonResponse({"error": "Invalid JSON"}, status=400)

    diet = body.get("diet")
    allergens = body.get("allergens", [])
    city = body.get("city")
    budget = body.get("budget", 0)  # budget is optional, default 0

    if not all([diet, allergens is not None, city]):
        return JsonResponse({"error": "Missing required fields: diet, allergens, city"}, status=400)

    valid_diets = ["veg", "jain", "eggetarian", "nonveg"]
    if diet not in valid_diets:
        return JsonResponse({"error": f"Invalid diet. Must be one of {valid_diets}"}, status=400)

    # Create a fresh user
    email = f"eval_{secrets.token_hex(8)}@twiggy.test"
    password_hash = hash_token(secrets.token_hex(16))

    user = User.objects.create(
        id=uuid.uuid4(),
        email=email,
        password_hash=password_hash,
        city=city,
        diet=diet,
        allergens=allergens,
        default_budget_paisa=int(budget) * 100 if budget and budget > 0 else None,  # No budget constraint if not specified
    )

    # Fixed test location for the city (eval users)
    coords = CITY_COORDS.get(city.lower(), {"lat": 28.6139, "lon": 77.209})

    Address.objects.create(
        id=uuid.uuid4(),
        user=user,
        city=city,
        latitude=coords["lat"],
        longitude=coords["lon"],
        label="default",
        is_default=True,
    )

    # Issue access token
    token = create_access_token(str(user.id))

    return JsonResponse({"token": token})
