ALTER TYPE "public"."ai_feature" ADD VALUE 'MEMORY_SUGGEST';--> statement-breakpoint
CREATE TABLE "memory_items" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"category" text NOT NULL,
	"text" text NOT NULL,
	"approval_state" text DEFAULT 'APPROVED' NOT NULL,
	"origin" text DEFAULT 'MANUAL' NOT NULL,
	"confidence" real,
	"quality" jsonb,
	"enabled" boolean DEFAULT true NOT NULL,
	"last_used_at" timestamp with time zone,
	"use_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "memory_items_category" CHECK ("memory_items"."category" in ('WORK_STYLE', 'PROJECTS', 'PEOPLE', 'PREFERENCES', 'ROUTINES', 'OTHER')),
	CONSTRAINT "memory_items_state" CHECK ("memory_items"."approval_state" in ('SUGGESTED', 'APPROVED')),
	CONSTRAINT "memory_items_origin" CHECK ("memory_items"."origin" in ('MANUAL', 'CHAT', 'SUGGESTION')),
	CONSTRAINT "memory_items_text_length" CHECK (char_length("memory_items"."text") between 1 and 300),
	CONSTRAINT "memory_items_confidence" CHECK ("memory_items"."confidence" is null or ("memory_items"."confidence" >= 0 and "memory_items"."confidence" <= 1))
);
--> statement-breakpoint
CREATE TABLE "memory_preferences" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"memory_enabled" boolean DEFAULT false NOT NULL,
	"categories_enabled" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"suggestions_enabled" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "memory_sources" (
	"id" uuid PRIMARY KEY NOT NULL,
	"memory_id" uuid NOT NULL,
	"source_type" text NOT NULL,
	"source_id" uuid,
	"source_title" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "memory_sources_type" CHECK ("memory_sources"."source_type" in ('NOTE', 'TASK', 'PROJECT', 'CHAT', 'MANUAL')),
	CONSTRAINT "memory_sources_title_length" CHECK ("memory_sources"."source_title" is null or char_length("memory_sources"."source_title") <= 120)
);
--> statement-breakpoint
ALTER TABLE "memory_items" ADD CONSTRAINT "memory_items_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_preferences" ADD CONSTRAINT "memory_preferences_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_sources" ADD CONSTRAINT "memory_sources_memory_id_memory_items_id_fk" FOREIGN KEY ("memory_id") REFERENCES "public"."memory_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "memory_items_user_state_category_idx" ON "memory_items" USING btree ("user_id","approval_state","category");--> statement-breakpoint
CREATE UNIQUE INDEX "memory_items_user_category_text_idx" ON "memory_items" USING btree ("user_id","category",lower("text"));--> statement-breakpoint
CREATE INDEX "memory_sources_memory_idx" ON "memory_sources" USING btree ("memory_id");