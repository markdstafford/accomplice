import {
  pairAnswer,
  type ModelTurn,
  type TopicTurn,
} from '../grouping.test-support.js';
import {
  outcomeWalkthrough,
  groupingViewer,
} from './source-outcome.test-support.js';

const noAutomaticJoin = (turn: ModelTurn) =>
  turn.kind === 'pair' ? pairAnswer(turn, 'neither') : undefined;
const topicWalkthrough = (
  judge?: (turn: TopicTurn) => unknown | Promise<unknown>,
) =>
  outcomeWalkthrough(
    noAutomaticJoin,
    undefined,
    undefined,
    groupingViewer,
    judge,
  );
const judgeTopics = (
  turn: TopicTurn,
  belongs: (name: string) => boolean,
  reason = 'Scripted assigned',
) => ({
  judgments: turn.topics.map(({ id, name }) => ({
    topicId: id,
    belongs: belongs(name),
    reason,
    supportingMessageIds: belongs(name) ? [turn.messageIds[0]] : [],
  })),
});
const topicMemberChanges = (
  w: Awaited<ReturnType<typeof topicWalkthrough>>,
  topic: string,
) =>
  w.rows<{ kind: string; position: number; row: string }>(
    "SELECT kind, position, json_extract(data,'$.row') AS row FROM change_log WHERE subject_id = ? AND kind IN ('topic.membership.added','topic.membership.removed') ORDER BY position",
    topic,
  );
const topicDetailFor = (
  w: Awaited<ReturnType<typeof topicWalkthrough>>,
  topicId: string,
) => w.client.getTopic({ params: { topicId }, query: {} });
const topicStates = (w: Awaited<ReturnType<typeof topicWalkthrough>>) =>
  w.rows(
    "SELECT id FROM jobs WHERE type LIKE 'topics.%' AND state IN ('pending','running','blocked')",
  );

export {
  topicWalkthrough,
  judgeTopics,
  topicMemberChanges,
  topicDetailFor,
  topicStates,
  noAutomaticJoin,
};
