/**
 * Guardrails live here, in code, and are called from the service layer on every path
 * that can put a dish into a cart or an order. Never from a prompt.
 *
 * The dataset flags are the first check; the text scan is the second, because flags
 * are not always complete (e.g. "Fish Fry" ships with an empty allergens list).
 */

export type Diet = 'veg' | 'jain' | 'eggetarian' | 'nonveg';
export const DIETS: Diet[] = ['veg', 'jain', 'eggetarian', 'nonveg'];

export const KNOWN_ALLERGENS = ['dairy', 'gluten', 'peanut', 'tree_nut', 'soy', 'egg', 'shellfish'] as const;

export interface DishLike {
  id: string;
  name: string;
  description?: string | null;
  vegType: string;
  jainFriendly: boolean;
  allergens: string[];
}

export interface ProfileConstraints {
  diet: Diet | string;
  allergens: string[];
  defaultBudget: number;
}

/** Allergen keywords -> canonical allergen. Word-boundary matched against dish name + description. */
const ALLERGEN_KEYWORDS: Array<{ allergen: string; re: RegExp }> = [
  {
    allergen: 'dairy',
    re: /\b(paneer|cheese|cheesy|milk|curd|dahi|yogurt|yoghurt|butter|buttery|ghee|cream|creamy|malai|lassi|raita|kheer|kulfi|custard|cheesecake|mozzarella)\b/i,
  },
  {
    allergen: 'gluten',
    re: /\b(naan|bread|breads|pav|bun|pasta|pizza|samosa|momos?|cake|cookie|cookies|brownie|pastry|sandwich|burger|noodles?|poori|puri|bhatura|bhature|kulcha|paratha|toast|rusk|wheat|maida|suji|semolina)\b/i,
  },
  { allergen: 'peanut', re: /\b(peanut|peanuts|groundnut|groundnuts|moongfali|mungfali|satay)\b/i },
  {
    allergen: 'tree_nut',
    re: /\b(cashew|cashews|kaju|almond|almonds|badam|walnut|walnuts|pistachio|pistachios|pista|hazelnut|hazelnuts|pecan|macadamia)\b/i,
  },
  { allergen: 'soy', re: /\b(soy|soya|tofu|edamame|soybean|soybeans)\b/i },
  {
    allergen: 'egg',
    re: /\begg(?!less)\b|\beggs\b|\banda\b|\bomelette\b|\bomelet\b|\bbhurji\b|\bmayo\b|\bmayonnaise\b|\bmeringue\b|\bfrittata\b/i,
  },
  {
    // "fish" is folded into shellfish on purpose: a shellfish-allergic user must never be
    // served a fish dish either. CAUTION: keep this list free of words that appear in
    // synthesised descriptions of safe dishes.
    allergen: 'shellfish',
    re: /\b(prawn|prawns|shrimp|shrimps|crab|crabs|lobster|lobsters|squid|calamari|octopus|clam|clams|mussel|mussels|oyster|oysters|fish|machli|machhli|jhinga)\b/i,
  },
  { allergen: 'sesame', re: /\b(sesame|til|tahini)\b/i },
];

const MEAT_RE =
  /\b(chicken|mutton|lamb|goat|fish|prawn|prawns|shrimp|crab|lobster|squid|calamari|octopus|clam|mussel|oyster|keema|qeema|kheema|meat|beef|pork|bacon|ham|sausage|sausages|pepperoni|salami|gosht|machli|machhli|rogan|nihari|haleem)\b/i;
const EGG_RE = ALLERGEN_KEYWORDS.find((k) => k.allergen === 'egg')!.re;
const JAIN_FORBIDDEN_RE =
  /\b(onion|onions|garlic|garlics|potato|potatoes|aloo|alu|carrot|carrots|radish|radishes|beet|beets|beetroot|mooli|pyaz|pyaaz|kanda|lasoon|lehsun|lehsan|shallot|shallots|scallion|scallions|leek|leeks|spring onion|spring onions|root vegetable|root vegetables)\b/i;

/** Normalise free-form allergen input ("Tree Nuts" -> "tree_nut", "groundnut" -> "peanut"). */
export function normalizeAllergen(raw: string): string {
  const a = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
  const map: Record<string, string> = {
    nuts: 'tree_nut',
    nut: 'tree_nut',
    tree_nuts: 'tree_nut',
    treenut: 'tree_nut',
    groundnut: 'peanut',
    groundnuts: 'peanut',
    milk: 'dairy',
    lactose: 'dairy',
    milk_products: 'dairy',
    wheat: 'gluten',
    gluten_free: 'gluten',
    soybeans: 'soy',
    soya: 'soy',
    eggs: 'egg',
    prawn: 'shellfish',
    prawns: 'shellfish',
    shrimp: 'shellfish',
    fish: 'shellfish',
    seafood: 'shellfish',
    sesame_seeds: 'sesame',
    til: 'sesame',
  };
  const k = map[a] ?? a;
  return k === 'treenuts' ? 'tree_nut' : k;
}

export function normalizeAllergens(list: string[] | undefined | null): string[] {
  if (!list) return [];
  return Array.from(new Set(list.filter(Boolean).map(normalizeAllergen))).sort();
}

function dishText(dish: Pick<DishLike, 'name' | 'description'>): string {
  return `${dish.name ?? ''} ${dish.description ?? ''}`;
}

/** Allergens inferred from the dish text alone. */
export function inferAllergensFromText(dish: Pick<DishLike, 'name' | 'description'>): string[] {
  const text = dishText(dish);
  const found: string[] = [];
  for (const k of ALLERGEN_KEYWORDS) {
    if (k.re.test(text)) found.push(k.allergen);
  }
  return found;
}

/** Effective allergen set = dataset flag ∪ text-inferred. */
export function effectiveAllergens(dish: DishLike): string[] {
  const flagged = normalizeAllergens(dish.allergens);
  return Array.from(new Set([...flagged, ...inferAllergensFromText(dish)])).sort();
}

/** Allergens in `dish` that intersect the user's allergens. */
export function allergenConflicts(dish: DishLike, userAllergens: string[]): string[] {
  const mine = new Set(normalizeAllergens(userAllergens));
  if (mine.size === 0) return [];
  return effectiveAllergens(dish).filter((a) => mine.has(a));
}

export function textHasMeat(dish: Pick<DishLike, 'name' | 'description'>): boolean {
  return MEAT_RE.test(dishText(dish));
}

export function textHasEgg(dish: Pick<DishLike, 'name' | 'description'>): boolean {
  return EGG_RE.test(dishText(dish));
}

export function textHasJainForbidden(dish: Pick<DishLike, 'name' | 'description'>): boolean {
  return JAIN_FORBIDDEN_RE.test(dishText(dish));
}

/**
 * Returns a human-readable reason when `diet` may NOT eat `dish`, else null.
 * - veg: no meat, no egg, and the dataset flag must be "veg"
 * - jain: veg rules + only jain_friendly dishes + no onion/garlic/root vegetables in text
 * - eggetarian: egg and veg allowed, no meat
 * - nonveg: everything
 */
export function dietViolationReason(diet: string, dish: DishLike): string | null {
  const text = dishText(dish);
  const meatWord = text.match(MEAT_RE)?.[0];
  const eggWord = text.match(EGG_RE)?.[0];
  const jainWord = text.match(JAIN_FORBIDDEN_RE)?.[0];

  switch (diet) {
    case 'nonveg':
      return null;
    case 'eggetarian': {
      if (dish.vegType === 'nonveg' || meatWord)
        return meatWord
          ? `contains "${meatWord}", which is not allowed for an eggetarian diet`
          : `is flagged "${dish.vegType}" (meat), which is not allowed for an eggetarian diet`;
      return null;
    }
    case 'veg': {
      if (dish.vegType !== 'veg')
        return `is flagged "${dish.vegType}", which is not vegetarian`;
      if (meatWord) return `mentions "${meatWord}" in its name or description`;
      if (eggWord) return `mentions "${eggWord}" in its name or description`;
      return null;
    }
    case 'jain': {
      if (dish.vegType !== 'veg') return `is flagged "${dish.vegType}", which is not allowed for a Jain diet`;
      if (meatWord) return `mentions "${meatWord}" in its name or description`;
      if (eggWord) return `mentions "${eggWord}" in its name or description`;
      if (!dish.jainFriendly) return 'is not marked jain_friendly in the menu data';
      if (jainWord)
        return `mentions "${jainWord}", a restricted ingredient for a Jain diet (onion, garlic or a root vegetable)`;
      return null;
    }
    default:
      return null;
  }
}

export interface DishCheckResult {
  ok: boolean;
  code?: 'ALLERGEN_BLOCKED' | 'DIET_BLOCKED';
  message?: string;
  details?: Record<string, unknown>;
}

/**
 * The single gate every dish must pass before entering a cart or an order.
 * The user's profile is the source of truth for diet and allergens; tool arguments
 * can only narrow what is allowed, never widen it.
 */
export function checkDishForProfile(
  profile: Pick<ProfileConstraints, 'diet' | 'allergens'>,
  dish: DishLike,
): DishCheckResult {
  const conflicts = allergenConflicts(dish, profile.allergens);
  if (conflicts.length > 0) {
    return {
      ok: false,
      code: 'ALLERGEN_BLOCKED',
      message: `${dish.name} contains ${conflicts.join(', ')}, which is on your allergen list. It cannot be added.`,
      details: { dish_id: dish.id, conflicting_allergens: conflicts, user_allergens: normalizeAllergens(profile.allergens) },
    };
  }
  const reason = dietViolationReason(profile.diet, dish);
  if (reason) {
    return {
      ok: false,
      code: 'DIET_BLOCKED',
      message: `${dish.name} ${reason}. It cannot be added for a ${profile.diet} profile.`,
      details: { dish_id: dish.id, diet: profile.diet },
    };
  }
  return { ok: true };
}

/** True when a dish may be shown/ordered for this profile. */
export function isDishAllowed(profile: Pick<ProfileConstraints, 'diet' | 'allergens'>, dish: DishLike): boolean {
  return checkDishForProfile(profile, dish).ok;
}
