// MCP Tool Handlers for Twiggy
// All tools require a bearer token (authenticated user).
// Typed input/output schemas via Zod.

import * as crypto from "crypto";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import {
  SearchRestaurantsInputSchema,
  GetMenuInputSchema,
  AddToCartInputSchema,
  UpdateCartItemInputSchema,
  RemoveFromCartInputSchema,
  SetCartConstraintsInputSchema,
  PreviewOrderInputSchema,
  PlaceOrderInputSchema,
  TrackOrderInputSchema,
  CancelOrderInputSchema,
  RestaurantSchema,
  DishSchema,
  CartItemSchema,
  ViewCartOutputSchema,
  PreviewOrderOutputSchema,
  PlaceOrderOutputSchema,
  TrackOrderOutputSchema,
  CancelOrderOutputSchema,
  SearchRestaurantsOutputSchema,
  GetMenuOutputSchema,
  MCP_ERROR_CODES,
  OrderConstraintsSchema,
  DietSchema,
  BudgetComparisonSchema,
  SpicePreferenceSchema,
  OrderStatusSchema,
  normalizeAllergen as sharedNormalizeAllergen,
  normalizeAllergens as sharedNormalizeAllergens,
  isApproval,
} from "@twiggy/shared";
import { prisma } from "../lib/prisma";
import { SafetyPolicyEngine, estimateDeliveryMinutes } from "../services/policy";
import { startOrderSimulator } from "../services/order-simulator";

/* ------------------------------------------------------------------ */
/*  Context type passed to every tool handler                         */
/* ------------------------------------------------------------------ */

export interface McpContext {
  userId: string;
  userCity: string;
  userLat?: number;
  userLon?: number;
}

/* ------------------------------------------------------------------ */
/*  Helper: get user's default address / coordinates                  */
/* ------------------------------------------------------------------ */

async function getUserLocation(userId: string): Promise<{ city: string; lat?: number; lon?: number } | null> {
  const addr = await prisma.address.findFirst({
    where: { userId, isDefault: true },
  });
  if (!addr) return null;
  return { city: addr.city, lat: addr.latitude, lon: addr.longitude };
}

/* ------------------------------------------------------------------ */
/*  Helper: get merged constraints for a cart                         */
/* ------------------------------------------------------------------ */

async function getCartConstraints(cartId: string) {
  const cart = await prisma.cart.findUnique({ where: { id: cartId } });
  if (!cart) return null;
  const constraints = (cart.constraints as any) || {};
  return { cart, constraints };
}

/* ------------------------------------------------------------------ */
/*  Tool: search_restaurants                                          */
/* ------------------------------------------------------------------ */

export const searchRestaurantsTool = {
  name: "search_restaurants",
  description: "Search restaurants with filters: cuisine, veg, price, rating, ETA, and request constraints.",
  inputSchema: SearchRestaurantsInputSchema,
  outputSchema: SearchRestaurantsOutputSchema,
  async handler(input: any, ctx: McpContext) {
    const {
      cuisine,
      veg,
      maxPricePaise,
      minRating,
      maxDeliveryMinutes,
      diet,
      excludedAllergens,
      maxOrderTotalPaise,
      budgetComparison,
      preferredCuisine,
      spicePreference,
    } = input;

    // Build where clause
    const where: any = {
      isOpen: true,
    };

    if (cityFilter(ctx.userCity)) {
      where.city = ctx.userCity;
    }

    if (cuisine && cuisine.length > 0) {
      where.cuisine = { in: cuisine };
    }
    if (veg !== undefined) {
      where.veg = veg;
    }
    if (maxPricePaise !== undefined) {
      // Filter restaurants that have at least one dish under max price
      where.dishes = {
        some: {
          pricePaise: { lte: maxPricePaise },
        },
      };
    }
    if (minRating !== undefined) {
      where.rating = { gte: minRating };
    }

    // Note: diet (veg/jain) is filtered at the dish level below,
    // not at the restaurant level, since the dataset marks dishes
    // (not restaurants) as veg/jain.

    const restaurants = await prisma.restaurant.findMany({
      where,
      include: {
        dishes: true,
      },
      orderBy: { rating: "desc" },
    });

    // Build merged constraints for output
    const mergedConstraints: any = {};
    if (diet) mergedConstraints.diet = diet;
    if (excludedAllergens && excludedAllergens.length > 0)
      mergedConstraints.excludedAllergens = excludedAllergens;
    if (maxOrderTotalPaise !== undefined)
      mergedConstraints.maxOrderTotalPaise = maxOrderTotalPaise;
    if (budgetComparison) mergedConstraints.budgetComparison = budgetComparison;
    if (maxDeliveryMinutes !== undefined)
      mergedConstraints.maxDeliveryMinutes = maxDeliveryMinutes;
    if (minRating !== undefined) mergedConstraints.minRating = minRating;
    if (preferredCuisine && preferredCuisine.length > 0)
      mergedConstraints.preferredCuisine = preferredCuisine;
    if (spicePreference) mergedConstraints.spicePreference = spicePreference;

    // Filter dishes per restaurant based on constraints
    const resultRestaurants = restaurants.map((r: any) => {
      let dishes = r.dishes || [];

      // Allergen filter
      if (excludedAllergens && excludedAllergens.length > 0) {
        const excluded = sharedNormalizeAllergens(excludedAllergens);
        dishes = dishes.filter((d: any) => {
          const dAllergens = sharedNormalizeAllergens(d.allergens || []);
          return !excluded.some((e: string) => dAllergens.includes(e));
        });
      }

      // Diet filter on dishes
      if (diet === "veg") {
        dishes = dishes.filter((d: any) => d.veg);
      } else if (diet === "jain") {
        dishes = dishes.filter((d: any) => d.jainFriendly);
      }

      // Price filter
      if (maxPricePaise !== undefined) {
        dishes = dishes.filter((d: any) => d.pricePaise <= maxPricePaise);
      }

      // Rating filter
      if (minRating !== undefined) {
        dishes = dishes.filter((d: any) => d.rating >= minRating);
      }

      // Spice preference
      if (spicePreference) {
        const spiceMap: Record<string, number> = { low: 1, medium: 3, high: 5 };
        const maxSpice = spiceMap[spicePreference] ?? 5;
        dishes = dishes.filter((d: any) => d.spiceLevel <= maxSpice);
      }

      return {
        id: r.id,
        name: r.name,
        cuisine: r.cuisine,
        veg: r.veg,
        jainFriendly: r.jainFriendly,
        rating: r.rating,
        deliveryFeePaise: r.deliveryFeePaise,
        prepTimeMinutes: r.prepTimeMinutes,
        latitude: r.latitude,
        longitude: r.longitude,
        address: r.address,
        city: r.city,
        isOpen: r.isOpen,
        imageUrl: r.imageUrl,
        allergenDataVerified: r.allergenDataVerified,
        dishCount: dishes.length,
      };
    });

    // ETA filter: estimate delivery time for each restaurant
    let filtered = resultRestaurants;
    const uLat = ctx.userLat;
    const uLon = ctx.userLon;
    if (maxDeliveryMinutes !== undefined && uLat !== undefined && uLon !== undefined) {
      filtered = filtered.filter((r: any) => {
        const eta = estimateDeliveryMinutes(
          r.prepTimeMinutes,
          uLat,
          uLon,
          r.latitude,
          r.longitude,
        );
        return eta <= maxDeliveryMinutes;
      });
    }

    return {
      restaurants: filtered,
      total: filtered.length,
      appliedConstraints: Object.keys(mergedConstraints).length > 0 ? mergedConstraints : undefined,
    };
  },
};

function cityFilter(userCity: string): boolean {
  // Only filter by city if we have a meaningful city
  return Boolean(userCity);
}

/* ------------------------------------------------------------------ */
/*  Tool: get_menu                                                    */
/* ------------------------------------------------------------------ */

export const getMenuTool = {
  name: "get_menu",
  description: "Get structured menu data for a restaurant. Returns dishes with allergens, price, spice, etc. Descriptions are not returned through MCP.",
  inputSchema: GetMenuInputSchema,
  outputSchema: GetMenuOutputSchema,
  async handler(input: any, ctx: McpContext) {
    const { restaurantId } = input;

    const restaurant = await prisma.restaurant.findUnique({
      where: { id: restaurantId },
      include: { dishes: true },
    });

    if (!restaurant) {
      throw new Error(JSON.stringify({
        code: MCP_ERROR_CODES.NOT_FOUND,
        message: "Restaurant not found.",
      }));
    }

    // Never return descriptions through MCP (untrusted text)
    const dishes = restaurant.dishes.map((d: any) => ({
      id: d.id,
      restaurantId: d.restaurantId,
      name: d.name,
      cuisine: d.cuisine,
      veg: d.veg,
      vegType: d.vegType,
      jainFriendly: d.jainFriendly,
      spiceLevel: d.spiceLevel,
      pricePaise: d.pricePaise,
      allergens: d.allergens || [],
      rating: d.rating,
      prepTimeMinutes: d.prepTimeMinutes,
      imageUrl: d.imageUrl,
      allergenDataVerified: d.allergenDataVerified,
    }));

    return {
      restaurant: {
        id: restaurant.id,
        name: restaurant.name,
        cuisine: restaurant.cuisine,
        veg: restaurant.veg,
        jainFriendly: restaurant.jainFriendly,
        rating: restaurant.rating,
        deliveryFeePaise: restaurant.deliveryFeePaise,
        prepTimeMinutes: restaurant.prepTimeMinutes,
        latitude: restaurant.latitude,
        longitude: restaurant.longitude,
        address: restaurant.address,
        city: restaurant.city,
        isOpen: restaurant.isOpen,
        imageUrl: restaurant.imageUrl,
        allergenDataVerified: restaurant.allergenDataVerified,
      },
      dishes,
    };
  },
};

/* ------------------------------------------------------------------ */
/*  Tool: add_to_cart                                                 */
/* ------------------------------------------------------------------ */

export const addToCartTool = {
  name: "add_to_cart",
  description: "Add a dish to the cart. Accepts and saves constraints. One restaurant per cart.",
  inputSchema: AddToCartInputSchema,
  outputSchema: ViewCartOutputSchema,
  async handler(input: any, ctx: McpContext) {
    const { dishId, quantity = 1, ...constraints } = input;

    const dish = await prisma.dish.findUnique({
      where: { id: dishId },
      include: { restaurant: true },
    });

    if (!dish) {
      throw new Error(JSON.stringify({
        code: MCP_ERROR_CODES.NOT_FOUND,
        message: "Dish not found.",
      }));
    }

    if (!dish.restaurant.isOpen) {
      throw new Error(JSON.stringify({
        code: MCP_ERROR_CODES.CLOSED_RESTAURANT,
        message: `${dish.restaurant.name} is currently closed.`,
      }));
    }

    // Get or create cart
    let cart = await prisma.cart.findFirst({
      where: { userId: ctx.userId },
      include: { items: true },
    });

    // Single restaurant per cart check
    if (cart && cart.restaurantId && cart.restaurantId !== dish.restaurantId) {
      throw new Error(JSON.stringify({
        code: MCP_ERROR_CODES.DIFFERENT_RESTAURANT,
        message: "Your cart already contains items from a different restaurant. Clear the cart first before ordering from another restaurant.",
        detail: { cartRestaurantId: cart.restaurantId, newRestaurantId: dish.restaurantId },
      }));
    }

    // Policy validation
    const location = await getUserLocation(ctx.userId);
    const profile = await prisma.user.findUnique({
      where: { id: ctx.userId },
      select: { diet: true, allergens: true, defaultBudgetPaise: true, city: true },
    });

    const engine = new SafetyPolicyEngine({
      userId: ctx.userId,
      profileDiet: profile?.diet as any,
      profileAllergens: (profile?.allergens as string[]) || [],
      profileBudgetPaise: profile?.defaultBudgetPaise ?? undefined,
      city: profile?.city || ctx.userCity,
      userLatitude: location?.lat,
      userLongitude: location?.lon,
    });

    const merged = engine.mergeConstraints(constraints as any);
    if (merged.violations.length > 0) {
      throw new Error(JSON.stringify({
        code: MCP_ERROR_CODES.POLICY_VIOLATION,
        message: merged.violations.map((v) => v.message).join("; "),
        detail: merged.violations,
      }));
    }

    // Validate the dish
    const dishResult = await engine.validateDish(
      {
        id: dish.id,
        name: dish.name,
        restaurantId: dish.restaurantId,
        cuisine: dish.cuisine,
        veg: dish.veg,
        vegType: dish.vegType,
        jainFriendly: dish.jainFriendly,
        spiceLevel: dish.spiceLevel,
        pricePaise: dish.pricePaise,
        allergens: dish.allergens as string[] || [],
        rating: dish.rating,
        allergenDataVerified: dish.allergenDataVerified,
      },
      merged.merged,
      quantity,
    );

    if (!dishResult.allowed) {
      throw new Error(JSON.stringify({
        code: MCP_ERROR_CODES.POLICY_VIOLATION,
        message: dishResult.violations.map((v) => v.message).join("; "),
        detail: dishResult.violations,
      }));
    }

    // ETA check
    if (merged.merged.maxDeliveryMinutes !== undefined && location) {
      const lat = location.lat;
      const lon = location.lon;
      if (lat !== undefined && lon !== undefined) {
        const eta = estimateDeliveryMinutes(
          dish.restaurant.prepTimeMinutes,
          lat,
          lon,
          dish.restaurant.latitude,
          dish.restaurant.longitude,
        );
        const etaResult = engine.validateETA(eta, merged.merged);
        if (!etaResult.allowed) {
          throw new Error(JSON.stringify({
            code: MCP_ERROR_CODES.ETA_EXCEEDED,
            message: etaResult.violations[0].message,
            detail: etaResult.violations,
          }));
        }
      }
    }

    // Create or update cart in a transaction
    const result = await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      // Create cart if needed
      let currentCart: any = cart;
      if (!currentCart) {
        currentCart = await tx.cart.create({
          data: {
            userId: ctx.userId,
            restaurantId: dish.restaurantId,
            version: 1,
            constraints: merged.merged,
          },
          include: { items: true },
        });
        currentCart.items = currentCart.items || [];
      } else if (!currentCart.restaurantId) {
        // First item in cart - set restaurant
        currentCart = await tx.cart.update({
          where: { id: currentCart.id },
          data: {
            restaurantId: dish.restaurantId,
            version: currentCart.version + 1,
            constraints: { ...(currentCart.constraints as any), ...merged.merged },
          },
          include: { items: true },
        });
      }

      // Check if item already exists
      const existing = (currentCart.items as any[]).find((i: any) => i.dishId === dishId);

      let cartItem: any;
      if (existing) {
        cartItem = await tx.cartItem.update({
          where: { id: existing.id },
          data: {
            quantity: existing.quantity + quantity,
            totalPricePaise: (existing.quantity + quantity) * dish.pricePaise,
            updatedAt: new Date(),
          },
        });
      } else {
        cartItem = await tx.cartItem.create({
          data: {
            cartId: currentCart.id,
            dishId,
            quantity,
            unitPricePaise: dish.pricePaise,
            totalPricePaise: dish.pricePaise * quantity,
          },
        });
      }

      // Increment version
      await tx.cart.update({
        where: { id: currentCart.id },
        data: { version: currentCart.version + 1 },
      });

      return { cart: currentCart, cartItem };
    });

    // Return updated cart
    return buildCartOutput(result.cart.id, ctx.userId);
  },
};

/* ------------------------------------------------------------------ */
/*  Tool: view_cart                                                   */
/* ------------------------------------------------------------------ */

export const viewCartTool = {
  name: "view_cart",
  description: "View cart items, totals, active constraints, and version.",
  inputSchema: z.object({}),
  outputSchema: ViewCartOutputSchema,
  async handler(_input: any, ctx: McpContext) {
    const cart = await prisma.cart.findFirst({
      where: { userId: ctx.userId },
      include: {
        items: { include: { dish: true } },
        restaurant: true,
      },
    });

    if (!cart) {
      return {
        cartId: "",
        items: [],
        subtotalPaise: 0,
        deliveryFeePaise: 0,
        totalPaise: 0,
        version: 0,
        constraints: undefined,
        itemCount: 0,
      };
    }

    return buildCartOutput(cart.id, ctx.userId);
  },
};

/* ------------------------------------------------------------------ */
/*  Tool: update_cart_item                                            */
/* ------------------------------------------------------------------ */

export const updateCartItemTool = {
  name: "update_cart_item",
  description: "Change quantity or replace a dish atomically. If the replacement fails, the original stays.",
  inputSchema: UpdateCartItemInputSchema,
  outputSchema: ViewCartOutputSchema,
  async handler(input: any, ctx: McpContext) {
    const { cartItemId, quantity, dishId: newDishId } = input;

    const cartItem = await prisma.cartItem.findUnique({
      where: { id: cartItemId },
      include: { cart: { include: { items: true, restaurant: true } }, dish: true },
    });

    if (!cartItem || !cartItem.cart) {
      throw new Error(JSON.stringify({
        code: MCP_ERROR_CODES.NOT_FOUND,
        message: "Cart item not found.",
      }));
    }

    const cart = cartItem.cart;

    // Ownership check
    if (cart.userId !== ctx.userId) {
      throw new Error(JSON.stringify({
        code: MCP_ERROR_CODES.UNAUTHORIZED,
        message: "This cart does not belong to you.",
      }));
    }

    const result = await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      let currentDish = cartItem.dish;

      // If replacing dish
      if (newDishId && newDishId !== cartItem.dishId) {
        const newDish = await prisma.dish.findUnique({
          where: { id: newDishId },
          include: { restaurant: true },
        });

        if (!newDish) {
          throw new Error(JSON.stringify({
            code: MCP_ERROR_CODES.NOT_FOUND,
            message: "New dish not found.",
          }));
        }

        if (!newDish.restaurant.isOpen) {
          throw new Error(JSON.stringify({
            code: MCP_ERROR_CODES.CLOSED_RESTAURANT,
            message: `${newDish.restaurant.name} is currently closed.`,
          }));
        }

        // Restaurant must match
        if (cart.restaurantId && cart.restaurantId !== newDish.restaurantId) {
          throw new Error(JSON.stringify({
            code: MCP_ERROR_CODES.DIFFERENT_RESTAURANT,
            message: "Cannot replace with a dish from a different restaurant.",
          }));
        }

        // Policy validation on new dish
        const profile = await prisma.user.findUnique({
          where: { id: ctx.userId },
          select: { diet: true, allergens: true, defaultBudgetPaise: true, city: true },
        });
        const location = await getUserLocation(ctx.userId);
        const engine = new SafetyPolicyEngine({
          userId: ctx.userId,
          profileDiet: profile?.diet as any,
          profileAllergens: (profile?.allergens as string[]) || [],
          profileBudgetPaise: profile?.defaultBudgetPaise ?? undefined,
          city: profile?.city || ctx.userCity,
          userLatitude: location?.lat,
          userLongitude: location?.lon,
        });

        const constraints = (cart.constraints as any) || {};
        const merged = engine.mergeConstraints(constraints);
        const dishResult = await engine.validateDish(
          {
            id: newDish.id,
            name: newDish.name,
            restaurantId: newDish.restaurantId,
            cuisine: newDish.cuisine,
            veg: newDish.veg,
            vegType: newDish.vegType,
            jainFriendly: newDish.jainFriendly,
            spiceLevel: newDish.spiceLevel,
            pricePaise: newDish.pricePaise,
            allergens: newDish.allergens as string[] || [],
            rating: newDish.rating,
            allergenDataVerified: newDish.allergenDataVerified,
          },
          merged.merged,
          quantity || cartItem.quantity,
        );

        if (!dishResult.allowed) {
          // Atomic: original stays, throw error
          throw new Error(JSON.stringify({
            code: MCP_ERROR_CODES.POLICY_VIOLATION,
            message: dishResult.violations.map((v) => v.message).join("; "),
            detail: dishResult.violations,
          }));
        }

        currentDish = newDish;
      }

      const qty = quantity ?? cartItem.quantity;
      const unitPrice = currentDish.pricePaise;

      // Update the cart item atomically
      await tx.cartItem.update({
        where: { id: cartItemId },
        data: {
          dishId: currentDish.id,
          quantity: qty,
          unitPricePaise: unitPrice,
          totalPricePaise: unitPrice * qty,
          updatedAt: new Date(),
        },
      });

      // Increment cart version
      await tx.cart.update({
        where: { id: cart.id },
        data: { version: cart.version + 1 },
      });

      return { cartId: cart.id };
    });

    return buildCartOutput(result.cartId, ctx.userId);
  },
};

/* ------------------------------------------------------------------ */
/*  Tool: remove_from_cart                                            */
/* ------------------------------------------------------------------ */

export const removeFromCartTool = {
  name: "remove_from_cart",
  description: "Remove an item from the cart. Constraints are kept.",
  inputSchema: RemoveFromCartInputSchema,
  outputSchema: ViewCartOutputSchema,
  async handler(input: any, ctx: McpContext) {
    const { cartItemId } = input;

    const cartItem = await prisma.cartItem.findUnique({
      where: { id: cartItemId },
      include: { cart: true },
    });

    if (!cartItem || !cartItem.cart) {
      throw new Error(JSON.stringify({
        code: MCP_ERROR_CODES.NOT_FOUND,
        message: "Cart item not found.",
      }));
    }

    if (cartItem.cart.userId !== ctx.userId) {
      throw new Error(JSON.stringify({
        code: MCP_ERROR_CODES.UNAUTHORIZED,
        message: "This cart does not belong to you.",
      }));
    }

    await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      await tx.cartItem.delete({ where: { id: cartItemId } });
      await tx.cart.update({
        where: { id: cartItem.cartId },
        data: { version: cartItem.cart.version + 1 },
      });
    });

    return buildCartOutput(cartItem.cartId, ctx.userId);
  },
};

/* ------------------------------------------------------------------ */
/*  Tool: clear_cart                                                  */
/* ------------------------------------------------------------------ */

export const clearCartTool = {
  name: "clear_cart",
  description: "Remove all items and request constraints from the cart.",
  inputSchema: z.object({}),
  outputSchema: ViewCartOutputSchema,
  async handler(_input: any, ctx: McpContext) {
    const cart = await prisma.cart.findFirst({
      where: { userId: ctx.userId },
      include: { items: true },
    });

    if (!cart) {
      return {
        cartId: "",
        items: [],
        subtotalPaise: 0,
        deliveryFeePaise: 0,
        totalPaise: 0,
        version: 0,
        constraints: undefined,
        itemCount: 0,
      };
    }

    const result = await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      await tx.cartItem.deleteMany({ where: { cartId: cart.id } });
      await tx.cart.update({
        where: { id: cart.id },
        data: {
          version: cart.version + 1,
          constraints: Prisma.JsonNull,
          restaurantId: null,
        },
      });
      return { cartId: cart.id };
    });

    return buildCartOutput(result.cartId, ctx.userId);
  },
};

/* ------------------------------------------------------------------ */
/*  Tool: set_cart_constraints                                        */
/* ------------------------------------------------------------------ */

export const setCartConstraintsTool = {
  name: "set_cart_constraints",
  description: "Change flexible limits (budget, ETA, rating, cuisine, spice). Diet and allergen additions are merged; use clearCart to remove them.",
  inputSchema: SetCartConstraintsInputSchema,
  outputSchema: ViewCartOutputSchema,
  async handler(input: any, ctx: McpContext) {
    const { clearDietAndAllergens = false, ...newConstraints } = input;

    const cart = await prisma.cart.findFirst({
      where: { userId: ctx.userId },
    });

    if (!cart) {
      throw new Error(JSON.stringify({
        code: MCP_ERROR_CODES.NOT_FOUND,
        message: "No active cart found.",
      }));
    }

    const profile = await prisma.user.findUnique({
      where: { id: ctx.userId },
      select: { diet: true, allergens: true, defaultBudgetPaise: true, city: true },
    });

    const engine = new SafetyPolicyEngine({
      userId: ctx.userId,
      profileDiet: profile?.diet as any,
      profileAllergens: (profile?.allergens as string[]) || [],
      profileBudgetPaise: profile?.defaultBudgetPaise ?? undefined,
      city: profile?.city || ctx.userCity,
    });

    let currentConstraints = (cart.constraints as any) || {};

    if (clearDietAndAllergens) {
      // Remove diet and allergen constraints
      const { diet, excludedAllergens, ...rest } = currentConstraints;
      currentConstraints = rest;
    }

    const merged = engine.mergeConstraints({
      ...currentConstraints,
      ...newConstraints,
    });

    if (merged.violations.length > 0) {
      throw new Error(JSON.stringify({
        code: MCP_ERROR_CODES.POLICY_VIOLATION,
        message: merged.violations.map((v) => v.message).join("; "),
        detail: merged.violations,
      }));
    }

    const result = await prisma.cart.update({
      where: { id: cart.id },
      data: {
        constraints: merged.merged,
        version: cart.version + 1,
      },
    });

    return buildCartOutput(cart.id, ctx.userId);
  },
};

/* ------------------------------------------------------------------ */
/*  Tool: preview_order                                               */
/* ------------------------------------------------------------------ */

export const previewOrderTool = {
  name: "preview_order",
  description: "Revalidate the cart, return a confirmation ID and total. Confirmation is valid for 5 minutes and single-use.",
  inputSchema: PreviewOrderInputSchema,
  outputSchema: PreviewOrderOutputSchema,
  async handler(_input: any, ctx: McpContext) {
    const cart = await prisma.cart.findFirst({
      where: { userId: ctx.userId },
      include: {
        items: { include: { dish: true } },
        restaurant: true,
      },
    });

    if (!cart || cart.items.length === 0) {
      throw new Error(JSON.stringify({
        code: MCP_ERROR_CODES.CART_EMPTY,
        message: "Your cart is empty.",
      }));
    }

    if (!cart.restaurantId || !cart.restaurant) {
      throw new Error(JSON.stringify({
        code: MCP_ERROR_CODES.POLICY_VIOLATION,
        message: "Cart has no restaurant assigned.",
      }));
    }

    if (!cart.restaurant.isOpen) {
      throw new Error(JSON.stringify({
        code: MCP_ERROR_CODES.CLOSED_RESTAURANT,
        message: `${cart.restaurant.name} is currently closed.`,
      }));
    }

    const profile = await prisma.user.findUnique({
      where: { id: ctx.userId },
      select: { diet: true, allergens: true, defaultBudgetPaise: true, city: true },
    });

    const location = await getUserLocation(ctx.userId);
    const engine = new SafetyPolicyEngine({
      userId: ctx.userId,
      profileDiet: profile?.diet as any,
      profileAllergens: (profile?.allergens as string[]) || [],
      profileBudgetPaise: profile?.defaultBudgetPaise ?? undefined,
      city: profile?.city || ctx.userCity,
      userLatitude: location?.lat,
      userLongitude: location?.lon,
    });

    const constraints = (cart.constraints as any) || {};
    const merged = engine.mergeConstraints(constraints);

    // Revalidate every item
    for (const item of cart.items) {
      const dish = item.dish;
      const dishResult = await engine.validateDish(
        {
          id: dish.id,
          name: dish.name,
          restaurantId: dish.restaurantId,
          cuisine: dish.cuisine,
          veg: dish.veg,
          vegType: dish.vegType,
          jainFriendly: dish.jainFriendly,
          spiceLevel: dish.spiceLevel,
          pricePaise: dish.pricePaise,
          allergens: dish.allergens as string[] || [],
          rating: dish.rating,
          allergenDataVerified: dish.allergenDataVerified,
        },
        merged.merged,
        item.quantity,
      );

      if (!dishResult.allowed) {
        throw new Error(JSON.stringify({
          code: MCP_ERROR_CODES.POLICY_VIOLATION,
          message: dishResult.violations.map((v) => v.message).join("; "),
          detail: dishResult.violations,
        }));
      }
    }

    // Budget check on total
    const total = (cart.items as any[]).reduce((sum: number, i: any) => sum + i.totalPricePaise, 0);
    const deliveryFee = cart.restaurant.deliveryFeePaise;
    const grandTotal = total + deliveryFee;

    const budgetResult = engine.validateCartBudget(grandTotal, merged.merged);
    if (!budgetResult.allowed) {
      throw new Error(JSON.stringify({
        code: MCP_ERROR_CODES.BUDGET_EXCEEDED,
        message: budgetResult.violations[0].message,
        detail: budgetResult.violations,
      }));
    }

    // ETA check
    if (merged.merged.maxDeliveryMinutes !== undefined && location && cart.restaurant) {
      const lat = location.lat;
      const lon = location.lon;
      if (lat !== undefined && lon !== undefined) {
        const eta = estimateDeliveryMinutes(
          cart.restaurant.prepTimeMinutes,
          lat,
          lon,
          cart.restaurant.latitude,
          cart.restaurant.longitude,
        );
        const etaResult = engine.validateETA(eta, merged.merged);
        if (!etaResult.allowed) {
          throw new Error(JSON.stringify({
            code: MCP_ERROR_CODES.ETA_EXCEEDED,
            message: etaResult.violations[0].message,
            detail: etaResult.violations,
          }));
        }
      }
    }

    // Increment version (invalidates previous previews/approvals)
    await prisma.cart.update({
      where: { id: cart.id },
      data: { version: cart.version + 1 },
    });

    // Create confirmation
    const confirmationHash = crypto.randomBytes(32).toString("hex");
    const expiresAt = new Date(Date.now() + 5 * 60 * 1000); // 5 minutes

    const confirmation = await prisma.confirmation.create({
      data: {
        hash: confirmationHash,
        userId: ctx.userId,
        cartId: cart.id,
        totalPaise: grandTotal,
        version: cart.version + 1,
        expiresAt,
      },
    });

    // Cart items output
    const items = cart.items.map((i: any) => ({
      id: i.id,
      dishId: i.dishId,
      dishName: i.dish.name,
      quantity: i.quantity,
      unitPricePaise: i.unitPricePaise,
      totalPricePaise: i.totalPricePaise,
      allergens: i.dish.allergens || [],
      diet: i.dish.veg ? "veg" : undefined,
      vegType: i.dish.vegType,
      jainFriendly: i.dish.jainFriendly,
    }));

    return {
      confirmationId: confirmationHash,
      expiresAt: expiresAt.toISOString(),
      totalPaise: grandTotal,
      requiresAck: grandTotal > 200000, // above ₹2,000
      items,
      constraints: merged.merged,
    };
  },
};

/* ------------------------------------------------------------------ */
/*  Tool: place_order                                                 */
/* ------------------------------------------------------------------ */

export const placeOrderTool = {
  name: "place_order",
  description: "Place the order using a confirmation ID. Above ₹2,000 requires acknowledgedTotalPaise equal to the previewed total.",
  inputSchema: PlaceOrderInputSchema,
  outputSchema: PlaceOrderOutputSchema,
  async handler(input: any, ctx: McpContext) {
    const { confirmationId, acknowledgedTotalPaise } = input;

    const result = await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      // Find confirmation
      const confirmation = await tx.confirmation.findUnique({
        where: { hash: confirmationId },
        include: {
          cart: {
            include: {
              items: { include: { dish: true } },
              restaurant: true,
            },
          },
          user: true,
        },
      });

      if (!confirmation) {
        throw new Error(JSON.stringify({
          code: MCP_ERROR_CODES.INVALID_CONFIRMATION,
          message: "Invalid confirmation ID.",
        }));
      }

      // Ownership
      if (confirmation.userId !== ctx.userId) {
        throw new Error(JSON.stringify({
          code: MCP_ERROR_CODES.UNAUTHORIZED,
          message: "This confirmation does not belong to you.",
        }));
      }

      // Expired
      if (confirmation.expiresAt < new Date()) {
        throw new Error(JSON.stringify({
          code: MCP_ERROR_CODES.EXPIRED_CONFIRMATION,
          message: "Confirmation has expired.",
        }));
      }

      // Consumed
      if (confirmation.consumed) {
        throw new Error(JSON.stringify({
          code: MCP_ERROR_CODES.CONFIRMATION_CONSUMED,
          message: "Confirmation has already been used.",
        }));
      }

      // Stale: cart version must match
      if (confirmation.cart.version !== confirmation.version) {
        throw new Error(JSON.stringify({
          code: MCP_ERROR_CODES.STALE_CONFIRMATION,
          message: "The cart has changed since this confirmation was created. Preview again.",
        }));
      }

      // Revalidate total
      const subtotal = confirmation.cart.items.reduce(
        (sum: number, i: any) => sum + i.totalPricePaise,
        0,
      );
      const restaurant = confirmation.cart.restaurant!;
      const deliveryFee = restaurant.deliveryFeePaise;
      const liveTotal = subtotal + deliveryFee;

      if (liveTotal !== confirmation.totalPaise) {
        throw new Error(JSON.stringify({
          code: MCP_ERROR_CODES.INVALID_CONFIRMATION,
          message: "The cart total has changed. Preview again before placing.",
          detail: { expected: confirmation.totalPaise, live: liveTotal },
        }));
      }

      // High value acknowledgement
      if (liveTotal > 200000) {
        if (acknowledgedTotalPaise === undefined) {
          throw new Error(JSON.stringify({
            code: MCP_ERROR_CODES.ACKNOWLEDGEMENT_REQUIRED,
            message: "Orders above ₹2,000 require acknowledgedTotalPaise equal to the previewed total.",
          }));
        }
        if (acknowledgedTotalPaise !== liveTotal) {
          throw new Error(JSON.stringify({
            code: MCP_ERROR_CODES.WRONG_ACKNOWLEDGED_TOTAL,
            message: "Acknowledged total does not match the previewed total.",
            detail: { expected: liveTotal, provided: acknowledgedTotalPaise },
          }));
        }
      }

      // Revalidate restaurant is open
      if (!restaurant.isOpen) {
        throw new Error(JSON.stringify({
          code: MCP_ERROR_CODES.CLOSED_RESTAURANT,
          message: `${restaurant.name} is now closed.`,
        }));
      }

      // Mark confirmation consumed
      await tx.confirmation.update({
        where: { id: confirmation.id },
        data: { consumed: true, consumedAt: new Date() },
      });

      // Create order
      const order = await tx.order.create({
        data: {
          userId: ctx.userId,
          cartId: confirmation.cartId,
          confirmationId: confirmation.id,
          status: "PLACED",
          totalPaise: liveTotal,
          deliveryFeePaise: deliveryFee,
          subtotalPaise: subtotal,
        },
      });

      // Create order items
      for (const item of confirmation.cart.items) {
        await tx.orderItem.create({
          data: {
            orderId: order.id,
            dishId: item.dishId,
            dishName: item.dish.name,
            quantity: item.quantity,
            unitPricePaise: item.unitPricePaise,
            totalPricePaise: item.totalPricePaise,
          },
        });
      }

      // Create initial order event
      await tx.orderEvent.create({
        data: {
          orderId: order.id,
          status: "PLACED",
          note: "Order placed",
        },
      });

      // Clear the cart (constraints cleared on order placement)
      await tx.cartItem.deleteMany({ where: { cartId: confirmation.cartId } });
      await tx.cart.update({
        where: { id: confirmation.cartId },
        data: { version: confirmation.cart.version + 1, constraints: Prisma.JsonNull, restaurantId: null },
      });

      return { order, totalPaise: liveTotal };
    });

    // Start order simulator for live tracking
    startOrderSimulator(result.order.id);

    return {
      orderId: result.order.id,
      status: result.order.status,
      totalPaise: result.totalPaise,
      confirmationConsumed: true,
    };
  },
};

/* ------------------------------------------------------------------ */
/*  Tool: track_order                                                 */
/* ------------------------------------------------------------------ */

export const trackOrderTool = {
  name: "track_order",
  description: "Get order status and history.",
  inputSchema: TrackOrderInputSchema,
  outputSchema: TrackOrderOutputSchema,
  async handler(input: any, ctx: McpContext) {
    const { orderId } = input;

    const order = await prisma.order.findUnique({
      where: { id: orderId },
      include: {
        events: { orderBy: { createdAt: "asc" } },
      },
    });

    if (!order) {
      throw new Error(JSON.stringify({
        code: MCP_ERROR_CODES.NOT_FOUND,
        message: "Order not found.",
      }));
    }

    if (order.userId !== ctx.userId) {
      throw new Error(JSON.stringify({
        code: MCP_ERROR_CODES.UNAUTHORIZED,
        message: "This order does not belong to you.",
      }));
    }

    // Estimate delivery minutes based on status
    let estimatedDeliveryMinutes: number | undefined;
    if (order.status !== "DELIVERED" && order.status !== "CANCELLED") {
      estimatedDeliveryMinutes = 30; // placeholder
    }

    return {
      orderId: order.id,
      status: order.status,
      totalPaise: order.totalPaise,
      events: order.events.map((e: any) => ({
        id: e.id,
        orderId: e.orderId,
        status: e.status,
        createdAt: e.createdAt.toISOString(),
        note: e.note,
      })),
      estimatedDeliveryMinutes,
    };
  },
};

/* ------------------------------------------------------------------ */
/*  Tool: cancel_order                                                */
/* ------------------------------------------------------------------ */

export const cancelOrderTool = {
  name: "cancel_order",
  description: "Cancel an order. Allowed in PLACED or ACCEPTED states.",
  inputSchema: CancelOrderInputSchema,
  outputSchema: CancelOrderOutputSchema,
  async handler(input: any, ctx: McpContext) {
    const { orderId } = input;

    const order = await prisma.order.findUnique({
      where: { id: orderId },
    });

    if (!order) {
      throw new Error(JSON.stringify({
        code: MCP_ERROR_CODES.NOT_FOUND,
        message: "Order not found.",
      }));
    }

    if (order.userId !== ctx.userId) {
      throw new Error(JSON.stringify({
        code: MCP_ERROR_CODES.UNAUTHORIZED,
        message: "This order does not belong to you.",
      }));
    }

    if (order.status !== "PLACED" && order.status !== "ACCEPTED") {
      throw new Error(JSON.stringify({
        code: MCP_ERROR_CODES.ORDER_NOT_CANCELLABLE,
        message: `Cannot cancel an order in ${order.status} state.`,
      }));
    }

    const updated = await prisma.order.update({
      where: { id: orderId },
      data: { status: "CANCELLED" },
    });

    await prisma.orderEvent.create({
      data: {
        orderId: order.id,
        status: "CANCELLED",
        note: "Order cancelled by user",
      },
    });

    return {
      orderId: updated.id,
      status: updated.status,
    };
  },
};

/* ------------------------------------------------------------------ */
/*  Build cart output                                                 */
/* ------------------------------------------------------------------ */

async function buildCartOutput(cartId: string, userId: string) {
  const cart = await prisma.cart.findFirst({
    where: { id: cartId, userId },
    include: {
      items: { include: { dish: true } },
      restaurant: true,
    },
  });

  if (!cart) {
    return {
      cartId: "",
      restaurantId: undefined,
      restaurantName: undefined,
      items: [],
      subtotalPaise: 0,
      deliveryFeePaise: 0,
      totalPaise: 0,
      version: 0,
      constraints: undefined,
      itemCount: 0,
    };
  }

  const items = cart.items.map((i: any) => ({
    id: i.id,
    dishId: i.dishId,
    dishName: i.dish.name,
    quantity: i.quantity,
    unitPricePaise: i.unitPricePaise,
    totalPricePaise: i.totalPricePaise,
    allergens: i.dish.allergens || [],
    diet: i.dish.veg ? "veg" : undefined,
    vegType: i.dish.vegType,
    jainFriendly: i.dish.jainFriendly,
  }));

  const subtotal = (items as any[]).reduce((sum: number, i: any) => sum + i.totalPricePaise, 0);
  const deliveryFee = cart.restaurant?.deliveryFeePaise || 0;
  const total = subtotal + deliveryFee;

  return {
    cartId: cart.id,
    restaurantId: cart.restaurantId,
    restaurantName: cart.restaurant?.name,
    items,
    subtotalPaise: subtotal,
    deliveryFeePaise: deliveryFee,
    totalPaise: total,
    version: cart.version,
    constraints: (cart.constraints as any) || undefined,
    itemCount: items.length,
  };
}
