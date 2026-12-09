import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runCommitFixAction } from "../src/program/command/commit-fix-command";

const mocks = vi.hoisted(() => ({
  simpleGit: vi.fn(),
  checkIsRepo: vi.fn(),
  status: vi.fn(),
  commit: vi.fn(),
  createCliChannels: vi.fn(),
  select: vi.fn(),
}));

vi.mock("simple-git", () => ({
  default: mocks.simpleGit,
}));

vi.mock("../src/channels", () => ({
  createCliChannels: mocks.createCliChannels,
}));

let logSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.simpleGit.mockReturnValue({
    checkIsRepo: mocks.checkIsRepo,
    status: mocks.status,
    commit: mocks.commit,
  });
  mocks.createCliChannels.mockReturnValue({
    prompt: { select: mocks.select },
  });
  mocks.checkIsRepo.mockResolvedValue(true);
  mocks.status.mockResolvedValue({ staged: ["src/index.ts"] });
  mocks.commit.mockResolvedValue(undefined);
  mocks.select.mockResolvedValue("confirm");
  logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

// 对应 file-and-server.feature → 场景:确认后按规范提交 ONES 修复信息
// 对应 file-and-server.feature → 场景大纲:不满足提交条件或用户取消时不创建提交
describe("runCommitFixAction", () => {
  it("当前目录不是 git 仓库时直接失败", async () => {
    mocks.checkIsRepo.mockResolvedValue(false);

    await expect(runCommitFixAction(["#532311", "标题"])).rejects.toThrow(
      "当前目录不是一个git仓库",
    );
    expect(mocks.status).not.toHaveBeenCalled();
    expect(mocks.commit).not.toHaveBeenCalled();
  });

  it("暂存区为空时提示先执行 git add", async () => {
    mocks.status.mockResolvedValue({ staged: [] });

    await expect(runCommitFixAction(["#532311", "标题"])).rejects.toThrow(
      "暂存区为空，请先执行 git add 添加要提交的文件",
    );
    expect(mocks.commit).not.toHaveBeenCalled();
  });

  it("用户取消时不提交", async () => {
    mocks.select.mockResolvedValue("cancel");

    await runCommitFixAction(["#532311", "标题"]);

    expect(mocks.commit).not.toHaveBeenCalled();
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("已取消"));
    const choices = mocks.select.mock.calls[0][1] as Array<{
      title: string;
      value: string;
    }>;
    expect(choices.map((item) => item.value)).toEqual(["confirm", "cancel"]);
  });

  it("确认后按 ONES 格式转换并提交", async () => {
    await runCommitFixAction(["#532311", "优化", "属性设置"]);

    expect(logSpy).toHaveBeenCalledWith(
      expect.stringContaining("commit message: fix(#532311): 优化 属性设置"),
    );
    expect(mocks.commit).toHaveBeenCalledWith(
      "fix(#532311): 优化 属性设置",
    );
    expect(logSpy).toHaveBeenCalledWith(
      expect.stringContaining("提交成功"),
    );
  });

  it("不符合 ONES 格式时按原文提交", async () => {
    await runCommitFixAction(["feat: 普通提交"]);

    expect(mocks.commit).toHaveBeenCalledWith("feat: 普通提交");
  });

  it("git commit 失败时包装为可读错误", async () => {
    mocks.commit.mockRejectedValue(new Error("pre-commit hook failed"));

    await expect(runCommitFixAction(["#532311", "标题"])).rejects.toThrow(
      "提交失败: pre-commit hook failed",
    );
  });
});
