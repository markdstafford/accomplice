CREATE TABLE `conversation_cut_scope` (
	`cut` text NOT NULL,
	`role` text NOT NULL,
	`reference` text NOT NULL,
	PRIMARY KEY(`cut`, `role`, `reference`)
);
--> statement-breakpoint
CREATE INDEX `conversation_cut_scope_anchor` ON `conversation_cut_scope` (`role`,`reference`,`cut`);
--> statement-breakpoint
-- The installed grouping owner already has the active cut's proof material
-- and segments. Do not open historical replay or normalize old ledger blobs.
INSERT OR IGNORE INTO conversation_cut_scope(cut, role, reference)
SELECT c.id, 'proof', w.material_ref
FROM conversation_grouping_cuts c
JOIN conversation_grouping_effects e ON e.effect_id=c.id AND e.kind='cut'
JOIN conversation_grouping_support w ON w.work_key=e.work_key
  AND w.role='proof' AND w.observed_version IS NOT NULL;
--> statement-breakpoint
INSERT OR IGNORE INTO conversation_cut_scope(cut, role, reference)
SELECT c.id, 'anchor', json_array(m.source_id, m.place_id)
FROM conversation_grouping_cuts c
JOIN json_each(c.segments) segment
JOIN json_each(segment.value) member
JOIN source_messages m ON m.id=member.value
WHERE EXISTS (
  SELECT 1 FROM conversation_cut_scope w WHERE w.cut=c.id AND w.role='proof'
);
