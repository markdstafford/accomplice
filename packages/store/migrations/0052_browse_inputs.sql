CREATE TABLE `browse_input_changes` (
	`slot` integer PRIMARY KEY NOT NULL,
	`sequence` integer NOT NULL,
	`kind` text NOT NULL,
	`key` text NOT NULL,
	CONSTRAINT "browse_input_slot" CHECK("browse_input_changes"."sequence" > 0 AND "browse_input_changes"."slot" = "browse_input_changes"."sequence" % 8192)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `browse_input_sequence` ON `browse_input_changes` (`sequence`);--> statement-breakpoint
CREATE TABLE `browse_input_revision` (
	`id` integer PRIMARY KEY NOT NULL,
	`revision` integer NOT NULL,
	CONSTRAINT "browse_input_singleton" CHECK("browse_input_revision"."id" = 1),
	CONSTRAINT "browse_input_monotonic" CHECK(typeof("browse_input_revision"."revision") = 'integer' AND "browse_input_revision"."revision" >= 0)
);

--> statement-breakpoint
-- Commit these keys with their inputs. They never enter the public change log.
INSERT INTO browse_input_revision(id, revision) VALUES (1, 0);
--> statement-breakpoint
CREATE TRIGGER browse_inputs_conversation_projected_rows_insert
AFTER INSERT ON conversation_projected_rows
BEGIN
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1;
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'row', json_array(NEW.viewer, NEW.address) FROM browse_input_revision WHERE id = 1
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
END;
--> statement-breakpoint
CREATE TRIGGER browse_inputs_conversation_projected_rows_delete
AFTER DELETE ON conversation_projected_rows
BEGIN
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1;
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'row', json_array(OLD.viewer, OLD.address) FROM browse_input_revision WHERE id = 1
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
END;
--> statement-breakpoint
CREATE TRIGGER browse_inputs_conversation_projected_rows_update
AFTER UPDATE OF viewer, address, explanations ON conversation_projected_rows
WHEN OLD.viewer IS NOT NEW.viewer
  OR OLD.address IS NOT NEW.address
  OR OLD.explanations IS NOT NEW.explanations
BEGIN
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1;
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'row', json_array(NEW.viewer, NEW.address) FROM browse_input_revision WHERE id = 1
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1 AND (OLD.viewer IS NOT NEW.viewer OR OLD.address IS NOT NEW.address);
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'row', json_array(OLD.viewer, OLD.address) FROM browse_input_revision WHERE id = 1 AND (OLD.viewer IS NOT NEW.viewer OR OLD.address IS NOT NEW.address)
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
END;
--> statement-breakpoint
CREATE TRIGGER browse_inputs_conversation_projected_members_insert
AFTER INSERT ON conversation_projected_members
BEGIN
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1;
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'member', json_array(NEW.viewer, NEW.address, NEW.message_id) FROM browse_input_revision WHERE id = 1
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
END;
--> statement-breakpoint
CREATE TRIGGER browse_inputs_conversation_projected_members_delete
AFTER DELETE ON conversation_projected_members
BEGIN
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1;
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'member', json_array(OLD.viewer, OLD.address, OLD.message_id) FROM browse_input_revision WHERE id = 1
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
END;
--> statement-breakpoint
CREATE TRIGGER browse_inputs_conversation_projected_members_update
AFTER UPDATE OF viewer, address, message_id ON conversation_projected_members
WHEN OLD.viewer IS NOT NEW.viewer
  OR OLD.address IS NOT NEW.address
  OR OLD.message_id IS NOT NEW.message_id
BEGIN
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1;
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'member', json_array(NEW.viewer, NEW.address, NEW.message_id) FROM browse_input_revision WHERE id = 1
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1 AND (OLD.viewer IS NOT NEW.viewer OR OLD.address IS NOT NEW.address OR OLD.message_id IS NOT NEW.message_id);
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'member', json_array(OLD.viewer, OLD.address, OLD.message_id) FROM browse_input_revision WHERE id = 1 AND (OLD.viewer IS NOT NEW.viewer OR OLD.address IS NOT NEW.address OR OLD.message_id IS NOT NEW.message_id)
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
END;
--> statement-breakpoint
CREATE TRIGGER browse_inputs_view_membership_insert
AFTER INSERT ON view_membership
BEGIN
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1;
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'membership', json_array(NEW.view_id, NEW.item_kind, NEW.item_id) FROM browse_input_revision WHERE id = 1
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
END;
--> statement-breakpoint
CREATE TRIGGER browse_inputs_view_membership_delete
AFTER DELETE ON view_membership
BEGIN
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1;
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'membership', json_array(OLD.view_id, OLD.item_kind, OLD.item_id) FROM browse_input_revision WHERE id = 1
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
END;
--> statement-breakpoint
CREATE TRIGGER browse_inputs_view_membership_update
AFTER UPDATE OF view_id, item_kind, item_id, unread ON view_membership
WHEN OLD.view_id IS NOT NEW.view_id
  OR OLD.item_kind IS NOT NEW.item_kind
  OR OLD.item_id IS NOT NEW.item_id
  OR OLD.unread IS NOT NEW.unread
BEGIN
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1;
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'membership', json_array(NEW.view_id, NEW.item_kind, NEW.item_id) FROM browse_input_revision WHERE id = 1
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1 AND (OLD.view_id IS NOT NEW.view_id OR OLD.item_kind IS NOT NEW.item_kind OR OLD.item_id IS NOT NEW.item_id);
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'membership', json_array(OLD.view_id, OLD.item_kind, OLD.item_id) FROM browse_input_revision WHERE id = 1 AND (OLD.view_id IS NOT NEW.view_id OR OLD.item_kind IS NOT NEW.item_kind OR OLD.item_id IS NOT NEW.item_id)
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
END;
--> statement-breakpoint
CREATE TRIGGER browse_inputs_source_places_insert
AFTER INSERT ON source_places
BEGIN
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1;
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'place', json_array(NEW.id) FROM browse_input_revision WHERE id = 1
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
END;
--> statement-breakpoint
CREATE TRIGGER browse_inputs_source_places_delete
AFTER DELETE ON source_places
BEGIN
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1;
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'place', json_array(OLD.id) FROM browse_input_revision WHERE id = 1
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
END;
--> statement-breakpoint
CREATE TRIGGER browse_inputs_source_places_update
AFTER UPDATE OF id, source_id, identifier, type, removed, reference_only ON source_places
WHEN OLD.id IS NOT NEW.id
  OR OLD.source_id IS NOT NEW.source_id
  OR OLD.identifier IS NOT NEW.identifier
  OR OLD.type IS NOT NEW.type
  OR OLD.removed IS NOT NEW.removed
  OR OLD.reference_only IS NOT NEW.reference_only
BEGIN
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1;
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'place', json_array(NEW.id) FROM browse_input_revision WHERE id = 1
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1 AND (OLD.id IS NOT NEW.id);
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'place', json_array(OLD.id) FROM browse_input_revision WHERE id = 1 AND (OLD.id IS NOT NEW.id)
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
END;
--> statement-breakpoint
CREATE TRIGGER browse_inputs_source_place_access_insert
AFTER INSERT ON source_place_access
BEGIN
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1;
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'grant', json_array(NEW.source_id, NEW.viewer, NEW.place) FROM browse_input_revision WHERE id = 1
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
END;
--> statement-breakpoint
CREATE TRIGGER browse_inputs_source_place_access_delete
AFTER DELETE ON source_place_access
BEGIN
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1;
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'grant', json_array(OLD.source_id, OLD.viewer, OLD.place) FROM browse_input_revision WHERE id = 1
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
END;
--> statement-breakpoint
CREATE TRIGGER browse_inputs_source_place_access_update
AFTER UPDATE OF source_id, viewer, place, visible, epoch ON source_place_access
WHEN OLD.source_id IS NOT NEW.source_id
  OR OLD.viewer IS NOT NEW.viewer
  OR OLD.place IS NOT NEW.place
  OR OLD.visible IS NOT NEW.visible
  OR OLD.epoch IS NOT NEW.epoch
BEGIN
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1;
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'grant', json_array(NEW.source_id, NEW.viewer, NEW.place) FROM browse_input_revision WHERE id = 1
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1 AND (OLD.source_id IS NOT NEW.source_id OR OLD.viewer IS NOT NEW.viewer OR OLD.place IS NOT NEW.place);
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'grant', json_array(OLD.source_id, OLD.viewer, OLD.place) FROM browse_input_revision WHERE id = 1 AND (OLD.source_id IS NOT NEW.source_id OR OLD.viewer IS NOT NEW.viewer OR OLD.place IS NOT NEW.place)
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
END;
--> statement-breakpoint
CREATE TRIGGER browse_inputs_source_messages_insert
AFTER INSERT ON source_messages
BEGIN
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1;
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'message', json_array(NEW.id) FROM browse_input_revision WHERE id = 1
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
END;
--> statement-breakpoint
CREATE TRIGGER browse_inputs_source_messages_delete
AFTER DELETE ON source_messages
BEGIN
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1;
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'message', json_array(OLD.id) FROM browse_input_revision WHERE id = 1
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
END;
--> statement-breakpoint
CREATE TRIGGER browse_inputs_source_messages_update
AFTER UPDATE OF id, source_id, place_id, deleted, material_version ON source_messages
WHEN OLD.id IS NOT NEW.id
  OR OLD.source_id IS NOT NEW.source_id
  OR OLD.place_id IS NOT NEW.place_id
  OR OLD.deleted IS NOT NEW.deleted
  OR OLD.material_version IS NOT NEW.material_version
BEGIN
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1;
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'message', json_array(NEW.id) FROM browse_input_revision WHERE id = 1
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1 AND (OLD.id IS NOT NEW.id);
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'message', json_array(OLD.id) FROM browse_input_revision WHERE id = 1 AND (OLD.id IS NOT NEW.id)
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
END;
--> statement-breakpoint
CREATE TRIGGER browse_inputs_source_accounts_insert
AFTER INSERT ON source_accounts
BEGIN
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1;
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'account', json_array(NEW.id) FROM browse_input_revision WHERE id = 1
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
END;
--> statement-breakpoint
CREATE TRIGGER browse_inputs_source_accounts_delete
AFTER DELETE ON source_accounts
BEGIN
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1;
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'account', json_array(OLD.id) FROM browse_input_revision WHERE id = 1
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
END;
--> statement-breakpoint
CREATE TRIGGER browse_inputs_source_accounts_update
AFTER UPDATE OF id, source_id ON source_accounts
WHEN OLD.id IS NOT NEW.id
  OR OLD.source_id IS NOT NEW.source_id
BEGIN
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1;
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'account', json_array(NEW.id) FROM browse_input_revision WHERE id = 1
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1 AND (OLD.id IS NOT NEW.id);
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'account', json_array(OLD.id) FROM browse_input_revision WHERE id = 1 AND (OLD.id IS NOT NEW.id)
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
END;
--> statement-breakpoint
CREATE TRIGGER browse_inputs_source_account_access_insert
AFTER INSERT ON source_account_access
BEGIN
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1;
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'account-grant', json_array(NEW.account_id, NEW.viewer) FROM browse_input_revision WHERE id = 1
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
END;
--> statement-breakpoint
CREATE TRIGGER browse_inputs_source_account_access_delete
AFTER DELETE ON source_account_access
BEGIN
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1;
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'account-grant', json_array(OLD.account_id, OLD.viewer) FROM browse_input_revision WHERE id = 1
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
END;
--> statement-breakpoint
CREATE TRIGGER browse_inputs_source_account_access_update
AFTER UPDATE OF account_id, viewer, visible ON source_account_access
WHEN OLD.account_id IS NOT NEW.account_id
  OR OLD.viewer IS NOT NEW.viewer
  OR OLD.visible IS NOT NEW.visible
BEGIN
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1;
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'account-grant', json_array(NEW.account_id, NEW.viewer) FROM browse_input_revision WHERE id = 1
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1 AND (OLD.account_id IS NOT NEW.account_id OR OLD.viewer IS NOT NEW.viewer);
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'account-grant', json_array(OLD.account_id, OLD.viewer) FROM browse_input_revision WHERE id = 1 AND (OLD.account_id IS NOT NEW.account_id OR OLD.viewer IS NOT NEW.viewer)
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
END;
--> statement-breakpoint
CREATE TRIGGER browse_inputs_source_evidence_insert
AFTER INSERT ON source_evidence
BEGIN
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1;
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'evidence', json_array(NEW.id) FROM browse_input_revision WHERE id = 1
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
END;
--> statement-breakpoint
CREATE TRIGGER browse_inputs_source_evidence_delete
AFTER DELETE ON source_evidence
BEGIN
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1;
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'evidence', json_array(OLD.id) FROM browse_input_revision WHERE id = 1
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
END;
--> statement-breakpoint
CREATE TRIGGER browse_inputs_source_evidence_update
AFTER UPDATE OF id, source_id, visibility, current, assertion ON source_evidence
WHEN OLD.id IS NOT NEW.id
  OR OLD.source_id IS NOT NEW.source_id
  OR OLD.visibility IS NOT NEW.visibility
  OR OLD.current IS NOT NEW.current
  OR CASE WHEN json_valid(OLD.assertion) THEN json_extract(OLD.assertion, '$.value.kind') ELSE OLD.assertion END IS NOT CASE WHEN json_valid(NEW.assertion) THEN json_extract(NEW.assertion, '$.value.kind') ELSE NEW.assertion END
  OR CASE WHEN json_valid(OLD.assertion) THEN json_extract(OLD.assertion, '$.state') ELSE OLD.assertion END IS NOT CASE WHEN json_valid(NEW.assertion) THEN json_extract(NEW.assertion, '$.state') ELSE NEW.assertion END
BEGIN
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1;
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'evidence', json_array(NEW.id) FROM browse_input_revision WHERE id = 1
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1 AND (OLD.id IS NOT NEW.id);
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'evidence', json_array(OLD.id) FROM browse_input_revision WHERE id = 1 AND (OLD.id IS NOT NEW.id)
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
END;
--> statement-breakpoint
CREATE TRIGGER browse_inputs_material_state_insert
AFTER INSERT ON material_state
BEGIN
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1;
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'material', json_array(NEW.material_ref) FROM browse_input_revision WHERE id = 1
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
END;
--> statement-breakpoint
CREATE TRIGGER browse_inputs_material_state_delete
AFTER DELETE ON material_state
BEGIN
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1;
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'material', json_array(OLD.material_ref) FROM browse_input_revision WHERE id = 1
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
END;
--> statement-breakpoint
CREATE TRIGGER browse_inputs_material_state_update
AFTER UPDATE OF material_ref, accessible, deleted, current_version, access_epoch, visibility_ref ON material_state
WHEN OLD.material_ref IS NOT NEW.material_ref
  OR OLD.accessible IS NOT NEW.accessible
  OR OLD.deleted IS NOT NEW.deleted
  OR (substr(NEW.material_ref,1,9) <> 'property:' AND OLD.current_version IS NOT NEW.current_version)
  OR OLD.access_epoch IS NOT NEW.access_epoch
  OR OLD.visibility_ref IS NOT NEW.visibility_ref
BEGIN
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1;
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'material', json_array(NEW.material_ref) FROM browse_input_revision WHERE id = 1
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1 AND (OLD.material_ref IS NOT NEW.material_ref);
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'material', json_array(OLD.material_ref) FROM browse_input_revision WHERE id = 1 AND (OLD.material_ref IS NOT NEW.material_ref)
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
END;
--> statement-breakpoint
CREATE TRIGGER browse_inputs_sources_insert
AFTER INSERT ON sources
BEGIN
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1;
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'global', json_array() FROM browse_input_revision WHERE id = 1
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
END;
--> statement-breakpoint
CREATE TRIGGER browse_inputs_sources_delete
AFTER DELETE ON sources
BEGIN
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1;
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'global', json_array() FROM browse_input_revision WHERE id = 1
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
END;
--> statement-breakpoint
CREATE TRIGGER browse_inputs_sources_update
AFTER UPDATE OF id, status ON sources
WHEN OLD.id IS NOT NEW.id
  OR OLD.status IS NOT NEW.status
BEGIN
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1;
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'global', json_array() FROM browse_input_revision WHERE id = 1
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
END;
--> statement-breakpoint
CREATE TRIGGER browse_inputs_slack_connections_insert
AFTER INSERT ON slack_connections
BEGIN
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1;
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'global', json_array() FROM browse_input_revision WHERE id = 1
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
END;
--> statement-breakpoint
CREATE TRIGGER browse_inputs_slack_connections_delete
AFTER DELETE ON slack_connections
BEGIN
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1;
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'global', json_array() FROM browse_input_revision WHERE id = 1
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
END;
--> statement-breakpoint
CREATE TRIGGER browse_inputs_slack_connections_update
AFTER UPDATE OF source_id, workspace_id, slack_user_id, app_id, user_secret_ref, app_secret_ref ON slack_connections
WHEN OLD.source_id IS NOT NEW.source_id
  OR OLD.workspace_id IS NOT NEW.workspace_id
  OR OLD.slack_user_id IS NOT NEW.slack_user_id
  OR OLD.app_id IS NOT NEW.app_id
  OR OLD.user_secret_ref IS NOT NEW.user_secret_ref
  OR OLD.app_secret_ref IS NOT NEW.app_secret_ref
BEGIN
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1;
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'global', json_array() FROM browse_input_revision WHERE id = 1
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
END;
--> statement-breakpoint
CREATE TRIGGER browse_inputs_source_health_insert
AFTER INSERT ON source_health
BEGIN
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1;
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'global', json_array() FROM browse_input_revision WHERE id = 1
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
END;
--> statement-breakpoint
CREATE TRIGGER browse_inputs_source_health_delete
AFTER DELETE ON source_health
BEGIN
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1;
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'global', json_array() FROM browse_input_revision WHERE id = 1
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
END;
--> statement-breakpoint
CREATE TRIGGER browse_inputs_source_health_update
AFTER UPDATE OF source_id, access_issue ON source_health
WHEN OLD.source_id IS NOT NEW.source_id
  OR OLD.access_issue IS NOT NEW.access_issue
BEGIN
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1;
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'global', json_array() FROM browse_input_revision WHERE id = 1
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
END;

-- SQLite can suppress the implicit DELETE trigger of OR REPLACE when a
-- connection has recursive_triggers off. Record the displaced lookup key
-- before such a conflict; keys are harmless if the caller ignores it instead.
--> statement-breakpoint
CREATE TRIGGER browse_inputs_source_accounts_conflict_insert
BEFORE INSERT ON source_accounts
WHEN EXISTS (
  SELECT 1 FROM source_accounts AS candidate
  WHERE candidate.source_id = NEW.source_id AND candidate.identifier = NEW.identifier
      AND (candidate.id IS NOT NEW.id)
)
BEGIN
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1;
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'account', json_array(candidate.id)
    FROM browse_input_revision CROSS JOIN source_accounts AS candidate
    WHERE browse_input_revision.id = 1 AND candidate.source_id = NEW.source_id AND candidate.identifier = NEW.identifier
      AND (candidate.id IS NOT NEW.id)
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
END;
--> statement-breakpoint
CREATE TRIGGER browse_inputs_source_accounts_conflict_update
BEFORE UPDATE OF source_id, identifier ON source_accounts
WHEN EXISTS (
  SELECT 1 FROM source_accounts AS candidate
  WHERE candidate.source_id = NEW.source_id AND candidate.identifier = NEW.identifier
      AND (candidate.id IS NOT NEW.id)
      AND (candidate.id IS NOT OLD.id)
)
BEGIN
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1;
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'account', json_array(candidate.id)
    FROM browse_input_revision CROSS JOIN source_accounts AS candidate
    WHERE browse_input_revision.id = 1 AND candidate.source_id = NEW.source_id AND candidate.identifier = NEW.identifier
      AND (candidate.id IS NOT NEW.id)
      AND (candidate.id IS NOT OLD.id)
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
END;
--> statement-breakpoint
CREATE TRIGGER browse_inputs_source_places_conflict_insert
BEFORE INSERT ON source_places
WHEN EXISTS (
  SELECT 1 FROM source_places AS candidate
  WHERE candidate.source_id = NEW.source_id AND candidate.identifier = NEW.identifier
      AND (candidate.id IS NOT NEW.id)
)
BEGIN
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1;
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'place', json_array(candidate.id)
    FROM browse_input_revision CROSS JOIN source_places AS candidate
    WHERE browse_input_revision.id = 1 AND candidate.source_id = NEW.source_id AND candidate.identifier = NEW.identifier
      AND (candidate.id IS NOT NEW.id)
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
END;
--> statement-breakpoint
CREATE TRIGGER browse_inputs_source_places_conflict_update
BEFORE UPDATE OF source_id, identifier ON source_places
WHEN EXISTS (
  SELECT 1 FROM source_places AS candidate
  WHERE candidate.source_id = NEW.source_id AND candidate.identifier = NEW.identifier
      AND (candidate.id IS NOT NEW.id)
      AND (candidate.id IS NOT OLD.id)
)
BEGIN
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1;
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'place', json_array(candidate.id)
    FROM browse_input_revision CROSS JOIN source_places AS candidate
    WHERE browse_input_revision.id = 1 AND candidate.source_id = NEW.source_id AND candidate.identifier = NEW.identifier
      AND (candidate.id IS NOT NEW.id)
      AND (candidate.id IS NOT OLD.id)
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
END;
--> statement-breakpoint
CREATE TRIGGER browse_inputs_source_messages_conflict_insert
BEFORE INSERT ON source_messages
WHEN EXISTS (
  SELECT 1 FROM source_messages AS candidate
  WHERE candidate.source_id = NEW.source_id AND candidate.identifier = NEW.identifier
      AND (candidate.id IS NOT NEW.id)
)
BEGIN
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1;
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'message', json_array(candidate.id)
    FROM browse_input_revision CROSS JOIN source_messages AS candidate
    WHERE browse_input_revision.id = 1 AND candidate.source_id = NEW.source_id AND candidate.identifier = NEW.identifier
      AND (candidate.id IS NOT NEW.id)
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
END;
--> statement-breakpoint
CREATE TRIGGER browse_inputs_source_messages_conflict_update
BEFORE UPDATE OF source_id, identifier ON source_messages
WHEN EXISTS (
  SELECT 1 FROM source_messages AS candidate
  WHERE candidate.source_id = NEW.source_id AND candidate.identifier = NEW.identifier
      AND (candidate.id IS NOT NEW.id)
      AND (candidate.id IS NOT OLD.id)
)
BEGIN
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1;
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'message', json_array(candidate.id)
    FROM browse_input_revision CROSS JOIN source_messages AS candidate
    WHERE browse_input_revision.id = 1 AND candidate.source_id = NEW.source_id AND candidate.identifier = NEW.identifier
      AND (candidate.id IS NOT NEW.id)
      AND (candidate.id IS NOT OLD.id)
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
END;
--> statement-breakpoint
CREATE TRIGGER browse_inputs_source_evidence_conflict_insert
BEFORE INSERT ON source_evidence
WHEN EXISTS (
  SELECT 1 FROM source_evidence AS candidate
  WHERE candidate.source_id = NEW.source_id AND candidate.subject_source_id = NEW.subject_source_id AND candidate.subject_identifier = NEW.subject_identifier AND candidate.subject_kind = NEW.subject_kind AND candidate.fact_key = NEW.fact_key AND candidate.source_version = NEW.source_version
      AND (candidate.id IS NOT NEW.id)
)
BEGIN
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1;
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'evidence', json_array(candidate.id)
    FROM browse_input_revision CROSS JOIN source_evidence AS candidate
    WHERE browse_input_revision.id = 1 AND candidate.source_id = NEW.source_id AND candidate.subject_source_id = NEW.subject_source_id AND candidate.subject_identifier = NEW.subject_identifier AND candidate.subject_kind = NEW.subject_kind AND candidate.fact_key = NEW.fact_key AND candidate.source_version = NEW.source_version
      AND (candidate.id IS NOT NEW.id)
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
END;
--> statement-breakpoint
CREATE TRIGGER browse_inputs_source_evidence_conflict_update
BEFORE UPDATE OF source_id, subject_source_id, subject_identifier, subject_kind, fact_key, source_version ON source_evidence
WHEN EXISTS (
  SELECT 1 FROM source_evidence AS candidate
  WHERE candidate.source_id = NEW.source_id AND candidate.subject_source_id = NEW.subject_source_id AND candidate.subject_identifier = NEW.subject_identifier AND candidate.subject_kind = NEW.subject_kind AND candidate.fact_key = NEW.fact_key AND candidate.source_version = NEW.source_version
      AND (candidate.id IS NOT NEW.id)
      AND (candidate.id IS NOT OLD.id)
)
BEGIN
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1;
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'evidence', json_array(candidate.id)
    FROM browse_input_revision CROSS JOIN source_evidence AS candidate
    WHERE browse_input_revision.id = 1 AND candidate.source_id = NEW.source_id AND candidate.subject_source_id = NEW.subject_source_id AND candidate.subject_identifier = NEW.subject_identifier AND candidate.subject_kind = NEW.subject_kind AND candidate.fact_key = NEW.fact_key AND candidate.source_version = NEW.source_version
      AND (candidate.id IS NOT NEW.id)
      AND (candidate.id IS NOT OLD.id)
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
END;
--> statement-breakpoint
CREATE TRIGGER browse_inputs_view_membership_conflict_insert
BEFORE INSERT ON view_membership
WHEN EXISTS (
  SELECT 1 FROM view_membership AS candidate
  WHERE candidate.view_id = NEW.view_id AND candidate.ordinal = NEW.ordinal
      AND (candidate.view_id IS NOT NEW.view_id OR candidate.item_kind IS NOT NEW.item_kind OR candidate.item_id IS NOT NEW.item_id)
)
BEGIN
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1;
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'membership', json_array(candidate.view_id, candidate.item_kind, candidate.item_id)
    FROM browse_input_revision CROSS JOIN view_membership AS candidate
    WHERE browse_input_revision.id = 1 AND candidate.view_id = NEW.view_id AND candidate.ordinal = NEW.ordinal
      AND (candidate.view_id IS NOT NEW.view_id OR candidate.item_kind IS NOT NEW.item_kind OR candidate.item_id IS NOT NEW.item_id)
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
END;
--> statement-breakpoint
CREATE TRIGGER browse_inputs_view_membership_conflict_update
BEFORE UPDATE OF view_id, ordinal ON view_membership
WHEN EXISTS (
  SELECT 1 FROM view_membership AS candidate
  WHERE candidate.view_id = NEW.view_id AND candidate.ordinal = NEW.ordinal
      AND (candidate.view_id IS NOT NEW.view_id OR candidate.item_kind IS NOT NEW.item_kind OR candidate.item_id IS NOT NEW.item_id)
      AND (candidate.view_id IS NOT OLD.view_id OR candidate.item_kind IS NOT OLD.item_kind OR candidate.item_id IS NOT OLD.item_id)
)
BEGIN
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1;
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'membership', json_array(candidate.view_id, candidate.item_kind, candidate.item_id)
    FROM browse_input_revision CROSS JOIN view_membership AS candidate
    WHERE browse_input_revision.id = 1 AND candidate.view_id = NEW.view_id AND candidate.ordinal = NEW.ordinal
      AND (candidate.view_id IS NOT NEW.view_id OR candidate.item_kind IS NOT NEW.item_kind OR candidate.item_id IS NOT NEW.item_id)
      AND (candidate.view_id IS NOT OLD.view_id OR candidate.item_kind IS NOT OLD.item_kind OR candidate.item_id IS NOT OLD.item_id)
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
END;
--> statement-breakpoint
CREATE TRIGGER browse_inputs_conversation_projected_members_conflict_insert
BEFORE INSERT ON conversation_projected_members
WHEN EXISTS (
  SELECT 1 FROM conversation_projected_members AS candidate
  WHERE candidate.viewer = NEW.viewer AND candidate.message_id = NEW.message_id
      AND (candidate.viewer IS NOT NEW.viewer OR candidate.address IS NOT NEW.address OR candidate.message_id IS NOT NEW.message_id)
)
BEGIN
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1;
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'member', json_array(candidate.viewer, candidate.address, candidate.message_id)
    FROM browse_input_revision CROSS JOIN conversation_projected_members AS candidate
    WHERE browse_input_revision.id = 1 AND candidate.viewer = NEW.viewer AND candidate.message_id = NEW.message_id
      AND (candidate.viewer IS NOT NEW.viewer OR candidate.address IS NOT NEW.address OR candidate.message_id IS NOT NEW.message_id)
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
END;
--> statement-breakpoint
CREATE TRIGGER browse_inputs_conversation_projected_members_conflict_update
BEFORE UPDATE OF viewer, message_id ON conversation_projected_members
WHEN (OLD.viewer IS NOT NEW.viewer OR OLD.message_id IS NOT NEW.message_id)
  AND EXISTS (
    SELECT 1 FROM conversation_projected_members AS candidate
    WHERE candidate.viewer = NEW.viewer AND candidate.message_id = NEW.message_id
      AND candidate.address IS NOT NEW.address
  )
BEGIN
  UPDATE browse_input_revision SET revision = revision + 1 WHERE id = 1;
  INSERT INTO browse_input_changes(slot, sequence, kind, key)
    SELECT revision % 8192, revision, 'member', json_array(candidate.viewer, candidate.address, candidate.message_id)
    FROM browse_input_revision CROSS JOIN conversation_projected_members AS candidate
    WHERE browse_input_revision.id = 1
      AND candidate.viewer = NEW.viewer AND candidate.message_id = NEW.message_id
      AND candidate.address IS NOT NEW.address
    ON CONFLICT(slot) DO UPDATE SET sequence = excluded.sequence, kind = excluded.kind, key = excluded.key;
END;
