import { Document, RasterLayer, LayerFolder, LayerNode, RGBA } from "@mini-rough/core";
import { VariantGrid, SizeMode, MiniSizeSpec, createId } from "./variant-grid";

const FORMAT_VERSION = 2;

interface ProjectFileLayerBase {
  id: string;
  name: string;
  visible: boolean;
  opacity: number;
}

interface ProjectFileRasterLayer extends ProjectFileLayerBase {
  kind: "layer";
  pixelsPng: string;
  maskPng: string | null;
  maskEnabled: boolean;
  clipToBelow: boolean;
  /** CLIP STUDIO PAINTのLayerComposite合成モードコード(@mini-rough/coreのBlendMode)。旧バージョンの
   * 保存ファイルには無いので、読み込み時はundefined→0(通常)として扱う。 */
  blendMode?: number;
  /** 「透明ピクセルをロック」。旧バージョンの保存ファイルには無いので、読み込み時はundefined→
   * false(ロックなし)として扱う。 */
  alphaLocked?: boolean;
}

interface ProjectFileFolder extends ProjectFileLayerBase {
  kind: "folder";
  children: ProjectFileNode[];
}

type ProjectFileNode = ProjectFileRasterLayer | ProjectFileFolder;

/** sizeModeの「他の」表示サイズで保持していた内容(variant.inactiveModes の1エントリ分) —
 * 新形式の保存先。複数のミニラフサイズ+完成サイズを行き来できるようになったため、かつての
 * 単一のotherMode*フィールドから「モードごとに1件」の配列へ一般化した。 */
interface ProjectFileModeEntry {
  modeId: string;
  width: number;
  height: number;
  activeLayerId: string | null;
  layers: ProjectFileNode[];
}

interface ProjectFileVariant {
  /** @deprecated 旧形式(複数ミニラフサイズ対応前)の読み込み専用。新規保存ではmodeCache +
   * トップレベルのminiSizesを使う。 */
  miniWidth?: number;
  /** @deprecated 同上。 */
  miniHeight?: number;
  finalWidth: number;
  finalHeight: number;
  dpi: number;
  zoom: number;
  zoomLocked: boolean;
  /** キャンバスの表示だけの回転角度(度、-180〜180)。ドキュメントの中身には影響しない。旧形式の
   * 保存ファイルには無いので、読み込み時はundefined→0(回転なし)として扱う。 */
  rotation?: number;
  /** 新形式では"final"またはトップレベルminiSizesのid。旧形式では"mini"|"final"の文字列
   * そのものだったので、読み込み時はこの値だけでは判別できず、resolveLegacySizeMode()で
   * レジストリと突き合わせて実際のidへ解決する。 */
  sizeMode: SizeMode;
  activeLayerId: string | null;
  layers: ProjectFileNode[];
  /** @deprecated 旧形式(ミニラフ⇄完成サイズの二値だけだった頃)の「逆」側の内容。読み込み専用。 */
  otherModeActiveLayerId?: string | null;
  /** @deprecated 同上。 */
  otherModeLayers?: ProjectFileNode[];
  /** 新形式: このバリエーションの非アクティブな各モードの内容(variant.inactiveModesそのまま)。 */
  modeCache?: ProjectFileModeEntry[];
}

/** 名前付きパレット(一時パレットではない方)は2026-11以降プロジェクトファイルには含めない —
 * ブラウザ/アカウント単位の設定として扱う(palette-cache.ts / firebase-sync.ts参照)。旧
 * バージョンの保存ファイルに`palettes`/`activePaletteId`/`savedPalette`フィールドが残って
 * いても、JSON.parseは型チェックをしないため単に無視されるだけで問題にならない。 */
export interface ProjectFileData {
  formatVersion: number;
  /** プロジェクト全体で共有する、登録済みミニラフサイズの一覧(variant-grid.tsの
   * VariantGrid.miniSizeRegistry)。旧形式の保存ファイルには無い(undefined) — その場合は
   * 読み込み時に各バリエーションのminiWidth/miniHeightから合成する(migrateLegacyRegistry)。 */
  miniSizes?: MiniSizeSpec[];
  mainColor: RGBA;
  subColor: RGBA;
  bgColor: RGBA;
  bgMode: "color" | "transparent";
  brushSizes: Record<string, number>;
  tempPalette: string[];
  activeVariantIndex: number;
  activeToolId: string;
  variants: ProjectFileVariant[];
}

function pixelsToPngDataUrl(pixels: Uint8ClampedArray, width: number, height: number): string {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d")!;
  // TS 5.7+'s typed-array generics want Uint8ClampedArray<ArrayBuffer>; our buffers are always
  // plain ArrayBuffers at runtime, so this narrows a type-only mismatch, not a real one.
  ctx.putImageData(new ImageData(pixels as Uint8ClampedArray<ArrayBuffer>, width, height), 0, 0);
  return canvas.toDataURL("image/png");
}

function pngDataUrlToPixels(dataUrl: string, width: number, height: number): Promise<Uint8ClampedArray> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d")!;
      ctx.drawImage(img, 0, 0, width, height);
      resolve(new Uint8ClampedArray(ctx.getImageData(0, 0, width, height).data));
    };
    img.onerror = () => reject(new Error("PNGデータの読み込みに失敗しました"));
    img.src = dataUrl;
  });
}

function serializeLayerNode(node: LayerNode): ProjectFileNode {
  if (node.kind === "folder") {
    return {
      kind: "folder",
      id: node.id,
      name: node.name,
      visible: node.visible,
      opacity: node.opacity,
      children: node.children.map(serializeLayerNode)
    };
  }
  return {
    kind: "layer",
    id: node.id,
    name: node.name,
    visible: node.visible,
    opacity: node.opacity,
    pixelsPng: pixelsToPngDataUrl(node.pixels, node.width, node.height),
    maskPng: node.mask ? pixelsToPngDataUrl(node.mask, node.width, node.height) : null,
    maskEnabled: node.maskEnabled,
    clipToBelow: node.clipToBelow,
    blendMode: node.blendMode,
    alphaLocked: node.alphaLocked
  };
}

async function deserializeLayerNode(data: ProjectFileNode, width: number, height: number): Promise<LayerNode> {
  if (data.kind === "folder") {
    const folder = new LayerFolder(data.name, data.id);
    folder.visible = data.visible;
    folder.opacity = data.opacity;
    folder.children = await Promise.all(data.children.map((child) => deserializeLayerNode(child, width, height)));
    return folder;
  }
  const layer = new RasterLayer(data.name, width, height, data.id);
  layer.visible = data.visible;
  layer.opacity = data.opacity;
  layer.clipToBelow = data.clipToBelow;
  layer.blendMode = data.blendMode ?? 0;
  layer.alphaLocked = data.alphaLocked ?? false;
  layer.maskEnabled = data.maskEnabled;
  layer.pixels.set(await pngDataUrlToPixels(data.pixelsPng, width, height));
  if (data.maskPng) layer.mask = await pngDataUrlToPixels(data.maskPng, width, height);
  return layer;
}

export interface ProjectUiState {
  mainColor: RGBA;
  subColor: RGBA;
  bgColor: RGBA;
  bgMode: "color" | "transparent";
  brushSizes: Record<string, number>;
  tempPalette: string[];
  activeToolId: string;
}

/** Builds the full project JSON (keyboard metadata + per-variant canvas size/zoom/lock/display
 * mode + the whole layer tree, each layer's pixels/mask PNG-compressed and base64'd). Synchronous
 * — canvas toDataURL is sync — but kept async-shaped so swapping to a compressed/blob encoding
 * later doesn't change the call sites. */
export async function serializeProject(grid: VariantGrid, ui: ProjectUiState): Promise<string> {
  const variants = grid.getAll();
  const activeIndex = Math.max(0, variants.findIndex((v) => v === grid.getActive()));
  const data: ProjectFileData = {
    formatVersion: FORMAT_VERSION,
    miniSizes: grid.getMiniSizeRegistry(),
    mainColor: ui.mainColor,
    subColor: ui.subColor,
    bgColor: ui.bgColor,
    bgMode: ui.bgMode,
    brushSizes: ui.brushSizes,
    tempPalette: ui.tempPalette,
    activeVariantIndex: activeIndex,
    activeToolId: ui.activeToolId,
    variants: variants.map((v) => ({
      finalWidth: v.doc.finalWidth,
      finalHeight: v.doc.finalHeight,
      dpi: v.doc.dpi,
      zoom: v.widget.getZoom(),
      zoomLocked: v.widget.isZoomLocked(),
      rotation: v.widget.getRotation(),
      sizeMode: v.sizeMode,
      activeLayerId: v.doc.activeLayerId,
      layers: v.doc.layers.map(serializeLayerNode),
      modeCache: Array.from(v.inactiveModes.entries()).map(([modeId, entry]) => ({
        modeId,
        width: entry.doc.width,
        height: entry.doc.height,
        activeLayerId: entry.doc.activeLayerId,
        layers: entry.doc.layers.map(serializeLayerNode)
      }))
    }))
  };
  return JSON.stringify(data);
}

export interface RestoredProject {
  data: ProjectFileData;
  /** 新形式のminiSizesフィールドがあればそのまま、無ければ(旧形式)各バリエーションの
   * miniWidth/miniHeightから合成したもの。常に1件以上。main.tsはこれをそのまま
   * grid.setMiniSizeRegistry()へ渡す。 */
  miniSizes: MiniSizeSpec[];
  docs: {
    doc: Document;
    zoom: number;
    zoomLocked: boolean;
    rotation: number;
    /** resolveLegacySizeMode()で解決済みの実際のid("final"またはminiSizesのid)。 */
    sizeMode: SizeMode;
    inactiveModes: Map<string, Document>;
  }[];
}

/** 旧形式(複数ミニラフサイズ対応前)の保存ファイルから、各バリエーションのminiWidth/
 * miniHeightをもとに共有レジストリを合成する。同じ(width,height)の組は1件にまとめる。 */
function migrateLegacyRegistry(data: ProjectFileData): MiniSizeSpec[] {
  if (data.miniSizes && data.miniSizes.length > 0) return data.miniSizes;
  const registry: MiniSizeSpec[] = [];
  const seen = new Set<string>();
  for (const v of data.variants) {
    if (v.miniWidth == null || v.miniHeight == null) continue;
    const key = `${v.miniWidth}x${v.miniHeight}`;
    if (seen.has(key)) continue;
    seen.add(key);
    registry.push({ id: createId(), width: v.miniWidth, height: v.miniHeight });
  }
  if (registry.length === 0) registry.push({ id: createId(), width: 60, height: 50 });
  return registry;
}

/** 新形式のsizeModeは既にid("final"または共有レジストリのid)そのものなのでそのまま返す。
 * 旧形式(リテラル文字列"mini"|"final")だけ、保存されていたminiWidth/miniHeightと一致する
 * レジストリのエントリへ解決し直す。 */
function resolveLegacySizeMode(v: ProjectFileVariant, registry: MiniSizeSpec[]): SizeMode {
  if (v.sizeMode !== "mini") return v.sizeMode;
  if (v.miniWidth != null && v.miniHeight != null) {
    const match = registry.find((s) => s.width === v.miniWidth && s.height === v.miniHeight);
    if (match) return match.id;
  }
  return registry[0]?.id ?? "final";
}

function sizeOfMode(mode: SizeMode, v: ProjectFileVariant, registry: MiniSizeSpec[]): { width: number; height: number } {
  if (mode === "final") return { width: v.finalWidth, height: v.finalHeight };
  const spec = registry.find((s) => s.id === mode);
  return spec ? { width: spec.width, height: spec.height } : { width: v.finalWidth, height: v.finalHeight };
}

/** Rebuilds every variant's Document (at whichever resolution it was displayed in when saved),
 * plus every OTHER resolution's Document that was cached at save time (see
 * ProjectFileVariant.modeCache、旧形式ではotherModeLayers) — callers (main.ts) must assign these
 * onto the restored Variant themselves, since only they build the Variant. Does not touch the
 * VariantGrid itself; callers are responsible for resetting the grid and re-adding each document,
 * since only they know how to wire up a fresh CanvasWidget's callbacks. */
export async function deserializeProject(json: string): Promise<RestoredProject> {
  const data: ProjectFileData = JSON.parse(json);
  const miniSizes = migrateLegacyRegistry(data);
  const docs = await Promise.all(
    data.variants.map(async (v) => {
      const sizeMode = resolveLegacySizeMode(v, miniSizes);
      const { width, height } = sizeOfMode(sizeMode, v, miniSizes);
      const doc = new Document(width, height, v.finalWidth, v.finalHeight, v.dpi);
      doc.layers = await Promise.all(v.layers.map((layer) => deserializeLayerNode(layer, width, height)));
      doc.activeLayerId = v.activeLayerId;

      const inactiveModes = new Map<string, Document>();
      if (v.modeCache) {
        for (const entry of v.modeCache) {
          const d = new Document(entry.width, entry.height, v.finalWidth, v.finalHeight, v.dpi);
          d.layers = await Promise.all(entry.layers.map((layer) => deserializeLayerNode(layer, entry.width, entry.height)));
          d.activeLayerId = entry.activeLayerId;
          inactiveModes.set(entry.modeId, d);
        }
      } else if (v.otherModeLayers) {
        const otherMode = sizeMode === "final" ? resolveLegacySizeMode({ ...v, sizeMode: "mini" }, miniSizes) : "final";
        const { width: otherWidth, height: otherHeight } = sizeOfMode(otherMode, v, miniSizes);
        const d = new Document(otherWidth, otherHeight, v.finalWidth, v.finalHeight, v.dpi);
        d.layers = await Promise.all(v.otherModeLayers.map((layer) => deserializeLayerNode(layer, otherWidth, otherHeight)));
        d.activeLayerId = v.otherModeActiveLayerId ?? null;
        inactiveModes.set(otherMode, d);
      }
      return { doc, zoom: v.zoom, zoomLocked: v.zoomLocked, rotation: v.rotation ?? 0, sizeMode, inactiveModes };
    })
  );
  return { data, miniSizes, docs };
}
