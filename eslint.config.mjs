import nx from '@nx/eslint-plugin';
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import noOneOffStyles from './tools/style-policy/no-one-off-styles.mjs';
import {
  clientAppGlobs,
  clientAppTags,
} from './tools/style-policy/project-tags.mjs';

const upstream = ['layer:platform', 'scope:contract'];
const properties = [...upstream, 'concept:properties'];
const sources = [...properties, 'concept:sources'];
const participants = [...sources, 'concept:participants'];
const conversations = [...participants, 'concept:conversations'];
const attention = [
  ...conversations,
  'concept:lifecycle',
  'concept:topics',
  'concept:attention',
];

const allowedTags = {
  'scope:client': ['scope:contract', 'purpose:ui'],
  'scope:contract': ['scope:contract'],
  'scope:service': ['scope:service', 'scope:contract'],
  'layer:platform': ['layer:platform'],
  'concept:properties': properties,
  'concept:sources': sources,
  'concept:participants': participants,
  'concept:conversations': conversations,
  'concept:lifecycle': [...conversations, 'concept:lifecycle'],
  'concept:topics': [...conversations, 'concept:topics'],
  'concept:attention': attention,
  'concept:views': [...attention, 'concept:views'],
};

export default tseslint.config(
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    plugins: { '@nx': nx },
    rules: {
      '@nx/enforce-module-boundaries': [
        'error',
        {
          depConstraints: [
            {
              allSourceTags: clientAppTags,
              onlyDependOnLibsWithTags: ['scope:contract', 'purpose:ui'],
            },
            {
              allSourceTags: ['scope:client', 'type:lib'],
              onlyDependOnLibsWithTags: ['scope:contract'],
            },
            { sourceTag: 'purpose:ui', onlyDependOnLibsWithTags: [] },
            ...Object.entries(allowedTags).map(
              ([sourceTag, onlyDependOnLibsWithTags]) => ({
                sourceTag,
                onlyDependOnLibsWithTags,
              }),
            ),
          ],
        },
      ],
    },
  },
  {
    files: [
      'apps/mac/src/**/*.{ts,tsx}',
      'packages/ui/src/components/**/*.{ts,tsx}',
    ],
    plugins: {
      'accomplice-style': { rules: { 'no-one-off': noOneOffStyles } },
    },
    rules: { 'accomplice-style/no-one-off': 'error' },
  },
  {
    files: ['packages/ui/src/components/**/*.{ts,tsx}'],
    rules: {
      'accomplice-style/no-one-off': ['error', { semanticOnly: true }],
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['**/tokens/**', '**/lab/**'],
              message:
                'Components consume semantic roles, not token inputs or the lab.',
            },
          ],
        },
      ],
    },
  },
  {
    files: [
      'apps/**/*.{ts,tsx}',
      'packages/**/*.{ts,tsx}',
      'tools/**/*.{ts,tsx}',
    ],
    ignores: [...clientAppGlobs(), 'packages/ui/**'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector:
            'ImportExpression[source.value=/^@accomplice\\/ui(?:\\/|$)/]',
          message: 'Only client applications may import @accomplice/ui.',
        },
        {
          selector:
            ':matches(ImportDeclaration, ExportNamedDeclaration, ExportAllDeclaration)[source.value=/^@accomplice\\/ui(?:\\/|$)/]',
          message: 'Only client applications may import @accomplice/ui.',
        },
      ],
    },
  },
  {
    files: ['packages/ui/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector:
            ':matches(ImportDeclaration, ExportNamedDeclaration, ExportAllDeclaration, ImportExpression)[source.value=/^@accomplice\\//]',
          message: '@accomplice/ui may not import another workspace project.',
        },
      ],
    },
  },
  {
    files: ['packages/contract/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '^@accomplice/',
              message:
                'The contract cannot depend on another workspace project.',
            },
          ],
        },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: 'ImportExpression[source.value=/^@accomplice\\//]',
          message: 'The contract cannot depend on another workspace project.',
        },
      ],
    },
  },
  {
    files: ['packages/sdk/src/**/*.ts'],
    ignores: ['**/*.test.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '^(?!@accomplice/contract$|\\.).+',
              message: 'Use platform APIs and the contract in the SDK.',
            },
          ],
        },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: 'ImportExpression',
          message: 'Keep SDK runtime dependencies explicit.',
        },
      ],
    },
  },
);
