"""Django models for Twiggy data model"""

import uuid
from django.db import models
from django.utils import timezone


class User(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    email = models.CharField(max_length=255, unique=True)
    password_hash = models.CharField(max_length=255)
    city = models.CharField(max_length=100)
    diet = models.CharField(max_length=20, null=True, blank=True)  # veg, jain, eggetarian, nonveg
    allergens = models.JSONField(null=True, blank=True)  # list of strings
    default_budget_paisa = models.IntegerField(null=True, blank=True)
    created_at = models.DateTimeField(default=timezone.now)

    class Meta:
        db_table = "users"


class Address(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name="addresses")
    city = models.CharField(max_length=100)
    latitude = models.FloatField()
    longitude = models.FloatField()
    label = models.CharField(max_length=50, null=True, blank=True)
    is_default = models.BooleanField(default=False)
    created_at = models.DateTimeField(default=timezone.now)

    class Meta:
        db_table = "addresses"


class AccessToken(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    token_hash = models.CharField(max_length=255, unique=True)
    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name="access_tokens")
    expires_at = models.DateTimeField()
    created_at = models.DateTimeField(default=timezone.now)

    class Meta:
        db_table = "access_tokens"


class Restaurant(models.Model):
    id = models.CharField(max_length=50, primary_key=True)  # R001-R120
    name = models.CharField(max_length=255)
    cuisine = models.CharField(max_length=100)
    veg = models.BooleanField(default=False)
    jain_friendly = models.BooleanField(default=False)
    rating = models.FloatField()
    delivery_fee_paisa = models.IntegerField(default=0)
    prep_time_minutes = models.IntegerField(default=20)
    latitude = models.FloatField()
    longitude = models.FloatField()
    address = models.CharField(max_length=255)
    city = models.CharField(max_length=100)
    is_open = models.BooleanField(default=True)
    image_url = models.URLField(null=True, blank=True)
    allergen_data_verified = models.BooleanField(default=False)
    description = models.TextField(null=True, blank=True)  # stored but NOT returned via MCP
    created_at = models.DateTimeField(default=timezone.now)

    class Meta:
        db_table = "restaurants"


class Dish(models.Model):
    id = models.CharField(max_length=50, primary_key=True)  # D0001-D3000
    restaurant = models.ForeignKey(Restaurant, on_delete=models.CASCADE, related_name="dishes")
    name = models.CharField(max_length=255)
    cuisine = models.CharField(max_length=100)
    veg = models.BooleanField(default=False)
    veg_type = models.CharField(max_length=20, default="veg")  # veg, egg, nonveg
    jain_friendly = models.BooleanField(default=False)
    spice_level = models.IntegerField(default=2)  # 0-5
    price_paisa = models.IntegerField()  # rupees * 100
    allergens = models.JSONField(null=True, blank=True)  # list of strings
    rating = models.FloatField(default=0)
    prep_time_minutes = models.IntegerField(default=15)
    image_url = models.URLField(null=True, blank=True)
    allergen_data_verified = models.BooleanField(default=False)
    created_at = models.DateTimeField(default=timezone.now)

    class Meta:
        db_table = "dishes"


class Cart(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name="carts")
    restaurant = models.ForeignKey(
        Restaurant, on_delete=models.CASCADE, related_name="carts", null=True, blank=True
    )
    version = models.IntegerField(default=1)
    constraints = models.JSONField(null=True, blank=True)  # OrderConstraints
    created_at = models.DateTimeField(default=timezone.now)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "carts"


class CartItem(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    cart = models.ForeignKey(Cart, on_delete=models.CASCADE, related_name="items")
    dish = models.ForeignKey(Dish, on_delete=models.CASCADE, related_name="cart_items")
    quantity = models.IntegerField(default=1)
    unit_price_paisa = models.IntegerField()
    total_price_paisa = models.IntegerField()
    created_at = models.DateTimeField(default=timezone.now)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "cart_items"


class Confirmation(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    hash = models.CharField(max_length=255, unique=True)
    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name="confirmations")
    cart = models.ForeignKey(Cart, on_delete=models.CASCADE, related_name="confirmations")
    total_paisa = models.IntegerField()
    version = models.IntegerField()
    expires_at = models.DateTimeField()
    consumed_at = models.DateTimeField(null=True, blank=True)
    consumed = models.BooleanField(default=False)
    created_at = models.DateTimeField(default=timezone.now)

    class Meta:
        db_table = "confirmations"


class Order(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name="orders")
    cart = models.ForeignKey(Cart, on_delete=models.CASCADE, related_name="orders", null=True, blank=True)
    restaurant = models.ForeignKey(
        Restaurant, on_delete=models.CASCADE, related_name="orders", null=True, blank=True
    )
    confirmation = models.ForeignKey(
        Confirmation, on_delete=models.CASCADE, related_name="orders", null=True, blank=True
    )
    status = models.CharField(max_length=20, default="PLACED")  # PLACED, ACCEPTED, PREPARING, OUT_FOR_DELIVERY, DELIVERED, CANCELLED
    total_paisa = models.IntegerField()
    delivery_fee_paisa = models.IntegerField()
    subtotal_paisa = models.IntegerField()
    created_at = models.DateTimeField(default=timezone.now)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "orders"


class OrderItem(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    order = models.ForeignKey(Order, on_delete=models.CASCADE, related_name="items")
    dish = models.ForeignKey(Dish, on_delete=models.CASCADE, related_name="order_items")
    dish_name = models.CharField(max_length=255)
    quantity = models.IntegerField()
    unit_price_paisa = models.IntegerField()
    total_price_paisa = models.IntegerField()

    class Meta:
        db_table = "order_items"


class OrderEvent(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    order = models.ForeignKey(Order, on_delete=models.CASCADE, related_name="events")
    status = models.CharField(max_length=20)
    created_at = models.DateTimeField(default=timezone.now)
    note = models.CharField(max_length=255, null=True, blank=True)

    class Meta:
        db_table = "order_events"
        ordering = ["created_at"]


class GenieApproval(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    session_id = models.CharField(max_length=255)
    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name="genie_approvals")
    confirmation = models.ForeignKey(Confirmation, on_delete=models.CASCADE, related_name="genie_approvals")
    state = models.CharField(max_length=20, default="PENDING")  # PENDING, APPROVED, HIGH_VALUE, INVALIDATED, PLACED
    created_at = models.DateTimeField(default=timezone.now)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "genie_approvals"
