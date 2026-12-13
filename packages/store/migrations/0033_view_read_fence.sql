CREATE TABLE `view_read_fence` (
	`id` integer PRIMARY KEY NOT NULL,
	`revision` integer NOT NULL,
	CONSTRAINT "view_read_singleton" CHECK("view_read_fence"."id" = 1),
	CONSTRAINT "view_read_monotonic" CHECK(typeof("view_read_fence"."revision") = 'integer' AND "view_read_fence"."revision" >= 0)
);
--> statement-breakpoint
ALTER TABLE `view_group_membership` ADD `ordinal` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
-- Existing occurrences follow distinct membership order. Materialize their
-- ordinal once so a REST read never needs to scan/sort a whole group.
WITH ordered AS MATERIALIZED (
  SELECT edge.rowid AS edge_id,
    ROW_NUMBER() OVER (PARTITION BY edge.view_id, edge.group_id ORDER BY member.ordinal) - 1 AS ordinal
  FROM view_group_membership AS edge
  JOIN view_membership AS member USING (view_id, item_kind, item_id)
)
UPDATE view_group_membership
SET ordinal = (SELECT ordered.ordinal FROM ordered WHERE ordered.edge_id = view_group_membership.rowid);
--> statement-breakpoint
CREATE UNIQUE INDEX `view_group_member_order` ON `view_group_membership` (`view_id`,`group_id`,`ordinal`);
--> statement-breakpoint
INSERT INTO view_read_fence (id, revision) VALUES (1, 0);
-- Dependency inventory: current definition/placements/readiness, source binding
-- and permitted bodies/places, committed conversation placement, effective
-- property/attention slots and their evidence. Participant/topic names read
-- the same property tables. History contributes only its run phase; attention
-- refresh contributes only viewer/route generation. Configuration contributes
-- only ui/timeZone. Job state and unpublished rebuild data are not read inputs.
--> statement-breakpoint
CREATE TRIGGER view_read_views_i AFTER INSERT ON `views`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_views_d AFTER DELETE ON `views`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_views_u AFTER UPDATE ON `views`
WHEN (CAST(OLD.`id` AS BLOB) IS NOT CAST(NEW.`id` AS BLOB)
    OR CAST(OLD.`owner_id` AS BLOB) IS NOT CAST(NEW.`owner_id` AS BLOB)
    OR CAST(OLD.`builtin_key` AS BLOB) IS NOT CAST(NEW.`builtin_key` AS BLOB)
    OR CAST(OLD.`definition_json` AS BLOB) IS NOT CAST(NEW.`definition_json` AS BLOB))
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_view_membership_i AFTER INSERT ON `view_membership`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_view_membership_d AFTER DELETE ON `view_membership`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_view_membership_u AFTER UPDATE ON `view_membership`
WHEN (CAST(OLD.`view_id` AS BLOB) IS NOT CAST(NEW.`view_id` AS BLOB)
    OR CAST(OLD.`item_kind` AS BLOB) IS NOT CAST(NEW.`item_kind` AS BLOB)
    OR CAST(OLD.`item_id` AS BLOB) IS NOT CAST(NEW.`item_id` AS BLOB)
    OR OLD.`ordinal` IS NOT NEW.`ordinal`
    OR OLD.`unread` IS NOT NEW.`unread`)
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_view_projection_state_i AFTER INSERT ON `view_projection_state`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_view_projection_state_d AFTER DELETE ON `view_projection_state`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_view_projection_state_u AFTER UPDATE ON `view_projection_state`
WHEN (CAST(OLD.`view_id` AS BLOB) IS NOT CAST(NEW.`view_id` AS BLOB)
    OR OLD.`ready` IS NOT NEW.`ready`
    OR OLD.`input_revision` IS NOT NEW.`input_revision`
    OR OLD.`applied_revision` IS NOT NEW.`applied_revision`)
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_view_groups_i AFTER INSERT ON `view_groups`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_view_groups_d AFTER DELETE ON `view_groups`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_view_groups_u AFTER UPDATE ON `view_groups`
WHEN (CAST(OLD.`view_id` AS BLOB) IS NOT CAST(NEW.`view_id` AS BLOB)
    OR CAST(OLD.`group_id` AS BLOB) IS NOT CAST(NEW.`group_id` AS BLOB)
    OR OLD.`ordinal` IS NOT NEW.`ordinal`)
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_view_group_membership_i AFTER INSERT ON `view_group_membership`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_view_group_membership_d AFTER DELETE ON `view_group_membership`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_view_group_membership_u AFTER UPDATE ON `view_group_membership`
WHEN (CAST(OLD.`view_id` AS BLOB) IS NOT CAST(NEW.`view_id` AS BLOB)
    OR CAST(OLD.`group_id` AS BLOB) IS NOT CAST(NEW.`group_id` AS BLOB)
    OR CAST(OLD.`item_kind` AS BLOB) IS NOT CAST(NEW.`item_kind` AS BLOB)
    OR CAST(OLD.`item_id` AS BLOB) IS NOT CAST(NEW.`item_id` AS BLOB)
    OR OLD.`ordinal` IS NOT NEW.`ordinal`)
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_sources_i AFTER INSERT ON `sources`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_sources_d AFTER DELETE ON `sources`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_sources_u AFTER UPDATE ON `sources`
WHEN (CAST(OLD.`id` AS BLOB) IS NOT CAST(NEW.`id` AS BLOB)
    OR CAST(OLD.`kind` AS BLOB) IS NOT CAST(NEW.`kind` AS BLOB)
    OR CAST(OLD.`display_name` AS BLOB) IS NOT CAST(NEW.`display_name` AS BLOB)
    OR CAST(OLD.`status` AS BLOB) IS NOT CAST(NEW.`status` AS BLOB)
    OR OLD.`created_at_ms` IS NOT NEW.`created_at_ms`
    OR OLD.`identity_locked` IS NOT NEW.`identity_locked`)
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_slack_connections_i AFTER INSERT ON `slack_connections`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_slack_connections_d AFTER DELETE ON `slack_connections`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_slack_connections_u AFTER UPDATE ON `slack_connections`
WHEN (CAST(OLD.`source_id` AS BLOB) IS NOT CAST(NEW.`source_id` AS BLOB)
    OR CAST(OLD.`workspace_id` AS BLOB) IS NOT CAST(NEW.`workspace_id` AS BLOB)
    OR CAST(OLD.`workspace_name` AS BLOB) IS NOT CAST(NEW.`workspace_name` AS BLOB)
    OR CAST(OLD.`workspace_domain` AS BLOB) IS NOT CAST(NEW.`workspace_domain` AS BLOB)
    OR CAST(OLD.`slack_user_id` AS BLOB) IS NOT CAST(NEW.`slack_user_id` AS BLOB)
    OR CAST(OLD.`slack_user_display_name` AS BLOB) IS NOT CAST(NEW.`slack_user_display_name` AS BLOB)
    OR CAST(OLD.`app_id` AS BLOB) IS NOT CAST(NEW.`app_id` AS BLOB)
    OR CAST(OLD.`granted_scopes` AS BLOB) IS NOT CAST(NEW.`granted_scopes` AS BLOB)
    OR CAST(OLD.`user_secret_ref` AS BLOB) IS NOT CAST(NEW.`user_secret_ref` AS BLOB)
    OR CAST(OLD.`app_secret_ref` AS BLOB) IS NOT CAST(NEW.`app_secret_ref` AS BLOB)
    OR OLD.`last_validated_at_ms` IS NOT NEW.`last_validated_at_ms`)
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_source_health_i AFTER INSERT ON `source_health`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_source_health_d AFTER DELETE ON `source_health`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_source_health_u AFTER UPDATE ON `source_health`
WHEN (CAST(OLD.`source_id` AS BLOB) IS NOT CAST(NEW.`source_id` AS BLOB)
    OR OLD.`access_check_pending` IS NOT NEW.`access_check_pending`
    OR OLD.`conversation_check_pending` IS NOT NEW.`conversation_check_pending`
    OR CAST(OLD.`coverage_limits` AS BLOB) IS NOT CAST(NEW.`coverage_limits` AS BLOB)
    OR CAST(OLD.`live` AS BLOB) IS NOT CAST(NEW.`live` AS BLOB)
    OR CAST(OLD.`history` AS BLOB) IS NOT CAST(NEW.`history` AS BLOB)
    OR CAST(OLD.`access_issue` AS BLOB) IS NOT CAST(NEW.`access_issue` AS BLOB)
    OR CAST(OLD.`validation_notice` AS BLOB) IS NOT CAST(NEW.`validation_notice` AS BLOB)
    OR CAST(OLD.`rate_limit_delay` AS BLOB) IS NOT CAST(NEW.`rate_limit_delay` AS BLOB)
    OR CAST(OLD.`connector_rate_limit_delay` AS BLOB) IS NOT CAST(NEW.`connector_rate_limit_delay` AS BLOB)
    OR OLD.`updated_at_ms` IS NOT NEW.`updated_at_ms`)
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_source_messages_i AFTER INSERT ON `source_messages`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_source_messages_d AFTER DELETE ON `source_messages`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_source_messages_u AFTER UPDATE ON `source_messages`
WHEN (CAST(OLD.`id` AS BLOB) IS NOT CAST(NEW.`id` AS BLOB)
    OR CAST(OLD.`source_id` AS BLOB) IS NOT CAST(NEW.`source_id` AS BLOB)
    OR CAST(OLD.`identifier` AS BLOB) IS NOT CAST(NEW.`identifier` AS BLOB)
    OR CAST(OLD.`link` AS BLOB) IS NOT CAST(NEW.`link` AS BLOB)
    OR CAST(OLD.`source_version` AS BLOB) IS NOT CAST(NEW.`source_version` AS BLOB)
    OR OLD.`material_version` IS NOT NEW.`material_version`
    OR CAST(OLD.`place_id` AS BLOB) IS NOT CAST(NEW.`place_id` AS BLOB)
    OR CAST(OLD.`author` AS BLOB) IS NOT CAST(NEW.`author` AS BLOB)
    OR CAST(OLD.`parent_id` AS BLOB) IS NOT CAST(NEW.`parent_id` AS BLOB)
    OR CAST(OLD.`timestamp` AS BLOB) IS NOT CAST(NEW.`timestamp` AS BLOB)
    OR OLD.`source_time_ms` IS NOT NEW.`source_time_ms`
    OR CAST(OLD.`text` AS BLOB) IS NOT CAST(NEW.`text` AS BLOB)
    OR CAST(OLD.`mentions` AS BLOB) IS NOT CAST(NEW.`mentions` AS BLOB)
    OR CAST(OLD.`links` AS BLOB) IS NOT CAST(NEW.`links` AS BLOB)
    OR CAST(OLD.`reactions` AS BLOB) IS NOT CAST(NEW.`reactions` AS BLOB)
    OR CAST(OLD.`attachment_names` AS BLOB) IS NOT CAST(NEW.`attachment_names` AS BLOB)
    OR CAST(OLD.`edited` AS BLOB) IS NOT CAST(NEW.`edited` AS BLOB)
    OR CAST(OLD.`qualifying_edit` AS BLOB) IS NOT CAST(NEW.`qualifying_edit` AS BLOB)
    OR OLD.`qualifying_post` IS NOT NEW.`qualifying_post`
    OR OLD.`deleted` IS NOT NEW.`deleted`
    OR OLD.`original_missing` IS NOT NEW.`original_missing`
    OR OLD.`observation` IS NOT NEW.`observation`)
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_source_places_i AFTER INSERT ON `source_places`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_source_places_d AFTER DELETE ON `source_places`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_source_places_u AFTER UPDATE ON `source_places`
WHEN (CAST(OLD.`id` AS BLOB) IS NOT CAST(NEW.`id` AS BLOB)
    OR CAST(OLD.`source_id` AS BLOB) IS NOT CAST(NEW.`source_id` AS BLOB)
    OR CAST(OLD.`identifier` AS BLOB) IS NOT CAST(NEW.`identifier` AS BLOB)
    OR CAST(OLD.`link` AS BLOB) IS NOT CAST(NEW.`link` AS BLOB)
    OR CAST(OLD.`source_version` AS BLOB) IS NOT CAST(NEW.`source_version` AS BLOB)
    OR OLD.`material_version` IS NOT NEW.`material_version`
    OR CAST(OLD.`type` AS BLOB) IS NOT CAST(NEW.`type` AS BLOB)
    OR CAST(OLD.`dm_peer` AS BLOB) IS NOT CAST(NEW.`dm_peer` AS BLOB)
    OR OLD.`archived` IS NOT NEW.`archived`
    OR OLD.`removed` IS NOT NEW.`removed`
    OR CAST(OLD.`name` AS BLOB) IS NOT CAST(NEW.`name` AS BLOB))
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_source_place_access_i AFTER INSERT ON `source_place_access`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_source_place_access_d AFTER DELETE ON `source_place_access`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_source_place_access_u AFTER UPDATE ON `source_place_access`
WHEN (CAST(OLD.`source_id` AS BLOB) IS NOT CAST(NEW.`source_id` AS BLOB)
    OR CAST(OLD.`place` AS BLOB) IS NOT CAST(NEW.`place` AS BLOB)
    OR CAST(OLD.`viewer` AS BLOB) IS NOT CAST(NEW.`viewer` AS BLOB)
    OR OLD.`visible` IS NOT NEW.`visible`
    OR OLD.`epoch` IS NOT NEW.`epoch`
    OR CAST(OLD.`source_version` AS BLOB) IS NOT CAST(NEW.`source_version` AS BLOB))
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_conversation_projected_rows_i AFTER INSERT ON `conversation_projected_rows`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_conversation_projected_rows_d AFTER DELETE ON `conversation_projected_rows`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_conversation_projected_rows_u AFTER UPDATE ON `conversation_projected_rows`
WHEN (CAST(OLD.`viewer` AS BLOB) IS NOT CAST(NEW.`viewer` AS BLOB)
    OR CAST(OLD.`address` AS BLOB) IS NOT CAST(NEW.`address` AS BLOB)
    OR OLD.`born` IS NOT NEW.`born`
    OR CAST(OLD.`explanations` AS BLOB) IS NOT CAST(NEW.`explanations` AS BLOB))
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_conversation_projected_members_i AFTER INSERT ON `conversation_projected_members`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_conversation_projected_members_d AFTER DELETE ON `conversation_projected_members`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_conversation_projected_members_u AFTER UPDATE ON `conversation_projected_members`
WHEN (CAST(OLD.`viewer` AS BLOB) IS NOT CAST(NEW.`viewer` AS BLOB)
    OR CAST(OLD.`message_id` AS BLOB) IS NOT CAST(NEW.`message_id` AS BLOB)
    OR CAST(OLD.`address` AS BLOB) IS NOT CAST(NEW.`address` AS BLOB)
    OR OLD.`ordinal` IS NOT NEW.`ordinal`
    OR CAST(OLD.`merge_origin` AS BLOB) IS NOT CAST(NEW.`merge_origin` AS BLOB))
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_property_values_shared_i AFTER INSERT ON `property_values_shared`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_property_values_shared_d AFTER DELETE ON `property_values_shared`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_property_values_shared_u AFTER UPDATE ON `property_values_shared`
WHEN (CAST(OLD.`item_kind` AS BLOB) IS NOT CAST(NEW.`item_kind` AS BLOB)
    OR CAST(OLD.`item_id` AS BLOB) IS NOT CAST(NEW.`item_id` AS BLOB)
    OR CAST(OLD.`property_name` AS BLOB) IS NOT CAST(NEW.`property_name` AS BLOB)
    OR CAST(OLD.`state` AS BLOB) IS NOT CAST(NEW.`state` AS BLOB)
    OR CAST(OLD.`pending_reason` AS BLOB) IS NOT CAST(NEW.`pending_reason` AS BLOB)
    OR CAST(OLD.`value_json` AS BLOB) IS NOT CAST(NEW.`value_json` AS BLOB)
    OR OLD.`stale` IS NOT NEW.`stale`
    OR OLD.`value_version` IS NOT NEW.`value_version`
    OR OLD.`computed_at` IS NOT NEW.`computed_at`
    OR OLD.`computation_seq` IS NOT NEW.`computation_seq`
    OR OLD.`base_suppressed` IS NOT NEW.`base_suppressed`)
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_property_values_personal_i AFTER INSERT ON `property_values_personal`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_property_values_personal_d AFTER DELETE ON `property_values_personal`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_property_values_personal_u AFTER UPDATE ON `property_values_personal`
WHEN (CAST(OLD.`item_kind` AS BLOB) IS NOT CAST(NEW.`item_kind` AS BLOB)
    OR CAST(OLD.`item_id` AS BLOB) IS NOT CAST(NEW.`item_id` AS BLOB)
    OR CAST(OLD.`property_name` AS BLOB) IS NOT CAST(NEW.`property_name` AS BLOB)
    OR CAST(OLD.`state` AS BLOB) IS NOT CAST(NEW.`state` AS BLOB)
    OR CAST(OLD.`pending_reason` AS BLOB) IS NOT CAST(NEW.`pending_reason` AS BLOB)
    OR CAST(OLD.`value_json` AS BLOB) IS NOT CAST(NEW.`value_json` AS BLOB)
    OR OLD.`stale` IS NOT NEW.`stale`
    OR OLD.`value_version` IS NOT NEW.`value_version`
    OR OLD.`computed_at` IS NOT NEW.`computed_at`
    OR OLD.`computation_seq` IS NOT NEW.`computation_seq`
    OR OLD.`base_suppressed` IS NOT NEW.`base_suppressed`
    OR CAST(OLD.`user_value_json` AS BLOB) IS NOT CAST(NEW.`user_value_json` AS BLOB)
    OR OLD.`user_set_at` IS NOT NEW.`user_set_at`
    OR CAST(OLD.`user_note` AS BLOB) IS NOT CAST(NEW.`user_note` AS BLOB)
    OR OLD.`user_suppressed` IS NOT NEW.`user_suppressed`)
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_property_provenance_i AFTER INSERT ON `property_provenance`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_property_provenance_d AFTER DELETE ON `property_provenance`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_property_provenance_u AFTER UPDATE ON `property_provenance`
WHEN (CAST(OLD.`scope` AS BLOB) IS NOT CAST(NEW.`scope` AS BLOB)
    OR CAST(OLD.`property_ref` AS BLOB) IS NOT CAST(NEW.`property_ref` AS BLOB)
    OR OLD.`value_version` IS NOT NEW.`value_version`
    OR CAST(OLD.`slot` AS BLOB) IS NOT CAST(NEW.`slot` AS BLOB)
    OR CAST(OLD.`origin` AS BLOB) IS NOT CAST(NEW.`origin` AS BLOB)
    OR CAST(OLD.`details` AS BLOB) IS NOT CAST(NEW.`details` AS BLOB)
    OR OLD.`computed_at` IS NOT NEW.`computed_at`
    OR OLD.`support_count` IS NOT NEW.`support_count`)
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_supporting_material_i AFTER INSERT ON `supporting_material`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_supporting_material_d AFTER DELETE ON `supporting_material`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_supporting_material_u AFTER UPDATE ON `supporting_material`
WHEN (CAST(OLD.`scope` AS BLOB) IS NOT CAST(NEW.`scope` AS BLOB)
    OR CAST(OLD.`property_ref` AS BLOB) IS NOT CAST(NEW.`property_ref` AS BLOB)
    OR OLD.`value_version` IS NOT NEW.`value_version`
    OR CAST(OLD.`slot` AS BLOB) IS NOT CAST(NEW.`slot` AS BLOB)
    OR CAST(OLD.`material_ref` AS BLOB) IS NOT CAST(NEW.`material_ref` AS BLOB)
    OR CAST(OLD.`role` AS BLOB) IS NOT CAST(NEW.`role` AS BLOB)
    OR OLD.`observed_version` IS NOT NEW.`observed_version`
    OR OLD.`content_version` IS NOT NEW.`content_version`
    OR OLD.`access_epoch` IS NOT NEW.`access_epoch`)
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_material_state_i AFTER INSERT ON `material_state`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_material_state_d AFTER DELETE ON `material_state`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_material_state_u AFTER UPDATE ON `material_state`
WHEN (CAST(OLD.`material_ref` AS BLOB) IS NOT CAST(NEW.`material_ref` AS BLOB)
    OR CAST(OLD.`source_id` AS BLOB) IS NOT CAST(NEW.`source_id` AS BLOB)
    OR CAST(OLD.`visibility_ref` AS BLOB) IS NOT CAST(NEW.`visibility_ref` AS BLOB)
    OR OLD.`current_version` IS NOT NEW.`current_version`
    OR OLD.`deleted` IS NOT NEW.`deleted`
    OR OLD.`accessible` IS NOT NEW.`accessible`
    OR OLD.`access_epoch` IS NOT NEW.`access_epoch`
    OR OLD.`content_version` IS NOT NEW.`content_version`)
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_attention_effective_i AFTER INSERT ON `attention_effective`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_attention_effective_d AFTER DELETE ON `attention_effective`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_attention_effective_u AFTER UPDATE ON `attention_effective`
WHEN (CAST(OLD.`viewer_id` AS BLOB) IS NOT CAST(NEW.`viewer_id` AS BLOB)
    OR CAST(OLD.`source_binding` AS BLOB) IS NOT CAST(NEW.`source_binding` AS BLOB)
    OR CAST(OLD.`item_id` AS BLOB) IS NOT CAST(NEW.`item_id` AS BLOB)
    OR OLD.`revision` IS NOT NEW.`revision`
    OR OLD.`route_generation` IS NOT NEW.`route_generation`
    OR CAST(OLD.`eligible_ask_ids` AS BLOB) IS NOT CAST(NEW.`eligible_ask_ids` AS BLOB)
    OR CAST(OLD.`attention` AS BLOB) IS NOT CAST(NEW.`attention` AS BLOB)
    OR CAST(OLD.`detail` AS BLOB) IS NOT CAST(NEW.`detail` AS BLOB)
    OR OLD.`oldest_ask_since` IS NOT NEW.`oldest_ask_since`
    OR CAST(OLD.`support` AS BLOB) IS NOT CAST(NEW.`support` AS BLOB))
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_attention_refresh_i AFTER INSERT ON `attention_refresh`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_attention_refresh_d AFTER DELETE ON `attention_refresh`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_attention_refresh_u AFTER UPDATE ON `attention_refresh`
WHEN (CAST(OLD.`viewer_id` AS BLOB) IS NOT CAST(NEW.`viewer_id` AS BLOB)
    OR OLD.`route_generation` IS NOT NEW.`route_generation`)
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_slack_history_run_i AFTER INSERT ON `slack_history_run`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_slack_history_run_d AFTER DELETE ON `slack_history_run`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_slack_history_run_u AFTER UPDATE ON `slack_history_run`
WHEN (CAST(OLD.`source_id` AS BLOB) IS NOT CAST(NEW.`source_id` AS BLOB)
    OR CAST(OLD.`phase` AS BLOB) IS NOT CAST(NEW.`phase` AS BLOB))
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_config_records_i AFTER INSERT ON `config_records`
WHEN ((NEW.namespace = 'ui' AND NEW.key = 'timeZone'))
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_config_records_d AFTER DELETE ON `config_records`
WHEN ((OLD.namespace = 'ui' AND OLD.key = 'timeZone'))
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER view_read_config_records_u AFTER UPDATE ON `config_records`
WHEN ((OLD.namespace = 'ui' AND OLD.key = 'timeZone') OR (NEW.namespace = 'ui' AND NEW.key = 'timeZone')) AND (CAST(OLD.`namespace` AS BLOB) IS NOT CAST(NEW.`namespace` AS BLOB)
    OR CAST(OLD.`key` AS BLOB) IS NOT CAST(NEW.`key` AS BLOB)
    OR CAST(OLD.`value_json` AS BLOB) IS NOT CAST(NEW.`value_json` AS BLOB)
    OR OLD.`revision` IS NOT NEW.`revision`
    OR OLD.`updated_at_ms` IS NOT NEW.`updated_at_ms`)
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
