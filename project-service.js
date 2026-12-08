/**
 * EcoSurvey V2 - 项目业务服务
 *
 * 负责项目的新增、读取、修改、软删除和恢复。
 * 项目软删除时，在同一 IndexedDB 事务中级联软删除其下属任务、
 * 样线、调查场次、动物记录和草稿。
 *
 * 级联删除标记：
 * - deleted_at：删除时间；活动记录为 null。
 * - deleted_by_cascade：触发级联删除的项目 ID。
 *
 * 只有本次项目删除实际标记的子记录才会随项目恢复；
 * 在项目删除前已被单独删除的子记录不会被误恢复。
 */

import {
    STORE_NAMES,
    runTransaction,
    getRecord,
    getAllRecords,
    putRecord
} from './db.js';

const PROJECT_STORE = STORE_NAMES.projects;

const PROJECT_EDITABLE_FIELDS = Object.freeze([
    'project_code',
    'project_name',
    'project_leader',
    'remark'
]);

function nowIso() {
    return new Date().toISOString();
}

function createId() {
    if (!globalThis.crypto?.randomUUID) {
        throw new Error('当前浏览器不支持安全 UUID 生成，无法创建项目。');
    }
    return globalThis.crypto.randomUUID();
}

function normalizeRequiredText(value, fieldName) {
    const normalized = String(value ?? '').trim();
    if (!normalized) {
        throw new Error(`${fieldName}不能为空。`);
    }
    return normalized;
}

function isActive(record) {
    return record && !record.deleted_at;
}

function applyCascadeDelete(record, deletedAt, projectId) {
    if (!isActive(record)) return false;

    record.deleted_at = deletedAt;
    record.deleted_by_cascade = projectId;
    return true;
}

function applyCascadeRestore(record, projectId) {
    if (!record || record.deleted_by_cascade !== projectId) return false;

    record.deleted_at = null;
    delete record.deleted_by_cascade;
    return true;
}

/**
 * 新建项目。
 * 必填：project_code、project_name。
 * 可选：project_leader、remark。
 */
async function createProject(input = {}) {
    const timestamp = nowIso();

    const project = {
        project_id: createId(),
        project_code: normalizeRequiredText(input.project_code, '项目代码'),
        project_name: normalizeRequiredText(input.project_name, '项目名称'),
        project_leader: String(input.project_leader ?? '').trim(),
        remark: String(input.remark ?? '').trim(),
        created_at: timestamp,
        updated_at: timestamp,
        deleted_at: null
    };

    await putRecord(PROJECT_STORE, project);
    return project;
}

/** 读取单个项目；默认不限制删除状态。 */
async function getProject(projectId) {
    return getRecord(PROJECT_STORE, projectId);
}

/** 获取项目列表；默认只返回未删除项目。 */
async function listProjects(options = {}) {
    const { includeDeleted = false } = options;
    const projects = await getAllRecords(PROJECT_STORE);

    return projects
        .filter(project => includeDeleted || isActive(project))
        .sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')));
}

/**
 * 修改项目基础信息。
 * 只允许修改项目代码、项目名称、项目负责人和备注。
 * 不允许通过此接口修改项目 ID、创建时间或删除状态。
 */
async function updateProject(projectId, changes = {}) {
    return runTransaction(PROJECT_STORE, 'readwrite', transaction => {
        const store = transaction.objectStore(PROJECT_STORE);
        const request = store.get(projectId);

        return new Promise(resolve => {
            request.onsuccess = () => {
                const project = request.result;

                if (!isActive(project)) {
                    resolve(false);
                    return;
                }

                for (const field of PROJECT_EDITABLE_FIELDS) {
                    if (!Object.prototype.hasOwnProperty.call(changes, field)) continue;

                    if (field === 'project_code' || field === 'project_name') {
                        project[field] = normalizeRequiredText(
                            changes[field],
                            field === 'project_code' ? '项目代码' : '项目名称'
                        );
                    } else {
                        project[field] = String(changes[field] ?? '').trim();
                    }
                }

                project.updated_at = nowIso();
                store.put(project);
                resolve(project);
            };
        });
    });
}

/**
 * 项目级联软删除。
 * 所有读取和写入都在同一个 readwrite 事务内完成。
 */
async function softDeleteProject(projectId) {
    const deletedAt = nowIso();

    const storeNames = [
        STORE_NAMES.projects,
        STORE_NAMES.tasks,
        STORE_NAMES.transects,
        STORE_NAMES.sessions,
        STORE_NAMES.animalRecords,
        STORE_NAMES.drafts
    ];

    return runTransaction(storeNames, 'readwrite', transaction => {
        const projectStore = transaction.objectStore(STORE_NAMES.projects);
        const projectRequest = projectStore.get(projectId);

        const requests = {
            tasks: transaction.objectStore(STORE_NAMES.tasks).getAll(),
            transects: transaction.objectStore(STORE_NAMES.transects).getAll(),
            sessions: transaction.objectStore(STORE_NAMES.sessions).getAll(),
            animalRecords: transaction.objectStore(STORE_NAMES.animalRecords).getAll(),
            drafts: transaction.objectStore(STORE_NAMES.drafts).getAll()
        };

        return new Promise(resolve => {
            const results = {};
            let remaining = Object.keys(requests).length + 1;
            let finished = false;

            const completeOne = () => {
                remaining -= 1;
                if (remaining !== 0 || finished) return;
                finished = true;

                const project = results.project;
                if (!isActive(project)) {
                    resolve(false);
                    return;
                }

                // 只沿着当前仍然有效的父级向下级联。
                // 如果某个任务/样线/场次此前已被单独删除，不触碰其后代，
                // 避免恢复项目时错误恢复到仍处于删除状态的父级之下。
                const tasks = results.tasks.filter(item =>
                    item.project_id === projectId && isActive(item)
                );
                const taskIds = new Set(tasks.map(item => item.task_id));

                const transects = results.transects.filter(item =>
                    isActive(item) && item.task_id && taskIds.has(item.task_id)
                );
                const transectIds = new Set(transects.map(item => item.transect_record_id));

                const sessions = results.sessions.filter(item =>
                    isActive(item) && transectIds.has(item.transect_record_id)
                );
                const sessionIds = new Set(sessions.map(item => item.session_id));

                const animalRecords = results.animalRecords.filter(item =>
                    isActive(item) && sessionIds.has(item.session_id)
                );
                const drafts = results.drafts.filter(item =>
                    isActive(item) && sessionIds.has(item.session_id)
                );

                project.deleted_at = deletedAt;
                project.updated_at = deletedAt;
                projectStore.put(project);

                const childStores = [
                    [STORE_NAMES.tasks, tasks],
                    [STORE_NAMES.transects, transects],
                    [STORE_NAMES.sessions, sessions],
                    [STORE_NAMES.animalRecords, animalRecords],
                    [STORE_NAMES.drafts, drafts]
                ];

                let changedCount = 0;
                for (const [storeName, records] of childStores) {
                    const store = transaction.objectStore(storeName);
                    for (const record of records) {
                        if (applyCascadeDelete(record, deletedAt, projectId)) {
                            store.put(record);
                            changedCount += 1;
                        }
                    }
                }

                resolve({
                    project_id: projectId,
                    deleted_at: deletedAt,
                    cascaded_records: changedCount
                });
            };

            projectRequest.onsuccess = () => {
                results.project = projectRequest.result;
                completeOne();
            };

            projectRequest.onerror = () => {
                // 请求错误会使事务失败，由 runTransaction 统一返回错误。
            };

            for (const [name, request] of Object.entries(requests)) {
                request.onsuccess = () => {
                    results[name] = request.result || [];
                    completeOne();
                };
                request.onerror = () => {
                    // 请求错误会使事务失败，由 runTransaction 统一返回错误。
                };
            }
        });
    });
}

/**
 * 恢复项目及本次项目级联删除的子记录。
 * 不恢复在本次项目删除前已单独删除的记录。
 */
async function restoreProject(projectId) {
    const storeNames = [
        STORE_NAMES.projects,
        STORE_NAMES.tasks,
        STORE_NAMES.transects,
        STORE_NAMES.sessions,
        STORE_NAMES.animalRecords,
        STORE_NAMES.drafts
    ];

    return runTransaction(storeNames, 'readwrite', transaction => {
        const projectStore = transaction.objectStore(STORE_NAMES.projects);
        const projectRequest = projectStore.get(projectId);
        const requests = {
            tasks: transaction.objectStore(STORE_NAMES.tasks).getAll(),
            transects: transaction.objectStore(STORE_NAMES.transects).getAll(),
            sessions: transaction.objectStore(STORE_NAMES.sessions).getAll(),
            animalRecords: transaction.objectStore(STORE_NAMES.animalRecords).getAll(),
            drafts: transaction.objectStore(STORE_NAMES.drafts).getAll()
        };

        return new Promise(resolve => {
            const results = {};
            let remaining = Object.keys(requests).length + 1;
            let finished = false;

            const completeOne = () => {
                remaining -= 1;
                if (remaining !== 0 || finished) return;
                finished = true;

                const project = results.project;
                if (!project?.deleted_at) {
                    resolve(false);
                    return;
                }

                // 只恢复级联标记属于本项目、且外键链完整的后代。
                const tasks = results.tasks.filter(record =>
                    record.deleted_by_cascade === projectId &&
                    record.project_id === projectId
                );
                const taskIds = new Set(tasks.map(record => record.task_id));

                const transects = results.transects.filter(record =>
                    record.deleted_by_cascade === projectId &&
                    taskIds.has(record.task_id)
                );
                const transectIds = new Set(
                    transects.map(record => record.transect_record_id)
                );

                const sessions = results.sessions.filter(record =>
                    record.deleted_by_cascade === projectId &&
                    transectIds.has(record.transect_record_id)
                );
                const sessionIds = new Set(sessions.map(record => record.session_id));

                const animalRecords = results.animalRecords.filter(record =>
                    record.deleted_by_cascade === projectId &&
                    sessionIds.has(record.session_id)
                );
                const drafts = results.drafts.filter(record =>
                    record.deleted_by_cascade === projectId &&
                    sessionIds.has(record.session_id)
                );

                project.deleted_at = null;
                project.updated_at = nowIso();
                projectStore.put(project);

                const groups = [
                    [STORE_NAMES.tasks, tasks],
                    [STORE_NAMES.transects, transects],
                    [STORE_NAMES.sessions, sessions],
                    [STORE_NAMES.animalRecords, animalRecords],
                    [STORE_NAMES.drafts, drafts]
                ];

                let restoredCount = 0;
                for (const [storeName, records] of groups) {
                    const store = transaction.objectStore(storeName);
                    for (const record of records) {
                        if (applyCascadeRestore(record, projectId)) {
                            store.put(record);
                            restoredCount += 1;
                        }
                    }
                }

                resolve({
                    project_id: projectId,
                    restored_records: restoredCount
                });
            };

            projectRequest.onsuccess = () => {
                results.project = projectRequest.result;
                completeOne();
            };
            for (const [name, request] of Object.entries(requests)) {
                request.onsuccess = () => {
                    results[name] = request.result || [];
                    completeOne();
                };
            }
        });
    });
}

export {
    createProject,
    getProject,
    listProjects,
    updateProject,
    softDeleteProject,
    restoreProject
};
