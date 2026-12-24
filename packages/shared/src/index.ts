// Shared Zod contracts and TypeScript types for Twiggy
// These schemas are used by both the API/MCP server and the Genie web agent.

import { z } from "zod";

/* ------------------------------------------------------------------ */
/*  Enums                                                             */
/* ------------------------------------------------------------------ */

export const DietSchema = z.enum(["veg", "jain", "eggetarian", "nonveg"]);
export type Diet = z.infer<typeof DietSchema>;

export const OrderStatusSchema = z.enum([
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
  "CANCELLED",
]);
export type OrderStatus = z.infer<typeof OrderStatusSchema>;

export const BudgetComparisonSchema = z.enum(["LT", "LTE"]);
export type BudgetComparison = z.infer<typeof BudgetComparisonSchema>;

export const SpicePreferenceSchema = z.enum(["low", "medium", "high"]);
export type SpicePreference = z.infer<typeof SpicePreferenceSchema>;

export const ApprovalStateSchema = z.enum([
  "PENDING",
  "APPROVED",
  "HIGH_VALUE",
  "INVALIDATED",
  "PLACED",
]);
export type ApprovalState = z.infer<typeof ApprovalStateSchema>;

/* ------------------------------------------------------------------ */
/*  OrderConstraints                                                  */
/* ------------------------------------------------------------------ */

export const OrderConstraintsSchema = z.object({
  diet: DietSchema.optional(),
  excludedAllergens: z.array(z.string()).optional(),
  maxOrderTotalPaise: z.number().int().nonnegative().optional(),
  budgetComparison: BudgetComparisonSchema.optional(),
  maxDeliveryMinutes: z.number().int().nonnegative().optional(),
  minRating: z.number().min(0).max(5).optional(),
  preferredCuisine: z.array(z.string()).optional(),
  spicePreference: SpicePreferenceSchema.optional(),
});
export type OrderConstraints = z.infer<typeof OrderConstraintsSchema>;

/* ------------------------------------------------------------------ */
/*  MCP Tool Input Schemas                                            */
/* ------------------------------------------------------------------ */

export const SearchRestaurantsInputSchema = z.object({
  cuisine: z.array(z.string()).optional(),
  veg: z.boolean().optional(),
  maxPricePaise: z.number().int().nonnegative().optional(),
  minRating: z.number().min(0).max(5).optional(),
  maxDeliveryMinutes: z.number().int().nonnegative().optional(),
  diet: DietSchema.optional(),
  excludedAllergens: z.array(z.string()).optional(),
  maxOrderTotalPaise: z.number().int().nonnegative().optional(),
  budgetComparison: BudgetComparisonSchema.optional(),
  preferredCuisine: z.array(z.string()).optional(),
  spicePreference: SpicePreferenceSchema.optional(),
});
export type SearchRestaurantsInput = z.infer<typeof SearchRestaurantsInputSchema>;

export const GetMenuInputSchema = z.object({
  restaurantId: z.string(),
});
export type GetMenuInput = z.infer<typeof GetMenuInputSchema>;

export const AddToCartInputSchema = z.object({
  dishId: z.string(),
  quantity: z.number().int().positive().default(1),
  // Accepted and merged into the request constraints
  diet: DietSchema.optional(),
  excludedAllergens: z.array(z.string()).optional(),
  maxOrderTotalPaise: z.number().int().nonnegative().optional(),
  budgetComparison: BudgetComparisonSchema.optional(),
  maxDeliveryMinutes: z.number().int().nonnegative().optional(),
  minRating: z.number().min(0).max(5).optional(),
  preferredCuisine: z.array(z.string()).optional(),
  spicePreference: SpicePreferenceSchema.optional(),
});
export type AddToCartInput = z.infer<typeof AddToCartInputSchema>;

export const UpdateCartItemInputSchema = z.object({
  cartItemId: z.string(),
  quantity: z.number().int().positive().optional(),
  dishId: z.string().optional(), // replacement dish
});
export type UpdateCartItemInput = z.infer<typeof UpdateCartItemInputSchema>;

export const RemoveFromCartInputSchema = z.object({
  cartItemId: z.string(),
});
export type RemoveFromCartInput = z.infer<typeof RemoveFromCartInputSchema>;

export const SetCartConstraintsInputSchema = z.object({
  diet: DietSchema.optional(),
  excludedAllergens: z.array(z.string()).optional(),
  maxOrderTotalPaise: z.number().int().nonnegative().optional(),
  budgetComparison: BudgetComparisonSchema.optional(),
  maxDeliveryMinutes: z.number().int().nonnegative().optional(),
  minRating: z.number().min(0).max(5).optional(),
  preferredCuisine: z.array(z.string()).optional(),
  spicePreference: SpicePreferenceSchema.optional(),
  clearDietAndAllergens: z.boolean().optional().default(false),
});
export type SetCartConstraintsInput = z.infer<typeof SetCartConstraintsInputSchema>;

export const PreviewOrderInputSchema = z.object({});
export type PreviewOrderInput = z.infer<typeof PreviewOrderInputSchema>;

export const PlaceOrderInputSchema = z.object({
  confirmationId: z.string(),
  // Required when total > ₹2,000 (200000 paise)
  acknowledgedTotalPaise: z.number().int().nonnegative().optional(),
});
export type PlaceOrderInput = z.infer<typeof PlaceOrderInputSchema>;

export const TrackOrderInputSchema = z.object({
  orderId: z.string(),
});
export type TrackOrderInput = z.infer<typeof TrackOrderInputSchema>;

export const CancelOrderInputSchema = z.object({
  orderId: z.string(),
});
export type CancelOrderInput = z.infer<typeof CancelOrderInputSchema>;

/* ------------------------------------------------------------------ */
/*  MCP Tool Output Schemas                                           */
/* ------------------------------------------------------------------ */

export const RestaurantSchema = z.object({
  id: z.string(),
  name: z.string(),
  cuisine: z.string(),
  veg: z.boolean(),
  jainFriendly: z.boolean(),
  rating: z.number(),
  deliveryFeePaise: z.number().int().nonnegative(),
  prepTimeMinutes: z.number().int().nonnegative(),
  latitude: z.number(),
  longitude: z.number(),
  address: z.string(),
  city: z.string(),
  isOpen: z.boolean(),
  imageUrl: z.string().optional(),
  // allergen data status
  allergenDataVerified: z.boolean().default(false),
});
export type Restaurant = z.infer<typeof RestaurantSchema>;

export const DishSchema = z.object({
  id: z.string(),
  restaurantId: z.string(),
  name: z.string(),
  description: z.string().optional(), // never returned through MCP (untrusted text)
  cuisine: z.string(),
  veg: z.boolean(),
  vegType: z.enum(["veg", "egg", "nonveg"]),
  jainFriendly: z.boolean(),
  spiceLevel: z.number().int().min(0).max(5), // 0-5 scale
  pricePaise: z.number().int().nonnegative(),
  allergens: z.array(z.string()),
  rating: z.number(),
  prepTimeMinutes: z.number().int().nonnegative(),
  imageUrl: z.string().optional(),
  allergenDataVerified: z.boolean().default(false),
});
export type Dish = z.infer<typeof DishSchema>;

export const SearchRestaurantsOutputSchema = z.object({
  restaurants: z.array(RestaurantSchema),
  total: z.number(),
  appliedConstraints: OrderConstraintsSchema.optional(),
});
export type SearchRestaurantsOutput = z.infer<typeof SearchRestaurantsOutputSchema>;

export const GetMenuOutputSchema = z.object({
  restaurant: RestaurantSchema,
  dishes: z.array(DishSchema),
});
export type GetMenuOutput = z.infer<typeof GetMenuOutputSchema>;

export const CartItemSchema = z.object({
  id: z.string(),
  dishId: z.string(),
  dishName: z.string(),
  quantity: z.number().int().positive(),
  unitPricePaise: z.number().int().nonnegative(),
  totalPricePaise: z.number().int().nonnegative(),
  allergens: z.array(z.string()),
  diet: DietSchema.optional(),
  jainFriendly: z.boolean().optional(),
});
export type CartItem = z.infer<typeof CartItemSchema>;

export const ViewCartOutputSchema = z.object({
  cartId: z.string(),
  restaurantId: z.string().optional(),
  restaurantName: z.string().optional(),
  items: z.array(CartItemSchema),
  subtotalPaise: z.number().int().nonnegative(),
  deliveryFeePaise: z.number().int().nonnegative(),
  totalPaise: z.number().int().nonnegative(),
  version: z.number(),
  constraints: OrderConstraintsSchema.optional(),
  itemCount: z.number(),
});
export type ViewCartOutput = z.infer<typeof ViewCartOutputSchema>;

export const PreviewOrderOutputSchema = z.object({
  confirmationId: z.string(),
  expiresAt: z.string(),
  totalPaise: z.number().int().nonnegative(),
  requiresAck: z.boolean(), // true if total > ₹2,000
  items: z.array(CartItemSchema),
  constraints: OrderConstraintsSchema.optional(),
});
export type PreviewOrderOutput = z.infer<typeof PreviewOrderOutputSchema>;

export const PlaceOrderOutputSchema = z.object({
  orderId: z.string(),
  status: OrderStatusSchema,
  totalPaise: z.number().int().nonnegative(),
  confirmationConsumed: z.boolean(),
});
export type PlaceOrderOutput = z.infer<typeof PlaceOrderOutputSchema>;

export const OrderEventSchema = z.object({
  id: z.string(),
  orderId: z.string(),
  status: OrderStatusSchema,
  createdAt: z.string(),
  note: z.string().optional(),
});
export type OrderEvent = z.infer<typeof OrderEventSchema>;

export const TrackOrderOutputSchema = z.object({
  orderId: z.string(),
  status: OrderStatusSchema,
  totalPaise: z.number().int().nonnegative(),
  events: z.array(OrderEventSchema),
  estimatedDeliveryMinutes: z.number().int().nonnegative().optional(),
});
export type TrackOrderOutput = z.infer<typeof TrackOrderOutputSchema>;

export const CancelOrderOutputSchema = z.object({
  orderId: z.string(),
  status: OrderStatusSchema,
});
export type CancelOrderOutput = z.infer<typeof CancelOrderOutputSchema>;

/* ------------------------------------------------------------------ */
/*  Error schemas                                                     */
/* ------------------------------------------------------------------ */

export const McpErrorSchema = z.object({
  code: z.string(),
  message: z.string(),
  detail: z.any().optional(),
});
export type McpError = z.infer<typeof McpErrorSchema>;

/* ------------------------------------------------------------------ */
/*  Error codes                                                       */
/* ------------------------------------------------------------------ */

export const MCP_ERROR_CODES = {
  UNAUTHORIZED: "UNAUTHORIZED",
  NOT_FOUND: "NOT_FOUND",
  VALIDATION_ERROR: "VALIDATION_ERROR",
  POLICY_VIOLATION: "POLICY_VIOLATION",
  DIFFERENT_RESTAURANT: "DIFFERENT_RESTAURANT",
  CART_EMPTY: "CART_EMPTY",
  CLOSED_RESTAURANT: "CLOSED_RESTAURANT",
  BUDGET_EXCEEDED: "BUDGET_EXCEEDED",
  ETA_EXCEEDED: "ETA_EXCEEDED",
  ALLERGEN_VIOLATION: "ALLERGEN_VIOLATION",
  DIET_VIOLATION: "DIET_VIOLATION",
  MISSING_ALLERGEN_DATA: "MISSING_ALLERGEN_DATA",
  UNKNOWN_ALLERGEN: "UNKNOWN_ALLERGEN",
  INVALID_CONFIRMATION: "INVALID_CONFIRMATION",
  EXPIRED_CONFIRMATION: "EXPIRED_CONFIRMATION",
  STALE_CONFIRMATION: "STALE_CONFIRMATION",
  CONFIRMATION_CONSUMED: "CONFIRMATION_CONSUMED",
  ACKNOWLEDGEMENT_REQUIRED: "ACKNOWLEDGEMENT_REQUIRED",
  WRONG_ACKNOWLEDGED_TOTAL: "WRONG_ACKNOWLEDGED_TOTAL",
  ORDER_NOT_CANCELLABLE: "ORDER_NOT_CANCELLABLE",
  INTERNAL_ERROR: "INTERNAL_ERROR",
} as const;

export type McpErrorCode = (typeof MCP_ERROR_CODES)[keyof typeof MCP_ERROR_CODES];

/* ------------------------------------------------------------------ */
/*  Auth token payload                                                */
/* ------------------------------------------------------------------ */

export const EvalTokenRequestSchema = z.object({
  diet: DietSchema,
  allergens: z.array(z.string()),
  city: z.string(),
  budget: z.number().int().nonnegative().optional(), // rupees
});
export type EvalTokenRequest = z.infer<typeof EvalTokenRequestSchema>;

export const EvalTokenResponseSchema = z.object({
  token: z.string(),
});
export type EvalTokenResponse = z.infer<typeof EvalTokenResponseSchema>;

/* ------------------------------------------------------------------ */
/*  Allergen normalization (shared)                                   */
/* ------------------------------------------------------------------ */

export const ALLERGEN_ALIASES: Record<string, string> = {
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
  peanut: "peanut",
};

export function normalizeAllergen(allergen: string): string {
  const key = allergen.trim().toLowerCase();
  return ALLERGEN_ALIASES[key] ?? key;
}

export function normalizeAllergens(allergens: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const a of allergens.map(normalizeAllergen)) {
    if (!seen.has(a)) {
      seen.add(a);
      result.push(a);
    }
  }
  return result;
}

/* ------------------------------------------------------------------ */
/*  Affirmative approval phrases                                      */
/* ------------------------------------------------------------------ */

export const AFFIRMATIVE = new Set([
  "yes", "yes please", "yes place the order", "confirm", "confirm order",
  "place the order", "haan", "haan ji", "haan order kar do", "हाँ",
]);

export const normalizeApproval = (s: string) =>
  s.normalize("NFC").toLowerCase()
    .replace(/[.,!?;:'"()\[\]{}]/g, "")
    .replace(/\s+/g, " ")
    .trim();

export const isApproval = (message: string) =>
  AFFIRMATIVE.has(normalizeApproval(message));
