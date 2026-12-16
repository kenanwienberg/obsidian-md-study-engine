import { defineConfig } from "eslint/config";
import obsidianmd from "eslint-plugin-obsidianmd";
import globals from "globals";

export default defineConfig([
  {
    ignores: [
      "node_modules/**",
      "main.js",
      "dist/**",
      "esbuild.config.mjs",
      "version-bump.mjs",
      "scripts/**",
      "eslint.config.mjs",
    ],
  },
  ...obsidianmd.configs.recommended,
  {
    // Standalone Node executable, embedded only as text in the mobile plugin.
    files: ["src/cli/**/*.ts"],
    rules: { "obsidianmd/no-nodejs-modules": "off" },
  },
  {
    files: ["**/*.ts"],
    languageOptions: {
      globals: {
        ...globals.browser,
      },
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
]);
