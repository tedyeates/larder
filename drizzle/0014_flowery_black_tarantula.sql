CREATE TABLE "plan_reservations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"plan_entry_id" uuid NOT NULL,
	"ingredient_id" uuid NOT NULL,
	"required" numeric(14, 6) NOT NULL,
	"reserved" numeric(14, 6) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "plan_reservations" ADD CONSTRAINT "plan_reservations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_reservations" ADD CONSTRAINT "plan_reservations_plan_entry_id_meal_plan_entries_id_fk" FOREIGN KEY ("plan_entry_id") REFERENCES "public"."meal_plan_entries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_reservations" ADD CONSTRAINT "plan_reservations_ingredient_id_ingredients_id_fk" FOREIGN KEY ("ingredient_id") REFERENCES "public"."ingredients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "plan_reservations_entry_ingredient_idx" ON "plan_reservations" USING btree ("plan_entry_id","ingredient_id");--> statement-breakpoint
CREATE INDEX "plan_reservations_user_ingredient_idx" ON "plan_reservations" USING btree ("user_id","ingredient_id");