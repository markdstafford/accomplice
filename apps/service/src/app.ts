import { profileHandlers, type ProfileHttp } from './profile-http.js';
import type { SetupRequest } from './onboarding.js';
import type { ViewsHttp } from './views-http.js';
import { topicHandlers, type TopicsHttp } from './topics-http.js';
import {
  attentionActionHandlers,
  type AttentionHttp,
} from './attention-http.js';
import { openDwellThresholdMs } from '@accomplice/attention';
import type { ConversationHttp } from './conversation-http.js';
import {
  participantHandlers,
  type ParticipantDatabase,
} from './participant-http.js';
import { aiHandlers, type AiHttp } from './ai-http.js';
import { setup as slackSetup } from '@accomplice/source-slack';
import type { SourceCoordinator } from './sources/coordinator.js';
import Fastify, {
  type FastifyReply,
  type FastifyRequest,
  type FastifyServerOptions,
} from 'fastify';
import {
  routes,
  type ErrorCode,
  type HealthFailureReason,
  type HealthResponse,
} from '@accomplice/contract';
import { isPrivateSecretRef, LOCAL_ACCESS_ITEM } from '@accomplice/store';
import { validBearer } from './access.js';
import {
  InFlightActions,
  actionIdentity,
  secretReceiptKey,
  errorReply,
  type Mutation,
} from './actions.js';
import { StorageUnavailable } from './database-client.js';
import type { DatabaseFacade } from './database-protocol.js';
import { InvalidRequest, registerRoutes } from './http-contract.js';
import { decodeMarker } from './live/marker.js';
import { PublicationUnavailable } from './live/permit.js';
import type { ManagedSecrets } from './managed-secrets.js';
import { ViewCatchingUp } from './live/transport.js';
import type { LiveTransport } from './live/transport.js';
import { LOOPBACK, type Settings } from './settings.js';

function fail(reply: FastifyReply, code: ErrorCode) {
  const { status, body } = errorReply(code);
  return reply.code(status).send(body);
}

const unavailableDuringBoot: DatabaseFacade = {
  async probe() {
    return false;
  },
  async list() {
    throw new StorageUnavailable();
  },
  async mutate() {
    throw new StorageUnavailable();
  },
};

export interface AppDependencies {
  settings: Settings;
  sources?: SourceCoordinator;
  secrets?: ManagedSecrets;
  accessSecret: Buffer;
  database: DatabaseFacade & Partial<ParticipantDatabase>;
  probeDatabase?: () => boolean;
  now: () => number;
  lifecycle: { status: HealthResponse['status']; reason?: HealthFailureReason };
  version: string;
  logger?: FastifyServerOptions['logger'];
  scratch?: boolean;
  live?: LiveTransport;
  views?: ViewsHttp;
  ai?: AiHttp;
  conversations?: ConversationHttp;
  attention?: AttentionHttp;
  topics?: TopicsHttp;
  profile?: ProfileHttp;
}

export { unavailableDuringBoot };

export function buildApp(deps: AppDependencies) {
  const hosts = new Set([
    `${LOOPBACK}:${deps.settings.port}`,
    `localhost:${deps.settings.port}`,
  ]);

  function guard(
    request: FastifyRequest,
    reply: FastifyReply,
    health = false,
  ): boolean {
    reply.header('Cache-Control', 'no-store');
    const distinct = request.raw.headersDistinct;
    if (
      request.raw.socket.remoteAddress !== LOOPBACK ||
      !hosts.has(request.headers.host ?? '') ||
      (distinct?.host?.length ?? 1) !== 1
    ) {
      fail(reply, 'forbidden');
    } else if (
      (distinct?.authorization?.length ?? 1) !== 1 ||
      !validBearer(request.headers.authorization, deps.accessSecret)
    ) {
      fail(reply, 'unauthorized');
    } else if (Object.hasOwn(request.headers, 'origin')) {
      fail(reply, 'forbidden');
    } else if (!health && deps.lifecycle.status !== 'ready') {
      fail(
        reply,
        deps.lifecycle.status === 'error' ? 'storage_unavailable' : 'starting',
      );
    } else {
      return true;
    }
    return false;
  }

  const app = Fastify({
    bodyLimit: 1024 * 1024,
    disableRequestLogging: true,
    exposeHeadRoutes: false,
    logger: deps.logger ?? false,
    requestIdHeader: false,
    trustProxy: false,
    // Route matching can reject malformed escapes before onRequest runs.
    frameworkErrors: (_error, request, reply) => {
      if (guard(request, reply)) fail(reply, 'invalid_request');
    },
    // Node limits the request line; leave identifier validation to Zod.
    routerOptions: { maxParamLength: Number.MAX_SAFE_INTEGER },
  });

  app.addHook('onRequest', async (request, reply) => {
    guard(
      request,
      reply,
      request.method === 'GET' && request.routeOptions.url === '/health',
    );
  });

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof Error) {
      const code = 'code' in error ? error.code : undefined;
      if (error instanceof InvalidRequest)
        return fail(reply, 'invalid_request');
      if (code === 'FST_ERR_CTP_BODY_TOO_LARGE')
        return fail(reply, 'payload_too_large');
      if (
        code === 'FST_ERR_VALIDATION' ||
        (typeof code === 'string' && code.startsWith('FST_ERR_CTP_'))
      ) {
        return fail(reply, 'invalid_request');
      }
    }
    if (reply.raw.headersSent) {
      reply.raw.destroy();
      return;
    }
    if (error instanceof ViewCatchingUp) return fail(reply, 'view_catching_up');
    if (error instanceof PublicationUnavailable) {
      app.log.warn(
        { code: 'publication_unavailable' },
        'publication unavailable',
      );
      return fail(reply, 'storage_unavailable');
    }
    if (
      error instanceof StorageUnavailable ||
      (error instanceof Error &&
        'code' in error &&
        typeof error.code === 'string' &&
        error.code.startsWith('SQLITE_'))
    ) {
      app.log.warn({ stage: 'storage' }, 'storage unavailable');
      return fail(reply, 'storage_unavailable');
    }
    app.log.error({ stage: 'request' }, 'request failed');
    return fail(reply, 'internal_error');
  });

  app.setNotFoundHandler((_request, reply) => fail(reply, 'not_found'));

  const actions = new InFlightActions();
  const secretKey = secretReceiptKey(deps.accessSecret);
  const conflict = (code: ErrorCode) =>
    app.log.debug({ code }, 'in-flight action conflict');
  const mutate = (identity: string, input: Mutation) => {
    const action = actionIdentity(
      identity,
      routes[input.route].operationId,
      input.params,
      input.body,
    );
    return actions.run(
      action,
      () =>
        deps.database.mutate({
          identity: action,
          input,
          updatedAtMs: deps.now(),
        }),
      conflict,
    );
  };
  function secrets(): ManagedSecrets {
    if (!deps.secrets) throw new StorageUnavailable();
    return deps.secrets;
  }
  function mutateSecret(
    identity: string,
    route: 'putSecret' | 'deleteSecret',
    params: { name: string },
    body?: { value: string },
  ) {
    if (
      params.name === LOCAL_ACCESS_ITEM ||
      params.name.startsWith('ai:') ||
      isPrivateSecretRef(params.name)
    )
      return errorReply('reserved_secret');
    const action = actionIdentity(
      identity,
      routes[route].operationId,
      params,
      body,
      secretKey,
    );
    return actions.run(
      action,
      () => secrets().mutate(action, params.name, body?.value),
      conflict,
    );
  }

  function sources(): SourceCoordinator {
    if (!deps.sources) throw new StorageUnavailable();
    return deps.sources;
  }

  function setup(request: SetupRequest) {
    if (!deps.database.setupRequest) throw new StorageUnavailable();
    return deps.database.setupRequest(request);
  }

  registerRoutes(
    app,
    {
      async getConversation({ params, query }, reply) {
        if (!deps.conversations) throw new StorageUnavailable();
        await deps.conversations.read(params.address, reply, query.properties);
      },
      async getItemAttention({ params, query }, reply) {
        if (!deps.attention) throw new StorageUnavailable();
        await deps.attention.read(
          {
            kind: 'detail',
            itemId: params.id,
            extended: query.includeChoiceState === 'true',
          },
          reply,
        );
      },
      async getAttentionPolicy(_request, reply) {
        if (!deps.attention) throw new StorageUnavailable();
        await deps.attention.read({ kind: 'policy' }, reply);
      },
      async getAttentionTodo(_request, reply) {
        if (!deps.attention) throw new StorageUnavailable();
        await deps.attention.read({ kind: 'todo' }, reply);
      },
      getSettings() {
        return { status: 200, body: { openDwellThresholdMs } };
      },
      ...attentionActionHandlers(
        () => {
          if (!deps.attention) throw new StorageUnavailable();
          return deps.attention;
        },
        actions,
        conflict,
      ),
      ...profileHandlers(
        () => {
          if (!deps.profile) throw new StorageUnavailable();
          return deps.profile;
        },
        actions,
        conflict,
        deps.now,
      ),
      ...topicHandlers(
        () => {
          if (!deps.topics) throw new StorageUnavailable();
          return deps.topics;
        },
        actions,
        conflict,
        deps.now,
      ),
      ...participantHandlers(
        () => {
          if (!deps.database.participantRequest) throw new StorageUnavailable();
          return {
            participantRequest: deps.database.participantRequest.bind(
              deps.database,
            ),
          };
        },
        deps.accessSecret,
        actions,
        conflict,
        deps.now,
        () => {
          if (!deps.profile) throw new StorageUnavailable();
          return deps.profile;
        },
      ),
      ...aiHandlers(
        () => {
          if (!deps.ai) throw new StorageUnavailable();
          return deps.ai;
        },
        deps.accessSecret,
        actions,
        conflict,
      ),
      async health() {
        const status = deps.lifecycle.status;
        const info = { version: deps.version, contractVersion: 1 as const };
        const ok =
          status === 'ready' &&
          (await Promise.resolve()
            .then(() => deps.probeDatabase?.() ?? deps.database.probe())
            .catch(() => false));
        if (!ok && status === 'ready')
          app.log.warn({ stage: 'probe' }, 'database unavailable');
        if (ok)
          return {
            status: 200,
            body: { ...info, status: 'ready', database: 'ok' },
          };
        if (status === 'starting' || status === 'updating')
          return {
            status: 503,
            body: { ...info, status, database: 'unavailable' },
          };
        return {
          status: 503,
          body: {
            ...info,
            status: 'error',
            database: 'unavailable',
            reason: deps.lifecycle.reason ?? 'startup_failed',
          },
        };
      },
      async listConfig({ params: { namespace } }) {
        const result = await deps.database.list(namespace);
        return result.ok
          ? { status: 200, body: { namespace, records: result.value } }
          : errorReply(result.code);
      },
      putConfig({ params, body, identity }) {
        return mutate(identity, { route: 'putConfig', params, body });
      },
      async getSecret({ params: { name } }) {
        if (
          name === LOCAL_ACCESS_ITEM ||
          name.startsWith('ai:') ||
          isPrivateSecretRef(name)
        )
          return errorReply('reserved_secret');
        return {
          status: 200,
          body: { name, present: await secrets().has(name) },
        };
      },
      putSecret({ params, body, identity }) {
        return mutateSecret(identity, 'putSecret', params, body);
      },
      deleteSecret({ params, identity }) {
        return mutateSecret(identity, 'deleteSecret', params);
      },
      getOnboarding: () => setup({ route: 'getOnboarding', now: deps.now() }),
      actOnboardingStep({ identity, params, body }) {
        const route = 'actOnboardingStep';
        const action = actionIdentity(identity, route, params, body);
        return actions.run(
          action,
          () =>
            setup({
              route,
              identity: action,
              step: params.step,
              body,
              now: deps.now(),
            }),
          conflict,
        );
      },
      getSlackSetupProgress: () => setup({ route: 'getSlackSetupProgress' }),
      putSlackSetupProgress({ identity, body }) {
        const route = 'putSlackSetupProgress';
        const action = actionIdentity(identity, route, undefined, body);
        return actions.run(
          action,
          () => setup({ route, identity: action, body, now: deps.now() }),
          conflict,
        );
      },
      listSources: () => sources().list(),
      startSlackSetup: () => ({ status: 200, body: slackSetup() }),
      submitSlackTokens({ identity, body }) {
        const action = actionIdentity(
          identity,
          'submitSlackTokens',
          undefined,
          body,
          secretKey,
        );
        return actions.run(
          action,
          () => sources().submit(action, body),
          conflict,
        );
      },
      notifySlackClientOpen({ identity }) {
        const action = actionIdentity(
          identity,
          'notifySlackClientOpen',
          undefined,
          undefined,
        );
        return actions.run(
          action,
          () => sources().requestSync(action),
          conflict,
        );
      },
      syncSource({ identity, params }) {
        const action = actionIdentity(
          identity,
          'syncSource',
          params,
          undefined,
        );
        return actions.run(
          action,
          () => sources().requestSync(action, params.id),
          conflict,
        );
      },
      recheckSource({ identity, params }) {
        const action = actionIdentity(
          identity,
          'recheckSource',
          params,
          undefined,
        );
        return actions.run(
          action,
          () => sources().recheck(action, params.id),
          conflict,
        );
      },
      disconnectSource({ identity, params }) {
        const action = actionIdentity(
          identity,
          'disconnectSource',
          params,
          undefined,
        );
        return actions.run(
          action,
          () => sources().mutate(action, 'disconnect', params.id),
          conflict,
        );
      },
      forgetSlackSetup({ identity, params }) {
        const action = actionIdentity(
          identity,
          'forgetSlackSetup',
          params,
          undefined,
        );
        return actions.run(
          action,
          () => sources().mutate(action, 'forget', params.id),
          conflict,
        );
      },
      listViews(_, reply) {
        if (!deps.live) throw new StorageUnavailable();
        return deps.live.listViews(reply);
      },
      readPreviewEmoji({ params, query, body }, reply) {
        if (!deps.live) throw new StorageUnavailable();
        return deps.live.previewEmoji(query.view, params.id, body, reply);
      },
      getItemPreview({ params, query }, reply) {
        if (!deps.live) throw new StorageUnavailable();
        return deps.live.preview(query.view, params.id, reply);
      },
      patchView({ params, body, identity }) {
        if (!deps.views) throw new StorageUnavailable();
        const action = actionIdentity(
          identity,
          routes.patchView.operationId,
          params,
          body,
        );
        return actions.run(
          action,
          () => deps.views!.patch(action, params.viewId, body),
          conflict,
        );
      },
      getViewSnapshot({ params: { viewId } }, reply) {
        if (!deps.live?.has(viewId)) return errorReply('not_found');
        return deps.live.snapshot(viewId, reply);
      },
      stream({ query }, reply) {
        const marker =
          query.after === undefined ? undefined : decodeMarker(query.after);
        if (query.after !== undefined && !marker) throw new InvalidRequest();
        const views = new Set(query.views.split(','));
        if (!deps.live || [...views].some((view) => !deps.live!.has(view)))
          return errorReply('not_found');
        return deps.live.stream(views, marker, reply);
      },
      createScratchItem({ params, body, identity }) {
        return mutate(identity, { route: 'createScratchItem', params, body });
      },
      setScratchTitle({ params, body, identity }) {
        return mutate(identity, { route: 'setScratchTitle', params, body });
      },
      setScratchRank({ params, body, identity }) {
        return mutate(identity, { route: 'setScratchRank', params, body });
      },
      hideScratchItem({ params, body, identity }) {
        return mutate(identity, { route: 'hideScratchItem', params, body });
      },
      restoreScratchItem({ params, body, identity }) {
        return mutate(identity, { route: 'restoreScratchItem', params, body });
      },
    },
    deps.scratch ?? false,
  );
  app.addHook('preClose', async () => {
    deps.conversations?.beginDrain();
    deps.live?.closeStreams();
  });
  return app;
}
