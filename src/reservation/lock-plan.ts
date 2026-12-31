/** 上鎖計畫過時最多重讀幾次。每次都要剛好有別人在讀計畫和上鎖之間提交，實際上用不到這麼多次；上限只防止程式錯誤造成無限迴圈 */
export const REPLAN_LIMIT = 10;

/** 交易裡要用到上鎖計畫以外的列：計畫讀出之後別人剛好改了資料 */
export class StaleLockPlanError extends Error {
  constructor() {
    super("上鎖計畫過時，請重讀計畫後重來");
    this.name = "StaleLockPlanError";
  }
}

/** 需要的列都在上鎖計畫裡才往下做；否則丟出 StaleLockPlanError，撤回交易、放開全部的鎖 */
export function requirePlanned(needed: number[], planned: number[]): void {
  if (needed.some((id) => !planned.includes(id))) throw new StaleLockPlanError();
}

type Commands = Record<string, (...args: never[]) => Promise<unknown>>;

/**
 * 包住指令：上鎖計畫過時（StaleLockPlanError）時整個指令重來，重新讀計畫、重新檢查。
 * 指令在交易提交之前不會留下任何寫入，所以重來不會重複。
 */
export function withReplan<C extends Commands>(commands: C): C {
  const wrap =
    (command: Commands[string]): Commands[string] =>
    async (...args) => {
      for (let attempt = 0; ; attempt++) {
        try {
          return await command(...args);
        } catch (err) {
          if (attempt >= REPLAN_LIMIT || !(err instanceof StaleLockPlanError)) throw err;
        }
      }
    };
  return Object.fromEntries(Object.entries(commands).map(([name, command]) => [name, wrap(command)])) as C;
}
