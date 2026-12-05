ALTER TABLE "ingredients" ADD COLUMN "default_buy_size" numeric(14, 6);--> statement-breakpoint
ALTER TABLE "ingredients" ADD COLUMN "default_buy_unit" text;--> statement-breakpoint
ALTER TABLE "shopping_items" ADD COLUMN "buy_on" date;