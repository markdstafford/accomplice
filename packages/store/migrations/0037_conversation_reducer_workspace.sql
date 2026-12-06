CREATE TABLE `conversation_replay_workspace` (
	`viewer` text NOT NULL,
	`build` integer NOT NULL,
	`lane` integer NOT NULL,
	`key` text NOT NULL,
	`from_sequence` integer NOT NULL,
	`until_sequence` integer,
	`value` text NOT NULL,
	PRIMARY KEY(`build`, `lane`, `key`, `from_sequence`)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `conversation_replay_workspace_open` ON `conversation_replay_workspace` (`build`,`lane`,`key`) WHERE "conversation_replay_workspace"."until_sequence" IS NULL;--> statement-breakpoint
CREATE INDEX `conversation_replay_workspace_cleanup` ON `conversation_replay_workspace` (`viewer`,`build`);