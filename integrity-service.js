/**
 * EcoSurvey V2 - 全库关联完整性检查
 *
 * 只读检查六类数据的父子关联及软删除状态，不执行自动修复。
 */
import { STORE_NAMES, runTransaction } from './db.js';

const CHECK_STORES = Object.freeze([
  STORE_NAMES.projects, STORE_NAMES.tasks, STORE_NAMES.transects,
  STORE_NAMES.sessions, STORE_NAMES.animalRecords, STORE_NAMES.drafts
]);

const ENTITY_ID_FIELDS = Object.freeze({
  project: 'project_id', task: 'task_id', transect: 'transect_record_id',
  session: 'session_id', animal_record: 'record_id', draft: 'draft_id'
});

function createIssue({ code, entityType, record, relatedType, relatedId, message }) {
  const idField = ENTITY_ID_FIELDS[entityType];
  return {
    code,
    entity_type: entityType,
    record_id: idField ? record?.[idField] ?? null : null,
    related_type: relatedType,
    related_id: relatedId ?? null,
    deleted: Boolean(record?.deleted_at),
    message
  };
}

function analyzeDataIntegrity(data = {}) {
  const projects = data.projects || [];
  const tasks = data.tasks || [];
  const transects = data.transects || [];
  const sessions = data.sessions || [];
  const animalRecords = data.animalRecords || [];
  const drafts = data.drafts || [];

  const projectById = new Map(projects.map(item => [item.project_id, item]));
  const taskById = new Map(tasks.map(item => [item.task_id, item]));
  const transectById = new Map(transects.map(item => [item.transect_record_id, item]));
  const sessionById = new Map(sessions.map(item => [item.session_id, item]));
  const issues = [];

  function checkParent({ child, childType, parentId, parentType, parentMap, required, label }) {
    if (!parentId) {
      if (required) issues.push(createIssue({
        code: `${childType.toUpperCase()}_${parentType.toUpperCase()}_MISSING`,
        entityType: childType, record: child, relatedType: parentType,
        relatedId: null, message: `${label}缺少所属${parentType === 'transect' ? '样线' : parentType === 'session' ? '调查场次' : parentType === 'task' ? '任务' : '项目'}关联。`
      }));
      return;
    }
    const parent = parentMap.get(parentId);
    if (!parent) {
      issues.push(createIssue({
        code: `${childType.toUpperCase()}_${parentType.toUpperCase()}_NOT_FOUND`,
        entityType: childType, record: child, relatedType: parentType,
        relatedId: parentId, message: `${label}关联的父记录不存在。`
      }));
      return;
    }
    // 级联删除时父子均为删除状态属于正常情况；活动子记录挂在已删除父记录下才报错。
    if (!child.deleted_at && parent.deleted_at) {
      issues.push(createIssue({
        code: `${childType.toUpperCase()}_${parentType.toUpperCase()}_DELETED`,
        entityType: childType, record: child, relatedType: parentType,
        relatedId: parentId, message: `${label}仍处于有效状态，但所属父记录已删除。`
      }));
    }
  }

  for (const task of tasks) {
    checkParent({ child: task, childType: 'task', parentId: task.project_id,
      parentType: 'project', parentMap: projectById, required: false, label: `任务 ${task.task_id}` });
  }
  for (const transect of transects) {
    checkParent({ child: transect, childType: 'transect', parentId: transect.task_id,
      parentType: 'task', parentMap: taskById, required: false, label: `样线 ${transect.transect_record_id}` });
  }
  for (const session of sessions) {
    checkParent({ child: session, childType: 'session', parentId: session.transect_record_id,
      parentType: 'transect', parentMap: transectById, required: true, label: `场次 ${session.session_id}` });
  }
  for (const record of animalRecords) {
    checkParent({ child: record, childType: 'animal_record', parentId: record.session_id,
      parentType: 'session', parentMap: sessionById, required: true, label: `动物事件 ${record.record_id}` });
  }
  for (const draft of drafts) {
    checkParent({ child: draft, childType: 'draft', parentId: draft.session_id,
      parentType: 'session', parentMap: sessionById, required: true, label: `草稿 ${draft.draft_id}` });
  }

  return {
    checked_at: new Date().toISOString(),
    record_counts: {
      projects: projects.length, tasks: tasks.length, transects: transects.length,
      sessions: sessions.length, animal_records: animalRecords.length, drafts: drafts.length
    },
    issue_count: issues.length,
    issues
  };
}

async function checkDataIntegrity() {
  const data = await runTransaction(CHECK_STORES, 'readonly', transaction =>
    Promise.all(CHECK_STORES.map(storeName => new Promise((resolve, reject) => {
      const request = transaction.objectStore(storeName).getAll();
      request.onsuccess = () => resolve(request.result || []);
      request.onerror = () => reject(request.error || new Error(`读取 ${storeName} 失败。`));
    })))
  );
  const [projects, tasks, transects, sessions, animalRecords, drafts] = data;
  return analyzeDataIntegrity({ projects, tasks, transects, sessions, animalRecords, drafts });
}

export { analyzeDataIntegrity, checkDataIntegrity };
