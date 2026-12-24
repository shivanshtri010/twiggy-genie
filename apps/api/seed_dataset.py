"""
Seed script for Twiggy dataset (Django/Python version)
Loads 120 restaurants and 3,000 dishes from the real dataset
Run with: python apps/api/seed_dataset.py (from the twiggy root directory)
"""

import os
import sys
import json
import django
from pathlib import Path

# Setup Django
sys.path.insert(0, os.path.join(os.path.dirname(__file__)))
os.environ.setdefault("DJANGO_SETTINGS_MODULE", "twiggy_api.settings")
django.setup()

from twiggy_api.models import Restaurant, Dish

DATASET_DIR = Path(__file__).resolve().parent.parent / "datasets" / "twiggy_genie_v1"

# Delivery fee by price band (1-3)
DELIVERY_FEE_BY_BAND = {
    1: 3000,   # ₹30
    2: 5000,   # ₹50
    3: 7000,   # ₹70
}


def normalize_allergen_name(a: str) -> str:
    """Normalize allergen names"""
    key = a.strip().lower()
    aliases = {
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
    return aliases.get(key, key)


def main():
    print("🌱 Loading Twiggy dataset from files...")

    # Clear existing data
    from twiggy_api.models import AccessToken, Address, User, Confirmation, Order, OrderItem, OrderEvent, Cart, CartItem, GenieApproval
    OrderEvent.objects.all().delete()
    OrderItem.objects.all().delete()
    Order.objects.all().delete()
    GenieApproval.objects.all().delete()
    Confirmation.objects.all().delete()
    CartItem.objects.all().delete()
    Cart.objects.all().delete()
    Dish.objects.all().delete()
    Restaurant.objects.all().delete()
    Address.objects.all().delete()
    AccessToken.objects.all().delete()
    User.objects.all().delete()
    print("🧹 Cleared existing data")

    # Load restaurants
    with open(DATASET_DIR / "restaurants.json") as f:
        restaurants_raw = json.load(f)
    print(f"📊 {len(restaurants_raw)} restaurants in dataset")

    # Load dishes
    with open(DATASET_DIR / "dishes.json") as f:
        dishes_raw = json.load(f)
    print(f"🍽️  {len(dishes_raw)} dishes in dataset")

    restaurant_count = 0
    dish_count = 0

    for r in restaurants_raw:
        restaurant_count += 1

        delivery_fee_paisa = DELIVERY_FEE_BY_BAND.get(r.get("price_band", 2), 5000)

        restaurant = Restaurant.objects.create(
            id=r["id"],
            name=r["name"],
            cuisine=r["cuisine"],
            veg=False,  # dataset doesn't mark restaurant-level veg
            jain_friendly=False,
            rating=r["rating"],
            delivery_fee_paisa=delivery_fee_paisa,
            prep_time_minutes=20,
            latitude=r["lat"],
            longitude=r["lng"],
            address=r["city"],
            city=r["city"],
            is_open=r.get("is_open", True),
            image_url=f"https://images.twiggy.test/restaurants/{r['id']}.jpg",
            allergen_data_verified=True,
            description=r.get("description", ""),
        )

        # Dishes for this restaurant
        rest_dishes = [d for d in dishes_raw if d["restaurant_id"] == r["id"]]

        for d in rest_dishes:
            dish_count += 1

            allergens = [normalize_allergen_name(a) for a in (d.get("allergens") or [])]

            is_veg = d["veg_type"] == "veg"

            Dish.objects.create(
                id=d["id"],
                restaurant=restaurant,
                name=d["name"],
                cuisine=r["cuisine"],
                veg=is_veg,
                veg_type=d["veg_type"],
                jain_friendly=d.get("jain_friendly", False),
                spice_level=d.get("spice_level", 2),
                price_paisa=d["price"] * 100,  # rupees → paise
                allergens=allergens,
                rating=d["rating"],
                prep_time_minutes=d["prep_minutes"],
                image_url=f"https://images.twiggy.test/dishes/{d['id']}.jpg",
                allergen_data_verified=True,
            )

        if restaurant_count % 20 == 0:
            print(f"  Created {restaurant_count} restaurants, {dish_count} dishes...")

    print(f"\n✅ Seed complete: {restaurant_count} restaurants, {dish_count} dishes")
    print("🏙️  Cities: Delhi, Mumbai, Bengaluru, Hyderabad, Chennai, Pune")
    print("\nYou can now run: python manage.py runserver")


if __name__ == "__main__":
    main()
