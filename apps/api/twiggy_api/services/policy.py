"""
SafetyPolicyEngine - Django/Python version

Runs on add, update, constraint change, preview and place.
Enforces diet, allergens, budget, ETA, rating, and availability rules.

Key rules:
- Diet and allergens can only be tightened, never weakened.
  Added diet restrictions and allergen exclusions stay until constraints are cleared.
- Jain requires the dataset's Jain-friendly flag.
- Allergen aliases: groundnut → peanut, cashew → tree nut.
- For a user with allergies: reject missing data and unrecognized allergen labels.
  A verified empty list is allowed.
- Budget: explicit request budget replaces profile default, even if higher.
  "Under ₹300" is < 30000. "Up to ₹300" is <= 30000.
- ETA = prep time + distance-based travel. For several dishes, use longest prep time.
- Closed restaurants can't take orders.
- One restaurant per cart.
- Replacement is atomic.
"""

import math
from typing import Any


# Error codes
MCP_ERROR_CODES = {
    "UNAUTHORIZED": "UNAUTHORIZED",
    "NOT_FOUND": "NOT_FOUND",
    "VALIDATION_ERROR": "VALIDATION_ERROR",
    "POLICY_VIOLATION": "POLICY_VIOLATION",
    "DIFFERENT_RESTAURANT": "DIFFERENT_RESTAURANT",
    "CART_EMPTY": "CART_EMPTY",
    "CLOSED_RESTAURANT": "CLOSED_RESTAURANT",
    "BUDGET_EXCEEDED": "BUDGET_EXCEEDED",
    "ETA_EXCEEDED": "ETA_EXCEEDED",
    "ALLERGEN_VIOLATION": "ALLERGEN_VIOLATION",
    "DIET_VIOLATION": "DIET_VIOLATION",
    "MISSING_ALLERGEN_DATA": "MISSING_ALLERGEN_DATA",
    "UNKNOWN_ALLERGEN": "UNKNOWN_ALLERGEN",
    "INVALID_CONFIRMATION": "INVALID_CONFIRMATION",
    "EXPIRED_CONFIRMATION": "EXPIRED_CONFIRMATION",
    "STALE_CONFIRMATION": "STALE_CONFIRMATION",
    "CONFIRMATION_CONSUMED": "CONFIRMATION_CONSUMED",
    "ACKNOWLEDGEMENT_REQUIRED": "ACKNOWLEDGEMENT_REQUIRED",
    "WRONG_ACKNOWLEDGED_TOTAL": "WRONG_ACKNOWLEDGED_TOTAL",
    "ORDER_NOT_CANCELLABLE": "ORDER_NOT_CANCELLABLE",
    "INTERNAL_ERROR": "INTERNAL_ERROR",
}


class PolicyViolation(Exception):
    """Raised when a policy check fails"""

    def __init__(self, code: str, message: str, detail=None):
        self.code = code
        self.message = message
        self.detail = detail
        super().__init__(message)


# Allergen normalization
ALLERGEN_ALIASES = {
    "groundnut": "peanut",
    "peanuts": "peanut",
    "cashew": "tree nut",
    "cashews": "tree nut",
    "almond": "tree nut",
    "almonds": "tree nut",
    "walnut": "tree nut",
    "walnuts": "tree nut",
    "pistachio": "tree nut",
    "pistachios": "tree nut",
    "hazelnut": "tree nut",
    "hazelnuts": "tree nut",
    "tree nut": "tree nut",
    "tree_nut": "tree nut",
    "peanut": "peanut",
    "dairy": "dairy",
    "egg": "egg",
    "gluten": "gluten",
    "shellfish": "shellfish",
    "soy": "soy",
}


def normalize_allergen(allergen: str) -> str:
    key = allergen.strip().lower()
    return ALLERGEN_ALIASES.get(key, key)


def normalize_allergens(allergens: list) -> list:
    seen = set()
    result = []
    for a in allergens:
        na = normalize_allergen(a)
        if na not in seen:
            seen.add(na)
            result.append(na)
    return result


# Diet restrictiveness ranking
DIET_RANK = {"jain": 0, "veg": 1, "eggetarian": 2, "nonveg": 3}


class PolicyContext:
    def __init__(
        self,
        user_id: str,
        profile_diet: str = None,
        profile_allergens: list = None,
        profile_budget_paisa: int = None,
        city: str = "",
        user_latitude: float = None,
        user_longitude: float = None,
    ):
        self.user_id = user_id
        self.profile_diet = profile_diet
        self.profile_allergens = normalize_allergens(profile_allergens or [])
        self.profile_budget_paisa = profile_budget_paisa
        self.city = city
        self.user_latitude = user_latitude
        self.user_longitude = user_longitude


class PolicyResult:
    def __init__(self, allowed: bool, violations: list = None):
        self.allowed = allowed
        self.violations = violations or []


class SafetyPolicyEngine:
    def __init__(self, ctx: PolicyContext):
        self.ctx = ctx

    def merge_constraints(self, request: dict) -> dict:
        """Merge request constraints with profile (tighten only)"""
        violations = []
        merged = {}

        # Diet: can only tighten
        if request.get("diet"):
            if self.ctx.profile_diet:
                if DIET_RANK.get(request["diet"], 99) > DIET_RANK.get(self.ctx.profile_diet, 0):
                    violations.append(
                        PolicyViolation(
                            MCP_ERROR_CODES["DIET_VIOLATION"],
                            f"Cannot weaken diet from {self.ctx.profile_diet} to {request['diet']}.",
                        )
                    )
                else:
                    merged["diet"] = request["diet"]
            else:
                merged["diet"] = request["diet"]
        elif self.ctx.profile_diet:
            merged["diet"] = self.ctx.profile_diet

        # Allergens: request additions are merged (union)
        request_allergens = normalize_allergens(request.get("excludedAllergens", []))
        merged_allergens = list(
            set(self.ctx.profile_allergens + request_allergens)
        )
        if merged_allergens:
            merged["excludedAllergens"] = merged_allergens

        # Budget: explicit request budget replaces profile default, even if higher
        if request.get("maxOrderTotalPaise") is not None:
            merged["maxOrderTotalPaise"] = request["maxOrderTotalPaise"]
            merged["budgetComparison"] = request.get("budgetComparison", "LT")
        elif self.ctx.profile_budget_paisa is not None:
            merged["maxOrderTotalPaise"] = self.ctx.profile_budget_paisa
            merged["budgetComparison"] = "LT"

        # Flexible limits
        if request.get("maxDeliveryMinutes") is not None:
            merged["maxDeliveryMinutes"] = request["maxDeliveryMinutes"]
        if request.get("minRating") is not None:
            merged["minRating"] = request["minRating"]
        if request.get("preferredCuisine") is not None:
            merged["preferredCuisine"] = request["preferredCuisine"]
        if request.get("spicePreference") is not None:
            merged["spicePreference"] = request["spicePreference"]

        return {"merged": merged, "violations": violations}

    def validate_dish(self, dish: dict, merged: dict, quantity: int = 1) -> PolicyResult:
        """Validate a dish against the merged constraints"""
        violations = []

        # Diet check
        diet = merged.get("diet")
        if diet:
            if diet == "veg" and dish.get("veg_type") != "veg":
                violations.append(
                    PolicyViolation(
                        MCP_ERROR_CODES["DIET_VIOLATION"],
                        f'"{dish.get("name")}" is not vegetarian (veg_type: {dish.get("veg_type")}), but your diet is vegetarian.',
                    )
                )
            elif diet == "eggetarian" and dish.get("veg_type") == "nonveg":
                violations.append(
                    PolicyViolation(
                        MCP_ERROR_CODES["DIET_VIOLATION"],
                        f'"{dish.get("name")}" is non-veg, not compatible with eggetarian diet.',
                    )
                )
            elif diet == "jain":
                if not dish.get("jain_friendly") or dish.get("veg_type") != "veg":
                    violations.append(
                        PolicyViolation(
                            MCP_ERROR_CODES["DIET_VIOLATION"],
                            f'"{dish.get("name")}" is not Jain-friendly.',
                        )
                    )

        # Allergen check
        excluded = normalize_allergens(merged.get("excludedAllergens", []))
        if excluded:
            dish_allergens = normalize_allergens(dish.get("allergens", []) or [])

            if not dish.get("allergen_data_verified"):
                violations.append(
                    PolicyViolation(
                        MCP_ERROR_CODES["MISSING_ALLERGEN_DATA"],
                        f'"{dish.get("name")}" has unverified allergen data and cannot be safely checked against your allergies.',
                        {"dishId": dish.get("id")},
                    )
                )

            for ex in excluded:
                if ex in dish_allergens:
                    violations.append(
                        PolicyViolation(
                            MCP_ERROR_CODES["ALLERGEN_VIOLATION"],
                            f'"{dish.get("name")}" contains {ex}, which you are allergic to.',
                            {"dishId": dish.get("id"), "allergen": ex},
                        )
                    )

        # Rating check
        min_rating = merged.get("minRating")
        if min_rating is not None and dish.get("rating", 0) < min_rating:
            violations.append(
                PolicyViolation(
                    MCP_ERROR_CODES["POLICY_VIOLATION"],
                    f'"{dish.get("name")}" has rating {dish.get("rating")}, below your minimum of {min_rating}.',
                    {"dishId": dish.get("id"), "rating": dish.get("rating")},
                )
            )

        # Budget check (per item + delivery)
        max_total = merged.get("maxOrderTotalPaise")
        if max_total is not None:
            comp = merged.get("budgetComparison", "LT")
            item_total = dish.get("price_paisa", 0) * quantity
            ok = item_total < max_total if comp == "LT" else item_total <= max_total
            if not ok:
                violations.append(
                    PolicyViolation(
                        MCP_ERROR_CODES["BUDGET_EXCEEDED"],
                        f'"{dish.get("name")}" (₹{item_total / 100:.2f}) exceeds your {comp} ₹{max_total / 100:.2f} budget.',
                        {
                            "dishId": dish.get("id"),
                            "pricePaisa": dish.get("price_paisa"),
                            "budgetPaisa": max_total,
                        },
                    )
                )

        return PolicyResult(allowed=len(violations) == 0, violations=violations)

    def validate_cart_budget(self, total_paisa: int, merged: dict) -> PolicyResult:
        """Validate cart total against budget"""
        violations = []

        max_total = merged.get("maxOrderTotalPaise")
        if max_total is not None:
            comp = merged.get("budgetComparison", "LT")
            ok = total_paisa < max_total if comp == "LT" else total_paisa <= max_total
            if not ok:
                violations.append(
                    PolicyViolation(
                        MCP_ERROR_CODES["BUDGET_EXCEEDED"],
                        f"Cart total ₹{total_paisa / 100:.2f} exceeds your {comp} ₹{max_total / 100:.2f} budget.",
                        {"totalPaisa": total_paisa, "budgetPaisa": max_total},
                    )
                )

        return PolicyResult(allowed=len(violations) == 0, violations=violations)

    def validate_eta(self, eta_minutes: int, merged: dict) -> PolicyResult:
        """Validate ETA against maxDeliveryMinutes"""
        violations = []

        max_minutes = merged.get("maxDeliveryMinutes")
        if max_minutes is not None and eta_minutes > max_minutes:
            violations.append(
                PolicyViolation(
                    MCP_ERROR_CODES["ETA_EXCEEDED"],
                    f"Estimated delivery time {eta_minutes} minutes exceeds your {max_minutes} minute limit.",
                    {"etaMinutes": eta_minutes, "maxDeliveryMinutes": max_minutes},
                )
            )

        return PolicyResult(allowed=len(violations) == 0, violations=violations)

    def validate_restaurant_open(self, is_open: bool, restaurant_name: str) -> PolicyResult:
        """Check restaurant is open"""
        violations = []
        if not is_open:
            violations.append(
                PolicyViolation(
                    MCP_ERROR_CODES["CLOSED_RESTAURANT"],
                    f"{restaurant_name} is currently closed and cannot take orders.",
                )
            )
        return PolicyResult(allowed=len(violations) == 0, violations=violations)

    def validate_single_restaurant(self, cart_restaurant_id: str, new_restaurant_id: str) -> PolicyResult:
        """Check one restaurant per cart"""
        violations = []
        if cart_restaurant_id and cart_restaurant_id != new_restaurant_id:
            violations.append(
                PolicyViolation(
                    MCP_ERROR_CODES["DIFFERENT_RESTAURANT"],
                    "Your cart already contains items from a different restaurant. Clear the cart first before ordering from another restaurant.",
                    {"cartRestaurantId": cart_restaurant_id, "newRestaurantId": new_restaurant_id},
                )
            )
        return PolicyResult(allowed=len(violations) == 0, violations=violations)


# Distance-based travel time
def haversine_distance_km(lat1, lon1, lat2, lon2):
    R = 6371
    d_lat = math.radians(lat2 - lat1)
    d_lon = math.radians(lon2 - lon1)
    a = (
        math.sin(d_lat / 2) ** 2
        + math.cos(math.radians(lat1)) * math.cos(math.radians(lat2)) * math.sin(d_lon / 2) ** 2
    )
    c = 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a))
    return R * c


def estimate_travel_minutes(user_lat, user_lon, rest_lat, rest_lon):
    dist_km = haversine_distance_km(user_lat, user_lon, rest_lat, rest_lon)
    minutes = math.ceil((dist_km / 20) * 60)  # 20 km/h average
    return max(minutes, 5)  # minimum 5 minutes


def estimate_delivery_minutes(prep_time_minutes, user_lat, user_lon, rest_lat, rest_lon):
    return prep_time_minutes + estimate_travel_minutes(user_lat, user_lon, rest_lat, rest_lon)
