import globals from "globals";

// Start with high-confidence correctness checks for previously unlinted code.
// Keep the existing frontend recommended-rule configuration unchanged.
const correctness = {
  "no-undef": "error",
  "no-unreachable": "error",
  "no-dupe-keys": "error",
  "no-duplicate-case": "error",
  "no-import-assign": "error",
  "no-func-assign": "error",
  "no-class-assign": "error",
  "no-invalid-regexp": "error",
};

export default [
  { ignores: ["build/", "build-smoke/", "dist/", "node_modules/"] },
  {
    files: ["worker/**/*.js"],
    languageOptions: { ecmaVersion: "latest", sourceType: "module",
      globals: { ...globals.serviceworker, ...globals.es2021 } },
    rules: correctness,
  },
  {
    files: ["worker/**/*.test.js"],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
  },
  {
    files: ["scripts/*.mjs"],
    languageOptions: { ecmaVersion: "latest", sourceType: "module",
      globals: { ...globals.node, ...globals.es2021 } },
    rules: correctness,
  },
];
