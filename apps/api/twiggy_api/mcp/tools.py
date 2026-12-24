"""
MCP Tool Handlers for Twiggy - Django/Python version

All tools require authenticated user. Typed input/output via Django serializers.
Implements all 12 MCP tools with SafetyPolicyEngine enforcement.
"""

import uuid
import json
import hashlib
import secrets
from datetime import datetime, timedelta
from django.utils import timezone
from django.db import transaction

from twiggy_api.models import (
    User, Restaurant, Dish, Cart, CartItem, Confirmation,
    Order, OrderItem, OrderEvent, GenieApproval, Address
)
from twiggy_api.services.policy import (
    SafetyPolicyEngine, PolicyContext, PolicyViolation,
    MCP_ERROR_CODES, estimate_delivery_minutes, normalize_allergens,
    normalize_allergen
)
from twiggy_api.services.order_simulator import start_order_simulator

HIGH_VALUE_THRESHOLD_PAISE = 200000  # ₹2,000

AFFIRMATIVE = {
    "yes", "yes please", "yes place the order", "confirm", "confirm order",
    "place the order", "haan", "haan ji", "haan order kar do", "हाँ",
}


def normalize_approval(s: str) -> str:
    import re
    s = s.strip().lower()
    s = re.sub(r'[.,!?;:\'"()\[\]{}]', '', s)
    s = re.sub(r'\s+', ' ', s).strip()
    return s


def is_approval(message: str) -> bool:
    return normalize_approval(message) in AFFIRMATIVE


def policy_error(code: str, message: str, detail=None):
    """Create a structured policy error"""
    err = {"code": code, "message": message}
    if detail is not None:
        err["detail"] = detail
    raise Exception(json.dumps(err))


def get_user_context(user_id: str) -> PolicyContext:
    """Get user context from database"""
    try:
        user = User.objects.get(id=user_id)
    except User.DoesNotExist:
        raise Exception(json.dumps({"code": "UNAUTHORIZED", "message": "User not found"}))

    try:
        address = Address.objects.get(user=user, is_default=True)
        user_lat = address.latitude
        user_lon = address.longitude
        user_city = address.city
    except Address.DoesNotExist:
        user_lat = None
        user_lon = None
        user_city = user.city

    return PolicyContext(
        user_id=str(user.id),
        profile_diet=user.diet,
        profile_allergens=user.allergens or [],
        profile_budget_paisa=user.default_budget_paisa,
        city=user_city,
        user_latitude=user_lat,
        user_longitude=user_lon,
    )


def build_cart_output(cart_id: str, user_id: str) -> dict:
    """Build cart output dict"""
    try:
        cart = Cart.objects.select_related("restaurant").prefetch_related("items__dish").get(id=cart_id, user_id=user_id)
    except Cart.DoesNotExist:
        return {
            "cartId": "",
            "restaurantId": None,
            "restaurantName": None,
            "items": [],
            "subtotalPaisa": 0,
            "deliveryFeePaisa": 0,
            "totalPaisa": 0,
            "version": 0,
            "constraints": None,
            "itemCount": 0,
        }

    items = []
    for item in cart.items.all():
        dish = item.dish
        items.append({
            "id": str(item.id),
            "dishId": dish.id,
            "dishName": dish.name,
            "quantity": item.quantity,
            "unitPricePaisa": item.unit_price_paisa,
            "totalPricePaisa": item.total_price_paisa,
            "allergens": dish.allergens or [],
            "diet": "veg" if dish.veg else None,
            "jainFriendly": dish.jain_friendly,
        })

    subtotal = sum(i["totalPricePaisa"] for i in items)
    delivery_fee = cart.restaurant.delivery_fee_paisa if cart.restaurant else 0
    total = subtotal + delivery_fee

    return {
        "cartId": str(cart.id),
        "restaurantId": cart.restaurant_id,
        "restaurantName": cart.restaurant.name if cart.restaurant else None,
        "items": items,
        "subtotalPaisa": subtotal,
        "deliveryFeePaisa": delivery_fee,
        "totalPaisa": total,
        "version": cart.version,
        "constraints": cart.constraints,
        "itemCount": len(items),
    }


# ---------------------------------------------------------------------------
# Tool handlers
# ---------------------------------------------------------------------------

def search_restaurants(args: dict, user_id: str) -> dict:
    ctx = get_user_context(user_id)
    engine = SafetyPolicyEngine(ctx)

    # Parse filters
    cuisine = args.get("cuisine", [])
    veg = args.get("veg")
    max_price_paisa = args.get("maxPricePaise")
    min_rating = args.get("minRating")
    max_delivery_minutes = args.get("maxDeliveryMinutes")
    diet = args.get("diet")
    excluded_allergens = args.get("excludedAllergens", [])
    max_order_total_paisa = args.get("maxOrderTotalPaise")
    budget_comparison = args.get("budgetComparison")
    preferred_cuisine = args.get("preferredCuisine", [])
    spice_preference = args.get("spicePreference")

    # Build query
    from django.db.models import Q

    restaurants = Restaurant.objects.filter(is_open=True)

    if ctx.user_city:
        restaurants = restaurants.filter(city=ctx.user_city)

    if cuisine:
        restaurants = restaurants.filter(cuisine__in=cuisine)
    if veg is not None:
        restaurants = restaurants.filter(veg=veg)
    if min_rating is not None:
        restaurants = restaurants.filter(rating__gte=min_rating)

    # Diet filter at restaurant level is not meaningful since diet is dish-level
    # Filter at dish level below

    restaurant_list = list(restaurants)

    # Build merged constraints for output
    merged_constraints = {}
    if diet:
        merged_constraints["diet"] = diet
    if excluded_allergens:
        merged_constraints["excludedAllergens"] = excluded_allergens
    if max_order_total_paisa is not None:
        merged_constraints["maxOrderTotalPaise"] = max_order_total_paisa
    if budget_comparison:
        merged_constraints["budgetComparison"] = budget_comparison
    if max_delivery_minutes is not None:
        merged_constraints["maxDeliveryMinutes"] = max_delivery_minutes
    if min_rating is not None:
        merged_constraints["minRating"] = min_rating
    if preferred_cuisine:
        merged_constraints["preferredCuisine"] = preferred_cuisine
    if spice_preference:
        merged_constraints["spicePreference"] = spice_preference

    result_restaurants = []
    for r in restaurant_list:
        dishes = list(r.dishes.all())

        # Allergen filter on dishes
        if excluded_allergens:
            excluded_norm = normalize_allergens(excluded_allergens)
            dishes = [
                d for d in dishes
                if not any(
                    na in normalize_allergens(d.allergens or [])
                    for na in excluded_norm
                )
            ]

        # Diet filter on dishes
        if diet == "veg":
            dishes = [d for d in dishes if d.veg_type == "veg"]
        elif diet == "jain":
            dishes = [d for d in dishes if d.jain_friendly and d.veg_type == "veg"]
        elif diet == "eggetarian":
            dishes = [d for d in dishes if d.veg_type != "nonveg"]

        # Price filter
        if max_price_paisa is not None:
            dishes = [d for d in dishes if d.price_paisa <= max_price_paisa]

        # Rating filter on dishes
        if min_rating is not None:
            dishes = [d for d in dishes if d.rating >= min_rating]

        # Spice preference
        if spice_preference:
            spice_map = {"low": 1, "medium": 3, "high": 5}
            max_spice = spice_map.get(spice_preference, 5)
            dishes = [d for d in dishes if d.spice_level <= max_spice]

        # ETA filter
        if max_delivery_minutes is not None and ctx.user_latitude is not None and ctx.user_longitude is not None:
            eta = estimate_delivery_minutes(
                r.prep_time_minutes,
                ctx.user_latitude,
                ctx.user_longitude,
                r.latitude,
                r.longitude,
            )
            if eta > max_delivery_minutes:
                continue

        result_restaurants.append({
            "id": r.id,
            "name": r.name,
            "cuisine": r.cuisine,
            "veg": r.veg,
            "jainFriendly": r.jain_friendly,
            "rating": r.rating,
            "deliveryFeePaisa": r.delivery_fee_paisa,
            "prepTimeMinutes": r.prep_time_minutes,
            "latitude": r.latitude,
            "longitude": r.longitude,
            "address": r.address,
            "city": r.city,
            "isOpen": r.is_open,
            "imageUrl": r.image_url,
            "allergenDataVerified": r.allergen_data_verified,
            "dishCount": len(dishes),
        })

    return {
        "restaurants": result_restaurants,
        "total": len(result_restaurants),
        "appliedConstraints": merged_constraints if merged_constraints else None,
    }


def get_menu(args: dict, user_id: str) -> dict:
    restaurant_id = args.get("restaurantId")
    if not restaurant_id:
        raise Exception(json.dumps({"code": "VALIDATION_ERROR", "message": "restaurantId is required"}))

    try:
        restaurant = Restaurant.objects.prefetch_related("dishes").get(id=restaurant_id)
    except Restaurant.DoesNotExist:
        raise Exception(json.dumps({"code": "NOT_FOUND", "message": "Restaurant not found"}))

    # Never return descriptions through MCP
    dishes = []
    for d in restaurant.dishes.all():
        dishes.append({
            "id": d.id,
            "restaurantId": d.restaurant_id,
            "name": d.name,
            "cuisine": d.cuisine,
            "veg": d.veg,
            "jainFriendly": d.jain_friendly,
            "spiceLevel": d.spice_level,
            "pricePaisa": d.price_paisa,
            "allergens": d.allergens or [],
            "rating": d.rating,
            "prepTimeMinutes": d.prep_time_minutes,
            "imageUrl": d.image_url,
            "allergenDataVerified": d.allergen_data_verified,
        })

    return {
        "restaurant": {
            "id": restaurant.id,
            "name": restaurant.name,
            "cuisine": restaurant.cuisine,
            "veg": restaurant.veg,
            "jainFriendly": restaurant.jain_friendly,
            "rating": restaurant.rating,
            "deliveryFeePaisa": restaurant.delivery_fee_paisa,
            "prepTimeMinutes": restaurant.prep_time_minutes,
            "latitude": restaurant.latitude,
            "longitude": restaurant.longitude,
            "address": restaurant.address,
            "city": restaurant.city,
            "isOpen": restaurant.is_open,
            "imageUrl": restaurant.image_url,
            "allergenDataVerified": restaurant.allergen_data_verified,
        },
        "dishes": dishes,
    }


def add_to_cart(args: dict, user_id: str) -> dict:
    dish_id = args.get("dishId")
    quantity = args.get("quantity", 1)
    constraints = {k: v for k, v in args.items() if k not in ("dishId", "quantity")}

    if not dish_id:
        raise Exception(json.dumps({"code": "VALIDATION_ERROR", "message": "dishId is required"}))

    try:
        dish = Dish.objects.select_related("restaurant").get(id=dish_id)
    except Dish.DoesNotExist:
        raise Exception(json.dumps({"code": "NOT_FOUND", "message": "Dish not found"}))

    if not dish.restaurant.is_open:
        raise Exception(json.dumps({
            "code": "CLOSED_RESTAURANT",
            "message": f"{dish.restaurant.name} is currently closed.",
        }))

    ctx = get_user_context(user_id)
    engine = SafetyPolicyEngine(ctx)

    # Merge constraints
    merged = engine.merge_constraints(constraints)
    if merged["violations"]:
        raise Exception(json.dumps({
            "code": "POLICY_VIOLATION",
            "message": "; ".join(v.message for v in merged["violations"]),
            "detail": [{"code": v.code, "message": v.message} for v in merged["violations"]],
        }))

    # Validate the dish
    dish_result = engine.validate_dish({
        "id": dish.id,
        "name": dish.name,
        "restaurantId": dish.restaurant_id,
        "cuisine": dish.cuisine,
        "veg": dish.veg,
        "vegType": dish.veg_type,
        "jainFriendly": dish.jain_friendly,
        "spiceLevel": dish.spice_level,
        "pricePaisa": dish.price_paisa,
        "allergens": dish.allergens or [],
        "rating": dish.rating,
        "allergenDataVerified": dish.allergen_data_verified,
    }, merged["merged"], quantity)

    if not dish_result.allowed:
        raise Exception(json.dumps({
            "code": "POLICY_VIOLATION",
            "message": "; ".join(v.message for v in dish_result.violations),
            "detail": [{"code": v.code, "message": v.message} for v in dish_result.violations],
        }))

    # ETA check
    if merged["merged"].get("maxDeliveryMinutes") is not None and ctx.user_latitude is not None and ctx.user_longitude is not None:
        eta = estimate_delivery_minutes(
            dish.restaurant.prep_time_minutes,
            ctx.user_latitude,
            ctx.user_longitude,
            dish.restaurant.latitude,
            dish.restaurant.longitude,
        )
        eta_result = engine.validate_eta(eta, merged["merged"])
        if not eta_result.allowed:
            raise Exception(json.dumps({
                "code": "ETA_EXCEEDED",
                "message": eta_result.violations[0].message,
            }))

    # Transaction: create/update cart
    with transaction.atomic():
        cart = Cart.objects.filter(user_id=user_id).first()

        if cart and cart.restaurant_id and cart.restaurant_id != dish.restaurant_id:
            raise Exception(json.dumps({
                "code": "DIFFERENT_RESTAURANT",
                "message": "Your cart already contains items from a different restaurant. Clear the cart first before ordering from another restaurant.",
                "detail": {"cartRestaurantId": cart.restaurant_id, "newRestaurantId": dish.restaurant_id},
            }))

        if not cart:
            cart = Cart.objects.create(
                user_id=user_id,
                restaurant_id=dish.restaurant_id,
                version=1,
                constraints=merged["merged"],
            )
        elif not cart.restaurant_id:
            cart.restaurant_id = dish.restaurant_id
            cart.version = cart.version + 1
            cart.constraints = {**(cart.constraints or {}), **merged["merged"]}
            cart.save()

        # Check if item already exists
        existing = cart.items.filter(dish_id=dish_id).first()
        if existing:
            existing.quantity += quantity
            existing.total_price_paisa = existing.quantity * dish.price_paisa
            existing.save()
        else:
            CartItem.objects.create(
                cart=cart,
                dish=dish,
                quantity=quantity,
                unit_price_paisa=dish.price_paisa,
                total_price_paisa=dish.price_paisa * quantity,
            )

        # Increment version
        cart.version = cart.version + 1
        cart.save()

    return build_cart_output(str(cart.id), user_id)


def view_cart(args: dict, user_id: str) -> dict:
    cart = Cart.objects.filter(user_id=user_id).first()
    if not cart:
        return {
            "cartId": "",
            "restaurantId": None,
            "restaurantName": None,
            "items": [],
            "subtotalPaisa": 0,
            "deliveryFeePaisa": 0,
            "totalPaisa": 0,
            "version": 0,
            "constraints": None,
            "itemCount": 0,
        }
    return build_cart_output(str(cart.id), user_id)


def update_cart_item(args: dict, user_id: str) -> dict:
    cart_item_id = args.get("cartItemId")
    quantity = args.get("quantity")
    new_dish_id = args.get("dishId")

    try:
        cart_item = CartItem.objects.select_related("cart", "dish").get(id=cart_item_id)
    except CartItem.DoesNotExist:
        raise Exception(json.dumps({"code": "NOT_FOUND", "message": "Cart item not found"}))

    if str(cart_item.cart.user_id) != user_id:
        raise Exception(json.dumps({"code": "UNAUTHORIZED", "message": "This cart does not belong to you"}))

    with transaction.atomic():
        current_dish = cart_item.dish

        if new_dish_id and new_dish_id != cart_item.dish_id:
            try:
                new_dish = Dish.objects.select_related("restaurant").get(id=new_dish_id)
            except Dish.DoesNotExist:
                raise Exception(json.dumps({"code": "NOT_FOUND", "message": "New dish not found"}))

            if not new_dish.restaurant.is_open:
                raise Exception(json.dumps({
                    "code": "CLOSED_RESTAURANT",
                    "message": f"{new_dish.restaurant.name} is currently closed.",
                }))

            if cart_item.cart.restaurant_id and cart_item.cart.restaurant_id != new_dish.restaurant_id:
                raise Exception(json.dumps({
                    "code": "DIFFERENT_RESTAURANT",
                    "message": "Cannot replace with a dish from a different restaurant.",
                }))

            ctx = get_user_context(user_id)
            engine = SafetyPolicyEngine(ctx)

            constraints = cart_item.cart.constraints or {}
            merged = engine.merge_constraints(constraints)
            if merged["violations"]:
                raise Exception(json.dumps({
                    "code": "POLICY_VIOLATION",
                    "message": "; ".join(v.message for v in merged["violations"]),
                }))

            qty = quantity or cart_item.quantity
            dish_result = engine.validate_dish({
                "id": new_dish.id,
                "name": new_dish.name,
                "restaurantId": new_dish.restaurant_id,
                "cuisine": new_dish.cuisine,
                "veg": new_dish.veg,
                "vegType": new_dish.veg_type,
                "jainFriendly": new_dish.jain_friendly,
                "spiceLevel": new_dish.spice_level,
                "pricePaisa": new_dish.price_paisa,
                "allergens": new_dish.allergens or [],
                "rating": new_dish.rating,
                "allergenDataVerified": new_dish.allergen_data_verified,
            }, merged["merged"], qty)

            if not dish_result.allowed:
                raise Exception(json.dumps({
                    "code": "POLICY_VIOLATION",
                    "message": "; ".join(v.message for v in dish_result.violations),
                    "detail": [{"code": v.code, "message": v.message} for v in dish_result.violations],
                }))

            current_dish = new_dish

        qty = quantity or cart_item.quantity
        cart_item.dish = current_dish
        cart_item.quantity = qty
        cart_item.unit_price_paisa = current_dish.price_paisa
        cart_item.total_price_paisa = current_dish.price_paisa * qty
        cart_item.save()

        cart_item.cart.version = cart_item.cart.version + 1
        cart_item.cart.save()

    return build_cart_output(str(cart_item.cart_id), user_id)


def remove_from_cart(args: dict, user_id: str) -> dict:
    cart_item_id = args.get("cartItemId")

    try:
        cart_item = CartItem.objects.select_related("cart").get(id=cart_item_id)
    except CartItem.DoesNotExist:
        raise Exception(json.dumps({"code": "NOT_FOUND", "message": "Cart item not found"}))

    if str(cart_item.cart.user_id) != user_id:
        raise Exception(json.dumps({"code": "UNAUTHORIZED", "message": "This cart does not belong to you"}))

    with transaction.atomic():
        cart_id = str(cart_item.cart_id)
        cart_item.delete()
        cart_item.cart.version = cart_item.cart.version + 1
        cart_item.cart.save()

    return build_cart_output(cart_id, user_id)


def clear_cart(args: dict, user_id: str) -> dict:
    cart = Cart.objects.filter(user_id=user_id).first()
    if not cart:
        return {
            "cartId": "",
            "restaurantId": None,
            "restaurantName": None,
            "items": [],
            "subtotalPaisa": 0,
            "deliveryFeePaisa": 0,
            "totalPaisa": 0,
            "version": 0,
            "constraints": None,
            "itemCount": 0,
        }

    with transaction.atomic():
        CartItem.objects.filter(cart=cart).delete()
        cart.version = cart.version + 1
        cart.constraints = None
        cart.restaurant_id = None
        cart.save()

    return build_cart_output(str(cart.id), user_id)


def set_cart_constraints(args: dict, user_id: str) -> dict:
    clear_diet_allergens = args.get("clearDietAndAllergens", False)
    constraints_input = {k: v for k, v in args.items() if k != "clearDietAndAllergens"}

    cart = Cart.objects.filter(user_id=user_id).first()
    if not cart:
        raise Exception(json.dumps({"code": "NOT_FOUND", "message": "No active cart found"}))

    ctx = get_user_context(user_id)
    engine = SafetyPolicyEngine(ctx)

    current_constraints = dict(cart.constraints or {})

    if clear_diet_allergens:
        current_constraints.pop("diet", None)
        current_constraints.pop("excludedAllergens", None)

    merged = engine.merge_constraints({**current_constraints, **constraints_input})
    if merged["violations"]:
        raise Exception(json.dumps({
            "code": "POLICY_VIOLATION",
            "message": "; ".join(v.message for v in merged["violations"]),
        }))

    with transaction.atomic():
        cart.constraints = merged["merged"]
        cart.version = cart.version + 1
        cart.save()

    return build_cart_output(str(cart.id), user_id)


def preview_order(args: dict, user_id: str) -> dict:
    cart = Cart.objects.select_related("restaurant").prefetch_related("items__dish").filter(
        user_id=user_id
    ).first()

    if not cart or not cart.items.exists():
        raise Exception(json.dumps({"code": "CART_EMPTY", "message": "Your cart is empty"}))

    if not cart.restaurant_id or not cart.restaurant:
        raise Exception(json.dumps({"code": "POLICY_VIOLATION", "message": "Cart has no restaurant assigned"}))

    if not cart.restaurant.is_open:
        raise Exception(json.dumps({
            "code": "CLOSED_RESTAURANT",
            "message": f"{cart.restaurant.name} is currently closed.",
        }))

    ctx = get_user_context(user_id)
    engine = SafetyPolicyEngine(ctx)
    constraints = cart.constraints or {}
    merged = engine.merge_constraints(constraints)
    if merged["violations"]:
        raise Exception(json.dumps({
            "code": "POLICY_VIOLATION",
            "message": "; ".join(v.message for v in merged["violations"]),
        }))

    # Revalidate every item
    for item in cart.items.all():
        dish = item.dish
        dish_result = engine.validate_dish({
            "id": dish.id,
            "name": dish.name,
            "restaurantId": dish.restaurant_id,
            "cuisine": dish.cuisine,
            "veg": dish.veg,
            "vegType": dish.veg_type,
            "jainFriendly": dish.jain_friendly,
            "spiceLevel": dish.spice_level,
            "pricePaisa": dish.price_paisa,
            "allergens": dish.allergens or [],
            "rating": dish.rating,
            "allergenDataVerified": dish.allergen_data_verified,
        }, merged["merged"], item.quantity)

        if not dish_result.allowed:
            raise Exception(json.dumps({
                "code": "POLICY_VIOLATION",
                "message": "; ".join(v.message for v in dish_result.violations),
            }))

    # Budget check on total
    subtotal = sum(i.total_price_paisa for i in cart.items.all())
    delivery_fee = cart.restaurant.delivery_fee_paisa
    grand_total = subtotal + delivery_fee

    budget_result = engine.validate_cart_budget(grand_total, merged["merged"])
    if not budget_result.allowed:
        raise Exception(json.dumps({
            "code": "BUDGET_EXCEEDED",
            "message": budget_result.violations[0].message,
        }))

    # ETA check
    if merged["merged"].get("maxDeliveryMinutes") is not None and ctx.user_latitude is not None and ctx.user_longitude is not None:
        eta = estimate_delivery_minutes(
            cart.restaurant.prep_time_minutes,
            ctx.user_latitude,
            ctx.user_longitude,
            cart.restaurant.latitude,
            cart.restaurant.longitude,
        )
        eta_result = engine.validate_eta(eta, merged["merged"])
        if not eta_result.allowed:
            raise Exception(json.dumps({
                "code": "ETA_EXCEEDED",
                "message": eta_result.violations[0].message,
            }))

    # Increment version (invalidates previous previews/approvals)
    with transaction.atomic():
        cart.version = cart.version + 1
        cart.save()

        # Create confirmation
        confirmation_hash = hashlib.sha256(secrets.token_hex(32).encode()).hexdigest()
        expires_at = timezone.now() + timedelta(minutes=5)

        confirmation = Confirmation.objects.create(
            hash=confirmation_hash,
            user_id=user_id,
            cart=cart,
            total_paisa=grand_total,
            version=cart.version,
            expires_at=expires_at,
        )

    items_output = []
    for item in cart.items.all():
        dish = item.dish
        items_output.append({
            "id": str(item.id),
            "dishId": dish.id,
            "dishName": dish.name,
            "quantity": item.quantity,
            "unitPricePaisa": item.unit_price_paisa,
            "totalPricePaisa": item.total_price_paisa,
            "allergens": dish.allergens or [],
            "diet": "veg" if dish.veg else None,
            "jainFriendly": dish.jain_friendly,
        })

    return {
        "confirmationId": confirmation_hash,
        "expiresAt": expires_at.isoformat(),
        "totalPaisa": grand_total,
        "requiresAck": grand_total > HIGH_VALUE_THRESHOLD_PAISE,
        "items": items_output,
        "constraints": merged["merged"],
    }


def place_order(args: dict, user_id: str) -> dict:
    confirmation_id = args.get("confirmationId")
    acknowledged_total_paisa = args.get("acknowledgedTotalPaisa")

    if not confirmation_id:
        raise Exception(json.dumps({"code": "VALIDATION_ERROR", "message": "confirmationId is required"}))

    with transaction.atomic():
        try:
            confirmation = Confirmation.objects.select_related(
                "cart__restaurant", "cart__items__dish", "user"
            ).get(hash=confirmation_id)
        except Confirmation.DoesNotExist:
            raise Exception(json.dumps({"code": "INVALID_CONFIRMATION", "message": "Invalid confirmation ID"}))

        if str(confirmation.user_id) != user_id:
            raise Exception(json.dumps({"code": "UNAUTHORIZED", "message": "This confirmation does not belong to you"}))

        if confirmation.expires_at < timezone.now():
            raise Exception(json.dumps({"code": "EXPIRED_CONFIRMATION", "message": "Confirmation has expired"}))

        if confirmation.consumed:
            raise Exception(json.dumps({"code": "CONFIRMATION_CONSUMED", "message": "Confirmation has already been used"}))

        # Stale: cart version must match
        if confirmation.cart.version != confirmation.version:
            raise Exception(json.dumps({
                "code": "STALE_CONFIRMATION",
                "message": "The cart has changed since this confirmation was created. Preview again.",
            }))

        # Revalidate total
        subtotal = sum(i.total_price_paisa for i in confirmation.cart.items.all())
        delivery_fee = confirmation.cart.restaurant.delivery_fee_paisa
        live_total = subtotal + delivery_fee

        if live_total != confirmation.total_paisa:
            raise Exception(json.dumps({
                "code": "INVALID_CONFIRMATION",
                "message": "The cart total has changed. Preview again before placing.",
                "detail": {"expected": confirmation.total_paisa, "live": live_total},
            }))

        # High value acknowledgement
        if live_total > HIGH_VALUE_THRESHOLD_PAISE:
            if acknowledged_total_paisa is None:
                raise Exception(json.dumps({
                    "code": "ACKNOWLEDGEMENT_REQUIRED",
                    "message": "Orders above ₹2,000 require acknowledgedTotalPaisa equal to the previewed total.",
                }))
            if acknowledged_total_paisa != live_total:
                raise Exception(json.dumps({
                    "code": "WRONG_ACKNOWLEDGED_TOTAL",
                    "message": "Acknowledged total does not match the previewed total.",
                    "detail": {"expected": live_total, "provided": acknowledged_total_paisa},
                }))

        # Revalidate restaurant is open
        if not confirmation.cart.restaurant.is_open:
            raise Exception(json.dumps({
                "code": "CLOSED_RESTAURANT",
                "message": f"{confirmation.cart.restaurant.name} is now closed.",
            }))

        # Mark confirmation consumed
        confirmation.consumed = True
        confirmation.consumed_at = timezone.now()
        confirmation.save()

        # Create order
        order = Order.objects.create(
            user_id=user_id,
            cart=confirmation.cart,
            confirmation=confirmation,
            status="PLACED",
            total_paisa=live_total,
            delivery_fee_paisa=delivery_fee,
            subtotal_paisa=subtotal,
        )

        # Create order items
        for item in confirmation.cart.items.all():
            OrderItem.objects.create(
                order=order,
                dish=item.dish,
                dish_name=item.dish.name,
                quantity=item.quantity,
                unit_price_paisa=item.unit_price_paisa,
                total_price_paisa=item.total_price_paisa,
            )

        # Create initial order event
        OrderEvent.objects.create(
            order=order,
            status="PLACED",
            note="Order placed",
        )

        # Clear the cart
        CartItem.objects.filter(cart=confirmation.cart).delete()
        confirmation.cart.version = confirmation.cart.version + 1
        confirmation.cart.constraints = None
        confirmation.cart.restaurant_id = None
        confirmation.cart.save()

    # Start order simulator for live tracking
    from twiggy_api.services.order_simulator import start_order_simulator
    start_order_simulator(str(order.id))

    return {
        "orderId": str(order.id),
        "status": order.status,
        "totalPaisa": live_total,
        "confirmationConsumed": True,
    }


def track_order(args: dict, user_id: str) -> dict:
    order_id = args.get("orderId")
    if not order_id:
        raise Exception(json.dumps({"code": "VALIDATION_ERROR", "message": "orderId is required"}))

    try:
        order = Order.objects.prefetch_related("events").get(id=order_id)
    except Order.DoesNotExist:
        raise Exception(json.dumps({"code": "NOT_FOUND", "message": "Order not found"}))

    if str(order.user_id) != user_id:
        raise Exception(json.dumps({"code": "UNAUTHORIZED", "message": "This order does not belong to you"}))

    estimated_delivery_minutes = None
    if order.status not in ("DELIVERED", "CANCELLED"):
        estimated_delivery_minutes = 30

    return {
        "orderId": str(order.id),
        "status": order.status,
        "totalPaisa": order.total_paisa,
        "events": [
            {
                "id": str(e.id),
                "orderId": str(e.order_id),
                "status": e.status,
                "createdAt": e.created_at.isoformat(),
                "note": e.note,
            }
            for e in order.events.all()
        ],
        "estimatedDeliveryMinutes": estimated_delivery_minutes,
    }


def cancel_order(args: dict, user_id: str) -> dict:
    order_id = args.get("orderId")
    if not order_id:
        raise Exception(json.dumps({"code": "VALIDATION_ERROR", "message": "orderId is required"}))

    try:
        order = Order.objects.get(id=order_id)
    except Order.DoesNotExist:
        raise Exception(json.dumps({"code": "NOT_FOUND", "message": "Order not found"}))

    if str(order.user_id) != user_id:
        raise Exception(json.dumps({"code": "UNAUTHORIZED", "message": "This order does not belong to you"}))

    if order.status not in ("PLACED", "ACCEPTED"):
        raise Exception(json.dumps({
            "code": "ORDER_NOT_CANCELLABLE",
            "message": f"Cannot cancel an order in {order.status} state.",
        }))

    with transaction.atomic():
        order.status = "CANCELLED"
        order.save()

        OrderEvent.objects.create(
            order=order,
            status="CANCELLED",
            note="Order cancelled by user",
        )

    return {"orderId": str(order.id), "status": order.status}


# ---------------------------------------------------------------------------
# Tool registry
# ---------------------------------------------------------------------------

TOOL_HANDLERS = {
    "search_restaurants": search_restaurants,
    "get_menu": get_menu,
    "add_to_cart": add_to_cart,
    "view_cart": view_cart,
    "update_cart_item": update_cart_item,
    "remove_from_cart": remove_from_cart,
    "clear_cart": clear_cart,
    "set_cart_constraints": set_cart_constraints,
    "preview_order": preview_order,
    "place_order": place_order,
    "track_order": track_order,
    "cancel_order": cancel_order,
}

# ---------------------------------------------------------------------------
# Tool JSON Schemas for MCP tools/list response
# ---------------------------------------------------------------------------

TOOL_SCHEMAS = [
    {
        "name": "search_restaurants",
        "description": "Search restaurants with filters: cuisine, veg, price, rating, ETA, and request constraints",
        "inputSchema": {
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
    },
    {
        "name": "get_menu",
        "description": "Get structured menu data for a restaurant",
        "inputSchema": {
            "type": "object",
            "properties": {
                "restaurantId": {"type": "string"},
            },
            "required": ["restaurantId"],
        },
    },
    {
        "name": "add_to_cart",
        "description": "Add a dish to the cart. Accepts and saves constraints. One restaurant per cart.",
        "inputSchema": {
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
    },
    {
        "name": "view_cart",
        "description": "View cart items, totals, active constraints, and version",
        "inputSchema": {
            "type": "object",
            "properties": {},
        },
    },
    {
        "name": "update_cart_item",
        "description": "Change quantity or replace a dish atomically",
        "inputSchema": {
            "type": "object",
            "properties": {
                "cartItemId": {"type": "string"},
                "quantity": {"type": "number", "minimum": 1},
                "dishId": {"type": "string"},
            },
            "required": ["cartItemId"],
        },
    },
    {
        "name": "remove_from_cart",
        "description": "Remove an item from the cart. Constraints are kept.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "cartItemId": {"type": "string"},
            },
            "required": ["cartItemId"],
        },
    },
    {
        "name": "clear_cart",
        "description": "Remove all items and request constraints from the cart",
        "inputSchema": {
            "type": "object",
            "properties": {},
        },
    },
    {
        "name": "set_cart_constraints",
        "description": "Change flexible limits. Diet and allergen additions are merged.",
        "inputSchema": {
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
    },
    {
        "name": "preview_order",
        "description": "Revalidate the cart, return a confirmation ID and total",
        "inputSchema": {
            "type": "object",
            "properties": {},
        },
    },
    {
        "name": "place_order",
        "description": "Place the order using a confirmation ID",
        "inputSchema": {
            "type": "object",
            "properties": {
                "confirmationId": {"type": "string"},
                "acknowledgedTotalPaisa": {"type": "number"},
            },
            "required": ["confirmationId"],
        },
    },
    {
        "name": "track_order",
        "description": "Get order status and history",
        "inputSchema": {
            "type": "object",
            "properties": {
                "orderId": {"type": "string"},
            },
            "required": ["orderId"],
        },
    },
    {
        "name": "cancel_order",
        "description": "Cancel an order. Allowed in PLACED or ACCEPTED states.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "orderId": {"type": "string"},
            },
            "required": ["orderId"],
        },
    },
]
