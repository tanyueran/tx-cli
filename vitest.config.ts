import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/*/test/**/*.test.ts"],
    globalSetup: ["packages/cli/test/global-setup.ts"],
    coverage: {
      include: ["packages/*/src/**/*.ts"],
      // 纯类型文件、barrel 导出与 CLI 进程入口不计入覆盖率，
      // 避免 0 行文件稀释分母；CLI 入口由真实进程 E2E 覆盖，子进程覆盖率不在此采集
      exclude: ["**/index.ts", "**/types.ts", "packages/cli/src/cli.ts"],
      reporter: ["text", "html", "json-summary"],
      thresholds: {
        statements: 75,
        branches: 70,
        functions: 75,
        lines: 75,
      },
    },
  },
  resolve: {
    alias: {
      "@tanyueran/agent-core": new URL("./packages/agent-core/src", import.meta.url).pathname,
      "@tanyueran/agent-common": new URL("./packages/agent-common/src", import.meta.url).pathname,
      "@tanyueran/agent-scaffold": new URL("./packages/agent-scaffold/src", import.meta.url).pathname,
      "@tanyueran/cli": new URL("./packages/cli/src", import.meta.url).pathname,
    },
  },
});
