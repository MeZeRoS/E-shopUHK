import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

const REACT = { group: ["react", "react-dom", "react-dom/*", "react-router"], message: "Only views and containers may use React." };
const NO_NETWORK = [
  { name: "fetch", message: "Network calls belong in src/models." },
  { name: "XMLHttpRequest", message: "Network calls belong in src/models." },
];

export default tseslint.config(
  { ignores: ["dist", "node_modules", "test-results", "playwright-report"] },
  js.configs.recommended,
  {
    files: ["**/*.{ts,tsx}"],
    extends: [...tseslint.configs.recommendedTypeChecked, ...tseslint.configs.stylisticTypeChecked],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    linterOptions: { reportUnusedDisableDirectives: "error" },
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/ban-ts-comment": "error",
      "@typescript-eslint/consistent-type-imports": "error",
      "@typescript-eslint/switch-exhaustiveness-check": ["error", { considerDefaultExhaustiveForUnions: true }],
    },
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    plugins: { "react-hooks": reactHooks },
    rules: { "react-hooks/rules-of-hooks": "error", "react-hooks/exhaustive-deps": "error" },
  },
  // MVP boundaries (CLAUDE.md 3.2).
  {
    files: ["src/models/**", "src/i18n/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        { patterns: [REACT, { group: ["**/presenters/**", "**/views/**", "**/router/**"], message: "Models know nothing about the layers above." }] },
      ],
    },
  },
  {
    files: ["src/presenters/**"],
    ignores: ["src/presenters/usePresenter.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        { patterns: [REACT, { group: ["**/views/**", "**/router/**"], message: "Presenters know nothing about views." }] },
      ],
      "no-restricted-globals": ["error", ...NO_NETWORK, "window", "document"],
    },
  },
  {
    files: ["src/views/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            { group: ["**/models/**"], message: "Views are passive: take state and callbacks from a presenter." },
            { group: ["**/router/**"], message: "Views do not depend on containers." },
            { regex: "/presenters/", allowTypeImports: true, message: "Views may import only types from presenters." },
          ],
        },
      ],
      "no-restricted-globals": ["error", ...NO_NETWORK],
    },
  },
);
