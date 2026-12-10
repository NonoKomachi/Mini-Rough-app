/** Web Share Target(Androidなどの共有シートから、他アプリの「共有」メニュー経由でこのPWAへ
 * .mrk/.clip/.png等のファイルを渡す機能)の受け取り側。
 *
 * このアプリはGitHub Pagesの静的ホスティングのみでサーバー側の受け口を持てないため、共有された
 * ファイル本体の実際のPOST(multipart/form-data)はService Worker(public/share-target-sw.js、
 * vite.config.tsのworkbox.importScriptsで生成されるSWに読み込ませている)が横取りして処理する。
 * SW側はPOST本文からFileを取り出し、一時的にIndexedDBへ保存してから`./?share=1`へ303
 * リダイレクトする(manifestのshare_target.actionに指定したパス宛のPOSTだけが対象 —
 * vite.config.ts参照)。
 *
 * ここではアプリ起動時に、そのクエリパラメータの有無とIndexedDBの一時保存を読み出すだけの
 * 薄いレイヤーを提供する。読み出した内容を「開く」「新規に読み込み」のどちらとして扱うかの
 * 判断はmain.ts側(既存の同名メニュー操作と同じ処理をそのまま使う)に任せる。 */

const SHARE_DB_NAME = "mini-rough-share-target";
const SHARE_STORE = "pending";
const SHARE_KEY = "latest";

interface StoredSharedFile {
  name: string;
  type: string;
  data: ArrayBuffer;
}

function openShareDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(SHARE_DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(SHARE_STORE)) req.result.createObjectStore(SHARE_STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** Service Workerが共有データを渡す際に付けるクエリパラメータ(?share=1)の有無を見る。
 * 呼び出すと(結果の有無に関わらず)URLから取り除く — 取り除かないと、この後ページ内で起こる
 * 他のナビゲーション操作やリロードのたびに同じ合図が何度も読まれてしまう。 */
export function hasPendingShareRedirect(): boolean {
  const url = new URL(window.location.href);
  if (url.searchParams.get("share") !== "1") return false;
  url.searchParams.delete("share");
  window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
  return true;
}

/** IndexedDBに一時保存された共有ファイルを読み出し、読み出した分はその場で消す(再読み込み時に
 * 同じファイルがもう一度読み込まれないように)。File System Access非対応環境でも常に使える
 * project-file-handle.tsの自動保存キャッシュと同じ理由で、専用の小さなIndexedDBを使う。 */
export async function takePendingSharedFiles(): Promise<File[]> {
  if (!("indexedDB" in window)) return [];
  try {
    const db = await openShareDb();
    const stored = await new Promise<StoredSharedFile[] | undefined>((resolve, reject) => {
      const tx = db.transaction(SHARE_STORE, "readonly");
      const req = tx.objectStore(SHARE_STORE).get(SHARE_KEY);
      req.onsuccess = () => resolve(req.result as StoredSharedFile[] | undefined);
      req.onerror = () => reject(req.error);
    });
    if (!stored || stored.length === 0) return [];
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(SHARE_STORE, "readwrite");
      tx.objectStore(SHARE_STORE).delete(SHARE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    return stored.map((s) => new File([s.data], s.name, { type: s.type }));
  } catch (err) {
    console.error(err);
    return [];
  }
}
