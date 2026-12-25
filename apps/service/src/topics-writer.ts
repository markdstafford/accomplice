import { currentConversationBinding } from '@accomplice/conversations';
import { chunks, finish } from './display-names.js';
import { conversationViewReads, viewPresentation } from './view-reads.js';
import { type ContractReply, type RouteInput } from '@accomplice/contract';
import {
  executeAction,
  type ActionIdentity,
  type ApplicationDatabase,
  type DatabaseTransaction,
  type ReceiptScopes,
  type ReadDatabase,
} from '@accomplice/store';
import { TopicError, type Topics } from '@accomplice/topics';
import { errorReply } from './actions.js';

type ReadRoute =
  | 'listTopics'
  | 'getTopic'
  | 'listTopicMappings'
  | 'listTopicMappingOptions'
  | 'listConversationTopics';
type WriteRoute =
  | 'createTopic'
  | 'updateTopic'
  | 'archiveTopic'
  | 'deleteTopic'
  | 'mergeTopic'
  | 'addTopicMapping'
  | 'updateTopicMapping'
  | 'deleteTopicMapping'
  | 'setConversationTopic';
export type TopicRequest =
  | {
      [K in ReadRoute]: {
        route: K;
        params: RouteInput<K, 'params'>;
        after: string;
        limit: number;
        search?: string | undefined;
      };
    }[ReadRoute]
  | {
      [K in WriteRoute]: {
        route: K;
        params: RouteInput<K, 'params'>;
        body: RouteInput<K, 'body'>;
        action: ActionIdentity;
      };
    }[WriteRoute];

type Logical = { topicId?: string; mappingId?: string };

export function performTopicAction(
  database: ApplicationDatabase,
  topics: Topics,
  request: Extract<TopicRequest, { action: ActionIdentity }>,
  at: number,
  scopes: ReceiptScopes,
) {
  try {
    return (
      executeAction(
        database,
        request.action,
        () => at,
        (tx) => write(tx, topics, request, at),
        (result) => result.body,
        scopes,
      ) ?? errorReply('idempotency_key_reused')
    );
  } catch (error) {
    if (error instanceof TopicError) return errorReply(error.code);
    throw error;
  }
}

export function prepareTopicRead(
  database: ApplicationDatabase,
  topics: Topics,
  request: TopicRequest,
  outcome?: ContractReply,
) {
  try {
    if (request.route === 'getTopic')
      database.transaction((tx) =>
        topics.prepareDetail(tx, request.params.topicId),
      );
    else if (
      request.route === 'listConversationTopics' ||
      (request.route === 'setConversationTopic' && outcome?.status === 200)
    )
      database.transaction((tx) =>
        topics.prepareConversationRead(tx, request.params.address),
      );
    else if (outcome && outcome.status < 300 && outcome.status !== 204) {
      const { topicId, mappingId } = outcome.body as Logical;
      if (!mappingId && topicId)
        database.transaction((tx) => topics.prepareDetail(tx, topicId));
    }
  } catch (error) {
    if (!(error instanceof TopicError)) throw error;
    return errorReply(error.code);
  }
}

export function sealTopicRead(
  db: ReadDatabase,
  topics: Topics,
  request: TopicRequest,
  outcome?: ContractReply,
) {
  try {
    if (outcome)
      return outcome.status >= 400
        ? outcome
        : resolve(db, topics, request, outcome);
    return read(db, topics, request);
  } catch (error) {
    if (error instanceof TopicError) return errorReply(error.code);
    throw error;
  }
}

function write(
  tx: DatabaseTransaction,
  topics: Topics,
  request: Extract<TopicRequest, { action: ActionIdentity }>,
  at: number,
): ContractReply {
  const edit = { at, action: request.action.identity };
  if (request.route === 'createTopic')
    return {
      status: 201,
      body: {
        topicId: topics.create(tx, request.body, edit).topicId,
      } satisfies Logical,
    };
  if (request.route === 'setConversationTopic') {
    const topicId = topics.setChoice(
      tx,
      request.params.address,
      request.body.topicId,
      request.body.choice,
      edit,
    );
    return { status: 200, body: { topicId } satisfies Logical };
  }
  const row = topics.catalog.expected(
    tx.db,
    topics.viewer,
    request.params.topicId,
    request.body.revision,
  );
  const body = { topicId: row.topicId };
  switch (request.route) {
    case 'updateTopic':
      topics.update(tx, row, request.body, edit);
      return { status: 200, body };
    case 'archiveTopic':
      topics.update(tx, row, { status: 'archived' }, edit);
      return { status: 200, body };
    case 'deleteTopic':
      topics.delete(tx, row);
      return { status: 204 };
    case 'mergeTopic':
      topics.merge(
        tx,
        row,
        topics.catalog.expected(
          tx.db,
          topics.viewer,
          request.body.sourceTopicId,
          request.body.sourceRevision,
        ),
        at,
      );
      return { status: 200, body };
    case 'addTopicMapping':
    case 'updateTopicMapping': {
      const result = topics.putMapping(
        tx,
        row,
        request.body.target,
        at,
        request.route === 'updateTopicMapping'
          ? request.params.mappingId
          : undefined,
      );
      return {
        status:
          request.route === 'addTopicMapping' && result.changed ? 201 : 200,
        body: { ...body, mappingId: result.mapping.id },
      };
    }
    case 'deleteTopicMapping':
      topics.deleteMapping(tx, row, request.params.mappingId, at);
      return { status: 204 };
  }
}

function resolve(
  db: ReadDatabase,
  topics: Topics,
  req: TopicRequest,
  result: ContractReply,
): ContractReply {
  if (result.status === 204) return { status: 204 };
  const logical = result.body as Logical;
  if (!logical.topicId) throw new Error('Invalid topic receipt');
  if (req.route === 'setConversationTopic') {
    const row = topics.catalog.resolve(db, topics.viewer, logical.topicId);
    const decision =
      row &&
      topics
        .readConversationTopics(db, req.params.address)
        .find((item) => item.topicId === row.topicId);
    if (!decision) return errorReply('not_found');
    return { status: result.status, body: decision };
  }
  if (logical.mappingId) {
    const topic = topics.catalog.resolve(db, topics.viewer, logical.topicId);
    if (!topic) return errorReply('not_found');
    const mapping = topics.mappingById(db, topic, logical.mappingId);
    if (!mapping) return errorReply('not_found');
    return {
      status: result.status,
      body: { mapping, revision: topic.revision },
    };
  }
  const detail = topics.readDetail(db, logical.topicId, '', 51);
  const { items, next } = page(
    detail.assignments,
    50,
    ({ address }) => address,
  );
  return {
    status: result.status,
    body: {
      ...detail,
      assignments: assignmentWording(db, items),
      nextCursor: next,
    },
  };
}

/** Membership has already proved each assignment against current scope.
 * The sealed read adds presentation only, without reinterpreting its bases. */
function assignmentWording<T extends { address: string }>(
  db: ReadDatabase,
  rows: readonly T[],
) {
  const ports = conversationViewReads(db);
  const presentation = viewPresentation(
    () => db,
    currentConversationBinding(db),
  );
  return [...chunks(rows)].flatMap((page) => {
    const candidates = page.map(({ address }) => {
      const ref = { itemKind: 'conversation', itemId: 'r-' + address };
      return { ref, value: ports.read(ref).value };
    });
    const staged = finish(presentation.stage(candidates, []));
    return staged.map((stage, i) => {
      const { title, placeLabel } = finish(presentation.wording(stage));
      return { ...page[i]!, label: title, ...(placeLabel && { placeLabel }) };
    });
  });
}

function page<T>(rows: readonly T[], limit: number, id: (item: T) => string) {
  const items = rows.slice(0, limit);
  return { items, next: rows.length > limit ? id(items.at(-1)!) : null };
}

function read(
  db: ReadDatabase,
  topics: Topics,
  req: TopicRequest,
): ContractReply {
  if ('action' in req) throw new Error('Missing topic receipt');
  const { after, limit } = req;
  switch (req.route) {
    case 'listTopics': {
      const result = page(
        topics.readList(db, after, limit + 1),
        limit,
        ({ id }) => id,
      );
      return {
        status: 200,
        body: { topics: result.items, nextCursor: result.next },
      };
    }
    case 'getTopic': {
      const detail = topics.readDetail(
        db,
        req.params.topicId,
        after,
        limit + 1,
      );
      const result = page(detail.assignments, limit, ({ address }) => address);
      return {
        status: 200,
        body: {
          ...detail,
          assignments: assignmentWording(db, result.items),
          nextCursor: result.next,
        },
      };
    }
    case 'listTopicMappings': {
      const topic = topics.catalog.resolve(
        db,
        topics.viewer,
        req.params.topicId,
      );
      if (!topic) return errorReply('not_found');
      const result = page(
        topics.mappingList(db, topic).filter(({ id }) => id > after),
        limit,
        ({ id }) => id,
      );
      return {
        status: 200,
        body: { mappings: result.items, nextCursor: result.next },
      };
    }
    case 'listTopicMappingOptions': {
      const result = page(
        topics.picker(db, after, limit + 1, req.search),
        limit,
        ({ target }) => target.id,
      );
      return {
        status: 200,
        body: { options: result.items, nextCursor: result.next },
      };
    }
    case 'listConversationTopics':
      return {
        status: 200,
        body: {
          decisions: topics.readConversationTopics(db, req.params.address),
        },
      };
  }
}
