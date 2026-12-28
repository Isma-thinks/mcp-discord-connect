// ESLint flat config. Enforces ARCHITECTURE.md section 10 (rules 1, 2, 4).
import js from "@eslint/js";
import tseslint from "typescript-eslint";

const noDiscordOutsideAdapter = {
  name: "discord.js",
  message: "discord.js may only be imported from src/discord/ (ARCHITECTURE.md rule 1).",
};

export default tseslint.config(
  { ignores: ["dist/**", "node_modules/**", "coverage/**", "evals/.build/**", "evals/results/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.ts"],
    languageOptions: {
      parserOptions: {
        projectService: false,
      },
    },
    rules: {
      "no-console": "error",
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_" }],
      "@typescript-eslint/consistent-type-imports": "error",
    },
  },
  {
    // Rule 1: only the Discord adapter imports discord.js.
    files: ["**/*.ts"],
    ignores: ["src/discord/**"],
    rules: {
      "no-restricted-imports": ["error", { paths: [noDiscordOutsideAdapter] }],
    },
  },
  {
    // Evals (V0.2_DESIGN 1.10): the eval runner and fake server can never build a real Discord client or read the
    // real configuration (DISCORD_BOT_TOKEN). This block repeats the discord.js path because it replaces rule 1's options.
    files: ["evals/**/*.ts", "tests/unit/evals/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [noDiscordOutsideAdapter],
          patterns: [
            {
              group: ["**/src/discord/**", "**/src/config/**", "**/src/index.js"],
              message: "Evals use the fakes only: no Discord adapter, no real configuration (V0.2_DESIGN 1.10).",
            },
            {
              group: ["@anthropic-ai/*"],
              message: "Evals drive the Claude Code CLI; no Anthropic SDK or API key (owner decision, ADR-0009).",
            },
          ],
        },
      ],
    },
  },
  {
    // Rule 4: stdout belongs to the SDK transport in index.ts only.
    files: ["src/**/*.ts"],
    ignores: ["src/index.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "MemberExpression[object.name='process'][property.name=/^std(out|in)$/]",
          message: "Only src/index.ts may touch process.stdin or process.stdout (rule 4).",
        },
      ],
    },
  },
  {
    // Rule 2 and 16: the domain is pure. No I/O modules, no services, no clock.
    files: ["src/domain/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            { group: ["node:*", "discord.js", "**/services/**", "**/tools/**", "**/discord/**", "**/config/**", "**/logging/**", "**/store/**"], message: "Domain must stay pure (rule 2)." },
          ],
        },
      ],
      "no-restricted-syntax": [
        "error",
        {
          selector: "CallExpression[callee.object.name='Date'][callee.property.name='now']",
          message: "Domain functions receive time as an argument (rule 16).",
        },
        {
          selector: "NewExpression[callee.name='Date'][arguments.length=0]",
          message: "Domain functions receive time as an argument (rule 16).",
        },
      ],
    },
  },
);
