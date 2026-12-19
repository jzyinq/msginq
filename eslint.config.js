import js from '@eslint/js';
import svelte from 'eslint-plugin-svelte';
import globals from 'globals';
import tseslint from 'typescript-eslint';

// Type correctness is tsc's job (`npm run typecheck`); this config stays
// type-unaware so linting is fast and every file is covered, including the
// plain-JS scripts that no tsconfig reaches.
export default tseslint.config(
  {
    ignores: [
      '**/node_modules/',
      '**/dist/',
      'coverage/',
      'playwright-report/',
      'test-results/',
      '.opencode/',
      '.piwicode/',
      '.superpowers/',
    ],
  },

  js.configs.recommended,

  // Parser and rules for TypeScript sources; the TS variants disable the
  // core rules they replace.
  tseslint.configs.base,
  tseslint.configs.recommended,

  {
    files: ['**/*.ts', '**/*.mts', '**/*.js', '**/*.mjs'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: { ...globals.node, ...globals.browser },
    },
    rules: {
      // Test doubles and e2e probes reach into `window`; casting through
      // `any` there is the house style, not a smell worth fighting.
      '@typescript-eslint/no-explicit-any': 'off',
      // The text validators reject control characters on purpose; the rule
      // exists to catch accidental ones, and every hit here is deliberate.
      'no-control-regex': 'off',
      // `_`-prefixed names and rest-destructuring discards are the house way
      // to say "intentionally unused".
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          args: 'after-used',
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          ignoreRestSiblings: true,
        },
      ],
    },
  },

  {
    // The TS rule set switched off core no-unused-vars everywhere, and its
    // own variant only matches *.ts — re-enable the core rule for scripts.
    files: ['**/*.mjs', '**/*.js'],
    rules: {
      'no-unused-vars': [
        'error',
        {
          args: 'after-used',
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          ignoreRestSiblings: true,
        },
      ],
    },
  },

  // Svelte components: the plugin's parser, with TypeScript inside <script>.
  ...svelte.configs['flat/recommended'],
  {
    files: ['**/*.svelte'],
    languageOptions: {
      globals: globals.browser,
      parserOptions: { parser: tseslint.parser, extraFileExtensions: ['.svelte'] },
    },
    rules: {
      // Sets and URLs here are parsed or copied outside reactive rendering;
      // SvelteSet/SvelteURL would add tracking the app does not use.
      'svelte/prefer-svelte-reactivity': 'off',
    },
  },
);
