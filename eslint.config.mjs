import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

// Next.js 官方設定：core-web-vitals（含 react、react-hooks、jsx-a11y、@next/next）
// 加上 typescript（typescript-eslint recommended）。
export default defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    rules: {
      // 用解構剩餘參數去掉欄位（const { replyToken: _, ...rest } = ...）是刻意的寫法
      "@typescript-eslint/no-unused-vars": ["warn", { ignoreRestSiblings: true }],
    },
  },
  globalIgnores([".next/**", "out/**", "build/**", "next-env.d.ts"]),
]);
