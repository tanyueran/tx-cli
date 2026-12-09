import { describe, expect, it, vi } from "vitest";
import { CliError, runInBackgroundScope } from "@tanyueran/agent-common";
import { createInteractiveApprover } from "@tanyueran/agent-core/sandbox/runtime/interactive-approver";
import { createMockChannels } from "./helpers/mock-channels";

// 对应 sandbox-permission.feature → 场景大纲:allow、deny 与 ask 决定工具调用的处理方式
// 对应 sandbox-permission.feature → 场景:本会话授权只复用于当前会话
// 对应 sandbox-permission.feature → 场景:非交互环境中的审批请求失败关闭
describe("createInteractiveApprover.ask", () => {
  it.each(["once", "session", "always", "deny"] as const)(
    "普通命令审批返回用户选择的 %s",
    async (choice) => {
      const channels = createMockChannels();
      const selectSpy = vi
        .spyOn(channels.prompt, "select")
        .mockResolvedValue(choice);
      const approver = createInteractiveApprover(channels);

      const result = await approver.ask(
        "bash(rm -rf build)",
        "命中危险命令规则",
      );

      expect(result).toEqual({ kind: choice });
      expect(channels.output.texts).toContain(
        "\n命令需要审批：bash(rm -rf build)",
      );
      expect(channels.output.texts).toContain("原因：命中危险命令规则");
      const choices = selectSpy.mock.calls[0][1] as Array<{
        title: string;
        value: string;
      }>;
      expect(choices.map((item) => item.value)).toEqual([
        "once",
        "session",
        "always",
        "deny",
      ]);
    },
  );

  it("MCP 工具审批按服务器粒度提供授权选项", async () => {
    const channels = createMockChannels();
    const selectSpy = vi
      .spyOn(channels.prompt, "select")
      .mockResolvedValue("session-server");
    const approver = createInteractiveApprover(channels);

    const result = await approver.ask(
      "mcp__github__create_issue",
      "MCP 工具未命中放行规则",
      {
        mcp: {
          serverName: "github",
          serverKey: "github",
          readOnly: false,
        },
      },
    );

    expect(result).toEqual({ kind: "session-server" });
    expect(channels.output.texts).toContain(
      "\nMCP 工具需要审批：mcp__github__create_issue",
    );
    const choices = selectSpy.mock.calls[0][1] as Array<{
      title: string;
      value: string;
    }>;
    expect(choices.map((item) => item.value)).toEqual([
      "once",
      "session-server",
      "always-server",
      "deny",
    ]);
    expect(choices[1].title).toContain("github");
    expect(choices[2].title).toContain("github");
  });

  it("后台任务作用域内直接拒绝交互审批，不弹出问询", async () => {
    const channels = createMockChannels();
    const selectSpy = vi.spyOn(channels.prompt, "select");
    const approver = createInteractiveApprover(channels);

    const backgroundAsk = runInBackgroundScope(() =>
      approver.ask("bash(git push)", "命中推送规则"),
    );

    await expect(backgroundAsk).rejects.toThrow(CliError);
    await expect(
      runInBackgroundScope(() =>
        approver.ask("bash(git push)", "命中推送规则"),
      ),
    ).rejects.toThrow(/后台任务不支持交互审批/);
    expect(selectSpy).not.toHaveBeenCalled();
    expect(channels.output.texts).toEqual([]);
  });
});

describe("createInteractiveApprover.askEscalation", () => {
  it("沙箱失败后征询是否脱离沙箱重跑并透传确认结果", async () => {
    const channels = createMockChannels();
    const confirmSpy = vi
      .spyOn(channels.prompt, "confirm")
      .mockResolvedValue(true);
    const approver = createInteractiveApprover(channels);

    const approved = await approver.askEscalation(
      "npm install",
      "沙箱内网络不可用",
    );

    expect(approved).toBe(true);
    expect(confirmSpy).toHaveBeenCalledWith(
      "是否脱离沙箱重跑本次命令？（风险自担）",
      false,
    );
    expect(channels.output.texts).toContain("\n命令在沙箱内失败：npm install");
    expect(channels.output.texts).toContain("沙箱内网络不可用");
  });

  it("用户拒绝升级时返回 false", async () => {
    const channels = createMockChannels();
    vi.spyOn(channels.prompt, "confirm").mockResolvedValue(false);
    const approver = createInteractiveApprover(channels);

    await expect(
      approver.askEscalation("npm install", "沙箱内网络不可用"),
    ).resolves.toBe(false);
  });

  it("后台任务作用域内升级审批直接拒绝", async () => {
    const channels = createMockChannels();
    const confirmSpy = vi.spyOn(channels.prompt, "confirm");
    const approver = createInteractiveApprover(channels);

    await expect(
      runInBackgroundScope(() =>
        approver.askEscalation("npm install", "沙箱内网络不可用"),
      ),
    ).rejects.toThrow(/后台任务不支持交互审批/);
    expect(confirmSpy).not.toHaveBeenCalled();
  });
});
