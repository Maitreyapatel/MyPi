import tseslint from 'typescript-eslint';
export default tseslint.config(
  // Research eval fixtures are plain CommonJS on purpose (they must run on any Node).
  { ignores: ['**/dist/**', '**/node_modules/**', '.local/**', 'evals/research/**/*.js'] },
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },
);
