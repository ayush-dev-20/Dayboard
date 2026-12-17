CREATE TABLE "domain_events" (
	"seq" bigserial PRIMARY KEY NOT NULL,
	"id" uuid NOT NULL,
	"type" text NOT NULL,
	"schema_version" smallint NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"owner_id" uuid NOT NULL,
	"actor_id" uuid,
	"source" text NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" uuid NOT NULL,
	"payload" jsonb NOT NULL,
	"correlation_id" uuid NOT NULL,
	"causation_id" uuid,
	"depth" smallint DEFAULT 0 NOT NULL,
	"tx_id" "xid8" DEFAULT pg_current_xact_id() NOT NULL,
	CONSTRAINT "domain_events_id_unique" UNIQUE("id"),
	CONSTRAINT "domain_events_depth" CHECK ("domain_events"."depth" >= 0)
);
--> statement-breakpoint
CREATE TABLE "event_cursors" (
	"name" text PRIMARY KEY NOT NULL,
	"last_tx_id" "xid8" DEFAULT '0'::xid8 NOT NULL,
	"last_seq" bigint DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "event_deliveries" (
	"event_id" uuid NOT NULL,
	"consumer" text NOT NULL,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_error_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"done_at" timestamp with time zone,
	CONSTRAINT "event_deliveries_event_id_consumer_pk" PRIMARY KEY("event_id","consumer"),
	CONSTRAINT "event_deliveries_status" CHECK ("event_deliveries"."status" in ('PENDING', 'RUNNING', 'DONE', 'FAILED', 'DEAD', 'SKIPPED')),
	CONSTRAINT "event_deliveries_attempts" CHECK ("event_deliveries"."attempts" >= 0)
);
--> statement-breakpoint
ALTER TABLE "domain_events" ADD CONSTRAINT "domain_events_owner_id_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "domain_events" ADD CONSTRAINT "domain_events_actor_id_user_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_deliveries" ADD CONSTRAINT "event_deliveries_event_id_domain_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."domain_events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "domain_events_owner_type_idx" ON "domain_events" USING btree ("owner_id","type","occurred_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "domain_events_entity_idx" ON "domain_events" USING btree ("entity_type","entity_id","seq");--> statement-breakpoint
CREATE INDEX "domain_events_dispatch_idx" ON "domain_events" USING btree ("tx_id","seq");--> statement-breakpoint
CREATE INDEX "event_deliveries_due_idx" ON "event_deliveries" USING btree ("status","next_attempt_at");--> statement-breakpoint
-- The log is append-only (V3 feature 07 §2). Three things may still touch a row: a foreign key setting actor_id to NULL when
-- that account is deleted, a foreign-key cascade deleting an account's own events (a nested trigger), and prune_domain_events()
-- below, which raises a flag for the length of its own transaction. Everything else is refused, whoever asks.
CREATE OR REPLACE FUNCTION domain_events_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.actor_id IS NOT NULL AND NEW.actor_id IS NULL
       AND (to_jsonb(NEW) - 'actor_id') = (to_jsonb(OLD) - 'actor_id') THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'domain_events is append-only' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF pg_trigger_depth() > 1 OR current_setting('dayboard.event_prune', true) = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'domain_events is append-only' USING ERRCODE = 'integrity_constraint_violation';
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER domain_events_append_only BEFORE UPDATE OR DELETE ON domain_events
  FOR EACH ROW EXECUTE FUNCTION domain_events_guard();--> statement-breakpoint
CREATE OR REPLACE FUNCTION prune_domain_events(retention_days integer) RETURNS integer AS $$
DECLARE removed integer;
BEGIN
  IF retention_days < 1 THEN
    RAISE EXCEPTION 'retention_days must be at least 1';
  END IF;
  PERFORM set_config('dayboard.event_prune', 'on', true);
  DELETE FROM domain_events WHERE occurred_at < now() - make_interval(days => retention_days);
  GET DIAGNOSTICS removed = ROW_COUNT;
  PERFORM set_config('dayboard.event_prune', 'off', true);
  RETURN removed;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
INSERT INTO "event_cursors" ("name") VALUES ('dispatch') ON CONFLICT ("name") DO NOTHING;--> statement-breakpoint
INSERT INTO "job_schedules" ("name", "cron", "type", "payload", "queue", "enabled", "next_run_at") VALUES
	('events.process', 'every 15s', 'events.process', '{}'::jsonb, 'default', true, now()),
	('events.prune', 'daily 03:30 UTC', 'events.prune', '{}'::jsonb, 'default', true, now())
ON CONFLICT ("name") DO NOTHING;
