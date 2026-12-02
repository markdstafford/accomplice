ALTER TABLE `personal_topic_evaluations` ADD `fingerprint` text;--> statement-breakpoint
CREATE INDEX `source_evidence_topic_discussion` ON `source_evidence` (json_extract(assertion, '$.value.place.sourceId'),json_extract(assertion, '$.value.place.identifier'),`current`);--> statement-breakpoint
CREATE INDEX `source_evidence_topic_target` ON `source_evidence` (json_extract(assertion, '$.value.target.sourceId'),json_extract(assertion, '$.value.target.identifier'),`current`);--> statement-breakpoint
CREATE INDEX `source_evidence_topic_ticket` ON `source_evidence` (json_extract(assertion, '$.value.throughTicket.sourceId'),json_extract(assertion, '$.value.throughTicket.identifier'),`current`);
