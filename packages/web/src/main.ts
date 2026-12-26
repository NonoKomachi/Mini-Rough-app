import {
  Document,
  RasterLayer,
  PencilTool,
  BrushTool,
  TransparentBrushTool,
  EraserTool,
  DotPenTool,
  BucketFillTool,
  RectSelectTool,
  EllipseSelectTool,
  LassoSelectTool,
  AutoSelectTool,
  GradientTool,
  GradientPair,
  RGBA,
  DragTool,
  EyedropperTool,
  MoveTool,
  ShapeTool,
  ShapeKind,
  AngleMode,
  resizeDocumentMini,
  maskHasSelection,
  fillWithColor,
  combineMasks,
  alphaAsMask,
  combineSelectionMasks,
  SelectionCombineMode,
  getMaskBounds,
  flipRegionHorizontal,
  flipRegionVertical,
  rotateRegion90
} from "@mini-rough/core";
import { importDocumentFromClip, importFlatImage, detectImportFormat, ImportedDocument } from "@mini-rough/clip-io";
import { CanvasWidget } from "./canvas-widget";
import { TransformSession } from "./transform-session";
import { TransformPanel } from "./transform-panel";
import { LayerPanel } from "./layer-panel";
import { VariantGrid, Variant, SizeMode, createId } from "./variant-grid";
import { DropdownMenu } from "./dropdown-menu";
import { NewDocumentDialog } from "./new-document-dialog";
import { CanvasSizeDialog, CanvasSizeResult } from "./canvas-size-dialog";
import { MiniSizeListDialog } from "./mini-size-list-dialog";
import { SaveDialog, SaveFormat } from "./save-dialog";
import { BatchExportDialog } from "./batch-export-dialog";
import { ColorDialog } from "./color-dialog";
import { NamedPalette } from "./color-picker";
import { loadCachedPalettes, saveCachedPalettes } from "./palette-cache";
import { PaletteManagerDialog } from "./palette-manager-dialog";
import { SizePresetDialog, PRESET_SIZES } from "./size-preset-dialog";
import { AboutDialog } from "./about-dialog";
import { HelpDialog } from "./help-dialog";
import { exportDocumentAs, extensionFor } from "./export-helpers";
import { rgbToHex, checkeredBackgroundImage } from "./color-utils";
import { serializeProject, deserializeProject } from "./project-file";
import { UnsavedChangesDialog } from "./unsaved-changes-dialog";
import { ConfirmDialog } from "./confirm-dialog";
import { AlertDialog } from "./alert-dialog";
import { PromptDialog } from "./prompt-dialog";
import { isPenActive } from "./pen-state";
import { setupPwaAutoUpdate, setBeforeReloadFlush } from "./pwa-update";
import { hasPendingShareRedirect, takePendingSharedFiles } from "./share-target";
import { AppSettings, loadAppSettings, saveAppSettings } from "./app-settings";
import { SettingsDialog } from "./settings-dialog";
import { ActionId, resolveShortcuts, eventToBindingString } from "./shortcuts";
import { signIn as signInToSync, signOutUser, getSyncState, onSyncStateChange, isSyncConfigured, waitForAuthReady, pushPalettes, pullPalettes, pushSettings, pullSettings, pushProject, pullProject } from "./firebase-sync";
import {
  ProjectFileHandleLike,
  isFileSystemAccessSupported,
  getStoredProjectFileHandle,
  setStoredProjectFileHandle,
  getCachedProjectSnapshot,
  setCachedProjectSnapshot,
  clearCachedProjectSnapshot
} from "./project-file-handle";

declare global {
  interface Window {
    showDirectoryPicker?: () => Promise<FileSystemDirectoryHandleLike>;
  }
}
interface FileSystemDirectoryHandleLike {
  getFileHandle(name: string, options?: { create?: boolean }): Promise<FileSystemFileHandleLike>;
}
interface FileSystemFileHandleLike {
  createWritable(): Promise<{ write(data: Uint8Array): Promise<void>; close(): Promise<void> }>;
}

const DEFAULT_MINI_WIDTH = 60;
const DEFAULT_MINI_HEIGHT = 50;

// ペン系(鉛筆・ブラシ・透明ブラシ・ドットペン)を左側にまとめ、消しゴムは右寄りに置く。
// 選択範囲系(rectSelect/ellipseSelect/lassoSelect/autoSelect)は単独ボタンにはせず、1つの
// 「選択範囲」ボタン+プルダウンから切り替える(下の selectionToolIds 参照)。
const tools = {
  pencil: new PencilTool(),
  brush: new BrushTool(),
  transparentBrush: new TransparentBrushTool(),
  dotPen: new DotPenTool(),
  eraser: new EraserTool(),
  bucketFill: new BucketFillTool(),
  eyedropper: new EyedropperTool(),
  move: new MoveTool(),
  rectSelect: new RectSelectTool(),
  ellipseSelect: new EllipseSelectTool(),
  lassoSelect: new LassoSelectTool(),
  autoSelect: new AutoSelectTool(),
  gradient: new GradientTool(),
  shape: new ShapeTool()
};

// 選択範囲系の4ツール(矩形/楕円/投げ縄/自動選択)と「レイヤーから選択範囲」が共通で使う
// 新規/追加/除外/共通モード。CLIP STUDIOのツールオプションと同じく、選んでいるツールに
// 関係なく常に1つの設定(切り替えても引き継がれる)。
let selectionCombineMode: SelectionCombineMode = "new";
function applySelectionCombineMode(mode: SelectionCombineMode): void {
  selectionCombineMode = mode;
  tools.rectSelect.mode = mode;
  tools.ellipseSelect.mode = mode;
  tools.lassoSelect.mode = mode;
  tools.autoSelect.mode = mode;
}

type ToolId = keyof typeof tools;
const REGULAR_TOOL_ORDER: ToolId[] = ["pencil", "brush", "transparentBrush", "dotPen", "eraser", "bucketFill", "eyedropper", "move"];
const selectionToolIds: ToolId[] = ["rectSelect", "ellipseSelect", "lassoSelect", "autoSelect"];

// 絵文字は機種(OS/フォント)によって見た目が変わってしまうため、全ツールアイコンを自前のSVGで統一する。
// 鉛筆:茶色の木軸+薄茶色の芯+先端だけ黒。ブラシ:明るいオレンジの軸+丸い白ブラシ毛(毛先だけ着色)。
const PENCIL_ICON_SVG = `
<svg viewBox="0 0 24 24" width="28" height="28" xmlns="http://www.w3.org/2000/svg">
  <g transform="translate(0,1.25) rotate(45 12 10.75)">
    <rect x="9" y="0.5" width="6" height="2" fill="#e07a9a" stroke="#333333" stroke-width="0.8"/>
    <rect x="9" y="2.3" width="6" height="2.2" fill="#d8d8d8" stroke="#333333" stroke-width="0.8"/>
    <rect x="9" y="4.3" width="6" height="10.7" fill="#9c6b3f" stroke="#333333" stroke-width="1"/>
    <polygon points="9,15 15,15 12,21" fill="#9c6b3f" stroke="#333333" stroke-width="1"/>
    <polygon points="10.1,17.3 13.9,17.3 12,21" fill="#d9b48f"/>
    <polygon points="11,19 13,19 12,21" fill="#1c1c1c"/>
  </g>
</svg>`;

const BRUSH_ICON_SVG = `
<svg viewBox="0 0 24 24" width="28" height="28" xmlns="http://www.w3.org/2000/svg">
  <g transform="translate(-0.18,1.15) rotate(45 12 11)">
    <rect x="9.5" y="1" width="5" height="10.5" rx="2" fill="#f28c28" stroke="#333333" stroke-width="1"/>
    <rect x="9" y="11.3" width="6" height="2" fill="#bfbfbf" stroke="#333333" stroke-width="0.8"/>
    <path d="M9 13.2 C8.7 15.3 8.8 17.8 9.9 19.8 C10.5 20.9 13.5 20.9 14.1 19.8 C15.2 17.8 15.3 15.3 15 13.2 Z" fill="#ffffff" stroke="#333333" stroke-width="1"/>
    <path d="M9.7 17.6 C10.1 18.9 10.8 20.1 12 20.3 C13.2 20.1 13.9 18.9 14.3 17.6 C13.3 18.6 10.7 18.6 9.7 17.6 Z" fill="#e23a3a"/>
  </g>
</svg>`;

// 透明ブラシ:形はブラシと同じ丸い毛先だが、全体をモノクロにしつつ毛先だけキャンバスの透過
// 表示と同じ市松模様にして「透明」を示す。通常ブラシとの違いが一目でわかるようにしている。
const TRANSPARENT_BRUSH_ICON_SVG = `
<svg viewBox="0 0 24 24" width="28" height="28" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <pattern id="transparent-brush-checker" width="3" height="3" patternUnits="userSpaceOnUse">
      <rect width="3" height="3" fill="#ffffff"/>
      <rect width="1.5" height="1.5" fill="#9a9a9a"/>
      <rect x="1.5" y="1.5" width="1.5" height="1.5" fill="#9a9a9a"/>
    </pattern>
    <clipPath id="transparent-brush-tip-clip">
      <path d="M9.7 17.6 C10.1 18.9 10.8 20.1 12 20.3 C13.2 20.1 13.9 18.9 14.3 17.6 C13.3 18.6 10.7 18.6 9.7 17.6 Z"/>
    </clipPath>
  </defs>
  <g transform="translate(0,1) rotate(45 12 11)">
    <rect x="9.5" y="1" width="5" height="10.5" rx="2" fill="#8a8f98" stroke="#333333" stroke-width="1"/>
    <rect x="9" y="11.3" width="6" height="2" fill="#bfbfbf" stroke="#333333" stroke-width="0.8"/>
    <path d="M9 13.2 C8.7 15.3 8.8 17.8 9.9 19.8 C10.5 20.9 13.5 20.9 14.1 19.8 C15.2 17.8 15.3 15.3 15 13.2 Z" fill="#ffffff" stroke="#333333" stroke-width="1"/>
    <rect x="9" y="16" width="6" height="5" fill="url(#transparent-brush-checker)" clip-path="url(#transparent-brush-tip-clip)"/>
  </g>
</svg>`;

// 白いゴム本体に、本体より長い青いスリーブが巻かれた一般的な消しゴムの見た目。ペン/ブラシと
// 混同しないよう、白いゴム側を左上、スリーブ側を右下に向けた逆方向の斜めにしている。
const ERASER_ICON_SVG = `
<svg viewBox="0 0 24 24" width="28" height="28" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <clipPath id="eraser-body-clip"><rect x="7" y="2" width="10" height="20" rx="2.5"/></clipPath>
  </defs>
  <g transform="rotate(-40 12 12)">
    <g clip-path="url(#eraser-body-clip)">
      <rect x="7" y="2" width="10" height="20" fill="#ffffff"/>
      <rect x="7" y="8.5" width="10" height="13.5" fill="#3b82f6"/>
    </g>
    <rect x="7" y="2" width="10" height="20" rx="2.5" fill="none" stroke="#333333" stroke-width="1"/>
    <line x1="7" y1="8.5" x2="17" y2="8.5" stroke="#333333" stroke-width="0.8"/>
  </g>
</svg>`;

const DOT_PEN_ICON_SVG = `
<svg viewBox="0 0 24 24" width="26" height="26" xmlns="http://www.w3.org/2000/svg">
  <rect x="5" y="5" width="14" height="14" rx="1.5" fill="#111111" stroke="#333333" stroke-width="1"/>
</svg>`;

// 青いバケツを左寄りに配置して65度まで大きく傾ける。口には折り返しのフチ(リム)を一周
// 付け、持ち手は正面から見て縁の左右両端を結ぶ半円として、倒れ込んで正面(バケツ本体)に
// 重なっている状態で描く(弧は口の中へ、バケツに重なる向きに湾曲させる)。塗料は口から
// 途切れず一続きの滑らかな帯として、右側へ向けて注がれているように流れる。
const BUCKET_FILL_ICON_SVG = `
<svg viewBox="0 0 24 24" width="30" height="30" xmlns="http://www.w3.org/2000/svg">
  <g transform="translate(-4,0)">
    <g transform="rotate(65 12 12)">
      <path d="M5 6 L19 6 L16 16 L8 16 Z" fill="#2f74d9" stroke="#333333" stroke-width="1"/>
      <path d="M5 6 L19 6 L18 7.6 L6 7.6 Z" fill="#1e5bb8" stroke="#333333" stroke-width="0.8"/>
      <path d="M5 6 A7 7 0 0 0 19 6" fill="none" stroke="#2a2a2a" stroke-width="1.5" stroke-linecap="round"/>
      <path d="M5 6 A7 7 0 0 0 19 6" fill="none" stroke="#a9b2bb" stroke-width="0.8" stroke-linecap="round"/>
    </g>
    <path d="M17.4 9.5 C19.3 11 21 12.8 20.3 14.8 C22.5 16.6 23.8 19 22.8 21.8 C22.3 23.1 20.6 23.3 19.9 22.1 C19.6 20 19.8 17.6 18.6 15.6 C17.8 13.5 17.3 11.4 17.4 9.5 Z" fill="#f5b942" stroke="#333333" stroke-width="0.7"/>
  </g>
</svg>`;

// スポイト: 青い本体を斜めに傾け、先端だけ色が付いたゴム球(吸い込む側)にする。業界標準の
// スポイト(ピペット)アイコンを自前のSVGで再現。
// スポイト(ピペット): 丸いゴム球(押す部分、赤)+細いガラス管(白)+尖った吸い込み口。鉛筆/ブラシ
// と混同しないよう、先端(吸い込み口)には色を一切つけない(白のまま)のがポイント。
const EYEDROPPER_ICON_SVG = `
<svg viewBox="0 0 24 24" width="26" height="26" xmlns="http://www.w3.org/2000/svg">
  <g transform="rotate(45 12 12)">
    <ellipse cx="12" cy="2.5" rx="3.1" ry="3.1" fill="#e23a3a" stroke="#333333" stroke-width="1"/>
    <rect x="10" y="4.8" width="4" height="10.7" fill="#f2f2f2" stroke="#333333" stroke-width="1"/>
    <polygon points="10,15.3 14,15.3 12,22" fill="#f2f2f2" stroke="#333333" stroke-width="1"/>
  </g>
</svg>`;

// 移動ツール: 4方向矢印の十字(一般的な移動アイコン)。
const MOVE_ICON_SVG = `
<svg viewBox="0 0 24 24" width="24" height="24" xmlns="http://www.w3.org/2000/svg">
  <g fill="#ffffff" stroke="#333333" stroke-width="1">
    <polygon points="12,1.5 15.5,6 8.5,6"/>
    <polygon points="12,22.5 15.5,18 8.5,18"/>
    <polygon points="1.5,12 6,8.5 6,15.5"/>
    <polygon points="22.5,12 18,8.5 18,15.5"/>
  </g>
  <line x1="12" y1="6.5" x2="12" y2="17.5" stroke="#ffffff" stroke-width="2.4"/>
  <line x1="6.5" y1="12" x2="17.5" y2="12" stroke="#ffffff" stroke-width="2.4"/>
</svg>`;

const RECT_SELECT_ICON_SVG = `
<svg viewBox="0 0 24 24" width="24" height="24" xmlns="http://www.w3.org/2000/svg">
  <rect x="4" y="4" width="16" height="16" fill="none" stroke="#ffffff" stroke-width="1.6" stroke-dasharray="3 2"/>
</svg>`;

const ELLIPSE_SELECT_ICON_SVG = `
<svg viewBox="0 0 24 24" width="24" height="24" xmlns="http://www.w3.org/2000/svg">
  <ellipse cx="12" cy="12" rx="8" ry="8" fill="none" stroke="#ffffff" stroke-width="1.6" stroke-dasharray="3 2"/>
</svg>`;

const LASSO_SELECT_ICON_SVG = `
<svg viewBox="0 0 24 24" width="24" height="24" xmlns="http://www.w3.org/2000/svg">
  <path d="M12 4 C7 4 4 7.5 4 11 C4 14.5 7.5 17 11.5 16.8 C13 16.7 13.5 15.5 12.5 14.8 C10.5 13.5 9 13 9 11 C9 8.5 11 7 13.5 7.5 C17 8.2 18 11 17 13.5" fill="none" stroke="#ffffff" stroke-width="1.6" stroke-linecap="round" stroke-dasharray="3 2"/>
  <line x1="17" y1="13.5" x2="19.5" y2="19.5" stroke="#ffffff" stroke-width="1.6" stroke-linecap="round"/>
</svg>`;

// 「線画領域の自動選択」(魔法の杖で囲まれた領域を選ぶイメージ)。
const AUTO_SELECT_ICON_SVG = `
<svg viewBox="0 0 24 24" width="24" height="24" xmlns="http://www.w3.org/2000/svg">
  <line x1="6" y1="18" x2="15" y2="9" stroke="#ffffff" stroke-width="2" stroke-linecap="round"/>
  <path d="M17 4 L17.8 6 L20 6.8 L17.8 7.6 L17 9.8 L16.2 7.6 L14 6.8 L16.2 6 Z" fill="#f2c14e" stroke="#333333" stroke-width="0.6"/>
  <circle cx="19.5" cy="3.5" r="0.8" fill="#f2c14e" stroke="#333333" stroke-width="0.5"/>
</svg>`;

const GRADIENT_ICON_SVG = `
<svg viewBox="0 0 24 24" width="26" height="26" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="gradient-icon-fill" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#1c1c1c"/>
      <stop offset="1" stop-color="#ffffff"/>
    </linearGradient>
  </defs>
  <rect x="3" y="7" width="18" height="10" rx="1.5" fill="url(#gradient-icon-fill)" stroke="#333333" stroke-width="1"/>
</svg>`;

// 図形ツール(直線/四角/丸/三角/星)。選択範囲系と同じく1つのグループボタン+プルダウンで
// 切り替える(下のSHAPE_ICONS/SHAPE_TITLES/shapeGroupBtn参照)ので、ここではtoolIcons/toolTitles
// (Record<ToolId,…>)を満たすための代表アイコン(四角)だけ割り当てる。
const SHAPE_LINE_ICON_SVG = `
<svg viewBox="0 0 24 24" width="24" height="24" xmlns="http://www.w3.org/2000/svg">
  <line x1="4" y1="20" x2="20" y2="4" stroke="#333333" stroke-width="3" stroke-linecap="round"/>
</svg>`;

const SHAPE_RECT_ICON_SVG = `
<svg viewBox="0 0 24 24" width="24" height="24" xmlns="http://www.w3.org/2000/svg">
  <rect x="4" y="6" width="16" height="12" rx="1" fill="#8ec6f0" stroke="#333333" stroke-width="1.2"/>
</svg>`;

const SHAPE_ELLIPSE_ICON_SVG = `
<svg viewBox="0 0 24 24" width="24" height="24" xmlns="http://www.w3.org/2000/svg">
  <ellipse cx="12" cy="12" rx="8" ry="6" fill="#8ec6f0" stroke="#333333" stroke-width="1.2"/>
</svg>`;

const SHAPE_TRIANGLE_ICON_SVG = `
<svg viewBox="0 0 24 24" width="24" height="24" xmlns="http://www.w3.org/2000/svg">
  <polygon points="12,4 20,19 4,19" fill="#8ec6f0" stroke="#333333" stroke-width="1.2"/>
</svg>`;

const SHAPE_STAR_ICON_SVG = `
<svg viewBox="0 0 24 24" width="24" height="24" xmlns="http://www.w3.org/2000/svg">
  <polygon points="12,3 14.02,9.22 20.56,9.22 15.27,13.06 17.29,19.28 12,15.44 6.71,19.28 8.73,13.06 3.44,9.22 9.98,9.22" fill="#8ec6f0" stroke="#333333" stroke-width="1"/>
</svg>`;

const SHAPE_ICONS: Record<ShapeKind, string> = {
  line: SHAPE_LINE_ICON_SVG,
  rect: SHAPE_RECT_ICON_SVG,
  ellipse: SHAPE_ELLIPSE_ICON_SVG,
  triangle: SHAPE_TRIANGLE_ICON_SVG,
  star: SHAPE_STAR_ICON_SVG
};

const SHAPE_TITLES: Record<ShapeKind, string> = {
  line: "直線",
  rect: "四角",
  ellipse: "丸",
  triangle: "三角",
  star: "星"
};

const SHAPE_KIND_ORDER: ShapeKind[] = ["line", "rect", "ellipse", "triangle", "star"];

const toolIcons: Record<ToolId, string> = {
  pencil: PENCIL_ICON_SVG,
  brush: BRUSH_ICON_SVG,
  transparentBrush: TRANSPARENT_BRUSH_ICON_SVG,
  dotPen: DOT_PEN_ICON_SVG,
  eraser: ERASER_ICON_SVG,
  bucketFill: BUCKET_FILL_ICON_SVG,
  eyedropper: EYEDROPPER_ICON_SVG,
  move: MOVE_ICON_SVG,
  rectSelect: RECT_SELECT_ICON_SVG,
  ellipseSelect: ELLIPSE_SELECT_ICON_SVG,
  lassoSelect: LASSO_SELECT_ICON_SVG,
  autoSelect: AUTO_SELECT_ICON_SVG,
  gradient: GRADIENT_ICON_SVG,
  shape: SHAPE_RECT_ICON_SVG
};

const toolTitles: Record<ToolId, string> = {
  pencil: "鉛筆",
  brush: "ブラシ",
  transparentBrush: "透明ブラシ",
  dotPen: "ドットペン",
  eraser: "消しゴム",
  bucketFill: "バケツ塗り",
  eyedropper: "スポイト",
  move: "移動",
  rectSelect: "矩形選択",
  ellipseSelect: "楕円選択",
  lassoSelect: "投げ縄選択",
  autoSelect: "自動選択(線画領域)",
  gradient: "グラデーション",
  shape: "図形"
};

// 各ツールに対応するshortcuts.ts側のアクションID(ツールボタンのtitleにキー表示を
// 足したり、keydownハンドラで「このツールに切り替える」を実行したりするのに使う)。
const TOOL_ACTION_IDS: Record<ToolId, ActionId> = {
  pencil: "toolPencil",
  brush: "toolBrush",
  transparentBrush: "toolTransparentBrush",
  dotPen: "toolDotPen",
  eraser: "toolEraser",
  bucketFill: "toolBucketFill",
  eyedropper: "toolEyedropper",
  move: "toolMove",
  rectSelect: "toolRectSelect",
  ellipseSelect: "toolEllipseSelect",
  lassoSelect: "toolLassoSelect",
  autoSelect: "toolAutoSelect",
  gradient: "toolGradient",
  shape: "toolShape"
};

function toolTitleWithShortcut(id: ToolId): string {
  const key = shortcuts[TOOL_ACTION_IDS[id]];
  return key ? `${toolTitles[id]} (${key})` : toolTitles[id];
}

function hasColor(tool: object): tool is { color: RGBA } {
  return "color" in tool;
}

function hasSize(tool: object): tool is { size: number } {
  return "size" in tool;
}

function downloadBytes(bytes: Uint8Array, filename: string): void {
  // TS 5.7+'s typed-array generics want Uint8ClampedArray<ArrayBuffer>; our buffers are always
  // plain ArrayBuffers at runtime, so this narrows a type-only mismatch, not a real one.
  const blob = new Blob([bytes as Uint8Array<ArrayBuffer>], { type: "application/octet-stream" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

const EXPORT_FORMAT_MIME: Record<SaveFormat, string> = {
  clip: "application/octet-stream",
  psd: "application/octet-stream",
  png: "image/png",
  jpeg: "image/jpeg",
  bmp: "image/bmp",
  gif: "image/gif"
};

/** 「出力」で書き出したファイルは、対応ブラウザでは保存先を選ぶ保存ダイアログへ書き込み、
 * 非対応ブラウザでのみ(数が増えると)ダウンロードフォルダを汚しがちな従来のダウンロード方式に
 * フォールバックする(ユーザー指示)。保存/名前を変えて保存と同じ考え方。 */
async function saveExportedBytes(bytes: Uint8Array, filename: string, format: SaveFormat): Promise<void> {
  if (window.showSaveFilePicker) {
    try {
      const handle = await window.showSaveFilePicker({
        suggestedName: filename,
        types: [{ accept: { [EXPORT_FORMAT_MIME[format]]: [`.${extensionFor(format)}`] } }]
      });
      const writable = await handle.createWritable();
      await writable.write(bytes);
      await writable.close();
      return;
    } catch (err) {
      if (isAbortError(err)) return; // ユーザーがファイル選択をキャンセルした
      console.error(err);
      // ピッカー自体が失敗した場合は、従来のダウンロード方式にフォールバックする。
    }
  }
  downloadBytes(bytes, filename);
}

function downloadText(text: string, filename: string): void {
  const blob = new Blob([text], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

// ---------------------------------------------------------------------------
// DOM roots
// ---------------------------------------------------------------------------
const menuBarEl = document.getElementById("menu-bar")!;
const variantViewBarEl = document.getElementById("variant-view-bar")!;
const topToolbarEl = document.getElementById("top-toolbar")!;
const canvasViewport = document.getElementById("canvas-viewport")!;
const layerPanelContainer = document.getElementById("layer-panel-content")!;
const transformPanelContainer = document.getElementById("transform-panel")!;

// ---------------------------------------------------------------------------
// Color state (main / sub; "transparent" is just alpha 0, no stored slot)
// ---------------------------------------------------------------------------
let mainColor: RGBA = [0, 0, 0, 255];
let subColor: RGBA = [255, 255, 255, 255];
let lastColorSlot: "main" | "sub" = "main";
let activeColorSlot: "main" | "sub" | "transparent" = "main";

function applyColorToTools(rgba: RGBA): void {
  for (const tool of Object.values(tools)) {
    if (hasColor(tool)) tool.color = rgba;
  }
  // グラデーションツールはメイン/サブの両方を常に把握しておく必要があるため、個別に同期する。
  tools.gradient.mainColor = mainColor;
  tools.gradient.subColor = subColor;
}

// ---------------------------------------------------------------------------
// Dialogs
// ---------------------------------------------------------------------------
const colorDialog = new ColorDialog();
// パレット(一時パレットではない方)は「今開いているプロジェクト」にではなく「このブラウザ/
// このアカウント」に属する設定として扱う(.mrkには含めない) — 未サインイン時はここで
// ローカルキャッシュから復元し、Firebaseにサインインしていればその後クラウド側が優先される
// (下のonSyncStateChange経由)。
let currentPalettes: NamedPalette[] = colorDialog.getPalettes();
let currentActivePaletteId: string = colorDialog.getActivePaletteId();
const cachedPalettes = loadCachedPalettes();
if (cachedPalettes) {
  colorDialog.setPalettes(cachedPalettes.palettes, cachedPalettes.activePaletteId);
  currentPalettes = colorDialog.getPalettes();
  currentActivePaletteId = colorDialog.getActivePaletteId();
}
let tempPaletteSwatches: string[] = [];
colorDialog.onPalettesChange((palettes, activeId) => {
  currentPalettes = palettes;
  currentActivePaletteId = activeId;
  saveCachedPalettes(palettes, activeId);
  scheduleSyncPalettes();
});
colorDialog.onTempSwatchesChange((swatches) => {
  tempPaletteSwatches = swatches;
});
const sizePresetDialog = new SizePresetDialog();
const aboutDialog = new AboutDialog();
const helpDialog = new HelpDialog();
const canvasSizeDialog = new CanvasSizeDialog();
const miniSizeListDialog = new MiniSizeListDialog();
const saveDialog = new SaveDialog();
const unsavedChangesDialog = new UnsavedChangesDialog();
const confirmDialog = new ConfirmDialog();
const alertDialog = new AlertDialog();
const promptDialog = new PromptDialog();
const paletteManagerDialog = new PaletteManagerDialog(
  (title, defaultValue, onResult) => promptDialog.show(title, defaultValue, onResult),
  (message, onChoice) => confirmDialog.show(message, onChoice)
);

function openPaletteManager(): void {
  paletteManagerDialog.show(
    () => ({ palettes: colorDialog.getPalettes(), activeId: colorDialog.getActivePaletteId() }),
    {
      setActive: (id) => colorDialog.setActivePaletteId(id),
      add: (name) => colorDialog.addPalette(name),
      remove: (id) => colorDialog.removePalette(id),
      rename: (id, name) => colorDialog.renamePalette(id, name),
      moveUp: (id) => colorDialog.movePalette(id, "up"),
      moveDown: (id) => colorDialog.movePalette(id, "down")
    }
  );
}

/** 現在アクティブなパレットだけをファイルに書き出す(JSON、拡張子は.mkp)。 */
function savePaletteFile(): void {
  const palettes = colorDialog.getPalettes();
  const activeId = colorDialog.getActivePaletteId();
  const active = palettes.find((p) => p.id === activeId) ?? palettes[0];
  if (!active) return;
  downloadText(JSON.stringify({ name: active.name, swatches: active.swatches }), `${active.name}.mkp`);
}

const paletteFileInput = document.createElement("input");
paletteFileInput.type = "file";
paletteFileInput.accept = ".mkp,.json";
paletteFileInput.style.display = "none";
document.body.appendChild(paletteFileInput);
paletteFileInput.addEventListener("change", async () => {
  const file = paletteFileInput.files?.[0];
  paletteFileInput.value = "";
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (typeof data?.name !== "string" || !Array.isArray(data.swatches)) {
      throw new Error("パレットファイルの形式が正しくありません");
    }
    colorDialog.addImportedPalette(
      data.name,
      data.swatches.filter((s: unknown): s is string => typeof s === "string")
    );
  } catch (err) {
    console.error(err);
    alertDialog.show("パレットファイルの読み込みに失敗しました");
  }
});

/** 読み込んだパレットは新規パレットとして追加・アクティブ化される(既存のパレットを上書きしない)。 */
function loadPaletteFile(): void {
  paletteFileInput.click();
}

/** CanvasSizeDialogの入力結果をDocumentへ適用する。ミニラフ解像度が変わらない場合は完成サイズ/
 * dpiだけをその場で書き換え(リサンプル不要)、変わる場合だけ新しいDocumentを作って返す。 */
function resizeDocumentToResult(doc: Document, result: CanvasSizeResult): Document {
  if (result.miniWidth === doc.width && result.miniHeight === doc.height) {
    doc.finalWidth = result.finalWidth;
    doc.finalHeight = result.finalHeight;
    doc.dpi = result.dpi;
    return doc;
  }
  const resized = resizeDocumentMini(doc, result.miniWidth, result.miniHeight);
  resized.finalWidth = result.finalWidth;
  resized.finalHeight = result.finalHeight;
  resized.dpi = result.dpi;
  return resized;
}

// ---------------------------------------------------------------------------
// 環境設定(自動保存・読み込み時のデフォルトサイズ・鉛筆の初期サイズ)。.mrkの中身ではなく
// ブラウザ単位の好みなので、保存はlocalStorageへ(project-file.tsのプロジェクト直列化とは独立)。
// ---------------------------------------------------------------------------
let appSettings: AppSettings = loadAppSettings();
// 実際のキー判定・メニューのヒント表示・ツールボタンのtitleは全てこのテーブルを参照する
// (shortcuts.tsのDEFAULT_SHORTCUTSに、設定ダイアログで変更した分だけ上書きをかけたもの)。
// 設定ダイアログ側で変更されるたびにonSettingsChangeコールバックで再計算する。
let shortcuts: Record<ActionId, string> = resolveShortcuts(appSettings.shortcuts);
const settingsDialog = new SettingsDialog(appSettings, isFileSystemAccessSupported(), isSyncConfigured(), {
  signIn: () => void connectSync(),
  signOut: () => signOutUser(),
  saveNow: () => pushProjectToCloudNow()
});

let autoSaveTimer: ReturnType<typeof setInterval> | undefined;
function restartAutoSaveTimer(): void {
  if (autoSaveTimer !== undefined) {
    clearInterval(autoSaveTimer);
    autoSaveTimer = undefined;
  }
  if (!appSettings.autoSaveEnabled) return;
  autoSaveTimer = setInterval(() => {
    void autoSaveTick();
  }, appSettings.autoSaveIntervalMinutes * 60 * 1000);
}

/** 筆圧感知の設定を、全バリエーションが共有する各ツールのインスタンスへ直接反映する。
 * CanvasWidget/VariantGrid側には何も持たせていない — ツールは`tools`に1個ずつしか無く、
 * 全バリエーションの全CanvasWidgetが同じインスタンスを参照しているので、ここで1回設定すれば
 * 既存・今後作られる全バリエーションに等しく効く(sizeの既定値などと同じ仕組み)。
 * 太さ(pressureSensitivity)は鉛筆/ブラシ/透明ブラシ/消しゴムに共通、濃さ
 * (opacityPressureSensitivity)は透明ブラシの不透明度にのみ別設定として効く。 */
function applyPressureSettingsToTools(settings: AppSettings): void {
  const sizeSensitivity = settings.sizePressureSensitivityPercent / 100;
  tools.pencil.pressureSensitivity = sizeSensitivity;
  tools.brush.pressureSensitivity = sizeSensitivity;
  tools.transparentBrush.pressureSensitivity = sizeSensitivity;
  tools.eraser.pressureSensitivity = sizeSensitivity;
  tools.transparentBrush.opacityPressureSensitivity = settings.opacityPressureSensitivityPercent / 100;
}

settingsDialog.onSettingsChange((settings) => {
  appSettings = settings;
  saveAppSettings(settings);
  restartAutoSaveTimer();
  applyPressureSettingsToTools(settings);
  shortcuts = resolveShortcuts(settings.shortcuts);
  refreshShortcutDisplays();
  scheduleSyncSettings();
});

// ---------------------------------------------------------------------------
// クラウド同期(パレット・環境設定・プロジェクトの自動保存、Firebase Authentication +
// Firestore)
//   サインインしている間、編集のたびにデバウンスしてFirestoreへ書き込む。読み込み
//   (他端末からの反映)は、パレット/設定は「サインイン直後」と「起動時」に常にクラウド優先で
//   取り込む(これらは端末間で同一であってほしい設定値のため)。プロジェクト本体は「ローカルに
//   何も無い(実ファイルも自動保存キャッシュも無い)初回起動時だけ」クラウド側を取り込む —
//   既にローカルで作業中の内容をクラウドの古い内容で誤って上書きしないための安全策。
//   Google Drive版と違い、Firebaseはトークン更新を自前で管理するため「再ログインが必要」
//   状態やポップアップのちらつきが発生しない(一度サインインすれば継続する)。
// ---------------------------------------------------------------------------
const SYNC_DELAY_MS = 3000;

// サインイン状態になった(起動時の自動復元、または明示的なサインイン操作)のを検知した
// タイミングで1回だけパレット/設定を取り込む。サインアウトで次回また取り込めるようリセットする。
let hasPulledForCurrentSignIn = false;
settingsDialog.updateSyncState(getSyncState());
onSyncStateChange((state) => {
  settingsDialog.updateSyncState(state);
  if (state.signedIn && !hasPulledForCurrentSignIn) {
    hasPulledForCurrentSignIn = true;
    void pullOrSeedPalettesAndSettings();
  } else if (!state.signedIn) {
    hasPulledForCurrentSignIn = false;
  }
});

let syncPaletteTimer: ReturnType<typeof setTimeout> | undefined;
function scheduleSyncPalettes(): void {
  if (!getSyncState().signedIn) return;
  if (syncPaletteTimer !== undefined) clearTimeout(syncPaletteTimer);
  syncPaletteTimer = setTimeout(() => {
    syncPaletteTimer = undefined;
    void pushPalettes({ palettes: currentPalettes, activePaletteId: currentActivePaletteId });
  }, SYNC_DELAY_MS);
}

let syncSettingsTimer: ReturnType<typeof setTimeout> | undefined;
function scheduleSyncSettings(): void {
  if (!getSyncState().signedIn) return;
  if (syncSettingsTimer !== undefined) clearTimeout(syncSettingsTimer);
  syncSettingsTimer = setTimeout(() => {
    syncSettingsTimer = undefined;
    void pushSettings(appSettings);
  }, SYNC_DELAY_MS);
}

/** パレット/設定をクラウドから取り込む(あれば) — 無ければ現在のローカルの内容をそのまま
 * アップロードして種を蒔く(サインイン直後、クラウド側にまだ何も無い場合)。connectSync()
 * 直後と起動時のサインイン状態復元の両方から呼ぶ。 */
async function pullOrSeedPalettesAndSettings(): Promise<void> {
  const paletteData = await pullPalettes();
  if (paletteData) {
    colorDialog.setPalettes(paletteData.palettes as NamedPalette[], paletteData.activePaletteId);
    currentPalettes = colorDialog.getPalettes();
    currentActivePaletteId = colorDialog.getActivePaletteId();
  } else {
    void pushPalettes({ palettes: currentPalettes, activePaletteId: currentActivePaletteId });
  }

  const settingsData = await pullSettings<Partial<AppSettings>>();
  if (settingsData) {
    appSettings = { ...appSettings, ...settingsData };
    saveAppSettings(appSettings);
    settingsDialog.setSettings(appSettings);
    restartAutoSaveTimer();
    applyPressureSettingsToTools(appSettings);
  } else {
    void pushSettings(appSettings);
  }
}

async function connectSync(): Promise<void> {
  const result = await signInToSync();
  if (!result.ok) {
    alertDialog.show(`サインインに失敗しました: ${result.reason}`);
    return;
  }
  // パレット/設定の取り込みはonSyncStateChangeのリスナーが自動で行う(Firebaseの
  // onAuthStateChangedがサインイン完了を検知して発火するため)。プロジェクト本体だけは、
  // サインインのたびに現在の内容をシードとして書き込む(まだクラウド側に何も無い状態からの
  // サインインが大半のため、取り込みよりも「今の作業をまず置く」方を優先する)。
  void buildProjectJson().then((json) => pushProject(json));
}

function openColorDialogFor(slot: "main" | "sub"): void {
  const initial = slot === "main" ? mainColor : subColor;
  colorDialog.open(slot === "main" ? "メインカラー" : "サブカラー", initial, (rgba) => {
    if (slot === "main") mainColor = rgba;
    else subColor = rgba;
    lastColorSlot = slot;
    activeColorSlot = slot;
    refreshColorSwatches();
    applyColorToTools(rgba);
  });
}

// ---------------------------------------------------------------------------
// Preview background (display-only — a Live2D-viewer-style backdrop, never part of the
// exported document). Persistent across "新規キャンバス" instead of being a one-time
// creation-time choice, since it's purely a viewing aid.
// ---------------------------------------------------------------------------
let bgColor: RGBA = [255, 255, 255, 255];
let bgMode: "color" | "transparent" = "transparent";

function rgbaToCss(rgba: RGBA): string {
  return `rgba(${rgba[0]}, ${rgba[1]}, ${rgba[2]}, ${rgba[3] / 255})`;
}

// ---------------------------------------------------------------------------
// Variant grid + active-variant wiring
// ---------------------------------------------------------------------------
let activeId: ToolId = "pencil";

const grid = new VariantGrid(canvasViewport, () => tools[activeId], (doc, widget) => {
  layerPanelContainer.innerHTML = "";
  new LayerPanel(
    layerPanelContainer,
    doc,
    () => widget.render(),
    () => grid.pushUndoForActive(),
    (title, defaultValue, onResult) => promptDialog.show(title, defaultValue, onResult)
  );
});

grid.onHistoryChange = () => updateUndoRedoButtons();

// ---------------------------------------------------------------------------
// 終了時の保存確認 — 実際の内容変更(grid.onEdit、setActiveだけの切替では発火しない)があった
// 場合に、ブラウザを閉じる/タブを離れる時と「閉じる」メニューの両方で確認を挟む。
// ---------------------------------------------------------------------------
let isDirty = false;
// 「閉じる」メニューで確認済みの場合、直後に発火するbeforeunloadの標準ダイアログと二重に
// 聞かれないようにするためのフラグ。
let suppressUnloadConfirm = false;
// 編集のたびにこのタイマーを立て直し、一定時間(連続した編集が落ち着いた頃)経ったら
// 自動保存する。setInterval式の定期保存(既定5分間隔)はタブがバックグラウンド/非アクティブの
// 間ブラウザに強くスロットリングされ、最悪ページごと凍結されて何分経っても一切発火しない
// ことがある — ブラウザがクラッシュ/強制終了する、電源が落ちるなど「閉じる前触れ」を伴わず
// 不意に消える場合にはvisibilitychangeにも頼れないため、タブがアクティブかどうかに関係なく
// 編集のたびその場で保存の予約をする、という方式でないと信頼できない(ユーザー指示)。
// 編集はほぼ必ずタブがアクティブな間に起きるので、この短いタイマー自体がスロットリングの
// 影響を受けることはまず無い。
let editAutoSaveTimer: ReturnType<typeof setTimeout> | undefined;
const EDIT_AUTO_SAVE_DELAY_MS = 3000;
grid.onEdit = () => {
  isDirty = true;
  if (editAutoSaveTimer !== undefined) clearTimeout(editAutoSaveTimer);
  // 「自動保存」設定(appSettings.autoSaveEnabled)は本来「一定周期で実ファイル(.mrk)へ書き込む」
  // かどうかだけを決めるもの(autoSaveTick内で実ファイル書き込みをその設定で分岐済み)。
  // ここ(キャッシュ/Firebaseへの安全網保存)を同じ設定でゲートしてしまうと、ユーザーが
  // 実ファイルへの定期書き込みだけを止めたつもりで、キャッシュ/クラウドへの保存まで
  // 一切効かなくなってしまう(「自動保存されているはずなのに編集が失われる」不具合の原因) —
  // ここは常にスケジュールする。
  editAutoSaveTimer = setTimeout(() => {
    editAutoSaveTimer = undefined;
    void autoSaveTick();
  }, EDIT_AUTO_SAVE_DELAY_MS);
};
window.addEventListener("beforeunload", (e) => {
  if (!isDirty || suppressUnloadConfirm) return;
  e.preventDefault();
  e.returnValue = "";
});
// beforeunload/unloadはページを閉じる直前に発火するが、非同期処理(IndexedDBへの書き込みを
// 含むautoSaveTick)を待ってくれる保証が無く、特にモバイルや一部ブラウザでは全く発火しない
// ことすらある。タブを閉じる/切り替える/最小化する際は必ずその前にvisibilitychange(hidden)が
// 先に発火し、かつ非同期処理の完了をブラウザが多少待ってくれるため、ここで実際のキャッシュ
// 保存を行う — これが無いと、次回の自動保存タイマー(既定5分間隔)が一度も回らないうちに
// タブを閉じてしまった場合、直前までの編集内容がキャッシュに一切反映されず、再度開いた時に
// 古い状態まで戻ってしまっていた。pagehideはvisibilitychangeが発火しない一部のモバイル/
// PWA終了パターンでも発火することがあるため、保険として両方に仕込む。
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") void autoSaveTick();
});
window.addEventListener("pagehide", () => void autoSaveTick());

// 右クリック(常時)またはスポイトツール自体でクリックした位置の色を、現在アクティブな
// カラースロット(メイン/サブ)に反映する。透明スロットを選んでいた場合はメインに戻す。
grid.onColorPick = (rgba) => {
  if (activeColorSlot === "sub") {
    subColor = rgba;
  } else {
    mainColor = rgba;
    activeColorSlot = "main";
  }
  lastColorSlot = activeColorSlot === "sub" ? "sub" : "main";
  refreshColorSwatches();
  applyColorToTools(activeColorSlot === "sub" ? subColor : mainColor);
};

function requireActiveVariant(): Variant | undefined {
  const active = grid.getActive();
  if (!active) alertDialog.show("バリエーションを選んでください");
  return active;
}

function deselectActive(): void {
  const active = grid.getActive();
  if (!active) return;
  active.doc.selectionMask = null;
  active.widget.render();
}

function selectAllActive(): void {
  const active = grid.getActive();
  if (!active) return;
  active.doc.selectionMask = new Uint8Array(active.doc.width * active.doc.height).fill(255);
  active.widget.render();
}

/** 「レイヤーから選択範囲」: 現在のレイヤーの不透明なピクセルをそのまま選択範囲にする。
 * 選択範囲ツール(矩形/楕円/投げ縄/自動選択)と同じ新規/追加/除外/共通の4モード
 * (selectionCombineMode)を適用する — 単体のアクションだがツールと同じ合成設定に揃える。 */
function selectFromLayer(): void {
  const active = requireActiveVariant();
  const layer = active?.doc.getActiveLayer();
  if (!active || !layer) return;
  const fresh = alphaAsMask(layer.pixels);
  const baseline = active.doc.selectionMask ? active.doc.selectionMask.slice() : null;
  active.doc.selectionMask = combineSelectionMasks(baseline, fresh, selectionCombineMode);
  active.widget.render();
}

// ---------------------------------------------------------------------------
// Edit actions (shared by menu items, toolbar buttons, and keyboard shortcuts)
// ---------------------------------------------------------------------------
function clearActiveLayer(): void {
  const active = requireActiveVariant();
  const layer = active?.doc.getActiveLayer();
  if (!active || !layer) return;
  grid.pushUndoForActive();
  layer.pixels.fill(0);
  active.widget.render();
}

/** 現在選んでいる色スロット(メイン/サブ/透明)が指す実際の色 — ツールバーの各スウォッチの
 * クリックハンドラがapplyColorToToolsに渡す色と常に一致させる。 */
function currentSlotColor(): RGBA {
  if (activeColorSlot === "sub") return subColor;
  if (activeColorSlot === "transparent") return [0, 0, 0, 0];
  return mainColor;
}

function fillActiveLayer(): void {
  // CLIP STUDIOと同じ仕様: 選択範囲があればその中だけ、なければレイヤー全体を塗る。
  // 塗る色は常にmainColor固定ではなく、サブカラー/透明を選んでいればそちらを使う。
  const active = requireActiveVariant();
  const layer = active?.doc.getActiveLayer();
  if (!active || !layer) return;
  grid.pushUndoForActive();
  const selMask = maskHasSelection(active.doc.selectionMask) ? active.doc.selectionMask : null;
  const alphaMask = layer.alphaLocked ? alphaAsMask(layer.pixels) : null;
  fillWithColor(layer, combineMasks(selMask, alphaMask), currentSlotColor());
  active.widget.render();
}

function deleteActiveVariant(): void {
  const active = requireActiveVariant();
  if (!active) return;
  confirmDialog.show(
    `バリエーション「${active.label}」を削除しますか？この操作は元に戻せません。`,
    (choice) => {
      if (choice !== "confirm") return;
      if (grid.removeVariant(active.id) === "only-one") {
        const d = active.doc;
        const zoom = active.widget.getZoom();
        grid.resizeActive(Document.createDefault(d.width, d.height, d.finalWidth, d.finalHeight, d.dpi));
        active.widget.setZoom(zoom);
      }
    },
    { confirmLabel: "削除" }
  );
}

function openSaveDialogForActive(): void {
  const active = requireActiveVariant();
  if (!active) return;
  const d = active.doc;
  saveDialog.show(
    { miniWidth: d.width, miniHeight: d.height, finalWidth: d.finalWidth, finalHeight: d.finalHeight },
    async (result) => {
      try {
        const bytes = await exportDocumentAs(active.doc, result.format, result.size);
        await saveExportedBytes(bytes, `mini-rough.${extensionFor(result.format)}`, result.format);
      } catch (err) {
        console.error(err);
        alertDialog.show(`保存に失敗しました: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  );
}

function flipActiveHorizontal(): void {
  const active = requireActiveVariant();
  const layer = active?.doc.getActiveLayer();
  if (!active || !layer) return;
  grid.pushUndoForActive();
  flipRegionHorizontal(active.doc, layer);
  active.widget.render();
}

function flipActiveVertical(): void {
  const active = requireActiveVariant();
  const layer = active?.doc.getActiveLayer();
  if (!active || !layer) return;
  grid.pushUndoForActive();
  flipRegionVertical(active.doc, layer);
  active.widget.render();
}

function rotateActive90(direction: "left" | "right"): void {
  const active = requireActiveVariant();
  const layer = active?.doc.getActiveLayer();
  if (!active || !layer) return;
  grid.pushUndoForActive();
  rotateRegion90(active.doc, layer, direction);
  active.widget.render();
}

function openBrushSizeDialog(): void {
  sizePresetDialog.open((size) => {
    const tool = tools[activeId];
    if (hasSize(tool)) {
      tool.size = size;
      updatePenSizeUI();
    }
  });
}

/** ブラシサイズパレット(PRESET_SIZES、ブラシサイズダイアログと同じ一覧)に沿って1段階
 * 大きく/小さくする。一覧に無い半端な値の時も、直近の上/下のプリセットへ飛ぶ。 */
function stepBrushSize(direction: 1 | -1): void {
  const tool = tools[activeId];
  if (!hasSize(tool)) return;
  const current = tool.size;
  const next =
    direction > 0
      ? PRESET_SIZES.find((s) => s > current)
      : [...PRESET_SIZES].reverse().find((s) => s < current);
  tool.size = next ?? (direction > 0 ? PRESET_SIZES[PRESET_SIZES.length - 1] : PRESET_SIZES[0]);
  updatePenSizeUI();
}

// ---------------------------------------------------------------------------
// Transform (拡大・縮小・回転 / 自由変形) — selection-or-whole-layer, interactive bounding box
// with a left-side numeric panel, CLIP STUDIO style.
// ---------------------------------------------------------------------------
const transformPanel = new TransformPanel(transformPanelContainer);
let activeTransformSession: TransformSession | null = null;

function startTransform(mode: "scaleRotate" | "free"): void {
  if (activeTransformSession) return; // 変形中はメニューからの再入をしない
  const active = requireActiveVariant();
  const layer = active?.doc.getActiveLayer();
  if (!active || !layer) return;
  grid.pushUndoForActive();
  const session = new TransformSession(active.doc, layer, mode);
  activeTransformSession = session;
  active.widget.setTransformSession(session);
  active.widget.onTransformChange = () => transformPanel.refresh();
  // パネルの数値入力からの変更(ハンドルドラッグ経由はCanvasWidget側がrenderを呼ぶので別経路)もプレビューを画面に反映させる。
  session.onChange = () => active.widget.render();
  transformPanel.open(session, {
    docWidth: active.doc.width,
    docHeight: active.doc.height,
    finalWidth: active.doc.finalWidth,
    finalHeight: active.doc.finalHeight
  });
}

function startScaleRotateTransform(): void {
  startTransform("scaleRotate");
}

function startFreeTransform(): void {
  startTransform("free");
}

function endActiveTransform(apply: boolean): void {
  if (!activeTransformSession) return;
  const active = grid.getActive();
  if (apply) activeTransformSession.commit();
  else activeTransformSession.cancel();
  active?.widget.setTransformSession(null);
  if (active) active.widget.onTransformChange = null;
  activeTransformSession = null;
  transformPanel.close();
  active?.widget.render();
}

transformPanel.onApply = () => endActiveTransform(true);
transformPanel.onCancel = () => endActiveTransform(false);

// ---------------------------------------------------------------------------
// プロジェクト保存/読み込み(.mrk) — 全バリエーションのレイヤー構成・各バリエーションの表示状態
// (倍率/倍率ロック/ミニラフ・完成サイズどちら表示か)・色・ブラシサイズ・パレットをまとめて保存する
// 独自形式。一括書き出し→一括読み込みの往復だとUI状態が毎回失われるのを避けるのが目的。
//
// File System Access API(showOpenFilePicker/showSaveFilePicker)が使えるブラウザでは、一度
// 保存/開くで選んだファイルのハンドルを覚えておき(project-file-handle.ts、IndexedDB経由で
// 再起動後も復元できる)、以後の保存はダウンロードではなく同じファイルへの上書きにする。これが
// 「自動保存」(同じファイルに無言で書き込めないと、タイマーで動かした時にダウンロードが
// 溜まり続けるだけになる)と「起動時に前回のファイルを自動で開く」の両方の前提になっている。
// 対応していないブラウザ(Firefox等)では従来通りダウンロード/ファイル選択ダイアログに留まる。
// ---------------------------------------------------------------------------
let currentProjectFileHandle: ProjectFileHandleLike | undefined;

async function writeTextToHandle(handle: ProjectFileHandleLike, text: string): Promise<void> {
  const writable = await handle.createWritable();
  await writable.write(text);
  await writable.close();
}

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === "AbortError";
}

/** 「開いた」「新規作成した」「新規に読み込んだ」直後、または設定ダイアログの「今すぐ保存」
 * ボタンから、サインイン済みなら即座にFirebaseへ保存する(編集のたびのデバウンス push とは
 * 別経路、待たせない) — 複数端末を使う時、読み込み系の操作は他端末にもすぐ反映されてほしい
 * というユーザー要望への対応。戻り値は成否(未サインインならfalse)。 */
async function pushProjectToCloudNow(): Promise<boolean> {
  if (!getSyncState().signedIn) return false;
  const json = await buildProjectJson();
  return pushProject(json);
}

async function buildProjectJson(): Promise<string> {
  const brushSizes: Record<string, number> = {};
  for (const [id, tool] of Object.entries(tools)) {
    if (hasSize(tool)) brushSizes[id] = tool.size;
  }
  return serializeProject(grid, {
    mainColor,
    subColor,
    bgColor,
    bgMode,
    brushSizes,
    tempPalette: tempPaletteSwatches,
    activeToolId: activeId
  });
}

/** 新しい保存先を選んで(File System Access対応ブラウザなら保存ダイアログ、非対応なら
 * ダウンロード)書き込む — 「保存」が初回/ハンドル紛失時にフォールバックする経路と、
 * 「別名保存」が常に通る経路を共通化したもの。成功すればcurrentProjectFileHandleを
 * 新しい保存先に差し替える(以後の「保存」はこちらを上書きする)。 */
async function saveProjectToNewLocation(json: string): Promise<void> {
  if (window.showSaveFilePicker) {
    try {
      const handle = await window.showSaveFilePicker({
        suggestedName: "mini-rough.mrk",
        types: [{ description: "ミニラフ小町プロジェクト", accept: { "application/octet-stream": [".mrk"] } }]
      });
      await writeTextToHandle(handle, json);
      currentProjectFileHandle = handle;
      void setStoredProjectFileHandle(handle);
      isDirty = false;
      void clearCachedProjectSnapshot();
      return;
    } catch (err) {
      if (isAbortError(err)) return; // ユーザーがファイル選択をキャンセルした
      console.error(err);
      // ピッカー自体が失敗した場合は、従来のダウンロード方式にフォールバックする。
    }
  }

  downloadText(json, "mini-rough.mrk");
  isDirty = false;
  void clearCachedProjectSnapshot();
}

/** 手動の「保存」。前回保存/開いた実ファイルがあれば常にそこへ上書きする(ユーザー指示:
 * 保存は基本的に上書き保存)。初回、またはそのファイルへ書き込めなくなっていた場合だけ、
 * 新しい保存先を選ぶ(saveProjectToNewLocation)側にフォールバックする。
 * どの経路で成功しても、自動保存用キャッシュ(project-file-handle.tsのスナップショット)は
 * クリアする — 実ファイルに保存できた以上、未保存作業の保険だったキャッシュは用済みで、
 * 残しておくと次回起動時に古い(保存済みの)内容を自動復元の対象として誤って拾ってしまう。 */
async function saveProjectFile(): Promise<void> {
  const json = await buildProjectJson();

  // ページをリロードした直後は、前回保存/開いた実ファイルのハンドル自体はIndexedDBに
  // 残っていてもcurrentProjectFileHandleにはまだ復元されていないことが多い —
  // File System Access APIの書き込み権限はブラウザの再起動/リロードを跨ぐと
  // (セキュリティ上の理由で)「許可済み」のままにはならず「要確認」に戻ることが
  // ほとんどで、起動時の無言の自動復元(tryAutoRestoreOnStartup、ユーザー操作を伴わない)
  // はそれを拾えない。ここは「保存」ボタン/ショートカットという紛れもないユーザー操作
  // なので、requestPermissionで改めて許可を求め直すことができる — 許可が得られれば
  // そのまま同じファイルへの上書きとして扱う(これが無いと、リロード後は毎回
  // 「別名保存」のように新しい保存先を聞かれてしまっていた)。
  if (!currentProjectFileHandle) {
    const stored = await getStoredProjectFileHandle();
    if (stored) {
      try {
        const permission = await stored.requestPermission({ mode: "readwrite" });
        if (permission === "granted") currentProjectFileHandle = stored;
      } catch (err) {
        console.error(err);
      }
    }
  }

  if (currentProjectFileHandle) {
    try {
      await writeTextToHandle(currentProjectFileHandle, json);
      isDirty = false;
      void clearCachedProjectSnapshot();
      return;
    } catch (err) {
      console.error(err);
      // 前回選んだファイルが削除/移動された等で書き込めなくなっていたら、ハンドルを諦めて
      // 下の「新しい保存先を選ぶ」側にフォールバックする。
      currentProjectFileHandle = undefined;
    }
  }

  await saveProjectToNewLocation(json);
}

/** 「別名保存」。前回のファイルの有無に関わらず、常に新しい保存先を選ばせる。 */
async function saveProjectFileAs(): Promise<void> {
  const json = await buildProjectJson();
  await saveProjectToNewLocation(json);
}

/** 自動保存タイマーの1tick。手動の保存とは違い、File System Access未対応/ハンドル未確立でも
 * 常にキャッシュへは書けるようにする(キャッシュはIndexedDBへの素のJSON保存で、権限も
 * ユーザー操作も不要)。キャッシュ/Firebaseへの保存は「編集を失わないための安全網」なので
 * 常に行う — appSettings.autoSaveEnabled(設定の「自動保存」)は実ファイルへの定期書き込み
 * だけを制御する設定であって、この安全網を止めるものではない。実ファイルへの書き込みが
 * 失敗してもキャッシュ/Firebase側の保存自体は成立しているので、ここでは諦めてハンドルだけ外す。 */
async function autoSaveTick(): Promise<void> {
  if (!isDirty) return;
  const json = await buildProjectJson();
  void setCachedProjectSnapshot(json);
  if (getSyncState().signedIn) void pushProject(json);
  if (appSettings.autoSaveEnabled && currentProjectFileHandle) {
    try {
      await writeTextToHandle(currentProjectFileHandle, json);
    } catch (err) {
      console.error(err);
      currentProjectFileHandle = undefined;
    }
  }
  isDirty = false;
}

/** .mrkのテキスト内容(実ファイルから読んだものでも、自動保存キャッシュから復元したものでも
 * 共通)を現在のプロジェクトへ反映する。File/キャッシュどちら由来かに関わらずここへ集約する。 */
async function loadProjectFromJson(text: string, clearCache = true): Promise<void> {
  try {
    const restored = await deserializeProject(text);
    if (restored.docs.length === 0) return;

    grid.setMiniSizeRegistry(restored.miniSizes);
    grid.reset(restored.docs[0].doc);
    for (let i = 1; i < restored.docs.length; i++) {
      grid.addVariant(restored.docs[i].doc);
    }

    const variants = grid.getAll();
    restored.docs.forEach((d, i) => {
      const variant = variants[i];
      if (!variant) return;
      variant.sizeMode = d.sizeMode;
      grid.setInactiveModeDocs(variant, d.inactiveModes);
      variant.widget.setZoom(d.zoom);
      grid.setZoomLockedFor(variant, d.zoomLocked);
      variant.widget.setRotation(d.rotation);
    });

    const activeIndex = Math.max(0, Math.min(variants.length - 1, restored.data.activeVariantIndex));
    grid.setActive(variants[activeIndex].id);

    mainColor = restored.data.mainColor;
    subColor = restored.data.subColor;
    bgColor = restored.data.bgColor;
    bgMode = restored.data.bgMode;
    activeColorSlot = "main";
    lastColorSlot = "main";
    refreshColorSwatches();
    refreshBgSwatches();
    grid.setPreviewBackground(bgMode === "transparent" ? null : rgbaToCss(bgColor));

    for (const [id, size] of Object.entries(restored.data.brushSizes)) {
      const tool = tools[id as ToolId];
      if (tool && hasSize(tool)) tool.size = size;
    }

    // パレット(一時パレットではない方)はプロジェクトファイルに属さない設定になったため、
    // プロジェクトを読み込んでも変更しない(このブラウザ/アカウントのパレットのまま)。
    tempPaletteSwatches = restored.data.tempPalette;
    colorDialog.setTempSwatches(tempPaletteSwatches);

    if (restored.data.activeToolId in tools) {
      selectTool(restored.data.activeToolId as ToolId);
    } else {
      applyColorToTools(mainColor);
      updatePenSizeUI();
    }
    // 読み込んだ直後は保存済みの状態そのものなので「未保存の変更」ではない。
    isDirty = false;
    // clearCache=falseで呼ばれるのは起動時にキャッシュ自体から復元した時だけ — その場合は
    // キャッシュを消すと「次に何も編集せず再読み込みしたら復元対象が無くなる」ことになるので残す。
    if (clearCache) {
      void clearCachedProjectSnapshot();
      // 「開く」等の明示的な読み込み操作直後は、他端末にもすぐ反映されるよう即座にpushする
      // (起動時のキャッシュ/クラウド復元(clearCache=false)では、取り込んだ直後にそのまま
      // 同じ内容を書き戻すだけなので不要)。
      void pushProjectToCloudNow();
    }
  } catch (err) {
    console.error(err);
    alertDialog.show(`プロジェクトの読み込みに失敗しました: ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function loadProjectFile(file: File, clearCache = true): Promise<void> {
  await loadProjectFromJson(await file.text(), clearCache);
}

const projectFileInput = document.createElement("input");
projectFileInput.type = "file";
projectFileInput.accept = ".mrk";
projectFileInput.style.display = "none";
document.body.appendChild(projectFileInput);
projectFileInput.addEventListener("change", async () => {
  const file = projectFileInput.files?.[0];
  projectFileInput.value = "";
  if (!file) return;
  await loadProjectFile(file);
});

/** 「開く」(Ctrl+O)。File System Access APIが使えるブラウザではshowOpenFilePickerでハンドルを
 * 取得し、以後の保存/自動保存/次回起動時の自動読み込みに使えるよう覚えておく。使えない/失敗した
 * 場合は従来の<input type=file>にフォールバックする。 */
async function openProjectFile(): Promise<void> {
  if (window.showOpenFilePicker) {
    try {
      const [handle] = await window.showOpenFilePicker({
        types: [{ description: "ミニラフ小町プロジェクト", accept: { "application/octet-stream": [".mrk"] } }]
      });
      const file = await handle.getFile();
      await loadProjectFile(file);
      currentProjectFileHandle = handle;
      void setStoredProjectFileHandle(handle);
      return;
    } catch (err) {
      if (isAbortError(err)) return; // ユーザーがファイル選択をキャンセルした
      console.error(err);
      // ピッカー自体が失敗した場合は、従来の<input type=file>にフォールバックする。
    }
  }
  projectFileInput.click();
}

/** 起動時の自動復元。2段階:
 * 1. 前回保存/開いた実ファイルのハンドルが残っていて、権限(queryPermission)が生きていれば
 *    それを最優先で無言で読み込む — ユーザー操作を伴わないこの経路ではrequestPermissionを
 *    呼んでも(多くのブラウザで)許可は下りないので、既に許可が残っている場合だけ進める。
 * 2. 実ファイルが無い/権限が無ければ、自動保存キャッシュ(File System Access非対応でも常に
 *    書けていたIndexedDBのスナップショット)から復元する。これにより、一度も「保存」「開く」を
 *    手動で行っていない状態でも、リロードで作業内容を失わずに済む。
 * どちらも無ければ何もしない(呼び出し元が用意した白紙ドキュメントのまま)。 */
async function tryAutoRestoreOnStartup(): Promise<void> {
  const handle = await getStoredProjectFileHandle();
  if (handle) {
    try {
      const permission = await handle.queryPermission({ mode: "readwrite" });
      if (permission === "granted") {
        const file = await handle.getFile();
        await loadProjectFile(file);
        currentProjectFileHandle = handle;
        return;
      }
    } catch (err) {
      console.error(err);
      // 前回のファイルが削除/移動されていた場合などは、下のキャッシュ復元にフォールバックする。
    }
  }

  const cached = await getCachedProjectSnapshot();
  if (cached) {
    try {
      await loadProjectFromJson(cached, false);
    } catch (err) {
      console.error(err);
      // キャッシュが壊れていた場合などはそのまま白紙で起動する。
    }
    return;
  }

  // 実ファイルのハンドルも自動保存キャッシュも無い(=このブラウザ/端末には何も残っていない)
  // 場合だけ、クラウドの自動保存ファイルを試す — 別端末で初めて開いた時に前回の続きを
  // 見られるようにするための経路。ローカルに何かあるケースでは絶対に触れない(クラウドの古い
  // 内容で今の作業を上書きしてしまわないように)。
  // signedInを見る前に、Firebaseの起動時サインイン状態復元(前回ログインの読み込み)が
  // 終わるのを待つ — これを待たずに読むと、復元が終わっていないだけで実際はサインイン済み
  // なのにfalseに見えてしまい、本来読み込めるはずのクラウドの編集中データが無言で
  // 読み込まれない不具合があった。
  await waitForAuthReady();
  if (getSyncState().signedIn) {
    const cloudJson = await pullProject();
    if (cloudJson) {
      try {
        await loadProjectFromJson(cloudJson, false);
      } catch (err) {
        console.error(err);
      }
    }
  }
}

/** 「外部からファイルを渡された」経路(Androidなどの共有シート、OS側からのドラッグ&ドロップ)
 * 共通の振り分け: .mrkが含まれていれば「開く」相当(複数渡された場合は最初の1つを使い、他は
 * 無視する)、単体の.clip/画像なら「新規に読み込み」相当(ミニラフ解像度指定ダイアログが出る)、
 * 複数の.clip/画像なら「一括読み込み」相当(ダイアログ無しで現在のプロジェクトへ追加)にする。 */
async function applyExternalFiles(files: File[]): Promise<void> {
  if (files.length === 0) return;

  const mrkFile = files.find((f) => f.name.toLowerCase().endsWith(".mrk"));
  if (mrkFile) {
    await loadProjectFile(mrkFile);
    return;
  }

  if (files.length === 1) {
    await loadVariantFromFile(files[0], "new");
    return;
  }

  const skipped: string[] = [];
  for (const file of files) {
    try {
      const imported = await importAnyDocument(file);
      const result = applyLoadedDocument(imported, "add");
      if (!result.ok) skipped.push(`${file.name}(${result.reason})`);
    } catch (err) {
      console.error(err);
      skipped.push(`${file.name}(読み込み失敗)`);
    }
  }
  if (skipped.length > 0) {
    alertDialog.show(`以下のファイルは読み込めませんでした:\n${skipped.join("\n")}`);
  }
}

/** Androidなどの共有シート(他アプリの「共有」メニュー)からこのPWAへファイルを渡された場合の
 * 受け口。実際の受け取り(Service WorkerによるPOSTの横取りとIndexedDBへの一時保存)は
 * share-target.ts/public/share-target-sw.js側で行っており、ここではその結果を読み出して
 * applyExternalFilesに渡すだけにする。tryAutoRestoreOnStartupの後に呼ぶことで、「起動時の
 * 自動復元の直後に手動でファイルを開いた」のと同じ状態になる。 */
async function tryConsumeSharedFiles(): Promise<void> {
  if (!hasPendingShareRedirect()) return;
  const files = await takePendingSharedFiles();
  await applyExternalFiles(files);
}

// ---------------------------------------------------------------------------
// OS側からのファイルのドラッグ&ドロップ(ウィンドウ全体が対象)。iPad Safari等、Web Share
// Target(共有シート経由の受け取り)に対応できない環境でも、Files/PhotosアプリからSafari上へ
// 直接ドラッグすれば.mrk/.clip/画像を渡せるようにするための経路 — こちらはService Worker等を
// 介さず、ブラウザ標準のHTML5ドラッグ&ドロップ(DataTransfer)だけで完結する。
// このアプリの他の場所(レイヤーパネル/バリエーション欄の並び替え)は全てPointer Eventsで
// 実装されており、ネイティブのdraggable/dragstartを使っていないため、ここで拾うdragover/drop
// は常にOS側からの(アプリ内の操作ではない)ドラッグだけを指す。
// ---------------------------------------------------------------------------
const fileDropOverlayEl = document.createElement("div");
fileDropOverlayEl.className = "file-drop-overlay";
fileDropOverlayEl.innerHTML = `<span>ここにファイルをドロップ(.mrk / .clip / 画像)</span>`;
document.body.appendChild(fileDropOverlayEl);

function isFileDrag(e: DragEvent): boolean {
  return !!e.dataTransfer?.types.includes("Files");
}

// dragenter/dragleaveは子要素への出入りのたびに発火し、親(window)基準では単純な+1/-1では
// 正しく追えないことがあるため、進入のたびに増え退出のたびに減るカウンタ方式にする —
// 0に戻った時だけ「ウィンドウから完全に出た」とみなしてオーバーレイを消す、という標準的な手法。
let dragEnterDepth = 0;

window.addEventListener("dragenter", (e) => {
  if (!isFileDrag(e)) return;
  dragEnterDepth++;
  fileDropOverlayEl.classList.add("visible");
});
window.addEventListener("dragover", (e) => {
  if (!isFileDrag(e)) return;
  // dropイベントを発生させるには、dragover側でpreventDefault()しておく必要がある
  // (しないと「ドロップ不可」のカーソルになり、ブラウザ既定の「ファイルを開く」ナビゲーションに
  // 流れてしまう)。
  e.preventDefault();
});
window.addEventListener("dragleave", (e) => {
  if (!isFileDrag(e)) return;
  dragEnterDepth = Math.max(0, dragEnterDepth - 1);
  if (dragEnterDepth === 0) fileDropOverlayEl.classList.remove("visible");
});
window.addEventListener("drop", (e) => {
  if (!isFileDrag(e)) return;
  e.preventDefault();
  dragEnterDepth = 0;
  fileDropOverlayEl.classList.remove("visible");
  const files = Array.from(e.dataTransfer?.files ?? []);
  void applyExternalFiles(files);
});

// ---------------------------------------------------------------------------
// Clipboard (copy / cut / paste) — an in-app shared variable (not the OS clipboard), so pasting
// works identically within the same variant and across different variants/documents.
// ---------------------------------------------------------------------------
interface ClipboardPayload {
  width: number;
  height: number;
  pixels: Uint8ClampedArray;
  offsetX: number;
  offsetY: number;
  /** コピー元レイヤーの名前。貼り付け時に新規レイヤーへそのまま引き継ぐ。 */
  sourceName: string;
}

let clipboard: ClipboardPayload | null = null;

/** Extracts the region to copy: the selection's bounding box (pixels outside the selection but
 * inside that box are left transparent) when there's a selection, otherwise the whole active layer. */
function extractClipboardPayload(doc: Document, layer: RasterLayer): ClipboardPayload {
  const mask = maskHasSelection(doc.selectionMask) ? doc.selectionMask : null;
  const bounds = mask ? getMaskBounds(mask, doc.width, doc.height) : null;
  const x = bounds?.x ?? 0;
  const y = bounds?.y ?? 0;
  const w = bounds?.w ?? doc.width;
  const h = bounds?.h ?? doc.height;
  const pixels = new Uint8ClampedArray(w * h * 4);
  for (let row = 0; row < h; row++) {
    for (let col = 0; col < w; col++) {
      const srcX = x + col;
      const srcY = y + row;
      if (mask && !mask[srcY * doc.width + srcX]) continue;
      const srcIdx = (srcY * doc.width + srcX) * 4;
      const dstIdx = (row * w + col) * 4;
      pixels[dstIdx] = layer.pixels[srcIdx];
      pixels[dstIdx + 1] = layer.pixels[srcIdx + 1];
      pixels[dstIdx + 2] = layer.pixels[srcIdx + 2];
      pixels[dstIdx + 3] = layer.pixels[srcIdx + 3];
    }
  }
  return { width: w, height: h, pixels, offsetX: x, offsetY: y, sourceName: layer.name };
}

function copyActive(): void {
  const active = grid.getActive();
  const layer = active?.doc.getActiveLayer();
  if (!active || !layer) return;
  clipboard = extractClipboardPayload(active.doc, layer);
}

function cutActive(): void {
  const active = grid.getActive();
  const layer = active?.doc.getActiveLayer();
  if (!active || !layer) return;
  clipboard = extractClipboardPayload(active.doc, layer);
  grid.pushUndoForActive();
  const mask = maskHasSelection(active.doc.selectionMask) ? active.doc.selectionMask : null;
  const count = active.doc.width * active.doc.height;
  for (let i = 0; i < count; i++) {
    if (mask && !mask[i]) continue;
    const pi = i * 4;
    layer.pixels[pi] = 0;
    layer.pixels[pi + 1] = 0;
    layer.pixels[pi + 2] = 0;
    layer.pixels[pi + 3] = 0;
  }
  active.widget.render();
}

/** Pastes into a new layer above the active one (CLIP STUDIO convention), positioned at the
 * clipboard's original offset when that still fits the target canvas, otherwise centered —
 * necessary since paste can target a differently-sized variant than the one it was copied from. */
function pasteActive(): void {
  const active = grid.getActive();
  if (!active || !clipboard) return;
  const doc = active.doc;
  grid.pushUndoForActive();
  const layer = doc.addLayer();
  layer.name = clipboard.sourceName;
  const fitsAtOriginalOffset = clipboard.offsetX + clipboard.width <= doc.width && clipboard.offsetY + clipboard.height <= doc.height;
  const destX = fitsAtOriginalOffset ? clipboard.offsetX : Math.max(0, Math.floor((doc.width - clipboard.width) / 2));
  const destY = fitsAtOriginalOffset ? clipboard.offsetY : Math.max(0, Math.floor((doc.height - clipboard.height) / 2));
  for (let row = 0; row < clipboard.height; row++) {
    const dstY = destY + row;
    if (dstY < 0 || dstY >= doc.height) continue;
    for (let col = 0; col < clipboard.width; col++) {
      const dstX = destX + col;
      if (dstX < 0 || dstX >= doc.width) continue;
      const srcIdx = (row * clipboard.width + col) * 4;
      const dstIdx = (dstY * doc.width + dstX) * 4;
      layer.pixels[dstIdx] = clipboard.pixels[srcIdx];
      layer.pixels[dstIdx + 1] = clipboard.pixels[srcIdx + 1];
      layer.pixels[dstIdx + 2] = clipboard.pixels[srcIdx + 2];
      layer.pixels[dstIdx + 3] = clipboard.pixels[srcIdx + 3];
    }
  }
  active.widget.render();
  // addLayer() so far only touched the Document — the layer panel listens for layer-structure
  // changes via setActive's onActiveChange callback, so re-trigger it to show the new layer.
  grid.setActive(active.id);
}

// ---------------------------------------------------------------------------
// Menu bar (File / Edit / Help) as pulldown menus
//   スマホのナビゲーションドロワー(左から出る縦リスト)内では、同じボタンをプルダウンでは
//   なくアコーディオンの見出しとして使う — タップした項目をその場で展開し、他は折りたたむ。
//   build()自体(各項目の定義)はプルダウン/アコーディオンどちらでも共通で、DropdownMenu.
//   addItemが生成する.dropdown-itemボタンをそのまま並べるだけでアコーディオンの内容になる。
// ---------------------------------------------------------------------------
const menu = new DropdownMenu();
const navAccordionSections: { btn: HTMLButtonElement; panel: HTMLDivElement }[] = [];

function closeAllNavAccordionSections(): void {
  for (const section of navAccordionSections) {
    section.panel.classList.remove("open");
    section.btn.classList.remove("open");
  }
}

function addMenuButton(label: string, build: (container: HTMLElement, m: DropdownMenu) => void): void {
  const btn = document.createElement("button");
  btn.textContent = label;
  btn.classList.add("nav-accordion-trigger");
  menuBarEl.appendChild(btn);

  const panel = document.createElement("div");
  panel.className = "nav-accordion-panel";
  menuBarEl.appendChild(panel);
  navAccordionSections.push({ btn, panel });

  btn.addEventListener("click", () => {
    if (!document.body.classList.contains("portrait-layout")) {
      menu.toggle(btn, build);
      return;
    }
    const opening = !panel.classList.contains("open");
    closeAllNavAccordionSections();
    if (opening) {
      btn.classList.add("open");
      panel.classList.add("open");
      panel.innerHTML = "";
      build(panel, menu);
    }
  });
}

const ASPECT_TOLERANCE = 0.01;

function aspectRatiosMatch(w1: number, h1: number, w2: number, h2: number): boolean {
  return Math.abs(w1 / h1 - w2 / h2) <= ASPECT_TOLERANCE * (w2 / h2);
}

/** 「prefix+連番+suffix+拡張子」(prefix/suffixは省略可)という名前のファイル群を連番順に並べる。
 * ファイル名(拡張子を除く)に現れる最初の数字の並びを連番とみなす — 一括読み込みでOSのファイル
 * 選択ダイアログが返す順序(必ずしも連番順ではない)に頼らず、常に意図した順で取り込むため。
 * 数字を含まないファイル名は末尾にまとめ、同じ連番内ではファイル名順に揺れを解消する。 */
function extractSequenceNumber(fileName: string): number {
  const base = fileName.replace(/\.[^./\\]+$/, "");
  const match = base.match(/\d+/);
  return match ? Number(match[0]) : Number.POSITIVE_INFINITY;
}

function sortFilesBySequence(files: File[]): File[] {
  return [...files].sort((a, b) => {
    const diff = extractSequenceNumber(a.name) - extractSequenceNumber(b.name);
    return diff !== 0 ? diff : a.name.localeCompare(b.name);
  });
}

type LoadMode = "add" | "new";

// .clip以外に、出力(「出力」メニュー)で使える静止画形式も読み込める — PSDはレイヤーを無視して
// ag-psdの合成済み画像を、png/jpg/bmp/gifはブラウザの画像デコーダーをそのまま1枚のラスター
// レイヤーとして取り込む(静止画のみ対応、という要望に合わせてレイヤー構造の再現はしない)。
const LOAD_FILE_ACCEPT = ".clip,.psd,.png,.jpg,.jpeg,.bmp,.gif";

/** ファイル名の拡張子で読み込み方法を振り分ける共通入口 — .clipはimportDocumentFromClip、
 * その他の静止画形式はimportFlatImageに渡す。どちらもImportedDocument({doc, finalDoc})を
 * 返すので、呼び出し側(新規読み込みのサイズ指定ダイアログ・追加読み込みの縦横比チェック等)は
 * 読み込み元の形式を意識しなくて良い。 */
async function importAnyDocument(file: File): Promise<ImportedDocument> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const format = detectImportFormat(file.name);
  if (format === "clip") return importDocumentFromClip(bytes);
  if (format === null) throw new Error(`対応していないファイル形式です: 「${file.name}」`);
  return importFlatImage(bytes, format);
}

// 「新規に読み込み」「追加で読み込み」はどちらも同じ<input type=file>を使い回す。clickは
// 同期的に呼べるが結果(change)は非同期なので、どちらのボタン/ショートカットから開いたかを
// このフラグに覚えておいてchangeハンドラ側で読む。
let pendingLoadMode: LoadMode = "add";

const loadFileInput = document.createElement("input");
loadFileInput.type = "file";
loadFileInput.accept = LOAD_FILE_ACCEPT;
loadFileInput.style.display = "none";
document.body.appendChild(loadFileInput);
loadFileInput.addEventListener("change", async () => {
  const file = loadFileInput.files?.[0];
  loadFileInput.value = "";
  if (!file) return;
  await loadVariantFromFile(file, pendingLoadMode);
});

function startLoadNew(): void {
  pendingLoadMode = "new";
  loadFileInput.click();
}

function startLoadAdd(): void {
  pendingLoadMode = "add";
  loadFileInput.click();
}

/** 読み込んだDocumentを、`mode`(新規/追加)と設定の「読み込み時のデフォルトサイズ」に従って
 * 反映する。「新規」は現在のプロジェクト全体を置き換えるので縦横比チェック不要。「追加」は他の
 * バリエーションと完成サイズの縦横比が揃っていないと一括書き出し時に混乱するため、縦横比チェック
 * を行う。「新規」はこの前にダイアログでミニラフ解像度を指定済み(loadVariantFromFile参照)。
 * 「追加」はファイル自身が記録しているミニラフ/完成サイズをそのまま使い、リサンプルはしない。
 * imported.finalDocを追加したVariantの"final"モードのキャッシュ(setInactiveModeDoc)に設定して
 * おくことで、初めて「完成サイズ」
 * 表示に切り替えたときにミニラフ側の荒い画像を引き伸ばすのではなく、.clipが実際に持っていた
 * 完成サイズの画像をそのまま表示できる(variant-grid.tsのreconcileDocumentResolution参照)。 */
type ApplyLoadResult = { ok: true } | { ok: false; reason: string };

function applyLoadedDocument(imported: ImportedDocument, mode: LoadMode): ApplyLoadResult {
  const fileDoc = imported.doc;
  if (mode === "new") {
    grid.setMiniSizeRegistry([{ id: createId(), width: fileDoc.width, height: fileDoc.height }]);
    grid.reset(fileDoc);
    // 一時パレットは「現在の編集セッション」専用なので、プロジェクトの置き換えで切り離す。
    tempPaletteSwatches = [];
    colorDialog.setTempSwatches([]);
    isDirty = false;
    // 「新規」系の操作なので、古い自動保存キャッシュが次回起動時に誤って復元されないよう消す。
    void clearCachedProjectSnapshot();
    // 前に開いていた実ファイルのハンドルを持ち越さない(新規キャンバス作成時と同じ理由)。
    currentProjectFileHandle = undefined;
    void pushProjectToCloudNow();
  } else {
    const active = requireActiveVariant();
    if (!active) return { ok: false, reason: "アクティブなバリエーションがありません" };
    const target = active.doc;
    if (!aspectRatiosMatch(fileDoc.finalWidth, fileDoc.finalHeight, target.finalWidth, target.finalHeight)) {
      return {
        ok: false,
        reason: `縦横比(${fileDoc.finalWidth}×${fileDoc.finalHeight})が現在のバリエーションの完成サイズ(${target.finalWidth}×${target.finalHeight})と異なります`
      };
    }
    // ファイル自身が記録しているミニラフ解像度は、.clip以外(png/jpg/psd等、そもそもミニラフの
    // 概念が無い)や、ミニラフ情報を持たない外部.clipでは完成サイズと同じ(=等倍)になっている。
    // そのまま追加すると、このバリエーションだけミニラフ/完成サイズが同サイズで表示される
    // 不具合になる(ユーザー報告)。縦横比は上で確認済みなので、他のバリエーションと揃えるために
    // 現在のバリエーションのミニラフ解像度へリサンプルする。
    const resizedFileDoc =
      fileDoc.width === target.width && fileDoc.height === target.height
        ? fileDoc
        : resizeDocumentMini(fileDoc, target.width, target.height);
    grid.addVariant(resizedFileDoc);
  }
  const added = grid.getActive();
  if (added) grid.setInactiveModeDoc(added, "final", imported.finalDoc);
  if (appSettings.defaultLoadSize === "final") grid.setSizeModeForActive("final");
  return { ok: true };
}

async function loadVariantFromFile(file: File, mode: LoadMode): Promise<void> {
  try {
    const imported = await importAnyDocument(file);
    if (mode === "new") {
      // 「新規に読み込み」はファイルが記録しているミニラフ解像度をそのまま使うのではなく、
      // ここで指定し直せるようにする(ファイルによってミニラフ解像度の基準が揃っていないことが
      // あるため)。キャンセル時は何も反映しない。
      canvasSizeDialog.show(
        {
          miniWidth: imported.doc.width,
          miniHeight: imported.doc.height,
          finalWidth: imported.doc.finalWidth,
          finalHeight: imported.doc.finalHeight,
          dpi: imported.doc.dpi
        },
        (sizeResult) => {
          const doc = resizeDocumentToResult(imported.doc, sizeResult);
          const result = applyLoadedDocument({ doc, finalDoc: imported.finalDoc }, mode);
          if (!result.ok) alertDialog.show(`「${file.name}」を追加できません: ${result.reason}`);
        },
        { title: "新規に読み込み:ミニラフ解像度", applyLabel: "読み込む" }
      );
      return;
    }
    const result = applyLoadedDocument(imported, mode);
    if (!result.ok) alertDialog.show(`「${file.name}」を追加できません: ${result.reason}`);
  } catch (err) {
    console.error(err);
    alertDialog.show(`読み込みに失敗しました: ${err instanceof Error ? err.message : String(err)}`);
  }
}

// ---------------------------------------------------------------------------
// 一括読み込み(Ctrl+Shift+R): 複数ファイルをまとめてバリエーション追加する。件数分ダイアログを
// 閉じる手間がかかるので、単体の読み込みと同じく常にダイアログなしで「追加」として自動処理する。
// ---------------------------------------------------------------------------
const batchLoadFileInput = document.createElement("input");
batchLoadFileInput.type = "file";
batchLoadFileInput.accept = LOAD_FILE_ACCEPT;
batchLoadFileInput.multiple = true;
batchLoadFileInput.style.display = "none";
document.body.appendChild(batchLoadFileInput);
batchLoadFileInput.addEventListener("change", async () => {
  const files = sortFilesBySequence(Array.from(batchLoadFileInput.files ?? []));
  batchLoadFileInput.value = "";
  if (files.length === 0) return;
  const skipped: string[] = [];
  for (const file of files) {
    try {
      const imported = await importAnyDocument(file);
      const result = applyLoadedDocument(imported, "add");
      if (!result.ok) skipped.push(`${file.name}(${result.reason})`);
    } catch (err) {
      console.error(err);
      skipped.push(`${file.name}(読み込み失敗)`);
    }
  }
  if (skipped.length > 0) {
    alertDialog.show(`以下のファイルは読み込めませんでした:\n${skipped.join("\n")}`);
  }
});

addMenuButton("ファイル", (container, m) => {
  m.addItem(container, "新規", () => newDocDialog.show(), shortcuts.newDocument);
  m.addItem(container, "開く", () => void openProjectFile(), shortcuts.open);
  m.addItem(container, "新規に読み込み", () => startLoadNew(), shortcuts.loadNew);
  m.addItem(container, "追加で読み込み", () => startLoadAdd(), shortcuts.loadAdd);
  m.addItem(container, "一括読み込み", () => batchLoadFileInput.click(), shortcuts.loadBatch);
  m.addItem(container, "保存", () => void saveProjectFile(), shortcuts.save);
  m.addItem(container, "別名保存", () => void saveProjectFileAs(), shortcuts.saveAs);
  m.addItem(container, "出力", () => openSaveDialogForActive(), shortcuts.exportActive);
  m.addItem(container, "一括出力", () => batchExportDialog.show(grid.getAll().length), shortcuts.exportBatch);
  m.addItem(container, "閉じる", () => {
    if (!isDirty) {
      suppressUnloadConfirm = true;
      window.close();
      return;
    }
    unsavedChangesDialog.show(async (choice) => {
      if (choice === "cancel") return;
      if (choice === "save") await saveProjectFile();
      suppressUnloadConfirm = true;
      window.close();
    });
  });
});

addMenuButton("編集", (container, m) => {
  m.addItem(container, "キャンバスサイズ", () => {
    const active = requireActiveVariant();
    if (!active) return;
    const registry = grid.getMiniSizeRegistry();
    // 完成サイズ表示中にミニラフサイズ一覧をいじると基準が狂うので、設定は常にミニラフ基準で行う。
    if (active.sizeMode === "final") grid.setSizeModeForActive(registry[0]?.id ?? "final");
    const doc = active.doc;
    miniSizeListDialog.show({ finalWidth: doc.finalWidth, finalHeight: doc.finalHeight, dpi: doc.dpi, miniSizes: registry }, (result) => {
      grid.setFinalSizeForActive(result.finalWidth, result.finalHeight, result.dpi);
      grid.setMiniSizeRegistry(result.miniSizes);
    });
  });
  m.addItem(container, "消去", () => clearActiveLayer(), shortcuts.clearLayer);
  m.addItem(container, "塗りつぶし", () => fillActiveLayer(), shortcuts.fillLayer);
  m.addItem(container, "戻る", () => grid.undoActive(), shortcuts.undo);
  m.addItem(container, "進む", () => grid.redoActive(), shortcuts.redo);
  m.addItem(container, "コピー", () => copyActive(), shortcuts.copy);
  m.addItem(container, "切り取り", () => cutActive(), shortcuts.cut);
  m.addItem(container, "貼り付け", () => pasteActive(), shortcuts.paste);
  m.addItem(container, "拡大・縮小・回転", () => startScaleRotateTransform(), shortcuts.scaleRotateTransform);
  m.addItem(container, "自由変形", () => startFreeTransform(), shortcuts.freeTransform);
  m.addItem(container, "左右反転", () => flipActiveHorizontal());
  m.addItem(container, "上下反転", () => flipActiveVertical());
  m.addItem(container, "90°左に回転する", () => rotateActive90("left"));
  m.addItem(container, "90°右に回転する", () => rotateActive90("right"));
});

addMenuButton("選択範囲", (container, m) => {
  m.addItem(container, "解除", () => deselectActive(), shortcuts.deselect);
  m.addItem(container, "全選択", () => selectAllActive(), shortcuts.selectAll);
  m.addItem(container, "レイヤーから選択範囲", () => selectFromLayer());
});

addMenuButton("パレット", (container, m) => {
  m.addItem(container, "パレットの編集", () => openPaletteManager());
  m.addItem(container, "パレットの保存", () => savePaletteFile());
  m.addItem(container, "パレットの読み込み", () => loadPaletteFile());
});

addMenuButton("ヘルプ", (container, m) => {
  m.addItem(container, "ヘルプ", () => void helpDialog.show());
  m.addItem(container, "このアプリについて", () => aboutDialog.show());
});

// 「設定」は項目が1つ(ダイアログを開く)だけなので、ファイル/編集等と違いプルダウンにはせず
// 直接ダイアログを開くボタンにする。
const settingsBtn = document.createElement("button");
settingsBtn.textContent = "設定";
settingsBtn.addEventListener("click", () => settingsDialog.show());
menuBarEl.appendChild(settingsBtn);

const newDocDialog = new NewDocumentDialog((result) => {
  const newDoc = Document.createDefault(result.miniWidth, result.miniHeight, result.finalWidth, result.finalHeight, result.dpi);
  grid.setMiniSizeRegistry([{ id: createId(), width: result.miniWidth, height: result.miniHeight }]);
  grid.reset(newDoc);
  // 一時パレットは「現在の編集セッション」専用なので、新規作成で切り離す。
  tempPaletteSwatches = [];
  colorDialog.setTempSwatches([]);
  // 新規作成した直後は「未保存の変更」ではない(まだ何も描いていない白紙の状態)。
  isDirty = false;
  // 古い自動保存キャッシュが次回起動時に誤って復元されないよう消す。
  void clearCachedProjectSnapshot();
  // 前に開いていた実ファイルのハンドルを持ち越さない — 持ち越すと、次の自動保存/保存で
  // この白紙の新規プロジェクトが前のファイルへ無言で上書きされてしまう。
  currentProjectFileHandle = undefined;
  void pushProjectToCloudNow();
});

const batchExportDialog = new BatchExportDialog(async (result, count) => {
  const variants = grid.getAll().slice(0, count);
  let dirHandle: FileSystemDirectoryHandleLike | undefined;
  if (window.showDirectoryPicker) {
    try {
      dirHandle = await window.showDirectoryPicker();
    } catch {
      return; // user cancelled the folder picker
    }
  }
  for (let i = 0; i < variants.length; i++) {
    const filename = `${result.prefix}${String(result.start + i).padStart(result.digits, "0")}${result.suffix}.${extensionFor(result.format)}`;
    try {
      const bytes = await exportDocumentAs(variants[i].doc, result.format, result.size);
      if (dirHandle) {
        const fileHandle = await dirHandle.getFileHandle(filename, { create: true });
        const writable = await fileHandle.createWritable();
        await writable.write(bytes);
        await writable.close();
      } else {
        downloadBytes(bytes, filename);
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
    } catch (err) {
      console.error(err);
      alertDialog.show(`「${filename}」の書き出しに失敗しました: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
});

// ---------------------------------------------------------------------------
// Persistent variant / view bar (below the menu bar, above the tools)
//   役割ごとに6グループに分け、幅に応じて1〜3行に折り返す(updateViewBarLayout参照)。
//   1行目: バリエーション操作(view-bar-actions-group) / 背景色(view-bar-bg-group、右端固定)
//   2行目: ミニラフ・完成サイズ切替(size-mode-group) / 倍率スライダー・数値(view-bar-zoom-group)
//   3行目: 表示回転(view-bar-rotate-group) / 等倍・フィッティング系の自動倍率調節(view-bar-zoom-auto-group)
//   すべて1行に収まる時は actions → zoom → zoomAuto → sizeMode → bg の順に並ぶ。
// ---------------------------------------------------------------------------
const actionsGroup = document.createElement("div");
actionsGroup.className = "view-bar-group view-bar-actions-group";
variantViewBarEl.appendChild(actionsGroup);

const addVariantBtn = document.createElement("button");
addVariantBtn.textContent = "＋ 追加";
addVariantBtn.title = "現在の設定でバリエーションを追加";
addVariantBtn.addEventListener("click", () => grid.addVariantLikeActive());
actionsGroup.appendChild(addVariantBtn);

const duplicateVariantBtn = document.createElement("button");
duplicateVariantBtn.textContent = "⧉ 複製";
duplicateVariantBtn.title = "現在のバリエーションと同じレイヤー構成のバリエーションを末尾に追加";
duplicateVariantBtn.addEventListener("click", () => grid.duplicateActiveVariant());
actionsGroup.appendChild(duplicateVariantBtn);

const deleteVariantBtn = document.createElement("button");
deleteVariantBtn.textContent = "✕ 削除";
deleteVariantBtn.title = "現在のバリエーションを削除";
deleteVariantBtn.addEventListener("click", () => deleteActiveVariant());
actionsGroup.appendChild(deleteVariantBtn);

const viewDivider = document.createElement("span");
viewDivider.className = "toolbar-divider";
actionsGroup.appendChild(viewDivider);

const zoomGroup = document.createElement("div");
zoomGroup.className = "zoom-group view-bar-group view-bar-zoom-group";
variantViewBarEl.appendChild(zoomGroup);
const zoomLabel = document.createElement("span");
zoomLabel.textContent = "倍率";
const zoomSlider = document.createElement("input");
zoomSlider.type = "range";
zoomSlider.min = "0.05";
zoomSlider.max = "20";
zoomSlider.step = "0.01";
zoomSlider.addEventListener("input", () => {
  grid.clearAutoFit();
  grid.getActive()?.widget.setZoom(Number(zoomSlider.value));
});
// スライダーだけでなく、数値を直接入力しても倍率を指定できるように。
const zoomPrefix = document.createElement("span");
zoomPrefix.textContent = "×";
const zoomNumberInput = document.createElement("input");
zoomNumberInput.type = "number";
zoomNumberInput.className = "zoom-number";
zoomNumberInput.min = "0.05";
zoomNumberInput.max = "20";
zoomNumberInput.step = "0.05";
zoomNumberInput.addEventListener("input", () => {
  const value = Number(zoomNumberInput.value);
  if (!value) return;
  grid.clearAutoFit();
  grid.getActive()?.widget.setZoom(value);
});
zoomGroup.appendChild(zoomLabel);
zoomGroup.appendChild(zoomSlider);
zoomGroup.appendChild(zoomPrefix);
zoomGroup.appendChild(zoomNumberInput);

function updateZoomDisplay(zoom: number): void {
  zoomSlider.value = String(zoom);
  zoomNumberInput.value = String(zoom);
}
grid.onActiveZoomChange = updateZoomDisplay;

// キャンバスの表示だけを回転する(ドキュメントの中身・ピクセルは一切変わらない、CLIP STUDIOの
// 「回転」ビュー相当)。-180〜180度のスライダー+小数点第一位までの数値入力に加え、90度/-90度/
// 0度に戻すボタンを用意する。
const rotateGroup = document.createElement("div");
rotateGroup.className = "rotate-group view-bar-group view-bar-rotate-group";
variantViewBarEl.appendChild(rotateGroup);
const rotateLabel = document.createElement("span");
rotateLabel.textContent = "回転";
const rotateSlider = document.createElement("input");
rotateSlider.type = "range";
rotateSlider.min = "-180";
rotateSlider.max = "180";
rotateSlider.step = "1";
rotateSlider.addEventListener("input", () => {
  grid.getActive()?.widget.setRotation(Number(rotateSlider.value));
});
const rotateNumberInput = document.createElement("input");
rotateNumberInput.type = "number";
rotateNumberInput.className = "rotate-number";
rotateNumberInput.min = "-180";
rotateNumberInput.max = "180";
rotateNumberInput.step = "5";
rotateNumberInput.addEventListener("input", () => {
  const value = Number(rotateNumberInput.value);
  if (Number.isNaN(value)) return;
  grid.getActive()?.widget.setRotation(value);
});
const rotateSuffix = document.createElement("span");
rotateSuffix.textContent = "°";
rotateGroup.appendChild(rotateLabel);
rotateGroup.appendChild(rotateSlider);
rotateGroup.appendChild(rotateNumberInput);
rotateGroup.appendChild(rotateSuffix);

/** 90度/-90度ボタン用 — setRotationはクランプするだけ(範囲外への折り返しはしない、スライダーを
 * 端まで動かした時に符号が静かに反転する驚きを避けるため)なので、180度を超えて回り込ませる
 * 処理はここで行う(例: 170+90→-100、-170-90→100)。 */
function rotateActiveBy(delta: number): void {
  const widget = grid.getActive()?.widget;
  if (!widget) return;
  let next = widget.getRotation() + delta;
  if (next > 180) next -= 360;
  if (next < -180) next += 360;
  widget.setRotation(next);
}

const rotate90Btn = document.createElement("button");
rotate90Btn.textContent = "90°回転";
rotate90Btn.addEventListener("click", () => rotateActiveBy(90));
rotateGroup.appendChild(rotate90Btn);

const rotateMinus90Btn = document.createElement("button");
rotateMinus90Btn.textContent = "-90°回転";
rotateMinus90Btn.addEventListener("click", () => rotateActiveBy(-90));
rotateGroup.appendChild(rotateMinus90Btn);

const rotateResetBtn = document.createElement("button");
rotateResetBtn.textContent = "0°に戻す";
rotateResetBtn.addEventListener("click", () => grid.getActive()?.widget.setRotation(0));
rotateGroup.appendChild(rotateResetBtn);

function updateRotationDisplay(rotation: number): void {
  rotateSlider.value = String(rotation);
  rotateNumberInput.value = String(rotation);
}
grid.onActiveRotationChange = updateRotationDisplay;

// 等倍・フィッティング系(自動で倍率を決める操作)はまとめてview-bar-zoom-auto-groupに入れ、
// 手動指定の倍率スライダー(zoomGroup)とは別の折り返し単位にする(3行目に送られる対象)。
const zoomAutoGroup = document.createElement("div");
zoomAutoGroup.className = "view-bar-group view-bar-zoom-auto-group";
variantViewBarEl.appendChild(zoomAutoGroup);

const actualSizeBtn = document.createElement("button");
actualSizeBtn.textContent = "等倍";
actualSizeBtn.addEventListener("click", () => grid.setActualSize());
zoomAutoGroup.appendChild(actualSizeBtn);

const fitActiveBtn = document.createElement("button");
fitActiveBtn.textContent = "単体フィッティング";
fitActiveBtn.addEventListener("click", () => grid.fitActive());
zoomAutoGroup.appendChild(fitActiveBtn);

const fitAllBtn = document.createElement("button");
fitAllBtn.textContent = "全体フィッティング";
fitAllBtn.addEventListener("click", () => grid.fitAll());
zoomAutoGroup.appendChild(fitAllBtn);

const equalizeSizesBtn = document.createElement("button");
equalizeSizesBtn.textContent = "サイズを揃える";
equalizeSizesBtn.addEventListener("click", () => grid.equalizeSizes());
zoomAutoGroup.appendChild(equalizeSizesBtn);

// 登録済みミニラフサイズ+完成サイズの表示切替。CLIP STUDIO本番出力に近い解像度で細部を
// 確認・修正したい時に、一時的にキャンバスを完成サイズへ拡大/縮小する(見た目だけでなく実際に
// 編集もできる) — 複数のミニラフサイズを登録していれば、それらの間でも同様に切り替えられる。
// 1行に収まる時はフィッティング系ボタンの右側に表示されるが、幅が足りない時は2行目または
// 3行目の先頭に送られる(updateViewBarLayout参照、view-bar-groupでorder制御)。
const sizeModeGroup = document.createElement("div");
sizeModeGroup.className = "view-bar-group size-mode-group";
const sizeModeSelect = document.createElement("select");
sizeModeSelect.title = "表示サイズ(ミニラフ/完成)の切替";
sizeModeSelect.addEventListener("change", () => grid.setSizeModeForActive(sizeModeSelect.value));
sizeModeGroup.appendChild(sizeModeSelect);

const applySizeModeToAllBtn = document.createElement("button");
applySizeModeToAllBtn.textContent = "全部に適用";
applySizeModeToAllBtn.title = "選択中の表示サイズを全バリエーションに適用";
applySizeModeToAllBtn.addEventListener("click", () => grid.setSizeModeForAll(sizeModeSelect.value));
sizeModeGroup.appendChild(applySizeModeToAllBtn);

variantViewBarEl.appendChild(sizeModeGroup);

/** 登録済みミニラフサイズ一覧+完成サイズから<option>を作り直す — 一覧の中身が変わった時
 * (setMiniSizeRegistry)だけ呼べばよく、アクティブなバリエーションの切替では呼ばない
 * (一覧自体はプロジェクト全体で共有なので変わらない、選択状態だけ変わる)。 */
function rebuildSizeModeOptions(): void {
  const registry = grid.getMiniSizeRegistry();
  sizeModeSelect.innerHTML = "";
  for (const spec of registry) {
    const opt = document.createElement("option");
    opt.value = spec.id;
    opt.textContent = `${spec.width}×${spec.height}`;
    sizeModeSelect.appendChild(opt);
  }
  const finalOpt = document.createElement("option");
  finalOpt.value = "final";
  finalOpt.textContent = "完成サイズ";
  sizeModeSelect.appendChild(finalOpt);
}
function updateSizeModeDisplay(mode: SizeMode): void {
  sizeModeSelect.value = mode;
}
grid.onActiveSizeModeChange = updateSizeModeDisplay;
grid.onMiniSizeRegistryChange = () => {
  rebuildSizeModeOptions();
  const active = grid.getActiveSizeMode();
  if (active) updateSizeModeDisplay(active);
};

// 背景色グループ — margin-left:autoで常に現在の行の右端に固定(CSS側)。
const bgGroup = document.createElement("div");
bgGroup.className = "view-bar-group view-bar-bg-group";
variantViewBarEl.appendChild(bgGroup);

// 行の折り返し位置を指定するための幅0のスペーサー。グループ自体にflex-basis:100%を付けると
// そのグループが行の全幅を占有してしまい、同じ行に並べたい後続グループが次の行に押し出されて
// しまう。代わりにこの「スペーサーだけ」がflex-basis:100%になって行を折り返させ、後続の
// グループは通常通り同じ新しい行の中で並ぶ(updateViewBarLayout/CSSのlayout-2line・3lineで使用)。
const viewBarBreakA = document.createElement("div");
viewBarBreakA.className = "view-bar-linebreak view-bar-linebreak-a";
variantViewBarEl.appendChild(viewBarBreakA);

const viewBarBreakB = document.createElement("div");
viewBarBreakB.className = "view-bar-linebreak view-bar-linebreak-b";
variantViewBarEl.appendChild(viewBarBreakB);

const bgViewDivider = document.createElement("span");
bgViewDivider.className = "toolbar-divider";
bgGroup.appendChild(bgViewDivider);

const bgLabel = document.createElement("span");
bgLabel.textContent = "背景色";
bgGroup.appendChild(bgLabel);

const bgColorSwatch = document.createElement("button");
bgColorSwatch.className = "color-swatch";
bgColorSwatch.title = "プレビュー背景色(右クリック/ダブルクリックで変更・書き出しには影響しません)";
bgColorSwatch.addEventListener("click", () => {
  bgMode = "color";
  refreshBgSwatches();
  grid.setPreviewBackground(rgbaToCss(bgColor));
});
bgColorSwatch.addEventListener("dblclick", () => openBgColorDialog());
bgColorSwatch.addEventListener("contextmenu", (e) => {
  e.preventDefault();
  openBgColorDialog();
});

const bgTransparentSwatch = document.createElement("button");
bgTransparentSwatch.className = "color-swatch transparent-swatch";
bgTransparentSwatch.title = "プレビュー背景を透過(チェッカー)にする";
bgTransparentSwatch.addEventListener("click", () => {
  bgMode = "transparent";
  refreshBgSwatches();
  grid.setPreviewBackground(null);
});

bgGroup.appendChild(bgColorSwatch);
bgGroup.appendChild(bgTransparentSwatch);

// 幅に応じて1〜3行に折り返す。
//   1行: actions + zoom + rotate + zoomAuto + sizeMode + bg がすべて収まる。
//   2行: 1行目: actions + sizeMode + bg / 2行目: zoom + rotate + zoomAuto
//   3行: 1行目: actions + bg / 2行目: sizeMode + zoom / 3行目: rotate + zoomAuto
function updateViewBarLayout(): void {
  // 判定の前に一旦解除してから幅を測る — layout-2line/3line(flex-basis:100%)が付いたままだと
  // scrollWidthが「現在表示されている(コンテナ幅に広がった)幅」を返してしまい、一度折り返したら
  // 元の行数に戻れなくなる(ヒステリシス)。
  variantViewBarEl.classList.remove("layout-2line", "layout-3line");
  const gap = 8; // #variant-view-barのgapと合わせる
  const actionsW = actionsGroup.scrollWidth;
  const zoomW = zoomGroup.scrollWidth;
  const rotateW = rotateGroup.scrollWidth;
  const zoomAutoW = zoomAutoGroup.scrollWidth;
  const sizeModeW = sizeModeGroup.scrollWidth;
  const bgW = bgGroup.scrollWidth;
  const containerW = variantViewBarEl.clientWidth;

  const oneLineTotal = actionsW + zoomW + rotateW + zoomAutoW + sizeModeW + bgW + gap * 5;
  if (oneLineTotal <= containerW) return;

  const twoLineRow1 = actionsW + sizeModeW + bgW + gap * 2;
  const twoLineRow2 = zoomW + rotateW + zoomAutoW + gap * 2;
  if (twoLineRow1 <= containerW && twoLineRow2 <= containerW) {
    variantViewBarEl.classList.add("layout-2line");
    return;
  }

  variantViewBarEl.classList.add("layout-3line");
}
new ResizeObserver(() => updateViewBarLayout()).observe(variantViewBarEl);
// ResizeObserverは要素自体のサイズ変化で発火するはずだが、保険としてwindowのresizeでも
// 再判定する(ウィンドウリサイズ直後の一部環境でResizeObserverの発火が遅れることがあるため)。
window.addEventListener("resize", updateViewBarLayout);
updateViewBarLayout();

function openBgColorDialog(): void {
  colorDialog.open("プレビュー背景色", bgColor, (rgba) => {
    bgColor = rgba;
    bgMode = "color";
    refreshBgSwatches();
    grid.setPreviewBackground(rgbaToCss(bgColor));
  });
}

function refreshBgSwatches(): void {
  bgColorSwatch.style.background = rgbToHex(bgColor[0], bgColor[1], bgColor[2]);
  bgColorSwatch.style.opacity = String(bgColor[3] / 255);
  bgColorSwatch.classList.toggle("selected", bgMode === "color");
  bgTransparentSwatch.classList.toggle("selected", bgMode === "transparent");
}
refreshBgSwatches();

// ---------------------------------------------------------------------------
// Top toolbar: undo/redo, tools, pen size, colors
// ---------------------------------------------------------------------------
function divider(): HTMLSpanElement {
  const el = document.createElement("span");
  el.className = "toolbar-divider";
  return el;
}

// 常に1行目に残したい最小限の操作(undo/redo・各ツール)はtoolbarPrimaryGroupに、幅が足りない
// 時は2行目に送ってよい項目(ブラシサイズ・グラデーションのペア選択・配色)はtoolbarConditionalGroup
// にまとめる — 幅が足りない時はconditionalGroup全体だけを2行目へ折り返す(updateToolbarLayout)。
const toolbarPrimaryGroup = document.createElement("div");
toolbarPrimaryGroup.className = "toolbar-group toolbar-primary-group";
topToolbarEl.appendChild(toolbarPrimaryGroup);

const toolbarConditionalGroup = document.createElement("div");
toolbarConditionalGroup.className = "toolbar-group toolbar-conditional-group";
topToolbarEl.appendChild(toolbarConditionalGroup);

const undoBtn = document.createElement("button");
undoBtn.className = "toolbar-icon-btn toolbar-undo-redo-btn";
undoBtn.textContent = "↶";
undoBtn.title = "元に戻す";
undoBtn.addEventListener("click", () => grid.undoActive());

const redoBtn = document.createElement("button");
redoBtn.className = "toolbar-icon-btn toolbar-undo-redo-btn";
redoBtn.textContent = "↷";
redoBtn.title = "やり直す";
redoBtn.addEventListener("click", () => grid.redoActive());

toolbarPrimaryGroup.appendChild(undoBtn);
toolbarPrimaryGroup.appendChild(redoBtn);
toolbarPrimaryGroup.appendChild(divider());

function updateUndoRedoButtons(): void {
  undoBtn.disabled = !grid.canUndoActive();
  redoBtn.disabled = !grid.canRedoActive();
}

const toolButtons: Partial<Record<ToolId, HTMLButtonElement>> = {};
for (const id of REGULAR_TOOL_ORDER) {
  const btn = document.createElement("button");
  btn.className = "toolbar-icon-btn";
  btn.innerHTML = toolIcons[id];
  btn.title = toolTitleWithShortcut(id);
  btn.addEventListener("click", () => selectTool(id));
  toolbarPrimaryGroup.appendChild(btn);
  toolButtons[id] = btn;
}

// 選択範囲系(矩形/楕円/投げ縄/自動選択)は1つのボタンにまとめ、ダブルクリック・右クリック・
// 「すでに選択範囲ツールが有効な状態でのクリック」のいずれかでプルダウンを開いて切り替える。
let activeSelectionVariant: ToolId = "rectSelect";

const selectionGroupBtn = document.createElement("button");
selectionGroupBtn.className = "toolbar-icon-btn";

function updateSelectionGroupButton(): void {
  selectionGroupBtn.innerHTML = toolIcons[activeSelectionVariant];
  selectionGroupBtn.title = `${toolTitleWithShortcut(activeSelectionVariant)}(ダブルクリック/右クリックで切替)`;
}
updateSelectionGroupButton();

function openSelectionDropdown(): void {
  menu.toggle(selectionGroupBtn, (container, m) => {
    for (const id of selectionToolIds) {
      m.addItem(container, toolTitles[id], () => {
        activeSelectionVariant = id;
        updateSelectionGroupButton();
        selectTool(id);
      }, shortcuts[TOOL_ACTION_IDS[id]]);
    }
  });
}

selectionGroupBtn.addEventListener("click", () => {
  if (selectionToolIds.includes(activeId)) openSelectionDropdown();
  else selectTool(activeSelectionVariant);
});
selectionGroupBtn.addEventListener("dblclick", () => openSelectionDropdown());
selectionGroupBtn.addEventListener("contextmenu", (e) => {
  e.preventDefault();
  openSelectionDropdown();
});
toolbarPrimaryGroup.appendChild(selectionGroupBtn);

// 選択範囲系4ツール共通の新規/追加/除外/共通モード(selectionCombineMode参照)。
const selectionModeSelect = document.createElement("select");
selectionModeSelect.className = "selection-mode-select";
const selectionModeOptions: { value: SelectionCombineMode; label: string }[] = [
  { value: "new", label: "新規" },
  { value: "add", label: "追加" },
  { value: "subtract", label: "除外" },
  { value: "intersect", label: "共通" }
];
for (const opt of selectionModeOptions) {
  const el = document.createElement("option");
  el.value = opt.value;
  el.textContent = opt.label;
  selectionModeSelect.appendChild(el);
}
selectionModeSelect.addEventListener("change", () => {
  applySelectionCombineMode(selectionModeSelect.value as SelectionCombineMode);
});
selectionModeSelect.style.display = "none";
toolbarConditionalGroup.appendChild(selectionModeSelect);

const gradientBtn = document.createElement("button");
gradientBtn.className = "toolbar-icon-btn";
gradientBtn.innerHTML = toolIcons.gradient;
gradientBtn.title = toolTitleWithShortcut("gradient");
gradientBtn.addEventListener("click", () => selectTool("gradient"));
toolbarPrimaryGroup.appendChild(gradientBtn);

// グラデーションの色ペア選択は色変更ボタンのすぐ右に置く(下の colorGroup 組み立て部分を参照)。
const gradientPairSelect = document.createElement("select");
gradientPairSelect.className = "gradient-pair-select";
const gradientPairOptions: { value: GradientPair; label: string }[] = [
  { value: "mainToSub", label: "メイン→サブ" },
  { value: "mainToTransparent", label: "メイン→透明" },
  { value: "subToTransparent", label: "サブ→透明" }
];
for (const opt of gradientPairOptions) {
  const el = document.createElement("option");
  el.value = opt.value;
  el.textContent = opt.label;
  gradientPairSelect.appendChild(el);
}
gradientPairSelect.addEventListener("change", () => {
  tools.gradient.pair = gradientPairSelect.value as GradientPair;
});
gradientPairSelect.style.display = "none";
// ブラシサイズ・グラデーションのペア選択は、選んだツールによって出たり消えたりするので
// toolbarConditionalGroupにまとめる(幅が足りない時はこのグループだけ2行目へ折り返る)。
toolbarConditionalGroup.appendChild(gradientPairSelect);

// 図形(直線/四角/丸/三角/星)も選択範囲系と同じく1つのグループボタン+プルダウンにまとめる。
let activeShapeVariant: ShapeKind = tools.shape.shape;

const shapeGroupBtn = document.createElement("button");
shapeGroupBtn.className = "toolbar-icon-btn";

function updateShapeGroupButton(): void {
  shapeGroupBtn.innerHTML = SHAPE_ICONS[activeShapeVariant];
  const key = shortcuts.toolShape;
  const shapeLabel = key ? `${SHAPE_TITLES[activeShapeVariant]} (${key})` : SHAPE_TITLES[activeShapeVariant];
  shapeGroupBtn.title = `${shapeLabel}(ダブルクリック/右クリックで切替)`;
}
updateShapeGroupButton();

function openShapeDropdown(): void {
  menu.toggle(shapeGroupBtn, (container, m) => {
    for (const kind of SHAPE_KIND_ORDER) {
      m.addItem(container, SHAPE_TITLES[kind], () => {
        activeShapeVariant = kind;
        tools.shape.shape = kind;
        updateShapeGroupButton();
        selectTool("shape");
      });
    }
  });
}

shapeGroupBtn.addEventListener("click", () => {
  if (activeId === "shape") openShapeDropdown();
  else selectTool("shape");
});
shapeGroupBtn.addEventListener("dblclick", () => openShapeDropdown());
shapeGroupBtn.addEventListener("contextmenu", (e) => {
  e.preventDefault();
  openShapeDropdown();
});
toolbarPrimaryGroup.appendChild(shapeGroupBtn);

// 縦横比固定(四角/丸/三角/星のみ意味がある)・角度調節(全図形共通、直線はドラッグ方向のスナップ、
// 他は大きさ確定後の2段階目の回転ドラッグのスナップに使われる)の設定。
const shapeOptionsGroup = document.createElement("div");
shapeOptionsGroup.className = "shape-options-group";

const shapeAspectLabel = document.createElement("label");
const shapeAspectCheckbox = document.createElement("input");
shapeAspectCheckbox.type = "checkbox";
shapeAspectCheckbox.addEventListener("change", () => {
  tools.shape.lockAspect = shapeAspectCheckbox.checked;
});
shapeAspectLabel.appendChild(shapeAspectCheckbox);
shapeAspectLabel.appendChild(document.createTextNode("縦横比固定"));

const shapeAngleSelect = document.createElement("select");
const shapeAngleOptions: { value: AngleMode; label: string }[] = [
  { value: "none", label: "角度調節なし" },
  { value: "snap45", label: "45度ごと" },
  { value: "snapCustom", label: "指定角度ごと" },
  { value: "free", label: "無段階" }
];
for (const opt of shapeAngleOptions) {
  const el = document.createElement("option");
  el.value = opt.value;
  el.textContent = opt.label;
  shapeAngleSelect.appendChild(el);
}
shapeAngleSelect.addEventListener("change", () => {
  tools.shape.angleMode = shapeAngleSelect.value as AngleMode;
  updateShapeAngleStepVisibility();
});

const shapeAngleStepInput = document.createElement("input");
shapeAngleStepInput.type = "number";
shapeAngleStepInput.min = "1";
shapeAngleStepInput.max = "180";
shapeAngleStepInput.title = "スナップ間隔(度)";
shapeAngleStepInput.value = String(tools.shape.angleStepDegrees);
shapeAngleStepInput.addEventListener("change", () => {
  const v = Math.max(1, Math.min(180, Math.round(Number(shapeAngleStepInput.value)) || 15));
  tools.shape.angleStepDegrees = v;
  shapeAngleStepInput.value = String(v);
});

function updateShapeAngleStepVisibility(): void {
  shapeAngleStepInput.style.display = shapeAngleSelect.value === "snapCustom" ? "" : "none";
}
updateShapeAngleStepVisibility();

/** ツール切替・図形の種類切替のたびに、チェックボックス/セレクトの表示をtools.shapeの実際の
 * 値に揃える(直線では縦横比固定のチェックボックス自体を隠す — 1本の線に「幅と高さ」は無い)。 */
function updateShapeOptionsUI(): void {
  shapeAspectLabel.style.display = tools.shape.shape === "line" ? "none" : "";
  shapeAspectCheckbox.checked = tools.shape.lockAspect;
  shapeAngleSelect.value = tools.shape.angleMode;
  updateShapeAngleStepVisibility();
}

shapeOptionsGroup.appendChild(shapeAspectLabel);
shapeOptionsGroup.appendChild(shapeAngleSelect);
shapeOptionsGroup.appendChild(shapeAngleStepInput);
shapeOptionsGroup.style.display = "none";
toolbarConditionalGroup.appendChild(shapeOptionsGroup);

// 塗りつぶし/自動選択の「他レイヤーを参照」オプション(CLIP STUDIO相当) — チェックを入れると
// 全レイヤーを合成した見た目で領域判定するようになる(他レイヤーの線もまたがない)。塗り/選択
// 自体は常に現在のレイヤーのみに作用する。bucketFill/autoSelectはそれぞれ別インスタンスの
// 設定を持つので、チェックボックスは選んでいるツールの方だけを読み書きする。
const referenceAllLayersLabel = document.createElement("label");
referenceAllLayersLabel.className = "reference-all-layers-label";
const referenceAllLayersCheckbox = document.createElement("input");
referenceAllLayersCheckbox.type = "checkbox";
referenceAllLayersCheckbox.addEventListener("change", () => {
  if (activeId === "bucketFill") tools.bucketFill.sampleAllLayers = referenceAllLayersCheckbox.checked;
  else if (activeId === "autoSelect") tools.autoSelect.sampleAllLayers = referenceAllLayersCheckbox.checked;
});
referenceAllLayersLabel.appendChild(referenceAllLayersCheckbox);
referenceAllLayersLabel.appendChild(document.createTextNode("他レイヤーを参照"));
referenceAllLayersLabel.style.display = "none";
toolbarConditionalGroup.appendChild(referenceAllLayersLabel);

function updateReferenceAllLayersUI(): void {
  if (activeId === "bucketFill") {
    referenceAllLayersLabel.style.display = "";
    referenceAllLayersCheckbox.checked = tools.bucketFill.sampleAllLayers;
  } else if (activeId === "autoSelect") {
    referenceAllLayersLabel.style.display = "";
    referenceAllLayersCheckbox.checked = tools.autoSelect.sampleAllLayers;
  } else {
    referenceAllLayersLabel.style.display = "none";
  }
}

const penSizeGroup = document.createElement("div");
penSizeGroup.className = "pen-size-group";
const sizeSlider = document.createElement("input");
sizeSlider.type = "range";
sizeSlider.min = "1";
sizeSlider.max = "500";
const sizeDisplay = document.createElement("button");
sizeDisplay.className = "pen-size-display";
sizeDisplay.title = shortcuts.changeBrushSize ? `プリセットサイズから選ぶ (${shortcuts.changeBrushSize})` : "プリセットサイズから選ぶ";
sizeDisplay.addEventListener("click", () => openBrushSizeDialog());
sizeSlider.addEventListener("input", () => {
  const tool = tools[activeId];
  if (hasSize(tool)) {
    tool.size = Number(sizeSlider.value);
    sizeDisplay.textContent = `${tool.size}px`;
  }
});
penSizeGroup.appendChild(sizeSlider);
penSizeGroup.appendChild(sizeDisplay);
toolbarConditionalGroup.appendChild(penSizeGroup);

function updatePenSizeUI(): void {
  const tool = tools[activeId];
  // 図形ツールの「太さ」は直線専用(四角/丸/三角/星は塗りの図形でサイズの概念が無い)。
  const sizable = hasSize(tool) && !(activeId === "shape" && tools.shape.shape !== "line");
  // ブラシサイズを持たないツール(選択範囲・グラデーション等)ではスライダー/ボタンごと隠す。
  penSizeGroup.style.display = sizable ? "" : "none";
  if (sizable) {
    sizeSlider.value = String(tool.size);
    sizeDisplay.textContent = `${tool.size}px`;
  }
}

const colorGroup = document.createElement("div");
colorGroup.className = "color-swatch-group";

const mainSwatch = document.createElement("button");
mainSwatch.className = "color-swatch";
mainSwatch.title = "メインカラー(右クリック/ダブルクリックで変更)";
mainSwatch.addEventListener("click", () => {
  lastColorSlot = "main";
  activeColorSlot = "main";
  applyColorToTools(mainColor);
  refreshColorSwatches();
});
mainSwatch.addEventListener("dblclick", () => openColorDialogFor("main"));
mainSwatch.addEventListener("contextmenu", (e) => {
  e.preventDefault();
  openColorDialogFor("main");
});

const subSwatch = document.createElement("button");
subSwatch.className = "color-swatch";
subSwatch.title = "サブカラー(右クリック/ダブルクリックで変更)";
subSwatch.addEventListener("click", () => {
  lastColorSlot = "sub";
  activeColorSlot = "sub";
  applyColorToTools(subColor);
  refreshColorSwatches();
});
subSwatch.addEventListener("dblclick", () => openColorDialogFor("sub"));
subSwatch.addEventListener("contextmenu", (e) => {
  e.preventDefault();
  openColorDialogFor("sub");
});

const transparentSwatch = document.createElement("button");
transparentSwatch.className = "color-swatch transparent-swatch";
transparentSwatch.title = "透明色(選んだツールの形で消去します)";
transparentSwatch.addEventListener("click", () => {
  activeColorSlot = "transparent";
  applyColorToTools([0, 0, 0, 0]);
  refreshColorSwatches();
});

const changeColorBtn = document.createElement("button");
changeColorBtn.className = "change-color-btn";
changeColorBtn.textContent = "色変更";
changeColorBtn.title = shortcuts.changeColor ? `色変更 (${shortcuts.changeColor})` : "色変更";
changeColorBtn.addEventListener("click", () => openColorDialogFor(lastColorSlot));

colorGroup.appendChild(mainSwatch);
colorGroup.appendChild(subSwatch);
colorGroup.appendChild(transparentSwatch);
colorGroup.appendChild(changeColorBtn);
// 配色は常時表示だが、幅が足りない時はブラシサイズ等と一緒に2行目へ送ってよい。
toolbarConditionalGroup.appendChild(colorGroup);

// 設定ダイアログでショートカットが変更されるたびに呼ぶ(onSettingsChange参照)。メニューの
// ヒント文字列は開くたびにshortcutsを読み直すので再描画不要だが、ボタンのtitle属性は生成時の
// 文字列を保持したままなのでここで明示的に作り直す。
function refreshShortcutDisplays(): void {
  for (const id of REGULAR_TOOL_ORDER) {
    const btn = toolButtons[id];
    if (btn) btn.title = toolTitleWithShortcut(id);
  }
  updateSelectionGroupButton();
  updateShapeGroupButton();
  gradientBtn.title = toolTitleWithShortcut("gradient");
  sizeDisplay.title = shortcuts.changeBrushSize ? `プリセットサイズから選ぶ (${shortcuts.changeBrushSize})` : "プリセットサイズから選ぶ";
  changeColorBtn.title = shortcuts.changeColor ? `色変更 (${shortcuts.changeColor})` : "色変更";
}

function refreshColorSwatches(): void {
  // checkeredBackgroundImage()は色(alpha込み)のレイヤーを市松模様の上に重ねる —
  // element.style.opacityで要素全体を薄めると市松模様(同じ要素のbackground-image)まで
  // 一緒に薄まり、どの不透明度でも市松が透けて見える・色自体も薄汚れて見える不具合になる。
  mainSwatch.style.backgroundImage = checkeredBackgroundImage(mainColor[0], mainColor[1], mainColor[2], mainColor[3]);
  subSwatch.style.backgroundImage = checkeredBackgroundImage(subColor[0], subColor[1], subColor[2], subColor[3]);
  mainSwatch.classList.toggle("selected", activeColorSlot === "main");
  subSwatch.classList.toggle("selected", activeColorSlot === "sub");
  transparentSwatch.classList.toggle("selected", activeColorSlot === "transparent");
}

function selectTool(id: ToolId): void {
  // 図形ツールのインスタンスは全バリエーションで共有されているため、「サイズ確定済み・
  // 角度ドラッグ待ち」の状態を他のツールへ切り替えた後まで持ち越させない。
  if (activeId === "shape" && id !== "shape") tools.shape.reset();
  activeId = id;
  grid.setToolForAll(tools[id]);
  // 選択範囲系の4ツールは1つのボタン(selectionGroupBtn)を共有しているため、個別キーの
  // ループで active を付け外しすると、同じ要素への後続の "false" 設定で直前の "true" が
  // 上書きされてしまう。グループ単位でまとめて判定する。
  for (const toolId of REGULAR_TOOL_ORDER) {
    toolButtons[toolId]?.classList.toggle("active", toolId === id);
  }
  selectionGroupBtn.classList.toggle("active", selectionToolIds.includes(id));
  selectionModeSelect.style.display = selectionToolIds.includes(id) ? "" : "none";
  if (selectionToolIds.includes(id)) selectionModeSelect.value = selectionCombineMode;
  gradientBtn.classList.toggle("active", id === "gradient");
  gradientPairSelect.style.display = id === "gradient" ? "" : "none";
  shapeGroupBtn.classList.toggle("active", id === "shape");
  shapeOptionsGroup.style.display = id === "shape" ? "" : "none";
  if (id === "shape") updateShapeOptionsUI();
  updatePenSizeUI();
  updateReferenceAllLayersUI();
}

// 幅が足りない時は、toolbarConditionalGroup(ブラシサイズ・グラデーションのペア選択・配色)
// だけをまとめて2行目へ折り返す(undo/redo・各ツールボタンは常に1行目に残る)。
function updateToolbarLayout(): void {
  toolbarConditionalGroup.classList.remove("force-new-line");
  const gap = 4; // #top-toolbarのgapに合わせる
  const total = toolbarPrimaryGroup.scrollWidth + toolbarConditionalGroup.scrollWidth + gap;
  const fitsOneLine = total <= topToolbarEl.clientWidth;
  toolbarConditionalGroup.classList.toggle("force-new-line", !fitsOneLine);
}
// conditionalGroup自体の表示/非表示切り替え(ツール変更時)でも幅が変わるため、両方を監視する。
new ResizeObserver(() => updateToolbarLayout()).observe(topToolbarEl);
new ResizeObserver(() => updateToolbarLayout()).observe(toolbarConditionalGroup);
window.addEventListener("resize", updateToolbarLayout);
updateToolbarLayout();

// ---------------------------------------------------------------------------
// Keyboard shortcuts — 個別のキー判定ロジックはここに持たず、shortcuts.tsの
// DEFAULT_SHORTCUTS(設定ダイアログの「ショートカット」タブで上書きされた分は`shortcuts`に
// 反映済み)と、押されたキーを正規化した文字列を比較するだけにする。新しいアクションを足す
// 場合はshortcuts.tsのActionId/SHORTCUT_DEFS/DEFAULT_SHORTCUTSと、下のshortcutActionsの
// 対応する関数を追加すればよい(設定画面には自動的に出る)。
// ---------------------------------------------------------------------------
function selectSelectionTool(id: ToolId): void {
  activeSelectionVariant = id;
  updateSelectionGroupButton();
  selectTool(id);
}

const shortcutActions: Record<ActionId, () => void> = {
  newDocument: () => newDocDialog.show(),
  open: () => void openProjectFile(),
  loadNew: () => startLoadNew(),
  loadAdd: () => startLoadAdd(),
  loadBatch: () => batchLoadFileInput.click(),
  save: () => void saveProjectFile(),
  saveAs: () => void saveProjectFileAs(),
  exportActive: () => openSaveDialogForActive(),
  exportBatch: () => batchExportDialog.show(grid.getAll().length),

  clearLayer: () => clearActiveLayer(),
  fillLayer: () => fillActiveLayer(),
  undo: () => grid.undoActive(),
  redo: () => grid.redoActive(),
  copy: () => copyActive(),
  cut: () => cutActive(),
  paste: () => pasteActive(),
  scaleRotateTransform: () => startScaleRotateTransform(),
  freeTransform: () => startFreeTransform(),
  changeColor: () => openColorDialogFor(lastColorSlot),
  changeBrushSize: () => openBrushSizeDialog(),
  increaseBrushSize: () => stepBrushSize(1),
  decreaseBrushSize: () => stepBrushSize(-1),
  newVariant: () => grid.addVariantLikeActive(),
  deleteVariant: () => deleteActiveVariant(),

  deselect: () => deselectActive(),
  selectAll: () => selectAllActive(),

  toolPencil: () => selectTool("pencil"),
  toolBrush: () => selectTool("brush"),
  toolTransparentBrush: () => selectTool("transparentBrush"),
  toolDotPen: () => selectTool("dotPen"),
  toolEraser: () => selectTool("eraser"),
  toolBucketFill: () => selectTool("bucketFill"),
  toolEyedropper: () => selectTool("eyedropper"),
  toolMove: () => selectTool("move"),
  toolRectSelect: () => selectSelectionTool("rectSelect"),
  toolEllipseSelect: () => selectSelectionTool("ellipseSelect"),
  toolLassoSelect: () => selectSelectionTool("lassoSelect"),
  toolAutoSelect: () => selectSelectionTool("autoSelect"),
  toolGradient: () => selectTool("gradient"),
  toolShape: () => selectTool("shape")
};

window.addEventListener("keydown", (e) => {
  if (e.metaKey) return;
  const target = e.target as HTMLElement;
  // テキスト入力中は、ブラウザ標準の undo/redo/select-all/copy/paste をそのまま使わせる。
  if (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable) return;
  const binding = eventToBindingString(e);
  if (!binding) return;
  for (const id of Object.keys(shortcutActions) as ActionId[]) {
    if (shortcuts[id] && shortcuts[id] === binding) {
      e.preventDefault();
      shortcutActions[id]();
      return;
    }
  }
});

// ---------------------------------------------------------------------------
// バリエーション表示領域(#canvas-viewport)のタッチ/マウスドラッグでのスクロール。
//   ・1本指(タッチ)・マウス: キャンバスの外(タイル間の余白・非アクティブなバリエーション等)
//     で始めた場合のみスクロール対象にする。キャンバス上で始めた場合は描画に使うため奪わない —
//     ブラウザは「描画中の連続ドラッグ」と「スクロール操作」を1本の動きだけでは区別できない
//     ため、両立できない(ユーザー確認済み: キャンバス外=スクロール、キャンバス内=描画/
//     タッチは2本指でスクロールという使い分け)。マウスは常に1ポインターなので、この
//     1本指と同じ分岐をそのまま通る。
//   ・2本指(タッチのみ): キャンバスの内外を問わず常にスクロール対象。ピンチズーム(距離の変化、
//     canvas-widget.ts側で処理)とは独立に、2本指の中点の移動量でスクロールする —
//     ピンチしながら同時に平行移動もできる(地図アプリのピンチ操作と同じ感覚)。
// ---------------------------------------------------------------------------
{
  const activePointers = new Map<number, { x: number; y: number }>();
  let scrollStartLeft = 0;
  let scrollStartTop = 0;
  let scrollStartMidX = 0;
  let scrollStartMidY = 0;
  let panning = false;
  let panningPointerId: number | null = null; // 1本指パン中のpointerId(2本指パン中はnull)

  function isInsideDocCanvas(target: EventTarget | null): boolean {
    return target instanceof Element && target.closest(".doc-canvas") !== null;
  }

  /** `target`が「アクティブなバリエーション以外のタイル」の中にあるか。これがtrueの間は
   * beginDragFromOutsideを呼んではいけない — 呼ぶとそのタイルを素通りしてアクティブな
   * バリエーションの描画が始まってしまい(かつポインターキャプチャがアクティブ側のcanvasに
   * 奪われるため)、このタイルをクリックして選び直すための"click"イベントが発火しなくなる
   * (「別のバリエーションが選択できなくなった」というユーザー報告の原因)。 */
  function isInsideOtherTile(target: EventTarget | null): boolean {
    if (!(target instanceof Element)) return false;
    const tile = target.closest(".variant-tile");
    if (!tile) return false;
    return tile !== grid.getActive()?.tileEl;
  }

  function currentMidpoint(): { x: number; y: number } {
    const pts = Array.from(activePointers.values()).slice(0, 2);
    if (pts.length === 1) return pts[0];
    return { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
  }

  canvasViewport.addEventListener("pointerdown", (e) => {
    if (e.pointerType !== "touch" && e.pointerType !== "mouse") return; // ペンは常に描画専用。
    // ペンが触れている間は、手のひらの誤タッチ(パームリジェクション)としてタッチでの
    // パンも一切受け付けない(ユーザー要望)。マウスはペンの有無に関係なく常に有効。
    if (e.pointerType === "touch" && isPenActive()) return;
    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (activePointers.size === 1) {
      if (isInsideDocCanvas(e.target)) return; // キャンバス上の1本指は描画に使わせる。
      // キャンバスの外から始めたドラッグも、アクティブなバリエーションへの描画/選択として
      // 引き継がせる(ユーザー要望) — スポイトだけは対象外(widget.beginDragFromOutside側の
      // 判定)で、その場合はそのまま下のパン(スクロール)に通る。ただし「別のバリエーションの
      // タイルの中」(キャンバス以外の余白部分)はそのタイルを選び直すためのクリックに使わせる
      // 必要があるので、ここでは対象外にする(isInsideOtherTile参照)。
      if (!isInsideOtherTile(e.target) && grid.getActive()?.widget.beginDragFromOutside(e)) return;
      panning = true;
      panningPointerId = e.pointerId;
      scrollStartLeft = canvasViewport.scrollLeft;
      scrollStartTop = canvasViewport.scrollTop;
      ({ x: scrollStartMidX, y: scrollStartMidY } = currentMidpoint());
    } else if (activePointers.size === 2) {
      // 1本指パン中でもキャンバス上の指でも、2本目が触れた時点で常に2本指パンへ切り替える。
      panning = true;
      panningPointerId = null;
      scrollStartLeft = canvasViewport.scrollLeft;
      scrollStartTop = canvasViewport.scrollTop;
      ({ x: scrollStartMidX, y: scrollStartMidY } = currentMidpoint());
    }
  });

  canvasViewport.addEventListener("pointermove", (e) => {
    if (!activePointers.has(e.pointerId)) return;
    // パン中に途中からペンが触れた場合も、以降はタッチでの移動を無視する(パームリジェクション)。
    if (e.pointerType === "touch" && isPenActive()) return;
    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (!panning) return;
    if (panningPointerId !== null && panningPointerId !== e.pointerId) return;
    const mid = currentMidpoint();
    canvasViewport.scrollLeft = scrollStartLeft - (mid.x - scrollStartMidX);
    canvasViewport.scrollTop = scrollStartTop - (mid.y - scrollStartMidY);
  });

  const endTouch = (e: PointerEvent): void => {
    if (e.pointerType !== "touch" && e.pointerType !== "mouse") return;
    activePointers.delete(e.pointerId);
    if (activePointers.size === 0) {
      panning = false;
      panningPointerId = null;
    } else if (panningPointerId === e.pointerId) {
      // 2本の片方が離れたら、残った1本で続ける(キャンバス外ならそのままパン継続)。
      const remaining = Array.from(activePointers.entries())[0];
      if (remaining && !isInsideDocCanvas(document.elementFromPoint(remaining[1].x, remaining[1].y))) {
        panningPointerId = remaining[0];
        scrollStartLeft = canvasViewport.scrollLeft;
        scrollStartTop = canvasViewport.scrollTop;
        scrollStartMidX = remaining[1].x;
        scrollStartMidY = remaining[1].y;
      } else {
        panning = false;
        panningPointerId = null;
      }
    } else if (panningPointerId === null && activePointers.size === 1) {
      // 2本指パンから1本指に減った場合も同様に引き継ぐ。
      const remaining = Array.from(activePointers.entries())[0];
      if (!isInsideDocCanvas(document.elementFromPoint(remaining[1].x, remaining[1].y))) {
        panningPointerId = remaining[0];
        scrollStartLeft = canvasViewport.scrollLeft;
        scrollStartTop = canvasViewport.scrollTop;
        scrollStartMidX = remaining[1].x;
        scrollStartMidY = remaining[1].y;
      } else {
        panning = false;
      }
    }
  };
  canvasViewport.addEventListener("pointerup", endTouch);
  canvasViewport.addEventListener("pointercancel", endTouch);
}

// ---------------------------------------------------------------------------
// レイアウトモード(縦長/横長) — スマホの縦持ちでは幅が狭すぎてレイヤーパネル等を横に置けない
// ので、ビューポートが縦長の時はbodyに.portrait-layoutを付けてCSS側で下段配置に切り替える。
// 縦長の間はタッチ(指)での描画も許可する(横長=PC想定ではタッチは誤操作防止で無効のまま)。
// ---------------------------------------------------------------------------
let wasPortraitLayout = false;
function updateLayoutMode(): void {
  const isPortrait = window.innerWidth < window.innerHeight;
  document.body.classList.toggle("portrait-layout", isPortrait);
  grid.setTouchEditingEnabledForAll(isPortrait);
  // 横長⇄縦長が切り替わった瞬間は、常に閉じた状態から始める(縦長内での単純なリサイズでは
  // ユーザーが開いていたドロワーの状態を維持する)。
  if (isPortrait !== wasPortraitLayout) {
    closeLayerDrawer();
    setMobileNavDrawerOpen(false);
    setMobileViewbarDrawerOpen(false);
  }
  wasPortraitLayout = isPortrait;
}
window.addEventListener("resize", updateLayoutMode);
window.addEventListener("orientationchange", updateLayoutMode);

// ---------------------------------------------------------------------------
// スマホ縦持ち専用の2種類のドロワー:
//   ・ナビゲーションドロワー(ファイル/編集/選択範囲/ヘルプ/設定のメニューバー) — 左から
//   ・表示バードロワー(バリエーション操作/倍率/表示サイズ切替/背景色) — 上から
// ツールバー(ペン等の描画ツール)はどちらにも入れず常時表示のまま。
// ---------------------------------------------------------------------------
const mobileNavDrawerEl = document.getElementById("mobile-nav-drawer")!;
const mobileNavBackdropEl = document.getElementById("mobile-nav-backdrop")!;
const mobileNavToggleBtn = document.getElementById("mobile-nav-toggle")!;
let mobileNavDrawerOpen = false;

/** 開閉位置をleft(px)で直接設定する。#layer-panelのapplyLayerDrawerBottomと同じ理由
 * (transition付きのtransform/プロパティ変更がこの環境ではcomputed styleに反映されない
 * ことがある)で、常にtransitionを無効化してから値を設定し、強制リフローで確実に反映させる。 */
function applyMobileNavLeft(leftPx: number): void {
  mobileNavDrawerEl.style.transition = "none";
  mobileNavDrawerEl.style.left = `${leftPx}px`;
  mobileNavDrawerEl.getBoundingClientRect(); // 強制リフロー
}

function setMobileNavDrawerOpen(open: boolean): void {
  mobileNavDrawerOpen = open;
  mobileNavBackdropEl.classList.toggle("open", open);
  applyMobileNavLeft(open ? 0 : -mobileNavDrawerEl.getBoundingClientRect().width);
  // 次に開いた時は常に全アコーディオン折りたたみ済みの状態から始める。
  if (!open) closeAllNavAccordionSections();
}

mobileNavToggleBtn.addEventListener("click", () => setMobileNavDrawerOpen(!mobileNavDrawerOpen));
mobileNavBackdropEl.addEventListener("click", () => setMobileNavDrawerOpen(false));
new ResizeObserver(() => {
  if (!mobileNavDrawerOpen) applyMobileNavLeft(-mobileNavDrawerEl.getBoundingClientRect().width);
}).observe(mobileNavDrawerEl);

// バリエーション操作/倍率/表示サイズ切替/背景色は、キャンバスやツールバーに被せる
// オーバーレイではなく、通常のフロー内でツールバーを押し下げる形で開閉する(display:none/flex
// の切替だけで済む — position:fixedではないのでtransformの反映不具合も関係しない)。
const mobileViewbarDrawerEl = document.getElementById("mobile-viewbar-drawer")!;
// #layer-panel-handleと同じ「全幅の横長ハンドルバー」(小さなボタンではない)がトリガー。
const mobileViewbarHandleEl = document.getElementById("mobile-viewbar-handle")!;
let mobileViewbarDrawerOpen = false;

function setMobileViewbarDrawerOpen(open: boolean): void {
  mobileViewbarDrawerOpen = open;
  mobileViewbarDrawerEl.classList.toggle("open", open);
  mobileViewbarHandleEl.textContent = open ? "▲" : "▾";
}

mobileViewbarHandleEl.addEventListener("click", () => setMobileViewbarDrawerOpen(!mobileViewbarDrawerOpen));

// ---------------------------------------------------------------------------
// レイヤーパネルのボトムシート化(縦長レイアウト専用) — 普段は画面下端につまみだけ見える状態
// で隠れていて、つまみを上にドラッグするとスライドアップして開く。ドラッグ距離が小さければ
// タップ(開閉トグル)として扱う。
// ---------------------------------------------------------------------------
const layerPanelEl = document.getElementById("layer-panel")!;
const layerPanelHandle = document.getElementById("layer-panel-handle")!;
let layerDrawerOpen = false;
let layerDrawerDragStartY = 0;
let layerDrawerDragMoved = false;

/** --layer-drawer-handle-h の実測値(px) — 閉じた状態で隠れる量は「パネル高さ全体」ではなく
 * 「パネル高さ - つまみの高さ」(つまみだけ画面に残る分)なので、ドラッグ中の計算にも必要。 */
function getLayerDrawerHandleHeight(): number {
  const value = getComputedStyle(document.body).getPropertyValue("--layer-drawer-handle-h");
  return parseFloat(value) || 28;
}

/** 開閉位置をbottom(px)で設定する。transition付きのプロパティ変更がcomputed styleに反映
 * されない(見た目が更新されない)現象が確認されたため、毎回transitionを無効化してから値を
 * 設定し、強制リフローで確実に反映させる。アニメーションより「必ず正しい位置に開閉する」こと
 * を優先する。 */
function applyLayerDrawerBottom(bottomPx: number): void {
  layerPanelEl.style.transition = "none";
  layerPanelEl.style.bottom = `${bottomPx}px`;
  layerPanelEl.getBoundingClientRect(); // 強制リフロー
}

function closeLayerDrawer(): void {
  layerDrawerOpen = false;
  layerPanelEl.classList.remove("drawer-open", "drawer-dragging");
  const maxHidden = layerPanelEl.getBoundingClientRect().height - getLayerDrawerHandleHeight();
  applyLayerDrawerBottom(-maxHidden);
}

function setLayerDrawerOpen(open: boolean): void {
  if (open) {
    layerDrawerOpen = true;
    layerPanelEl.classList.add("drawer-open");
    applyLayerDrawerBottom(0);
  } else {
    closeLayerDrawer();
  }
}

layerPanelHandle.addEventListener("pointerdown", (e) => {
  layerDrawerDragStartY = e.clientY;
  layerDrawerDragMoved = false;
  layerPanelEl.classList.add("drawer-dragging");
  layerPanelHandle.setPointerCapture(e.pointerId);
});
layerPanelHandle.addEventListener("pointermove", (e) => {
  if (!layerPanelHandle.hasPointerCapture(e.pointerId)) return;
  // 上にドラッグ(delta<0)するほどbottomが0に近づいて開く方向に動く。
  const delta = e.clientY - layerDrawerDragStartY;
  if (Math.abs(delta) > 4) layerDrawerDragMoved = true;
  const maxHidden = layerPanelEl.getBoundingClientRect().height - getLayerDrawerHandleHeight();
  const baseBottom = layerDrawerOpen ? 0 : -maxHidden;
  const clamped = Math.max(-maxHidden, Math.min(0, baseBottom - delta));
  layerPanelEl.style.bottom = `${clamped}px`;
});
layerPanelHandle.addEventListener("pointerup", (e) => {
  if (!layerPanelHandle.hasPointerCapture(e.pointerId)) return;
  layerPanelHandle.releasePointerCapture(e.pointerId);
  layerPanelEl.classList.remove("drawer-dragging");
  if (!layerDrawerDragMoved) {
    // 僅かな移動(=実質タップ)はドラッグではなく開閉トグルとして扱う。
    setLayerDrawerOpen(!layerDrawerOpen);
    return;
  }
  const maxHidden = layerPanelEl.getBoundingClientRect().height - getLayerDrawerHandleHeight();
  const delta = e.clientY - layerDrawerDragStartY;
  const baseBottom = layerDrawerOpen ? 0 : -maxHidden;
  const clamped = Math.max(-maxHidden, Math.min(0, baseBottom - delta));
  setLayerDrawerOpen(clamped > -maxHidden / 2);
});

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
// PWAとして使っている場合、ブラウザ自身の更新チェックの間引き(最大24時間)を回避するため、
// 明示的なチェックを仕込む(setupPwaAutoUpdate参照) — 頻繁にpushする運用のため、これが無いと
// 「デプロイは成功しているのにインストール済みのPWAがいつまでも古い内容のまま」になる。
// 新しい版を見つけてリロードする前に、今の内容を自動保存キャッシュ/Firebaseへ必ず書き出す
// (isDirtyに関わらず常に) — これが無いと、未保存の編集がある状態で突然リロードされ、次に
// 開いた時に「編集していない古い画面」に見えてしまう(ユーザー報告の不具合)。
setBeforeReloadFlush(async () => {
  const json = await buildProjectJson();
  await setCachedProjectSnapshot(json);
  if (getSyncState().signedIn) await pushProject(json);
});
setupPwaAutoUpdate();
refreshColorSwatches();
applyColorToTools(mainColor);
grid.setMiniSizeRegistry([{ id: createId(), width: DEFAULT_MINI_WIDTH, height: DEFAULT_MINI_HEIGHT }]);
grid.reset(Document.createDefault(DEFAULT_MINI_WIDTH, DEFAULT_MINI_HEIGHT));
grid.setPreviewBackground(bgMode === "transparent" ? null : rgbaToCss(bgColor));
// 鉛筆はリロードごとにクラス定義の初期値(2px)へ戻ってしまうという指摘を受けて、起動時のサイズを
// 設定値で上書きする(ユーザーが設定で変えない限り2pxのまま、デフォルトの見た目は変わらない)。
tools.pencil.size = appSettings.defaultBrushSize;
applyPressureSettingsToTools(appSettings);
selectTool("pencil");
updateUndoRedoButtons();
updateLayoutMode();
restartAutoSaveTimer();
// 起動時の初期ドキュメント作成はgrid.onEditを発火させるが、これはユーザーの「変更」ではない。
isDirty = false;
// 前回のファイル(実ファイルのハンドル、無ければ自動保存キャッシュ、それも無ければサインイン済みの
// クラウド)が生きていれば無言で読み込む。どれも無い/失敗した場合は何もせず上の白紙
// ドキュメントのまま。Firebaseのサインイン状態自体はfirebase-sync.tsが起動時に自動で復元し
// (onAuthStateChanged)、上のonSyncStateChangeリスナーがパレット/設定の取り込みを担当する
// ため、ここで明示的に何かを呼ぶ必要は無い。
// その後に、Androidなどの共有シートから渡されたファイルがあればそれを読み込む
// (tryConsumeSharedFiles参照) — 「起動時に自動復元され、その直後に手動でファイルを開いた」
// のと同じ順序にする。
void (async () => {
  await tryAutoRestoreOnStartup();
  await tryConsumeSharedFiles();
})();
