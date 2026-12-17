ALTER TYPE "public"."ai_feature" ADD VALUE 'AGENT_RUN';--> statement-breakpoint
CREATE TABLE "agent_effects" (
	"key" text PRIMARY KEY NOT NULL,
	"run_id" uuid NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_plans" (
	"id" uuid PRIMARY KEY NOT NULL,
	"run_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"operations" jsonb NOT NULL,
	"approval_id" uuid,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"auto_approved" boolean DEFAULT false NOT NULL,
	"applied_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_plans_status" CHECK ("agent_plans"."status" in ('PENDING', 'APPLYING', 'APPLIED', 'REJECTED', 'CANCELLED', 'EXPIRED', 'FAILED'))
);
--> statement-breakpoint
CREATE TABLE "agent_runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"goal" text NOT NULL,
	"status" text DEFAULT 'PLANNING' NOT NULL,
	"origin" text DEFAULT 'APP' NOT NULL,
	"token_id" uuid,
	"client_name" text,
	"error_code" text,
	"model" text,
	"prompt_version" text,
	"correlation_id" uuid NOT NULL,
	"scope" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"step_count" integer DEFAULT 0 NOT NULL,
	"answer" text,
	"cancel_requested_at" timestamp with time zone,
	"started_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_runs_status" CHECK ("agent_runs"."status" in ('PLANNING', 'RUNNING', 'WAITING_APPROVAL', 'COMPLETED', 'FAILED', 'CANCELLED')),
	CONSTRAINT "agent_runs_origin" CHECK ("agent_runs"."origin" in ('APP', 'MCP')),
	CONSTRAINT "agent_runs_goal_length" CHECK (char_length("agent_runs"."goal") between 1 and 1000),
	CONSTRAINT "agent_runs_answer_length" CHECK ("agent_runs"."answer" is null or char_length("agent_runs"."answer") <= 4000)
);
--> statement-breakpoint
CREATE TABLE "agent_steps" (
	"run_id" uuid NOT NULL,
	"idx" integer NOT NULL,
	"kind" text NOT NULL,
	"tool_name" text,
	"status" text DEFAULT 'OK' NOT NULL,
	"summary" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error_code" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	CONSTRAINT "agent_steps_run_id_idx_pk" PRIMARY KEY("run_id","idx"),
	CONSTRAINT "agent_steps_kind" CHECK ("agent_steps"."kind" in ('TOOL', 'STAGE', 'APPLY', 'NOTE')),
	CONSTRAINT "agent_steps_status" CHECK ("agent_steps"."status" in ('OK', 'FAILED', 'SKIPPED'))
);
--> statement-breakpoint
CREATE TABLE "mcp_tokens" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"token_hash" text NOT NULL,
	"prefix" text NOT NULL,
	"scopes" text[] NOT NULL,
	"last_used_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mcp_tokens_name_length" CHECK (char_length("mcp_tokens"."name") between 1 and 60)
);
--> statement-breakpoint
ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_source";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_kind";--> statement-breakpoint
ALTER TABLE "user_preferences" ADD COLUMN "agent_enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "user_preferences" ADD COLUMN "agent_auto_reversible" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "user_preferences" ADD COLUMN "mcp_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_effects" ADD CONSTRAINT "agent_effects_run_id_agent_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."agent_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_plans" ADD CONSTRAINT "agent_plans_run_id_agent_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."agent_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_plans" ADD CONSTRAINT "agent_plans_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_steps" ADD CONSTRAINT "agent_steps_run_id_agent_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."agent_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_tokens" ADD CONSTRAINT "mcp_tokens_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_effects_run_idx" ON "agent_effects" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "agent_plans_run_idx" ON "agent_plans" USING btree ("run_id");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_plans_approval_idx" ON "agent_plans" USING btree ("approval_id");--> statement-breakpoint
CREATE INDEX "agent_runs_user_created_idx" ON "agent_runs" USING btree ("user_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "agent_runs_token_idx" ON "agent_runs" USING btree ("token_id","ended_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "mcp_tokens_hash_idx" ON "mcp_tokens" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "mcp_tokens_user_idx" ON "mcp_tokens" USING btree ("user_id","created_at" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_source" CHECK ("audit_log"."source" in ('ASSISTANT', 'WEEKLY_REVIEW', 'VOICE', 'CANVAS', 'SHARING', 'AUTOMATION', 'AGENT', 'MCP'));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_kind" CHECK ("notifications"."kind" in ('COMMENT_MENTION', 'COMMENT_REPLY', 'COMMENT_ON_YOUR_ITEM', 'SHARE_INVITE', 'SHARE_ROLE_CHANGED', 'SHARE_REMOVED', 'AUTOMATION_NOTIFY', 'AUTOMATION_APPROVAL', 'AUTOMATION_DISABLED', 'AGENT_APPROVAL', 'AGENT_FAILED'));--> statement-breakpoint
INSERT INTO "job_schedules" ("name", "cron", "type", "payload", "queue", "enabled", "next_run_at") VALUES
	('agent.prune', 'daily 03:30 UTC', 'agent.prune', '{}'::jsonb, 'default', true, now())
ON CONFLICT ("name") DO NOTHING;
