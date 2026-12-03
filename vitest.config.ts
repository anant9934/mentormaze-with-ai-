import { defineConfig } from "vitest/config";
import path from "path";

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    fileParallelism: false,
    // bcrypt cost-12 hashing (~0.6s each) makes the password-lifecycle tests exceed the
    // 5s default under full-suite load; they pass comfortably in isolation.
    testTimeout: 20000,
    include: ["tests/**/*.test.ts"],
    // "**/._*" = macOS AppleDouble metadata files, which are not real test files.
    exclude: ["node_modules", "references", ".next", "**/._*"],
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./"),
    },
  },
});

