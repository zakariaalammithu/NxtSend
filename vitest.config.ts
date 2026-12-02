import { defineConfig } from "vitest/config";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      // Mirror the "@/*" path alias from tsconfig.json so unit tests can
      // import application modules exactly the way the app does.
      "@": path.resolve(rootDir, "./src"),
      // Mirror the "zod" path mapping from tsconfig.json so tests
      // resolve the same compat shim production runs against. Without
      // this, tests resolve real zod v3 and the shim subclasses
      // (ZodArray/ZodRecord in src/lib/validation/primitives.ts)
      // crash under it.
      zod: path.resolve(rootDir, "./src/lib/compat/zod.ts"),
    },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
  },
});
