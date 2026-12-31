# 0021: effect や地図のイベントから最新の props を読むときは useEffectEvent を使い、描画中の ref への代入は構文木のテストで止める

- 日付: 2026-12-30
- 状態: 採用
- 決めた人: AI

## 背景

BudgetInput と MapView は、一度だけ作る effect（地図の初期化など）や地図のイベントから最新の props を読むため、
描画中に `xxxRef.current = 値` と代入していた。React は初期化のとき以外、描画中に ref.current を読み書きしないよう定めている
（react.dev/reference/react/useRef）。並行描画で描画が捨てられると、画面に出ていない props が ref に残る（#103）。

## 選択肢

- 案A: `useEffectEvent` に置き換える。effect の中や、effect で登録したイベントから最新の props を読むための React 19.2 以降の API。
  ref と代入の effect の組を書かずに済み、宣言の順番を気にしなくてよい。effect とその中で登録したハンドラからしか呼べない
- 案B: ref は残し、代入を useLayoutEffect（または useEffect）に移す。読む effect より前に宣言する必要があり、順番を誤ると古い値を読む
- 再発を止める方法
  - 案C: eslint-plugin-react-hooks（`react-hooks/refs`）を入れる。依存の追加になり、自動修正の範囲では入れられない
  - 案D: components/・hooks/ のコンポーネントとフックの本体で `.current` へ代入している箇所を、TypeScript の構文木で探す単体テストを足す。
    名前（大文字・use で始まる）で関数を見分けるだけの簡単な検査で、読むほうや別名経由の書き込みは見ない

## 決定

案A と案D。宣言の順番に頼らずに済み、依存を足さずに今すぐ止められるため。

## 結果

`lib/__tests__/no-ref-write-in-render.test.ts` が、本体での代入を見つけると落ちる。
描画中に ref を読む誤りや、名前の規則から外れた関数の中の誤りは見逃す。react-hooks の lint を入れるときは、このテストを外してよい。
