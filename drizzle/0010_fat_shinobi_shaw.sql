CREATE TABLE "plan_substitutions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"plan_entry_id" uuid NOT NULL,
	"ingredient_id" uuid NOT NULL,
	"substitute_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "plan_substitutions" ADD CONSTRAINT "plan_substitutions_plan_entry_id_meal_plan_entries_id_fk" FOREIGN KEY ("plan_entry_id") REFERENCES "public"."meal_plan_entries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_substitutions" ADD CONSTRAINT "plan_substitutions_ingredient_id_ingredients_id_fk" FOREIGN KEY ("ingredient_id") REFERENCES "public"."ingredients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_substitutions" ADD CONSTRAINT "plan_substitutions_substitute_id_ingredients_id_fk" FOREIGN KEY ("substitute_id") REFERENCES "public"."ingredients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "plan_substitutions_entry_ingredient_idx" ON "plan_substitutions" USING btree ("plan_entry_id","ingredient_id");