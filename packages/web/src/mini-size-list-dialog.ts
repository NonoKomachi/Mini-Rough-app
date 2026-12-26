import { MiniSizeSpec, createId } from "./variant-grid";

export interface MiniSizeListInitial {
  finalWidth: number;
  finalHeight: number;
  dpi: number;
  miniSizes: MiniSizeSpec[];
}

export interface MiniSizeListResult {
  finalWidth: number;
  finalHeight: number;
  dpi: number;
  miniSizes: MiniSizeSpec[];
}

type RowMode = "direct" | "scale";

interface Row {
  /** 既存のミニラフサイズを編集中ならそのid、新規に追加した行ならnull(適用時に新しいidを
   * 払い出す)。 */
  existingId: string | null;
  el: HTMLElement;
  widthInput: HTMLInputElement;
  heightInput: HTMLInputElement;
  scaleInput: HTMLInputElement;
  directRadio: HTMLInputElement;
  scaleRadio: HTMLInputElement;
  scaleResultEl: HTMLElement;
  removeBtn: HTMLButtonElement;
}

/** 「編集」→「キャンバスサイズ」で開く、登録済みミニラフサイズ一覧(プロジェクト全体で共有)+
 * アクティブなバリエーションの完成サイズを編集するダイアログ。各ミニラフサイズは直接指定
 * (幅/高さ、完成サイズと同じ縦横比を保つ)または倍率指定(完成サイズ×%、小数点第2位まで)の
 * どちらかで入力し、行の追加/削除ができる(最後の1件は削除不可)。 */
export class MiniSizeListDialog {
  private readonly overlay: HTMLDivElement;
  private readonly finalWidthInput: HTMLInputElement;
  private readonly finalHeightInput: HTMLInputElement;
  private readonly dpiInput: HTMLInputElement;
  private readonly rowListEl: HTMLElement;
  private rows: Row[] = [];
  private onApply: (result: MiniSizeListResult) => void = () => {};

  constructor() {
    this.overlay = document.createElement("div");
    this.overlay.className = "modal-overlay";

    const box = document.createElement("div");
    box.className = "modal-box mini-size-list-box";
    box.innerHTML = `
      <h2>キャンバスサイズ</h2>
      <fieldset>
        <legend>完成サイズ(このバリエーションのみ)</legend>
        <label>幅(px) <input type="number" class="final-width" min="1" step="100" /></label>
        <label>高さ(px) <input type="number" class="final-height" min="1" step="100" /></label>
        <label>dpi <input type="number" class="dpi" min="1" /></label>
      </fieldset>
      <fieldset>
        <legend>ミニラフサイズ一覧(全バリエーションで共有・切替可能)</legend>
        <div class="mini-size-row-list"></div>
        <button type="button" class="mini-size-add-btn">+ ミニラフサイズを追加</button>
      </fieldset>
      <div class="modal-buttons">
        <button type="button" class="cancel-btn">キャンセル</button>
        <button type="button" class="create-btn">適用</button>
      </div>
    `;
    this.overlay.appendChild(box);
    document.body.appendChild(this.overlay);

    this.finalWidthInput = box.querySelector(".final-width")!;
    this.finalHeightInput = box.querySelector(".final-height")!;
    this.dpiInput = box.querySelector(".dpi")!;
    this.rowListEl = box.querySelector(".mini-size-row-list")!;

    box.querySelector(".mini-size-add-btn")!.addEventListener("click", () => this.addRow(null));
    box.querySelector(".cancel-btn")!.addEventListener("click", () => this.hide());
    box.querySelector(".create-btn")!.addEventListener("click", () => this.submit());
    // 完成サイズを編集したら、倍率指定の行は新しい完成サイズを基準に再計算する
    // (直接指定の行は明示的な数値のままにしておく)。
    for (const el of [this.finalWidthInput, this.finalHeightInput]) {
      el.addEventListener("input", () => this.recomputeAllScaleRows());
    }
  }

  private addRow(spec: MiniSizeSpec | null): void {
    const el = document.createElement("div");
    el.className = "mini-size-row";
    const radioName = `mini-size-row-mode-${createId()}`;
    el.innerHTML = `
      <div class="mini-size-row-header">
        <label><input type="radio" name="${radioName}" class="row-mode-direct" checked /> 直接指定</label>
        <label><input type="radio" name="${radioName}" class="row-mode-scale" /> 倍率指定</label>
        <button type="button" class="mini-size-row-remove" title="このミニラフサイズを削除">×</button>
      </div>
      <div class="direct-fields">
        <label>幅(px) <input type="number" class="row-width" min="1" step="1" /></label>
        <label>高さ(px) <input type="number" class="row-height" min="1" step="1" /></label>
      </div>
      <div class="scale-fields disabled">
        <label>倍率(%) <input type="number" class="row-scale" min="0.01" max="100" step="0.01" value="2" /></label>
        <p class="scale-result"></p>
      </div>
    `;
    this.rowListEl.appendChild(el);

    const widthInput: HTMLInputElement = el.querySelector(".row-width")!;
    const heightInput: HTMLInputElement = el.querySelector(".row-height")!;
    const scaleInput: HTMLInputElement = el.querySelector(".row-scale")!;
    const directRadio: HTMLInputElement = el.querySelector(".row-mode-direct")!;
    const scaleRadio: HTMLInputElement = el.querySelector(".row-mode-scale")!;
    const scaleResultEl: HTMLElement = el.querySelector(".scale-result")!;
    const removeBtn: HTMLButtonElement = el.querySelector(".mini-size-row-remove")!;
    const directFieldsEl = el.querySelector(".direct-fields")!;
    const scaleFieldsEl = el.querySelector(".scale-fields")!;

    widthInput.value = String(spec?.width ?? 60);
    heightInput.value = String(spec?.height ?? 50);

    const row: Row = {
      existingId: spec?.id ?? null,
      el,
      widthInput,
      heightInput,
      scaleInput,
      directRadio,
      scaleRadio,
      scaleResultEl,
      removeBtn
    };
    this.rows.push(row);

    const updateRowUi = () => {
      const mode = this.rowMode(row);
      directFieldsEl.classList.toggle("disabled", mode === "scale");
      scaleFieldsEl.classList.toggle("disabled", mode === "direct");
      if (mode === "scale") this.recomputeScaleRow(row);
    };
    directRadio.addEventListener("change", updateRowUi);
    scaleRadio.addEventListener("change", updateRowUi);
    widthInput.addEventListener("input", () => this.syncHeightFromWidth(row));
    heightInput.addEventListener("input", () => this.syncWidthFromHeight(row));
    scaleInput.addEventListener("input", () => {
      if (this.rowMode(row) === "scale") this.recomputeScaleRow(row);
    });
    removeBtn.addEventListener("click", () => this.removeRow(row));

    this.updateRemoveButtonsEnabled();
  }

  private rowMode(row: Row): RowMode {
    return row.scaleRadio.checked ? "scale" : "direct";
  }

  private removeRow(row: Row): void {
    if (this.rows.length <= 1) return; // 最後の1件は削除不可(登録済みミニラフサイズが0件には出来ない)
    row.el.remove();
    this.rows = this.rows.filter((r) => r !== row);
    this.updateRemoveButtonsEnabled();
  }

  private updateRemoveButtonsEnabled(): void {
    const onlyOne = this.rows.length <= 1;
    for (const row of this.rows) row.removeBtn.disabled = onlyOne;
  }

  private finalSize(): { width: number; height: number } {
    return {
      width: Number(this.finalWidthInput.value) || 1,
      height: Number(this.finalHeightInput.value) || 1
    };
  }

  private recomputeScaleRow(row: Row): void {
    const { width: finalW, height: finalH } = this.finalSize();
    const percent = Math.max(0.01, Math.min(100, Math.round((Number(row.scaleInput.value) || 0.01) * 100) / 100));
    const w = Math.max(1, Math.round((finalW * percent) / 100));
    const h = Math.max(1, Math.round((finalH * percent) / 100));
    row.widthInput.value = String(w);
    row.heightInput.value = String(h);
    row.scaleResultEl.textContent = `→ ${w} × ${h} px`;
  }

  private recomputeAllScaleRows(): void {
    for (const row of this.rows) {
      if (this.rowMode(row) === "scale") this.recomputeScaleRow(row);
    }
  }

  /** 直接指定の行で幅を編集したら、完成サイズと同じ縦横比を保つよう高さを追従させる
   * (ユーザー要望)。 */
  private syncHeightFromWidth(row: Row): void {
    if (this.rowMode(row) !== "direct") return;
    const { width: finalW, height: finalH } = this.finalSize();
    const width = Number(row.widthInput.value);
    if (!width) return;
    row.heightInput.value = String(Math.max(1, Math.round((width * finalH) / finalW)));
  }

  private syncWidthFromHeight(row: Row): void {
    if (this.rowMode(row) !== "direct") return;
    const { width: finalW, height: finalH } = this.finalSize();
    const height = Number(row.heightInput.value);
    if (!height) return;
    row.widthInput.value = String(Math.max(1, Math.round((height * finalW) / finalH)));
  }

  private submit(): void {
    const miniSizes: MiniSizeSpec[] = this.rows.map((row) => ({
      id: row.existingId ?? createId(),
      width: Math.max(1, Number(row.widthInput.value) || 1),
      height: Math.max(1, Number(row.heightInput.value) || 1)
    }));
    this.onApply({
      finalWidth: Math.max(1, Number(this.finalWidthInput.value) || 1),
      finalHeight: Math.max(1, Number(this.finalHeightInput.value) || 1),
      dpi: Math.max(1, Number(this.dpiInput.value) || 350),
      miniSizes
    });
    this.hide();
  }

  show(initial: MiniSizeListInitial, onApply: (result: MiniSizeListResult) => void): void {
    this.onApply = onApply;
    this.finalWidthInput.value = String(initial.finalWidth);
    this.finalHeightInput.value = String(initial.finalHeight);
    this.dpiInput.value = String(initial.dpi);
    this.rowListEl.innerHTML = "";
    this.rows = [];
    for (const spec of initial.miniSizes) this.addRow(spec);
    this.overlay.classList.add("visible");
  }

  hide(): void {
    this.overlay.classList.remove("visible");
  }
}
