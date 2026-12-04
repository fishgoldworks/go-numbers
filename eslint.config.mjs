import js from '@eslint/js';
import globals from 'globals';
import ts from 'typescript-eslint';
import { readabilityPlugins, readabilityRules } from './scripts/readability.mjs';
export default [
  {
    ignores: [
      'node_modules/**',
      'package/**',
      'artifacts/**',
      'coverage/**',
      '**/temp/**',
      '**/.tmp/**',
      '.go-numbers-build-*/**'
    ]
  },
  {
    ...js.configs.recommended,
    files: ['**/*.{js,cjs,mjs}'],
    languageOptions: { ecmaVersion: 'latest', sourceType: 'commonjs', globals: globals.node },
    rules: { ...js.configs.recommended.rules, 'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none' }] }
  },
  { files: ['**/*.mjs'], languageOptions: { sourceType: 'module' } },
  ...ts.configs.recommended.map((config) => ({ ...config, files: ['**/*.{ts,mts,cts}'] })),
  {
    files: ['**/*.{ts,mts,cts}'],
    languageOptions: { globals: globals.node, parserOptions: { tsconfigRootDir: import.meta.dirname } },
    rules: { '@typescript-eslint/no-require-imports': ['error', { allowAsImport: true }] }
  },
  // Authored CommonJS declaration namespaces model the existing export= API.
  {
    files: ['**/*.d.ts', '**/*.d.mts'],
    rules: { '@typescript-eslint/no-namespace': 'off', '@typescript-eslint/no-wrapper-object-types': 'off' }
  },
  // Consumer fixtures intentionally retain unused typed bindings and rejected calls.
  { files: ['test/types/**'], rules: { '@typescript-eslint/no-unused-vars': 'off' } },
  {
    files: ['**/*.{js,cjs,mjs,ts,cts,mts}'],
    plugins: readabilityPlugins,
    rules: {
      ...readabilityRules,
      'no-restricted-syntax': [
        'error',
        { selector: 'IfStatement > ReturnStatement', message: 'Put conditional returns inside braced blocks.' }
      ]
    }
  },
  // Physical readability fixtures deliberately exercise both suppression forms.
  { files: ['test/readability-fixture.ts'], rules: { '@typescript-eslint/ban-ts-comment': 'off' } },
  // This byte-identical shared checker is maintained at its canonical owner.
  {
    files: ['scripts/lib/check-library-readme.cjs'],
    rules: {
      'jsdoc/lines-before-block': 'off',
      '@stylistic/padding-line-between-statements': 'off',
      'no-restricted-syntax': 'off'
    }
  }
];
