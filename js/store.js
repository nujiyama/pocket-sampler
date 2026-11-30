// IndexedDB への保存。音のデータ（大きい）と、開始点などの情報（小さい）は分けて持つ。
const DB_NAME = 'pocket-sampler';
const DB_VERSION = 1;

let dbPromise = null;

function db() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const d = req.result;
        d.createObjectStore('audio'); // key: スロット番号 → Float32Array
        d.createObjectStore('slots'); // key: スロット番号 → { name, sampleRate, start, end, root }
        d.createObjectStore('meta'); // key: 'state' → 画面の状態
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

function tx(stores, mode, fn) {
  return db().then(
    (d) =>
      new Promise((resolve, reject) => {
        const t = d.transaction(stores, mode);
        const result = fn(t);
        t.oncomplete = () => resolve(result);
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error);
      })
  );
}

/** 録音したスロットを丸ごと保存（音のデータも） */
export function saveSlot(index, slot) {
  return tx(['audio', 'slots'], 'readwrite', (t) => {
    t.objectStore('audio').put(slot.data, index);
    t.objectStore('slots').put(slotInfo(slot), index);
  });
}

/** 開始点・終了点などの情報だけ保存（トリムのたびに音のデータを書き直さない） */
export function saveSlotInfo(index, slot) {
  return tx(['slots'], 'readwrite', (t) => {
    t.objectStore('slots').put(slotInfo(slot), index);
  });
}

function slotInfo(slot) {
  return { name: slot.name, sampleRate: slot.sampleRate, start: slot.start, end: slot.end, root: slot.root };
}

/** スロットの音と情報を消す */
export function deleteSlot(index) {
  return tx(['audio', 'slots'], 'readwrite', (t) => {
    t.objectStore('audio').delete(index);
    t.objectStore('slots').delete(index);
  });
}

/** 保存済みのスロットを全部読む。戻り値は [{ index, data, info }] */
export async function loadSlots() {
  const out = [];
  await tx(['audio', 'slots'], 'readonly', (t) => {
    const infoReq = t.objectStore('slots').openCursor();
    infoReq.onsuccess = () => {
      const cur = infoReq.result;
      if (!cur) return;
      const index = cur.key;
      const info = cur.value;
      const dataReq = t.objectStore('audio').get(index);
      dataReq.onsuccess = () => {
        if (dataReq.result) out.push({ index, data: dataReq.result, info });
      };
      cur.continue();
    };
  });
  return out;
}

export function saveState(state) {
  return tx(['meta'], 'readwrite', (t) => t.objectStore('meta').put(state, 'state'));
}

export async function loadState() {
  let value = null;
  await tx(['meta'], 'readonly', (t) => {
    const req = t.objectStore('meta').get('state');
    req.onsuccess = () => {
      value = req.result || null;
    };
  });
  return value;
}

/** ブラウザに勝手に消されにくくする（許可されないこともある） */
export async function requestPersist() {
  try {
    if (navigator.storage && navigator.storage.persist) return await navigator.storage.persist();
  } catch {
    // 対応していない
  }
  return false;
}
