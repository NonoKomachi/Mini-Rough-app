// Web Share Target(Androidなどの共有シートからのファイル受け取り)の実体。
//
// このアプリはGitHub Pagesの静的ホスティングのみで、サーバー側に共有データを受け取る口を
// 持てない。そのため、manifestのshare_target.action(vite.config.ts参照)宛に共有シートから
// 飛んでくるPOST(multipart/form-data)は、Service Workerがfetchイベントで横取りして処理する
// 必要がある — これがその役目を持つ追加スクリプト(vite.config.tsのworkbox.importScriptsで
// 生成されるSWに読み込ませている。vite-plugin-pwaのgenerateSW戦略では、SW本体の内容は
// Workboxが自動生成するため、fetchハンドラ自体を直接書き足すことができない。importScriptsで
// 別ファイルとして読み込ませるのが、生成内容を変えずにこの処理を足す標準的な方法)。
//
// 受け取ったファイルはIndexedDB(mini-rough-share-target/pending/latest)へ一時保存し、
// `./?share=1`付きで303リダイレクトする。アプリ本体(src/share-target.ts)が起動時にこれを
// 読み出し、既存の「開く」「新規に読み込み」と同じ処理に渡す。
const SHARE_DB_NAME = "mini-rough-share-target";
const SHARE_STORE = "pending";
const SHARE_KEY = "latest";

function openShareDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(SHARE_DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(SHARE_STORE)) req.result.createObjectStore(SHARE_STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function storeSharedFiles(files) {
  const records = await Promise.all(
    files.map(async (file) => ({ name: file.name, type: file.type, data: await file.arrayBuffer() }))
  );
  const db = await openShareDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(SHARE_STORE, "readwrite");
    tx.objectStore(SHARE_STORE).put(records, SHARE_KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "POST") return;
  const url = new URL(request.url);
  // manifestのshare_target.actionと一致するパス宛のPOSTだけを対象にする。他のPOST
  // (将来増える可能性のあるもの含む)には一切手を出さず、通常のfetchに委ねる。
  if (!url.pathname.endsWith("/share-target/")) return;

  // このSWの残り(generateSWが生成したWorkboxのNavigationRoute)は、mode==="navigate"の
  // リクエストならメソッドを問わず拾おうとする(=このPOSTも拾ってindex.htmlで応答しようとする)。
  // 同じイベントに対してrespondWith()が2回呼ばれるとエラーになるため、他の"fetch"リスナーに
  // このイベントを渡さないようにしておく。
  event.stopImmediatePropagation();

  event.respondWith(
    (async () => {
      try {
        const formData = await request.formData();
        const files = formData.getAll("file").filter((v) => v instanceof File);
        if (files.length > 0) await storeSharedFiles(files);
      } catch (err) {
        console.error("[share-target] failed to store shared file(s)", err);
      }
      // POSTされた共有シートのナビゲーションを、通常のアプリ画面へ303でリダイレクトする
      // (Web Share Targetの標準的な実装パターン)。
      return Response.redirect("./?share=1", 303);
    })()
  );
});
