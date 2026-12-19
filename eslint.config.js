// ESLint flat config: TypeScript with type-aware rules. Main/preload use Node globals,
// the renderer uses browser globals, tests use both.
import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  // .claude/** holds agent worktrees (whole copies of the repo) and runs ESLint out of memory. tests/fixtures/** holds
  // recordings and plain Node scripts that the unit tests start.
  { ignores: ['.claude/**', 'dist/**', 'node_modules/**', 'coverage/**', 'tests/fixtures/**', 'release/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': ['error', { checksVoidReturn: { arguments: false, attributes: false } }],
      '@typescript-eslint/consistent-type-imports': ['error', { fixStyle: 'inline-type-imports' }],
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', caughtErrors: 'none' }],
      'no-console': 'off',
    },
  },
  { files: ['src/main/**/*.ts', 'src/preload/**/*.ts', 'src/keeper/**/*.ts'], languageOptions: { globals: { ...globals.node } } },
  { files: ['src/renderer/**/*.ts'], languageOptions: { globals: { ...globals.browser } } },
  {
    files: ['tests/**/*.ts'],
    languageOptions: { globals: { ...globals.node } },
    // node:test's test() returns a promise that the runner owns.
    rules: { '@typescript-eslint/no-floating-promises': 'off' },
  },
  {
    files: ['scripts/**/*.mjs', 'eslint.config.js'],
    ...tseslint.configs.disableTypeChecked,
    languageOptions: { ...tseslint.configs.disableTypeChecked.languageOptions, globals: { ...globals.node } },
  },
);
