/** キーボードショートカットの一元定義。
 *
 * これ以前は「実際のキー判定(main.tsのkeydownハンドラ)」「メニューの表示用ヒント文字列」
 * 「ボタンのtitle属性」の3箇所に同じキー割り当てが別々にハードコードされていて、互いに
 * 連動していなかった。ここで「アクションID→キー割り当て」のテーブルを1つに統一し、
 * 設定画面からの編集・メニュー表示・ボタン表示のすべてがこのテーブルを参照するようにする。
 *
 * バインディング文字列の形式は常に "Ctrl+Alt+Shift+キー" の順(押されている分だけ連結)、
 * 単一文字キーは常に大文字("P"等)、それ以外は `KeyboardEvent.key` の値そのまま("Delete"等)。
 * この形式に統一してあるので、イベントから作った文字列とデフォルト値の文字列は単純な
 * 文字列比較だけで一致判定できる(別途パーサーを用意する必要がない)。
 */

export type ActionId =
  // ファイル
  | "newDocument"
  | "open"
  | "loadNew"
  | "loadAdd"
  | "loadBatch"
  | "save"
  | "saveAs"
  | "exportActive"
  | "exportBatch"
  // 編集
  | "clearLayer"
  | "fillLayer"
  | "undo"
  | "redo"
  | "copy"
  | "cut"
  | "paste"
  | "scaleRotateTransform"
  | "freeTransform"
  | "changeColor"
  | "changeBrushSize"
  | "increaseBrushSize"
  | "decreaseBrushSize"
  | "newVariant"
  | "deleteVariant"
  // 選択範囲
  | "deselect"
  | "selectAll"
  // ツール(デフォルトは英語名の頭文字)
  | "toolPencil"
  | "toolBrush"
  | "toolTransparentBrush"
  | "toolDotPen"
  | "toolEraser"
  | "toolBucketFill"
  | "toolEyedropper"
  | "toolMove"
  | "toolRectSelect"
  | "toolEllipseSelect"
  | "toolLassoSelect"
  | "toolAutoSelect"
  | "toolGradient"
  | "toolShape";

export type ShortcutGroup = "file" | "edit" | "selection" | "tool";

export const SHORTCUT_GROUP_LABELS: Record<ShortcutGroup, string> = {
  file: "ファイル",
  edit: "編集",
  selection: "選択範囲",
  tool: "ツール"
};

interface ShortcutDef {
  label: string;
  group: ShortcutGroup;
}

/** 設定画面に表示する順序もこのオブジェクトのキー順に従う。 */
export const SHORTCUT_DEFS: Record<ActionId, ShortcutDef> = {
  newDocument: { label: "新規", group: "file" },
  open: { label: "開く", group: "file" },
  loadNew: { label: "新規に読み込み", group: "file" },
  loadAdd: { label: "追加で読み込み", group: "file" },
  loadBatch: { label: "一括読み込み", group: "file" },
  save: { label: "保存", group: "file" },
  saveAs: { label: "別名保存", group: "file" },
  exportActive: { label: "出力", group: "file" },
  exportBatch: { label: "一括出力", group: "file" },

  clearLayer: { label: "消去", group: "edit" },
  fillLayer: { label: "塗りつぶし", group: "edit" },
  undo: { label: "戻る", group: "edit" },
  redo: { label: "進む", group: "edit" },
  copy: { label: "コピー", group: "edit" },
  cut: { label: "切り取り", group: "edit" },
  paste: { label: "貼り付け", group: "edit" },
  scaleRotateTransform: { label: "拡大・縮小・回転", group: "edit" },
  freeTransform: { label: "自由変形", group: "edit" },
  changeColor: { label: "色変更", group: "edit" },
  changeBrushSize: { label: "ブラシサイズ変更", group: "edit" },
  increaseBrushSize: { label: "ブラシサイズを大きく", group: "edit" },
  decreaseBrushSize: { label: "ブラシサイズを小さく", group: "edit" },
  newVariant: { label: "新規バリエーション追加", group: "edit" },
  deleteVariant: { label: "バリエーション削除", group: "edit" },

  deselect: { label: "選択解除", group: "selection" },
  selectAll: { label: "全選択", group: "selection" },

  toolPencil: { label: "鉛筆(Pencil)", group: "tool" },
  toolBrush: { label: "ブラシ(Brush)", group: "tool" },
  toolTransparentBrush: { label: "透明ブラシ(Transparent)", group: "tool" },
  toolDotPen: { label: "ドットペン(Dot pen)", group: "tool" },
  toolEraser: { label: "消しゴム(Eraser)", group: "tool" },
  toolBucketFill: { label: "バケツ塗り(Fill)", group: "tool" },
  toolEyedropper: { label: "スポイト(Color picker)", group: "tool" },
  toolMove: { label: "移動(Move)", group: "tool" },
  toolRectSelect: { label: "矩形選択(Rectangle select)", group: "tool" },
  toolEllipseSelect: { label: "楕円選択(Oval select)", group: "tool" },
  toolLassoSelect: { label: "投げ縄選択(Lasso select)", group: "tool" },
  toolAutoSelect: { label: "自動選択(Auto select)", group: "tool" },
  toolGradient: { label: "グラデーション(Gradient)", group: "tool" },
  toolShape: { label: "図形(Shape)", group: "tool" }
};

export const ACTION_ORDER: ActionId[] = Object.keys(SHORTCUT_DEFS) as ActionId[];

/** 既定のキー割り当て。""は「割り当てなし」を表す(ツール以外は現状すべて割り当て済み)。 */
export const DEFAULT_SHORTCUTS: Record<ActionId, string> = {
  newDocument: "Ctrl+Shift+N",
  open: "Ctrl+O",
  loadNew: "Alt+R",
  loadAdd: "Ctrl+R",
  loadBatch: "Ctrl+Shift+R",
  save: "Ctrl+S",
  saveAs: "Ctrl+Shift+S",
  exportActive: "Alt+S",
  exportBatch: "Alt+Shift+S",

  clearLayer: "Delete",
  fillLayer: "Alt+Delete",
  undo: "Ctrl+Z",
  redo: "Ctrl+Y",
  copy: "Ctrl+C",
  cut: "Ctrl+X",
  paste: "Ctrl+V",
  scaleRotateTransform: "Ctrl+T",
  freeTransform: "Ctrl+Shift+T",
  changeColor: "Alt+C",
  changeBrushSize: "Alt+B",
  increaseBrushSize: "]",
  decreaseBrushSize: "[",
  newVariant: "Ctrl+N",
  deleteVariant: "Ctrl+Shift+Delete",

  deselect: "Ctrl+D",
  selectAll: "Ctrl+A",

  toolPencil: "P",
  toolBrush: "B",
  toolTransparentBrush: "T",
  toolDotPen: "D",
  toolEraser: "E",
  toolBucketFill: "F",
  toolEyedropper: "C",
  toolMove: "M",
  toolRectSelect: "R",
  toolEllipseSelect: "O",
  toolLassoSelect: "L",
  toolAutoSelect: "A",
  toolGradient: "G",
  toolShape: "S"
};

/** 保存された上書き分(AppSettings.shortcuts、未設定のアクションは省略されている)と
 * デフォルトをマージし、常に全アクション分揃った完全なテーブルを作る。
 * 上書き値が""の場合は「ユーザーが明示的に割り当て解除した」ことを表し、デフォルトには
 * 戻さずそのまま""(割り当てなし)として扱う。 */
export function resolveShortcuts(overrides: Partial<Record<ActionId, string>> | undefined): Record<ActionId, string> {
  const result = { ...DEFAULT_SHORTCUTS };
  if (overrides) {
    for (const id of Object.keys(overrides) as ActionId[]) {
      const value = overrides[id];
      if (value !== undefined) result[id] = value;
    }
  }
  return result;
}

const MODIFIER_ONLY_KEYS = new Set(["Control", "Alt", "Shift", "Meta"]);

/** KeyboardEventをDEFAULT_SHORTCUTSと同じ形式の文字列に正規化する。修飾キー単体の
 * keydown(Ctrlだけ押した瞬間等)はバインディングとして無意味なのでnullを返す。 */
export function eventToBindingString(e: KeyboardEvent): string | null {
  if (MODIFIER_ONLY_KEYS.has(e.key)) return null;
  const parts: string[] = [];
  if (e.ctrlKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  const key = e.key.length === 1 ? e.key.toUpperCase() : e.key;
  parts.push(key);
  return parts.join("+");
}
