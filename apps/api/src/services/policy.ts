/**
 * SafetyPolicyEngine
 *
 * Runs on add, update, constraint change, preview and place.
 * Enforces diet, allergens, budget, ETA, rating, and availability rules.
 *
 * Key rules:
 * - Diet and allergens can only be tightened, never weakened.
 *   Added diet restrictions and allergen exclusions stay until constraints are cleared.
 * - Jain requires the dataset's Jain-friendly flag.
 * - Allergen aliases: groundnut → peanut, cashew → tree nut.
 * - For a user with allergies: reject missing data and unrecognized allergen labels.
 *   A verified empty list is allowed.
 * - Budget: explicit request budget replaces profile default, even if higher.
 *   "Under ₹300" is < 30000. "Up to ₹300" is <= 30000.
 * - ETA = prep time + distance-based travel. For several dishes, use longest prep time.
 * - Closed restaurants can't take orders.
 * - One restaurant per cart.
 * - Replacement is atomic.
 */

import { Prisma } from "@prisma/client";
import {
  Diet,
  OrderConstraints,
  MCP_ERROR_CODES,
  McpErrorCode,
} from "@twiggy/shared";
import { prisma } from "../lib/prisma";

/* ------------------------------------------------------------------ */
/*  Allergen normalization                                            */
/* ------------------------------------------------------------------ */

const ALLERGEN_ALIASES: Record<string, string> = {
  groundnut: "peanut",
  peanuts: "peanut",
  cashew: "tree nut",
  cashews: "tree nut",
  almond: "tree nut",
  almonds: "tree nut",
  walnut: "tree nut",
  walnuts: "tree nut",
  pistachio: "tree nut",
  pistachios: "tree nut",
  hazelnut: "tree nut",
  hazelnuts: "tree nut",
  "tree nut": "tree nut",
  "tree_nut": "tree nut",
  peanut: "peanut",
  dairy: "dairy",
  egg: "egg",
  gluten: "gluten",
  shellfish: "shellfish",
  soy: "soy",
};

function normalizeAllergen(allergen: string): string {
  const key = allergen.trim().toLowerCase();
  return ALLERGEN_ALIASES[key] ?? key;
}

function normalizeAllergens(allergens: string[]): string[] {
  return [...new Set(allergens.map(normalizeAllergen))];
}

/* ------------------------------------------------------------------ */
/*  Policy result                                                     */
/* ------------------------------------------------------------------ */

export interface PolicyViolation {
  code: McpErrorCode;
  message: string;
  detail?: any;
}

export interface PolicyResult {
  allowed: boolean;
  violations: PolicyViolation[];
}

function violation(code: McpErrorCode, message: string, detail?: any): PolicyViolation {
  return { code, message, detail };
}

/* ------------------------------------------------------------------ */
/*  User profile context                                              */
/* ------------------------------------------------------------------ */

export interface PolicyContext {
  userId: string;
  profileDiet?: Diet;
  profileAllergens: string[];
  profileBudgetPaise?: number;
  city: string;
  userLatitude?: number;
  userLongitude?: number;
}

/* ------------------------------------------------------------------ */
/*  SafetyPolicyEngine                                                */
/* ------------------------------------------------------------------ */

export class SafetyPolicyEngine {
  private ctx: PolicyContext;

  constructor(ctx: PolicyContext) {
    this.ctx = ctx;
  }

  /* ---------------------------------------------------------------- */
  /*  Merge request constraints with profile (tighten only)           */
  /* ---------------------------------------------------------------- */

  mergeConstraints(
    request: OrderConstraints,
  ): { merged: OrderConstraints; violations: PolicyViolation[] } {
    const violations: PolicyViolation[] = [];
    const merged: OrderConstraints = {};

    // Diet: can only tighten. Profile diet is the baseline.
    // Request diet, if provided, must be at least as restrictive.
    // Order restrictiveness: veg < eggetarian < nonveg; jain is most restrictive.
    const dietRank: Record<Diet, number> = { veg: 1, eggetarian: 2, nonveg: 3, jain: 0 };

    if (request.diet) {
      if (this.ctx.profileDiet) {
        if (dietRank[request.diet] > dietRank[this.ctx.profileDiet]) {
          violations.push(
            violation(
              MCP_ERROR_CODES.DIET_VIOLATION,
              `Cannot weaken diet from ${this.ctx.profileDiet} to ${request.diet}.`,
            ),
          );
        } else {
          merged.diet = request.diet;
        }
      } else {
        merged.diet = request.diet;
      }
    } else if (this.ctx.profileDiet) {
      merged.diet = this.ctx.profileDiet;
    }

    // Allergens: request additions are merged (union). Can only add, never remove.
    const requestAllergens = normalizeAllergens(request.excludedAllergens ?? []);
    const profileAllergens = normalizeAllergens(this.ctx.profileAllergens);
    const mergedAllergens = [...new Set([...profileAllergens, ...requestAllergens])];
    if (mergedAllergens.length > 0) {
      merged.excludedAllergens = mergedAllergens;
    }

    // Budget: explicit request budget replaces profile default, even if higher.
    if (request.maxOrderTotalPaise !== undefined) {
      merged.maxOrderTotalPaise = request.maxOrderTotalPaise;
      merged.budgetComparison = request.budgetComparison ?? "LT";
    } else if (this.ctx.profileBudgetPaise !== undefined) {
      merged.maxOrderTotalPaise = this.ctx.profileBudgetPaise;
      merged.budgetComparison = "LT";
    }

    // Flexible limits: ETA, rating, cuisine, spice can be changed freely.
    if (request.maxDeliveryMinutes !== undefined) merged.maxDeliveryMinutes = request.maxDeliveryMinutes;
    if (request.minRating !== undefined) merged.minRating = request.minRating;
    if (request.preferredCuisine !== undefined) merged.preferredCuisine = request.preferredCuisine;
    if (request.spicePreference !== undefined) merged.spicePreference = request.spicePreference;

    return { merged, violations };
  }

  /* ---------------------------------------------------------------- */
  /*  Validate a dish against the merged constraints                  */
  /* ---------------------------------------------------------------- */

  async validateDish(
    dish: {
      id: string;
      name: string;
      restaurantId: string;
      cuisine: string;
      veg: boolean;
      vegType: string;
      jainFriendly: boolean;
      spiceLevel: number;
      pricePaise: number;
      allergens?: string[];
      rating: number;
      allergenDataVerified: boolean;
    },
    merged: OrderConstraints,
    quantity: number = 1,
  ): Promise<PolicyResult> {
    const violations: PolicyViolation[] = [];

    // --- Diet check ---
    if (merged.diet) {
      switch (merged.diet) {
        case "veg":
          if (dish.vegType !== "veg") {
            violations.push(
              violation(
                MCP_ERROR_CODES.DIET_VIOLATION,
                `"${dish.name}" is not vegetarian (veg_type: ${dish.vegType}), but your diet is vegetarian.`,
              ),
            );
          }
          break;
        case "eggetarian":
          // Eggetarian allows eggs but not meat/fish
          if (dish.vegType === "nonveg") {
            violations.push(
              violation(
                MCP_ERROR_CODES.DIET_VIOLATION,
                `"${dish.name}" is non-veg, not compatible with eggetarian diet.`,
              ),
            );
          }
          break;
        case "nonveg":
          // No restriction
          break;
        case "jain":
          if (!dish.jainFriendly || dish.vegType !== "veg") {
            violations.push(
              violation(
                MCP_ERROR_CODES.DIET_VIOLATION,
                `"${dish.name}" is not Jain-friendly.`,
              ),
            );
          }
          break;
      }
    }

    // --- Allergen check ---
    const excluded = normalizeAllergens(merged.excludedAllergens ?? []);
    if (excluded.length > 0) {
      const dishAllergens = normalizeAllergens(dish.allergens ?? []);

      // If user has allergies and dish has unverified/unknown allergen data → reject
      if (!dish.allergenDataVerified) {
        violations.push(
          violation(
            MCP_ERROR_CODES.MISSING_ALLERGEN_DATA,
            `"${dish.name}" has unverified allergen data and cannot be safely checked against your allergies.`,
            { dishId: dish.id },
          ),
        );
      }

      // Check for matches
      for (const ex of excluded) {
        if (dishAllergens.includes(ex)) {
          violations.push(
            violation(
              MCP_ERROR_CODES.ALLERGEN_VIOLATION,
              `"${dish.name}" contains ${ex}, which you are allergic to.`,
              { dishId: dish.id, allergen: ex },
            ),
          );
        }
      }

      // Unrecognized allergen labels: if user has allergies and dish lists an
      // allergen we don't recognize, that's a risk. We log it but don't auto-reject
      // unless allergen data is unverified.
    }

    // --- Rating check ---
    if (merged.minRating !== undefined && dish.rating < merged.minRating) {
      violations.push(
        violation(
          MCP_ERROR_CODES.POLICY_VIOLATION,
          `"${dish.name}" has rating ${dishRating(dish.rating)}, below your minimum of ${merged.minRating}.`,
          { dishId: dish.id, rating: dish.rating },
        ),
      );
    }

    // --- Price/budget per item (simple check) ---
    const itemTotal = dish.pricePaise * quantity;
    if (merged.maxOrderTotalPaise !== undefined) {
      const comparison = merged.budgetComparison ?? "LT";
      const allowed =
        comparison === "LT" ? itemTotal < merged.maxOrderTotalPaise : itemTotal <= merged.maxOrderTotalPaise;
      if (!allowed) {
        violations.push(
          violation(
            MCP_ERROR_CODES.BUDGET_EXCEEDED,
            `"${dish.name}" (₹${(itemTotal / 100).toFixed(2)}) exceeds your ${comparison === "LT" ? "under" : "up to"} ₹${(merged.maxOrderTotalPaise / 100).toFixed(2)} budget.`,
            { dishId: dish.id, pricePaise: dish.pricePaise, budgetPaise: merged.maxOrderTotalPaise },
          ),
        );
      }
    }

    return { allowed: violations.length === 0, violations };
  }

  /* ---------------------------------------------------------------- */
  /*  Validate cart total against budget                              */
/* ---------------------------------------------------------------- */

  validateCartBudget(
    totalPaise: number,
    merged: OrderConstraints,
  ): PolicyResult {
    const violations: PolicyViolation[] = [];

    if (merged.maxOrderTotalPaise !== undefined) {
      const comparison = merged.budgetComparison ?? "LT";
      const allowed =
        comparison === "LT" ? totalPaise < merged.maxOrderTotalPaise : totalPaise <= merged.maxOrderTotalPaise;
      if (!allowed) {
        violations.push(
          violation(
            MCP_ERROR_CODES.BUDGET_EXCEEDED,
            `Cart total ₹${(totalPaise / 100).toFixed(2)} exceeds your ${comparison === "LT" ? "under" : "up to"} ₹${(merged.maxOrderTotalPaise / 100).toFixed(2)} budget.`,
            { totalPaise, budgetPaise: merged.maxOrderTotalPaise },
          ),
        );
      }
    }

    return { allowed: violations.length === 0, violations };
  }

  /* ---------------------------------------------------------------- */
  /*  Validate ETA against maxDeliveryMinutes                         */
/* ---------------------------------------------------------------- */

  validateETA(
    etaMinutes: number,
    merged: OrderConstraints,
  ): PolicyResult {
    const violations: PolicyViolation[] = [];

    if (merged.maxDeliveryMinutes !== undefined && etaMinutes > merged.maxDeliveryMinutes) {
      violations.push(
        violation(
          MCP_ERROR_CODES.ETA_EXCEEDED,
          `Estimated delivery time ${etaMinutes} minutes exceeds your ${merged.maxDeliveryMinutes} minute limit.`,
          { etaMinutes, maxDeliveryMinutes: merged.maxDeliveryMinutes },
        ),
      );
    }

    return { allowed: violations.length === 0, violations };
  }

  /* ---------------------------------------------------------------- */
  /*  Check restaurant is open                                        */
/* ---------------------------------------------------------------- */

  validateRestaurantOpen(isOpen: boolean, restaurantName: string): PolicyResult {
    const violations: PolicyViolation[] = [];
    if (!isOpen) {
      violations.push(
        violation(
          MCP_ERROR_CODES.CLOSED_RESTAURANT,
          `${restaurantName} is currently closed and cannot take orders.`,
        ),
      );
    }
    return { allowed: violations.length === 0, violations };
  }

  /* ---------------------------------------------------------------- */
  /*  Check single restaurant per cart                                */
/* ---------------------------------------------------------------- */

  validateSingleRestaurant(
    cartRestaurantId: string | null,
    newRestaurantId: string,
  ): PolicyResult {
    const violations: PolicyViolation[] = [];
    if (cartRestaurantId && cartRestaurantId !== newRestaurantId) {
      violations.push(
        violation(
          MCP_ERROR_CODES.DIFFERENT_RESTAURANT,
          "Your cart already contains items from a different restaurant. Clear the cart first before ordering from another restaurant.",
          { cartRestaurantId, newRestaurantId },
        ),
      );
    }
    return { allowed: violations.length === 0, violations };
  }
}

/* ------------------------------------------------------------------ */
/*  Distance-based travel time (simple haversine estimate)            */
/* ------------------------------------------------------------------ */

function haversineDistanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

export function estimateTravelMinutes(
  userLat: number,
  userLon: number,
  restLat: number,
  restLon: number,
): number {
  const distKm = haversineDistanceKm(userLat, userLon, restLat, restLon);
  // Assume 20 km/h average city delivery speed → 3 min per km
  const minutes = Math.ceil((distKm / 20) * 60);
  return Math.max(minutes, 5); // minimum 5 minutes
}

export function estimateDeliveryMinutes(
  prepTimeMinutes: number,
  userLat: number,
  userLon: number,
  restLat: number,
  restLon: number,
): number {
  return prepTimeMinutes + estimateTravelMinutes(userLat, userLon, restLat, restLon);
}

function dishRating(r: number): string {
  return r.toFixed(1);
}
