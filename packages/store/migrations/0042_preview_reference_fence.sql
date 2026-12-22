-- Resolved preview inputs not already covered by migration 0033.
CREATE TRIGGER view_read_source_message_bodies_i AFTER INSERT ON source_message_bodies
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_source_message_bodies_d AFTER DELETE ON source_message_bodies
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_source_message_bodies_u AFTER UPDATE ON source_message_bodies
WHEN OLD.message_id IS NOT NEW.message_id
  OR OLD.markdown IS NOT NEW.markdown
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_source_emoji_i AFTER INSERT ON source_emoji
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_source_emoji_d AFTER DELETE ON source_emoji
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_source_emoji_u AFTER UPDATE ON source_emoji
WHEN OLD.id IS NOT NEW.id
  OR OLD.shortcode IS NOT NEW.shortcode
  OR OLD.source_id IS NOT NEW.source_id
  OR OLD.workspace_id IS NOT NEW.workspace_id
  OR OLD.place_identifier IS NOT NEW.place_identifier
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_source_accounts_i AFTER INSERT ON source_accounts
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_source_accounts_d AFTER DELETE ON source_accounts
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_source_accounts_u AFTER UPDATE ON source_accounts
WHEN OLD.id IS NOT NEW.id
  OR OLD.source_id IS NOT NEW.source_id
  OR OLD.identifier IS NOT NEW.identifier
  OR OLD.name IS NOT NEW.name
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_source_account_access_i AFTER INSERT ON source_account_access
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_source_account_access_d AFTER DELETE ON source_account_access
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_source_account_access_u AFTER UPDATE ON source_account_access
WHEN OLD.account_id IS NOT NEW.account_id
  OR OLD.viewer IS NOT NEW.viewer
  OR OLD.visible IS NOT NEW.visible
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_participant_binding_access_i AFTER INSERT ON participant_binding_access
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_participant_binding_access_d AFTER DELETE ON participant_binding_access
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_participant_binding_access_u AFTER UPDATE ON participant_binding_access
WHEN OLD.source_id IS NOT NEW.source_id
  OR OLD.visible IS NOT NEW.visible
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_material_source_gate_i AFTER INSERT ON material_source_gate
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_material_source_gate_d AFTER DELETE ON material_source_gate
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_material_source_gate_u AFTER UPDATE ON material_source_gate
WHEN OLD.source_id IS NOT NEW.source_id
  OR OLD.held IS NOT NEW.held
  OR OLD.generation IS NOT NEW.generation
  OR OLD.valid_from_ms IS NOT NEW.valid_from_ms
  OR OLD.monotonic_from_ms IS NOT NEW.monotonic_from_ms
  OR OLD.valid_until_ms IS NOT NEW.valid_until_ms
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE INDEX material_state_visibility ON material_state (visibility_ref);
--> statement-breakpoint
-- Reference-only anchors were added after the original place update trigger.
CREATE TRIGGER view_read_source_places_reference_u
AFTER UPDATE OF reference_only ON source_places
WHEN OLD.reference_only IS NOT NEW.reference_only
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
