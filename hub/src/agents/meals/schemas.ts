import { arr, bool, int, obj, str, type Schema } from '../../core/permissions/schemas.ts';

const CATEGORY = { type: 'string', enum: ['produce', 'meat_fish', 'dairy_eggs', 'pantry', 'frozen', 'bakery', 'drinks', 'household', 'other'], description: 'The aisle' } as Schema;
const INGREDIENT = obj({ name: str('Ingredient, e.g. "salmon fillets"'), quantity: str('e.g. "4" or "2 lb"'), category: CATEGORY }, ['name']);
const MEAL_PROPS: Record<string, Schema> = {
  date: str('The day, YYYY-MM-DD (today or later)'),
  slot: { type: 'string', enum: ['breakfast', 'lunch', 'dinner', 'snack'], description: 'Default dinner' },
  title: str('What it is, e.g. "Sheet-pan salmon with broccoli"'),
  kind: { type: 'string', enum: ['cook', 'leftovers', 'takeout', 'restaurant', 'other'], description: 'Default cook' },
  minutes: int('Hands-on cooking time in minutes', 0, 480),
  servings: int('How many it serves', 1, 30),
  eaters: arr(str('First name'), 'Who is eating, when it is not everyone'),
  recipeRef: str('The id of a recipe note in the Second Brain, if it came from there'),
  recipeId: str('The id of a saved recipe (meals_recipes_list). Fills in the name, time, servings and ingredients, scaled to the servings.'),
  place: str('For a restaurant or takeout: where'),
  notes: str('Short note'),
  status: { type: 'string', enum: ['planned', 'cooked', 'skipped'], description: 'planned, cooked or skipped' },
  ingredients: arr(INGREDIENT, 'What to buy for it; they go on the shopping list'),
};

const RECIPE_PROPS: Record<string, Schema> = {
  title: str('Recipe name'),
  sourceUrl: str('The link it came from, if any'),
  servings: int('How many it serves', 1, 30),
  minutes: int('Total time in minutes', 0, 2880),
  ingredients: arr(INGREDIENT, 'The ingredient list'),
  ingredientsText: str('Or the ingredients pasted as text, one per line, like "2 cups flour"'),
  steps: arr(str('One step'), 'The method, step by step'),
  notes: str('Short note'),
};

/** Argument descriptions for the Meals tools. */
export const MEALS_SCHEMAS: Record<string, Schema> = {
  meals_week: obj({ from: str('First day, YYYY-MM-DD (default today)'), days: int('How many days (default 7, at most 21)', 1, 21) }),
  meals_grocery_list: obj({ from: str('First day of meals to shop for (default today)'), to: str('Last day (default 6 days after from)'), includeChecked: bool('Also show items already ticked off') }),
  meals_preferences: obj({}),
  meals_plan_apply: obj({ meals: arr(obj(MEAL_PROPS, ['date', 'title']), 'The meals to add (1 to 14)'), replace: bool('Swap a meal already planned in the same slot') }, ['meals']),
  meals_meal_update: obj({ mealId: str('Meal id from meals_week'), ...MEAL_PROPS }, ['mealId']),
  meals_recipes_list: obj({ query: str('Only recipes whose name or ingredients contain these words'), limit: int('How many (default 40)', 1, 100) }),
  meals_recipe_get: obj({ recipeId: str('Recipe id from meals_recipes_list') }, ['recipeId']),
  meals_recipe_import: obj({ url: str('The full link to a recipe web page or a YouTube video, starting with https://') }, ['url']),
  meals_recipe_save: obj(RECIPE_PROPS, ['title']),
  meals_recipe_update: obj({ recipeId: str('Recipe id'), ...RECIPE_PROPS }, ['recipeId']),
  meals_recipe_delete: obj({ recipeId: str('Recipe id') }, ['recipeId']),
  meals_meal_delete: obj({ mealId: str('Meal id from meals_week') }, ['mealId']),
  meals_grocery_update: obj({ add: arr(INGREDIENT, 'Things to add'), check: arr(str('Item id'), 'Items to tick off'), uncheck: arr(str('Item id'), 'Items to untick'), remove: arr(str('Item id'), 'Items to remove') }),
};
