import { describe, expect, it } from "vitest";
import { REPLAN_LIMIT, requirePlanned, withReplan } from "./lock-plan";

describe("上鎖計畫過時時重讀計畫、整個指令重來", () => {
  it("每次重來都重新讀計畫；計畫涵蓋需要的列時回傳結果", async () => {
    let calls = 0;
    const { run } = withReplan({
      run: async (needed: number) => {
        const planned = [++calls];
        requirePlanned([needed], planned);
        return `第 ${calls} 次`;
      },
    });

    expect(await run(3)).toBe("第 3 次");
  });

  it("一直過時時，重來到上限就丟出錯誤，不會無限重來", async () => {
    let calls = 0;
    const { run } = withReplan({
      run: async () => {
        calls++;
        requirePlanned([1], []);
      },
    });

    await expect(run()).rejects.toMatchObject({ name: "StaleLockPlanError" });
    expect(calls).toBe(REPLAN_LIMIT + 1);
  });

  it("其他錯誤不重來", async () => {
    let calls = 0;
    const { run } = withReplan({
      run: async () => {
        calls++;
        throw new Error("別的錯誤");
      },
    });

    await expect(run()).rejects.toThrow("別的錯誤");
    expect(calls).toBe(1);
  });
});
