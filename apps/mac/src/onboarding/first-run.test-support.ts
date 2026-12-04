import {
  checklistStep,
  onboardingStep,
  type Onboarding,
  type OnboardingAction,
  type OnboardingStep,
  type Profile,
  type ProfileSuggestions,
  type SlackSetupAction,
  type SlackSetupProgress,
} from '@accomplice/contract';

export function emptyProfile(): Profile {
  return {
    manager: null,
    vips: [],
    team: [],
    importantChannels: [],
    topicsByRelationship: { owner: [], contributor: [], following: [] },
  };
}
export const emptySuggestions: ProfileSuggestions = {
  people: [],
  channels: [],
  topicStarters: [],
  history: {
    status: 'not-started',
    from: null,
    to: null,
    messagesConsidered: 0,
  },
};

export function fakeFirstRun(finished = false) {
  const value: Onboarding = {
    selectedSource: null,
    finishedAt: finished ? 1 : null,
    nextStep: null,
    steps: onboardingStep.options.map((id) => ({
      id,
      status: finished ? 'skipped' : 'pending',
      applicable: id !== 'connect-slack' && id !== 'important-channels',
    })),
  };
  const snapshot = () => {
    value.nextStep =
      value.steps.find(
        ({ applicable, status }) => applicable && status === 'pending',
      )?.id ?? null;
    return Response.json(value);
  };
  return (url: URL, init?: RequestInit) => {
    const step = value.steps.find(
      ({ id }) => id === (url.pathname.split('/').at(-1) as OnboardingStep),
    );
    if (!step || init?.method !== 'POST') return snapshot();
    const body = JSON.parse(String(init?.body)) as OnboardingAction;
    if (body.action === 'select-source') {
      value.selectedSource = body.source;
      step.status = 'completed';
      for (const row of value.steps) row.applicable = true;
    } else if (body.action === 'finish') value.finishedAt ??= 100;
    else if (step.status !== 'completed')
      step.status = body.action === 'skip' ? 'skipped' : 'completed';
    return snapshot();
  };
}

export function fakeChecklist() {
  let state: SlackSetupProgress = {
    currentStep: 'create-app',
    appCreated: false,
    appInstalled: false,
    revision: 0,
  };
  return (init?: RequestInit) => {
    if (init?.method === 'PUT') {
      const input = JSON.parse(String(init.body)) as SlackSetupAction;
      const mark = input.action === 'mark-done';
      state = {
        revision: state.revision + 1,
        currentStep: mark
          ? checklistStep.options[
              checklistStep.options.indexOf(input.step) + 1
            ]!
          : input.step,
        appCreated: state.appCreated || (mark && input.step === 'create-app'),
        appInstalled:
          state.appInstalled || (mark && input.step === 'install-app'),
      };
    }
    return Response.json(state);
  };
}
