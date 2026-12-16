-- Comment threads point at a note or a task by id with no foreign key (two targets, V3 feature 06). When the note or the task is
-- deleted for good, by any path (Trash, Empty Trash, a cascade from a project or an account), its threads go with it. The same
-- idea as the note_links triggers in 0008. Trash (a soft delete) keeps them: reads join to the live item.
CREATE OR REPLACE FUNCTION delete_comment_threads_of_note() RETURNS trigger AS $$
BEGIN
  DELETE FROM comment_threads WHERE target_type = 'NOTE' AND target_id = OLD.id;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER notes_delete_comment_threads AFTER DELETE ON notes
  FOR EACH ROW EXECUTE FUNCTION delete_comment_threads_of_note();--> statement-breakpoint
CREATE OR REPLACE FUNCTION delete_comment_threads_of_task() RETURNS trigger AS $$
BEGIN
  DELETE FROM comment_threads WHERE target_type = 'TASK' AND target_id = OLD.id;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER tasks_delete_comment_threads AFTER DELETE ON tasks
  FOR EACH ROW EXECUTE FUNCTION delete_comment_threads_of_task();
