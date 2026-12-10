/**
 * EcoSurvey V2 - 动物事件草稿服务
 *
 * 草稿只保存尚未完成的表单数据，不分配正式事件编号。
 * 每条草稿必须关联一个有效调查场次；删除场次时由场次服务级联软删除。
 */
import { STORE_NAMES, runTransaction, getRecord, getAllRecords, requestToPromise } from './db.js';

function nowIso() {
  return new Date().toISOString();
}

function createId() {
  if (!globalThis.crypto?.randomUUID) {
    throw new Error('当前浏览器不支持安全 UUID 生成，无法创建草稿。');
  }
  return globalThis.crypto.randomUUID();
}

function isActive(record) {
  return Boolean(record && !record.deleted_at);
}

function cloneValue(value) {
  return structuredClone(value ?? {});
}

async function validateSession(sessionId) {
  if (!sessionId) throw new Error('草稿必须关联一个调查场次。');
  const session = await getRecord(STORE_NAMES.sessions, sessionId);
  if (!isActive(session)) throw new Error('所选调查场次不存在或已删除，不能保存草稿。');
  return session;
}

/** 新建草稿。允许表单字段不完整，不生成事件编号。 */
async function createDraft(input = {}) {
  const sessionId = input.session_id;
  await validateSession(sessionId);
  const timestamp = nowIso();
  const draft = {
    draft_id: createId(),
    session_id: sessionId,
    form_data: cloneValue(input.form_data),
    created_at: timestamp,
    updated_at: timestamp,
    deleted_at: null
  };

  return runTransaction([STORE_NAMES.sessions, STORE_NAMES.drafts], 'readwrite', transaction => {
    const sessionStore = transaction.objectStore(STORE_NAMES.sessions);
    const draftStore = transaction.objectStore(STORE_NAMES.drafts);
    const request = sessionStore.get(sessionId);
    request.onsuccess = () => {
      if (!isActive(request.result)) {
        transaction.abort();
        return;
      }
      draftStore.add(draft);
    };
    return draft;
  });
}

/** 读取单条有效草稿。 */
async function getDraft(draftId) {
  const draft = await getRecord(STORE_NAMES.drafts, draftId);
  return isActive(draft) ? draft : null;
}

/** 查询草稿，可按场次筛选。 */
async function listDrafts(options = {}) {
  const { session_id, includeDeleted = false } = options;
  const drafts = await getAllRecords(STORE_NAMES.drafts);
  return drafts
    .filter(item => includeDeleted || isActive(item))
    .filter(item => session_id === undefined || item.session_id === session_id)
    .sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')));
}

/** 更新草稿内容；草稿所属场次不可在此操作中改变。 */
async function updateDraft(draftId, input = {}) {
  const timestamp = nowIso();
  return runTransaction([STORE_NAMES.sessions, STORE_NAMES.drafts], 'readwrite', transaction => {
    const sessionStore = transaction.objectStore(STORE_NAMES.sessions);
    const draftStore = transaction.objectStore(STORE_NAMES.drafts);
    const draftRequest = draftStore.get(draftId);

    return new Promise((resolve, reject) => {
      draftRequest.onsuccess = () => {
        const current = draftRequest.result;
        if (!isActive(current)) {
          resolve(false);
          return;
        }
        const sessionRequest = sessionStore.get(current.session_id);
        sessionRequest.onsuccess = () => {
          if (!isActive(sessionRequest.result)) {
            reject(new Error('所属调查场次不存在或已删除，不能修改草稿。'));
            return;
          }
          current.form_data = cloneValue(input.form_data);
          current.updated_at = timestamp;
          draftStore.put(current);
          resolve(current);
        };
      };
    });
  });
}

/** 软删除单条草稿，不影响正式事件编号。 */
async function softDeleteDraft(draftId) {
  const timestamp = nowIso();
  return runTransaction(STORE_NAMES.drafts, 'readwrite', transaction => {
    const store = transaction.objectStore(STORE_NAMES.drafts);
    const request = store.get(draftId);
    return new Promise(resolve => {
      request.onsuccess = () => {
        const draft = request.result;
        if (!isActive(draft)) {
          resolve(false);
          return;
        }
        draft.deleted_at = timestamp;
        draft.updated_at = timestamp;
        store.put(draft);
        resolve(draft);
      };
    });
  });
}

export { createDraft, getDraft, listDrafts, updateDraft, softDeleteDraft };
