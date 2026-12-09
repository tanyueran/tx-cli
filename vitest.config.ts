import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/*/test/**/*.test.ts"],
    globalSetup: ["packages/cli/test/global-setup.ts"],
    coverage: {
      include: ["packages/*/src/**/*.ts"],
      // 纯类型文件（types.ts 与仅含 interface/type 的 mode.ts）、barrel 导出不计入，
      // 避免 0 行文件稀释分母；CLI 入口与子命令由真实进程 E2E 覆盖，
      // 子进程覆盖率不在此采集，因此命令实现的 in-process 数字会偏低（不代表未测试）
      exclude: [
        "**/index.ts",
        "**/types.ts",
        "**/mode.ts",
        "packages/cli/src/cli.ts",
      ],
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
