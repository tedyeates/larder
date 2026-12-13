CREATE TABLE "aisles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shop_id" uuid NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "shops" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ingredients" ADD COLUMN "shop_id" uuid;--> statement-breakpoint
ALTER TABLE "ingredients" ADD COLUMN "aisle_id" uuid;--> statement-breakpoint
ALTER TABLE "aisles" ADD CONSTRAINT "aisles_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shops" ADD CONSTRAINT "shops_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "aisles_shop_slug_idx" ON "aisles" USING btree ("shop_id","slug");--> statement-breakpoint
CREATE INDEX "aisles_shop_sort_idx" ON "aisles" USING btree ("shop_id","sort_order");--> statement-breakpoint
CREATE UNIQUE INDEX "shops_user_slug_idx" ON "shops" USING btree ("user_id","slug");--> statement-breakpoint
CREATE INDEX "shops_user_sort_idx" ON "shops" USING btree ("user_id","sort_order");--> statement-breakpoint
ALTER TABLE "ingredients" ADD CONSTRAINT "ingredients_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ingredients" ADD CONSTRAINT "ingredients_aisle_id_aisles_id_fk" FOREIGN KEY ("aisle_id") REFERENCES "public"."aisles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ingredients_user_shop_idx" ON "ingredients" USING btree ("user_id","shop_id");--> statement-breakpoint
-- Merge categories that differ only by case or surrounding whitespace. This
-- removes the duplicate "Dry goods" sections created when an agent made a
-- category by name whose slug did not match the seeded slug ("dry").
WITH ranked AS (
  SELECT
    id,
    first_value(id) OVER (
      PARTITION BY user_id, lower(btrim(name))
      ORDER BY sort_order, created_at, id
    ) AS keep_id
  FROM categories
)
UPDATE ingredients AS ingredient
SET category = ranked.keep_id
FROM ranked
WHERE ingredient.category = ranked.id
  AND ranked.id <> ranked.keep_id;--> statement-breakpoint
WITH ranked AS (
  SELECT
    id,
    first_value(id) OVER (
      PARTITION BY user_id, lower(btrim(name))
      ORDER BY sort_order, created_at, id
    ) AS keep_id
  FROM categories
)
DELETE FROM categories AS category
USING ranked
WHERE category.id = ranked.id
  AND ranked.id <> ranked.keep_id;