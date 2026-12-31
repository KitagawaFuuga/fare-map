import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// React は、初期化のとき以外、描画中に ref.current を読み書きしないよう定めている
// （react.dev/reference/react/useRef の Caveats）。並行描画で描画が捨てられると、
// 画面に出ていない props が ref に残るため。最新の props は useEffectEvent か effect で渡す。
// eslint の react-hooks を入れていないので、コンポーネントとフックの本体（入れ子の関数の外）で
// `xxx.current = ...` と代入している箇所を構文木から探して止める。
const DIRS = ["components", "hooks"];

// 関数の名前から、コンポーネント（大文字で始まる）かフック（use で始まる）かを見る
function isRenderFunction(fn: ts.SignatureDeclaration): boolean {
  let name: string | undefined;
  if (ts.isFunctionDeclaration(fn)) {
    // export default function Foo() は名前で、名前の無い default export もコンポーネントとみなす
    name = fn.name?.text ?? "Default";
  } else if (
    ts.isVariableDeclaration(fn.parent) &&
    ts.isIdentifier(fn.parent.name)
  ) {
    name = fn.parent.name.text;
  }
  return name !== undefined && /^(?:[A-Z]|use[A-Z])/.test(name);
}

function findRenderRefWrites(file: string, source: string): string[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(node.left) &&
      node.left.name.text === "current"
    ) {
      let fn: ts.Node | undefined = node.parent;
      while (fn && !ts.isFunctionLike(fn)) fn = fn.parent;
      if (fn && isRenderFunction(fn as ts.SignatureDeclaration)) {
        const { line } = sf.getLineAndCharacterOfPosition(node.getStart());
        found.push(`${file}:${line + 1} ${node.left.getText()}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

describe("描画中に ref.current へ代入しない", () => {
  it("検査そのものが、本体での代入を見つけ、effect の中の代入は見逃す", () => {
    const src = `
      export default function Foo({ v }) {
        const r = useRef(v);
        r.current = v;
        useEffect(() => { r.current = v; });
      }
      function useBar(v) { const r = useRef(v); r.current = v; }
    `;
    expect(findRenderRefWrites("x.tsx", src)).toEqual([
      "x.tsx:4 r.current",
      "x.tsx:7 r.current",
    ]);
  });

  it("components/ と hooks/ のコンポーネント・フックの本体で ref.current に代入していない", () => {
    const root = process.cwd();
    const offenders: string[] = [];
    let count = 0;
    for (const dir of DIRS) {
      for (const entry of readdirSync(path.join(root, dir))) {
        if (!/\.tsx?$/.test(entry)) continue;
        count++;
        const rel = `${dir}/${entry}`;
        offenders.push(
          ...findRenderRefWrites(
            rel,
            readFileSync(path.join(root, rel), "utf8"),
          ),
        );
      }
    }
    expect(count).toBeGreaterThan(0);
    expect(offenders).toEqual([]);
  });
});
