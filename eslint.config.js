import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist/**", "node_modules/**", "coverage/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      // S3: never execute content.
      "no-eval": "error",
      "no-implied-eval": "error",
      "no-new-func": "error",
      "no-restricted-imports": [
        "error",
        {
          paths: [
            { name: "child_process", message: "S3: frugal never spawns processes." },
            { name: "node:child_process", message: "S3: frugal never spawns processes." },
            { name: "http", message: "S1: use the loopback-guarded fetch in src/net.ts." },
            { name: "node:http", message: "S1: use the loopback-guarded fetch in src/net.ts." },
            { name: "https", message: "S1: use the loopback-guarded fetch in src/net.ts." },
            { name: "node:https", message: "S1: use the loopback-guarded fetch in src/net.ts." },
            { name: "net", message: "S1: no raw sockets." },
            { name: "node:net", message: "S1: no raw sockets." },
            { name: "vm", message: "S3: no dynamic code." },
            { name: "node:vm", message: "S3: no dynamic code." }
          ]
        }
      ],
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", caughtErrors: "none" }]
    }
  },
  {
    files: ["test/**", "scripts/**", "bench/**"],
    languageOptions: { globals: { console: "readonly", process: "readonly", Buffer: "readonly", URL: "readonly", performance: "readonly", setTimeout: "readonly" } },
    rules: { "no-restricted-imports": "off" }
  }
);
