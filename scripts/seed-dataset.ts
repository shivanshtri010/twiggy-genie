// Seed script for Twiggy dataset
// Loads 120 restaurants and 3,000 dishes from the real dataset
// Run with: npm run db:seed (after `prisma db push` and setting DATABASE_URL)

import { PrismaClient } from "@prisma/client";
import * as fs from "fs";
import * as path from "path";

const prisma = new PrismaClient();

const DATASET_DIR = path.join(__dirname, "..", "datasets", "twiggy_genie_v1");

// Delivery fee by price band (1-3)
const DELIVERY_FEE_BY_BAND: Record<number, number> = {
  1: 3000,   // ₹30
  2: 5000,   // ₹50
  3: 7000,   // ₹70
};

// Map spice_level (0-5) to low/medium/high
function spiceLevelToString(level: number): "low" | "medium" | "high" {
  if (level <= 1) return "low";
  if (level <= 3) return "medium";
  return "high";
}

// Map allergen names: normalize underscores and known aliases
function normalizeAllergenName(a: string): string {
  const key = a.trim().toLowerCase();
  const aliases: Record<string, string> = {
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
  };
  return aliases[key] ?? key;
}

async function main() {
  console.log("🌱 Loading Twiggy dataset from files...");

  // Clear existing data
  await prisma.orderEvent.deleteMany();
  await prisma.orderItem.deleteMany();
  await prisma.order.deleteMany();
  await prisma.genieApproval.deleteMany();
  await prisma.confirmation.deleteMany();
  await prisma.cartItem.deleteMany();
  await prisma.cart.deleteMany();
  await prisma.dish.deleteMany();
  await prisma.restaurant.deleteMany();
  await prisma.address.deleteMany();
  await prisma.accessToken.deleteMany();
  await prisma.user.deleteMany();

  console.log("🧹 Cleared existing data");

  // Load restaurants
  const restaurantsRaw = JSON.parse(
    fs.readFileSync(path.join(DATASET_DIR, "restaurants.json"), "utf-8")
  );
  console.log(`📊 ${restaurantsRaw.length} restaurants in dataset`);

  // Load dishes
  const dishesRaw = JSON.parse(
    fs.readFileSync(path.join(DATASET_DIR, "dishes.json"), "utf-8")
  );
  console.log(`🍽️  ${dishesRaw.length} dishes in dataset`);

  let restaurantCount = 0;
  let dishCount = 0;

  for (const r of restaurantsRaw) {
    restaurantCount++;

    // Delivery fee from price band
    const deliveryFeePaise = DELIVERY_FEE_BY_BAND[r.price_band ?? 2] ?? 5000;

    await prisma.restaurant.create({
      data: {
        id: r.id,
        name: r.name,
        cuisine: r.cuisine,
        veg: false, // dataset doesn't mark restaurant-level veg; filtering is at dish level
        jainFriendly: false, // dataset doesn't mark restaurant-level jain
        rating: r.rating,
        deliveryFeePaise: deliveryFeePaise,
        prepTimeMinutes: 20, // default, not in restaurant data
        latitude: r.lat,
        longitude: r.lng,
        address: `${r.city}`, // no street address in dataset
        city: r.city,
        isOpen: r.is_open ?? true,
        imageUrl: `https://images.twiggy.test/restaurants/${r.id}.jpg`,
        allergenDataVerified: true,
        description: r.description, // stored but NOT returned via MCP (prompt injection protection)
      },
    });

    // Dishes for this restaurant
    const restDishes = dishesRaw.filter((d: any) => d.restaurant_id === r.id);

    for (const d of restDishes) {
      dishCount++;

      const allergens = (d.allergens || []).map((a: string) => normalizeAllergenName(a));

      // Determine if veg (veg_type: veg, egg, nonveg)
      const isVeg = d.veg_type === "veg";

      await prisma.dish.create({
        data: {
          id: d.id,
          restaurantId: d.restaurant_id,
          name: d.name,
          cuisine: r.cuisine,
          veg: isVeg,
          vegType: d.veg_type,
          jainFriendly: d.jain_friendly ?? false,
          spiceLevel: d.spice_level ?? 2,
          pricePaise: d.price * 100, // rupees → paise
          allergens: allergens,
          rating: d.rating,
          prepTimeMinutes: d.prep_minutes,
          imageUrl: `https://images.twiggy.test/dishes/${d.id}.jpg`,
          allergenDataVerified: true,
        },
      });
    }

    if (restaurantCount % 20 === 0) {
      console.log(`  Created ${restaurantCount} restaurants, ${dishCount} dishes...`);
    }
  }

  console.log(`\n✅ Seed complete: ${restaurantCount} restaurants, ${dishCount} dishes`);
  console.log("🏙️  Cities: Delhi, Mumbai, Bengaluru, Hyderabad, Chennai, Pune");
  console.log("\nYou can now run: npm run dev:api");
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
