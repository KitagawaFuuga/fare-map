// PR で変わった lib/ のファイルだけを測るときの設定（.github/workflows/mutation-pr.yml）。
// 壊すファイルは --mutate で渡す。見逃しが1つでもあれば失敗にする
// （docs/decisions/0004-mutation-testing.md の段階3）。結果の変わらない書き換えは
// `// Stryker disable next-line <Mutator>: 理由` で外す。
// 壊せる箇所が0件（全部 disable）のときはスコアが出ず、失敗にならない。
// @ts-check
import base from "./stryker.config.mjs";

/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
export default {
  ...base,
  thresholds: { ...base.thresholds, break: 100 },
};
