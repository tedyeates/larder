/**
 * Starter shop routing, modelled on the old SecondBrain Shop Config files.
 * These are defaults only: the Shops & aisles page edits the database, and the
 * seed never overwrites an ingredient that already has a shop.
 */

export interface SeedShop {
  readonly name: string;
  readonly slug: string;
  readonly aisles: readonly string[];
}

export const DEFAULT_SHOPS: readonly SeedShop[] = [
  {
    name: "Lidl",
    slug: "lidl",
    aisles: [
      "Fruit & Veg",
      "Bakery",
      "Dry Goods",
      "Nuts & Seeds",
      "Sauces & Condiments",
      "Spices",
      "Meat & Fish",
      "Baking & Canned",
      "Tins & Jars",
      "Breakfast & Spreads",
      "Toiletries",
      "Frozen",
      "Drinks",
    ],
  },
  {
    name: "Tesco",
    slug: "tesco",
    aisles: [
      "Fruit & Veg",
      "Bakery",
      "Meat & Fish",
      "Chilled",
      "Dairy",
      "Tins & Jars",
      "Sauces & Condiments",
      "Dry Goods",
      "Spices",
      "Baking",
      "Drinks",
      "Frozen",
    ],
  },
  {
    name: "Asian Supermarket",
    slug: "asian-supermarket",
    aisles: [
      "Fresh & Chilled",
      "Sauces & Pastes",
      "Noodles & Rice",
      "Dried & Spices",
      "Tinned & Jarred",
      "Frozen",
    ],
  },
] as const;

export interface SeedRoute {
  readonly shop: string;
  readonly aisle: string | null;
}

/** Default shop and aisle for a catalogue category. */
export const CATEGORY_ROUTES: Readonly<Record<string, SeedRoute>> = {
  produce: { shop: "lidl", aisle: "Fruit & Veg" },
  herbs: { shop: "lidl", aisle: "Fruit & Veg" },
  dairy: { shop: "lidl", aisle: "Baking & Canned" },
  meat: { shop: "lidl", aisle: "Meat & Fish" },
  fish: { shop: "lidl", aisle: "Meat & Fish" },
  bakery: { shop: "lidl", aisle: "Bakery" },
  dry: { shop: "lidl", aisle: "Dry Goods" },
  frozen: { shop: "lidl", aisle: "Frozen" },
  tins: { shop: "lidl", aisle: "Tins & Jars" },
  drinks: { shop: "lidl", aisle: "Drinks" },
  "nuts-seeds": { shop: "lidl", aisle: "Nuts & Seeds" },
  sauce: { shop: "lidl", aisle: "Sauces & Condiments" },
  kitchen: { shop: "lidl", aisle: "Toiletries" },
  asian: { shop: "asian-supermarket", aisle: "Dried & Spices" },
  other: { shop: "lidl", aisle: null },
};

/**
 * The exceptions worth carrying over from the old shop files. Names are the
 * catalogue's names; aliases are matched too.
 */
export const NAME_ROUTES: Readonly<Record<string, SeedRoute>> = {
  // Asian Supermarket
  "dark soy sauce": { shop: "asian-supermarket", aisle: "Sauces & Pastes" },
  "miso paste": { shop: "asian-supermarket", aisle: "Sauces & Pastes" },
  "mushroom powder": { shop: "asian-supermarket", aisle: "Dried & Spices" },
  "chicken powder": { shop: "asian-supermarket", aisle: "Dried & Spices" },
  "hoisin sauce": { shop: "asian-supermarket", aisle: "Sauces & Pastes" },
  "teriyaki sauce": { shop: "asian-supermarket", aisle: "Sauces & Pastes" },
  "sweet chilli sauce": { shop: "asian-supermarket", aisle: "Sauces & Pastes" },
  mirin: { shop: "asian-supermarket", aisle: "Sauces & Pastes" },
  "rice wine vinegar": { shop: "asian-supermarket", aisle: "Sauces & Pastes" },
  gochujang: { shop: "asian-supermarket", aisle: "Sauces & Pastes" },
  "fish sauce": { shop: "asian-supermarket", aisle: "Sauces & Pastes" },
  "pickled red ginger": { shop: "asian-supermarket", aisle: "Tinned & Jarred" },
  tenkasu: { shop: "asian-supermarket", aisle: "Dried & Spices" },
  katsuobushi: { shop: "asian-supermarket", aisle: "Dried & Spices" },
  "red curry paste": { shop: "asian-supermarket", aisle: "Sauces & Pastes" },
  "soybean paste": { shop: "asian-supermarket", aisle: "Sauces & Pastes" },
  "oyster sauce": { shop: "asian-supermarket", aisle: "Sauces & Pastes" },
  "rice wine": { shop: "asian-supermarket", aisle: "Sauces & Pastes" },
  dashi: { shop: "asian-supermarket", aisle: "Dried & Spices" },
  aonori: { shop: "asian-supermarket", aisle: "Dried & Spices" },
  "soy sauce": { shop: "asian-supermarket", aisle: "Sauces & Pastes" },
  "sesame oil": { shop: "asian-supermarket", aisle: "Sauces & Pastes" },
  "rice paper": { shop: "asian-supermarket", aisle: "Noodles & Rice" },
  "rice noodles": { shop: "asian-supermarket", aisle: "Noodles & Rice" },
  "firm tofu": { shop: "asian-supermarket", aisle: "Fresh & Chilled" },

  // Tesco
  capers: { shop: "tesco", aisle: "Tins & Jars" },

  // Lidl aisle exceptions
  oats: { shop: "lidl", aisle: "Breakfast & Spreads" },
  "peanut butter": { shop: "lidl", aisle: "Breakfast & Spreads" },
  "maple syrup": { shop: "lidl", aisle: "Breakfast & Spreads" },
  honey: { shop: "lidl", aisle: "Sauces & Condiments" },
  mayonnaise: { shop: "lidl", aisle: "Sauces & Condiments" },
  "black olives": { shop: "lidl", aisle: "Tins & Jars" },
  "sesame seeds": { shop: "lidl", aisle: "Nuts & Seeds" },
  "chia seeds": { shop: "lidl", aisle: "Nuts & Seeds" },
  almonds: { shop: "lidl", aisle: "Nuts & Seeds" },
  walnuts: { shop: "lidl", aisle: "Nuts & Seeds" },
  "ground almonds": { shop: "lidl", aisle: "Nuts & Seeds" },
  "garam masala": { shop: "lidl", aisle: "Spices" },
  turmeric: { shop: "lidl", aisle: "Spices" },
  "cayenne pepper": { shop: "lidl", aisle: "Spices" },
  "white pepper": { shop: "lidl", aisle: "Spices" },
  "smoked paprika": { shop: "lidl", aisle: "Spices" },
  "garlic powder": { shop: "lidl", aisle: "Spices" },
  "dried basil": { shop: "lidl", aisle: "Spices" },
  "chilli powder": { shop: "lidl", aisle: "Spices" },
  "ground coriander": { shop: "lidl", aisle: "Spices" },
  "dried fenugreek leaves": { shop: "lidl", aisle: "Spices" },
  "onion powder": { shop: "lidl", aisle: "Spices" },
  "curry powder": { shop: "lidl", aisle: "Spices" },
  paprika: { shop: "lidl", aisle: "Spices" },
  cumin: { shop: "lidl", aisle: "Spices" },
  "chilli flakes": { shop: "lidl", aisle: "Spices" },
  "dried oregano": { shop: "lidl", aisle: "Spices" },
  "bay leaf": { shop: "lidl", aisle: "Spices" },
  salt: { shop: "lidl", aisle: "Spices" },
  "black pepper": { shop: "lidl", aisle: "Spices" },
};
