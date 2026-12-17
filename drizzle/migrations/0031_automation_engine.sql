CREATE TABLE "approval_requests" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"requester_type" text NOT NULL,
	"requester_id" uuid NOT NULL,
	"step_ref" text NOT NULL,
	"risk_class" text NOT NULL,
	"summary" text NOT NULL,
	"items" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"input_hash" text NOT NULL,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"decided_at" timestamp with time zone,
	"expires_at" timestamp with time zone DEFAULT now() + interval '7 days' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "approval_requests_requester" CHECK ("approval_requests"."requester_type" in ('AUTOMATION', 'AGENT')),
	CONSTRAINT "approval_requests_risk" CHECK ("approval_requests"."risk_class" in ('READ_ONLY', 'LOCAL_REVERSIBLE', 'LOCAL_DESTRUCTIVE')),
	CONSTRAINT "approval_requests_status" CHECK ("approval_requests"."status" in ('PENDING', 'APPROVED', 'REJECTED', 'EXPIRED')),
	CONSTRAINT "approval_requests_summary_length" CHECK (char_length("approval_requests"."summary") between 1 and 200)
);
--> statement-breakpoint
CREATE TABLE "automation_effects" (
	"key" text PRIMARY KEY NOT NULL,
	"run_id" uuid NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "automation_run_steps" (
	"run_id" uuid NOT NULL,
	"idx" integer NOT NULL,
	"kind" text NOT NULL,
	"type" text NOT NULL,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"result" jsonb,
	"error_code" text,
	"started_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	CONSTRAINT "automation_run_steps_run_id_idx_pk" PRIMARY KEY("run_id","idx"),
	CONSTRAINT "automation_run_steps_kind" CHECK ("automation_run_steps"."kind" in ('CONDITION', 'ACTION')),
	CONSTRAINT "automation_run_steps_status" CHECK ("automation_run_steps"."status" in ('PENDING', 'OK', 'SKIPPED', 'FAILED', 'WAITING_APPROVAL'))
);
--> statement-breakpoint
CREATE TABLE "automation_runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"automation_id" uuid NOT NULL,
	"automation_version" integer NOT NULL,
	"user_id" uuid NOT NULL,
	"event_id" uuid,
	"correlation_id" uuid NOT NULL,
	"subject_type" text,
	"subject_id" uuid,
	"definition" jsonb NOT NULL,
	"status" text DEFAULT 'QUEUED' NOT NULL,
	"skip_reason" text,
	"error_code" text,
	"retry_count" integer DEFAULT 0 NOT NULL,
	"depth" integer DEFAULT 0 NOT NULL,
	"causation_id" uuid,
	"schedule_window" text,
	"summary" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	CONSTRAINT "automation_runs_status" CHECK ("automation_runs"."status" in ('QUEUED', 'RUNNING', 'WAITING_APPROVAL', 'SUCCEEDED', 'FAILED', 'SKIPPED', 'CANCELLED')),
	CONSTRAINT "automation_runs_summary_length" CHECK ("automation_runs"."summary" is null or char_length("automation_runs"."summary") <= 200)
);
--> statement-breakpoint
CREATE TABLE "automations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"previewed_version" integer,
	"trigger" jsonb NOT NULL,
	"conditions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"actions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"disabled_reason" text,
	"consecutive_failures" integer DEFAULT 0 NOT NULL,
	"next_run_at" timestamp with time zone,
	"last_run_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "automations_name_length" CHECK (char_length("automations"."name") between 1 and 120),
	CONSTRAINT "automations_disabled_reason" CHECK ("automations"."disabled_reason" is null or "automations"."disabled_reason" in ('USER', 'RATE_CAP', 'REPEATED_FAILURE', 'INVALID'))
);
--> statement-breakpoint
ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_source";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_kind";--> statement-breakpoint
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_effects" ADD CONSTRAINT "automation_effects_run_id_automation_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."automation_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_run_steps" ADD CONSTRAINT "automation_run_steps_run_id_automation_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."automation_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_runs" ADD CONSTRAINT "automation_runs_automation_id_automations_id_fk" FOREIGN KEY ("automation_id") REFERENCES "public"."automations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_runs" ADD CONSTRAINT "automation_runs_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automations" ADD CONSTRAINT "automations_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "approval_requests_user_status_idx" ON "approval_requests" USING btree ("user_id","status","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "approval_requests_step_idx" ON "approval_requests" USING btree ("requester_type","requester_id","step_ref","input_hash");--> statement-breakpoint
CREATE INDEX "automation_effects_run_idx" ON "automation_effects" USING btree ("run_id");--> statement-breakpoint
CREATE UNIQUE INDEX "automation_runs_event_idx" ON "automation_runs" USING btree ("automation_id","event_id") WHERE "automation_runs"."event_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "automation_runs_window_idx" ON "automation_runs" USING btree ("automation_id","schedule_window") WHERE "automation_runs"."schedule_window" is not null;--> statement-breakpoint
CREATE INDEX "automation_runs_user_created_idx" ON "automation_runs" USING btree ("user_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "automation_runs_automation_idx" ON "automation_runs" USING btree ("automation_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "automations_user_idx" ON "automations" USING btree ("user_id","deleted_at");--> statement-breakpoint
CREATE INDEX "automations_schedule_idx" ON "automations" USING btree ("next_run_at") WHERE "automations"."enabled" and "automations"."next_run_at" is not null and "automations"."deleted_at" is null;--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_source" CHECK ("audit_log"."source" in ('ASSISTANT', 'WEEKLY_REVIEW', 'VOICE', 'CANVAS', 'SHARING', 'AUTOMATION'));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_kind" CHECK ("notifications"."kind" in ('COMMENT_MENTION', 'COMMENT_REPLY', 'COMMENT_ON_YOUR_ITEM', 'SHARE_INVITE', 'SHARE_ROLE_CHANGED', 'SHARE_REMOVED', 'AUTOMATION_NOTIFY', 'AUTOMATION_APPROVAL', 'AUTOMATION_DISABLED'));--> statement-breakpoint
INSERT INTO "job_schedules" ("name", "cron", "type", "payload", "queue", "enabled", "next_run_at") VALUES
	('automation.scan', 'every 60s', 'automation.scan', '{}'::jsonb, 'default', true, now())
ON CONFLICT ("name") DO NOTHING;
