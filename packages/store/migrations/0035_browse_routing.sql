CREATE TABLE `browse_routing_coverage` (
	`format` integer PRIMARY KEY NOT NULL,
	`through` integer NOT NULL,
	`operation` text,
	`certification` text,
	`pending` text
);
--> statement-breakpoint
CREATE TABLE `browse_routing_entries` (
	`sequence` integer NOT NULL,
	`ordinal` integer NOT NULL,
	`kind` text NOT NULL,
	`lookup` text,
	`place` text,
	`payload` text NOT NULL,
	PRIMARY KEY(`sequence`, `ordinal`)
);
--> statement-breakpoint
CREATE INDEX `browse_routing_place` ON `browse_routing_entries` (`place`,`sequence`,`ordinal`);--> statement-breakpoint
CREATE INDEX `browse_routing_lookup` ON `browse_routing_entries` (`lookup`,`sequence`,`ordinal`);--> statement-breakpoint
CREATE TABLE `browse_routing_links` (
	`place` text NOT NULL,
	`sequence` integer NOT NULL,
	`neighbor` text NOT NULL,
	PRIMARY KEY(`place`, `sequence`, `neighbor`)
);
--> statement-breakpoint
CREATE INDEX `browse_join_candidates` ON `conversation_projected_rows` (`viewer`,`address`) WHERE json_array_length(explanations) > 0;--> statement-breakpoint
INSERT INTO browse_routing_coverage (format, "through", operation)
SELECT 1, 0, NULL WHERE NOT EXISTS (SELECT 1 FROM conversation_history);
--> statement-breakpoint
CREATE TRIGGER browse_read_conversation_projection_generation_i AFTER INSERT ON `conversation_projection_generation`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER browse_read_conversation_projection_generation_d AFTER DELETE ON `conversation_projection_generation`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
-- Browse fences the publication position separately. A position-only
-- publish does not change the other read inputs or their revision.
CREATE TRIGGER browse_read_conversation_projection_generation_u AFTER UPDATE ON `conversation_projection_generation`
WHEN OLD.viewer IS NOT NEW.viewer OR OLD.permission IS NOT NEW.permission
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER browse_read_source_evidence_i AFTER INSERT ON `source_evidence`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER browse_read_source_evidence_d AFTER DELETE ON `source_evidence`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER browse_read_source_evidence_u AFTER UPDATE ON `source_evidence`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER browse_read_source_reaction_order_i AFTER INSERT ON `source_reaction_order`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER browse_read_source_reaction_order_d AFTER DELETE ON `source_reaction_order`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER browse_read_source_reaction_order_u AFTER UPDATE ON `source_reaction_order`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER browse_read_attention_actions_i AFTER INSERT ON `attention_actions`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER browse_read_attention_actions_d AFTER DELETE ON `attention_actions`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER browse_read_attention_actions_u AFTER UPDATE ON `attention_actions`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER browse_read_attention_action_members_i AFTER INSERT ON `attention_action_members`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER browse_read_attention_action_members_d AFTER DELETE ON `attention_action_members`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER browse_read_attention_action_members_u AFTER UPDATE ON `attention_action_members`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER browse_read_attention_choice_coverage_i AFTER INSERT ON `attention_choice_coverage`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER browse_read_attention_choice_coverage_d AFTER DELETE ON `attention_choice_coverage`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER browse_read_attention_choice_coverage_u AFTER UPDATE ON `attention_choice_coverage`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER browse_read_source_accounts_i AFTER INSERT ON `source_accounts`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER browse_read_source_accounts_d AFTER DELETE ON `source_accounts`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER browse_read_source_accounts_u AFTER UPDATE ON `source_accounts`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER browse_read_source_account_access_i AFTER INSERT ON `source_account_access`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER browse_read_source_account_access_d AFTER DELETE ON `source_account_access`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER browse_read_source_account_access_u AFTER UPDATE ON `source_account_access`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER browse_read_attention_asks_i AFTER INSERT ON `attention_asks`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER browse_read_attention_asks_d AFTER DELETE ON `attention_asks`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER browse_read_attention_asks_u AFTER UPDATE ON `attention_asks`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER browse_read_attention_ask_row_state_i AFTER INSERT ON `attention_ask_row_state`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER browse_read_attention_ask_row_state_d AFTER DELETE ON `attention_ask_row_state`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER browse_read_attention_ask_row_state_u AFTER UPDATE ON `attention_ask_row_state`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER browse_read_attention_ask_transitions_i AFTER INSERT ON `attention_ask_transitions`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER browse_read_attention_ask_transitions_d AFTER DELETE ON `attention_ask_transitions`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER browse_read_attention_ask_transitions_u AFTER UPDATE ON `attention_ask_transitions`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER browse_read_attention_ask_support_i AFTER INSERT ON `attention_ask_support`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER browse_read_attention_ask_support_d AFTER DELETE ON `attention_ask_support`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER browse_read_attention_ask_support_u AFTER UPDATE ON `attention_ask_support`
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
