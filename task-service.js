/**
 * EcoSurvey V2 - 调查任务业务服务
 *
 * 负责调查任务的新增、读取、列表、修改、复制、软删除和恢复。
 * 本模块不包含界面逻辑。
 *
 * 任务状态由用户手动管理：未开始、进行中、已完成。
 * 任务复制时复制任务基础信息、字段配置及样线基础信息/排序；
 * 不复制调查场次、动物记录和草稿。新任务及复制出的样线均使用新 UUID，
 * 样线 system_code 重新生成。
 *
 * 软删除标记：
 * - deleted_at：删除时间；活动记录为 null。
 * - deleted_by_cascade：触发级联删除的任务 ID。
 */

import {
    STORE_NAMES,
    runTransaction,
    getRecord,
    getAllRecords,
    putRecord,
    nextCounter
} from './db.js';

const TASK_STATUSES = Object.freeze(['未开始', '进行中', '已完成']);

const TASK_EDITABLE_FIELDS = Object.freeze([
    'task_name',
    'project_id',
    'status',
    'planned_start_date',
    'planned_end_date',
    'default_observers',
    'default_identifiers',
    'default_recorder',
    'remark',
    'field_config',
    'sort_order'
]);

const TRANSECT_COPY_FIELDS = Object.freeze([
    'transect_code',
    'transect_name',
    'remark',
    'sort_order',
    'field_config'
]);

function nowIso() {
    return new Date().toISOString();
}

function createId() {
    if (!globalThis.crypto?.randomUUID) {
        throw new Error('当前浏览器不支持安全 UUID 生成，无法创建调查任务。');
    }
    return globalThis.crypto.randomUUID();
}

function cloneValue(value) {
    if (value === undefined) return undefined;
    return structuredClone(value);
}

function isActive(record) {
    return Boolean(record && !record.deleted_at);
}

function requiredText(value, label) {
    const result = String(value ?? '').trim();
    if (!result) throw new Error(`${label}不能为空。`);
    return result;
}

function normalizeDate(value, label) {
    if (value === undefined || value === null || value === '') return null;
    const result = String(value).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(result)) {
        throw new Error(`${label}必须使用 YYYY-MM-DD 格式。`);
    }
    // 使用日历规则校验，不依赖浏览器本地时区。
    // 避免 UTC+ 时区在本地午夜转换为前一天，导致合法日期被误判。
    const [year, month, day] = result.split('-').map(Number);
    const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    const daysInMonth = [
        31, leapYear ? 29 : 28, 31, 30, 31, 30,
        31, 31, 30, 31, 30, 31
    ];

    if (
        month < 1 || month > 12 ||
        day < 1 || day > daysInMonth[month - 1]
    ) {
        throw new Error(`${label}不是有效日期。`);
    }
    return result;
}

function validateDateRange(start, end) {
    if (start && end && end < start) {
        throw new Error('计划结束日期不能早于计划开始日期。');
    }
}

function normalizeStatus(status) {
    const value = status ?? '未开始';
    if (!TASK_STATUSES.includes(value)) {
        throw new Error('任务状态只能是：未开始、进行中或已完成。');
    }
    return value;
}

async function validateProject(projectId) {
    if (projectId === null || projectId === undefined || projectId === '') return null;

    const project = await getRecord(STORE_NAMES.projects, projectId);
    if (!isActive(project)) {
        throw new Error('所选项目不存在或已删除，不能关联调查任务。');
    }
    return projectId;
}

function makeTaskRecord(input, timestamp, taskId = createId()) {
    const start = normalizeDate(input.planned_start_date, '计划开始日期');
    const end = normalizeDate(input.planned_end_date, '计划结束日期');
    validateDateRange(start, end);

    return {
        task_id: taskId,
        project_id: input.project_id ?? null,
        task_name: requiredText(input.task_name, '任务名称'),
        status: normalizeStatus(input.status),
        planned_start_date: start,
        planned_end_date: end,
        default_observers: cloneValue(input.default_observers ?? []),
        default_identifiers: cloneValue(input.default_identifiers ?? []),
        default_recorder: String(input.default_recorder ?? '').trim(),
        remark: String(input.remark ?? '').trim(),
        field_config: cloneValue(input.field_config ?? null),
        sort_order: Number.isFinite(input.sort_order) ? input.sort_order : 0,
        created_at: timestamp,
        updated_at: timestamp,
        deleted_at: null
    };
}

/** 新建调查任务。project_id 可为空，表示独立任务。 */
async function createTask(input = {}) {
    const projectId = input.project_id === '' ? null : (input.project_id ?? null);
    const timestamp = nowIso();
    const task = makeTaskRecord({ ...input, project_id: projectId }, timestamp);

    return runTransaction(
        [STORE_NAMES.tasks, STORE_NAMES.projects],
        'readwrite',
        transaction => {
            const taskStore = transaction.objectStore(STORE_NAMES.tasks);

            if (!projectId) {
                taskStore.add(task);
                return task;
            }

            const projectStore = transaction.objectStore(STORE_NAMES.projects);
            const projectRequest = projectStore.get(projectId);

            return new Promise(resolve => {
                projectRequest.onsuccess = () => {
                    if (!isActive(projectRequest.result)) {
                        try { transaction.abort(); } catch (_) {}
                        return;
                    }
                    taskStore.add(task);
                    resolve(task);
                };
            });
        }
    );
}

/** 读取单个任务。 */
async function getTask(taskId) {
    return getRecord(STORE_NAMES.tasks, taskId);
}

/** 查询任务列表；可按项目筛选，默认不显示已删除任务。 */
async function listTasks(options = {}) {
    const { project_id, includeDeleted = false } = options;
    const tasks = await getAllRecords(STORE_NAMES.tasks);

    return tasks
        .filter(task => includeDeleted || isActive(task))
        .filter(task => project_id === undefined || task.project_id === project_id)
        .sort((a, b) => {
            const order = (a.sort_order ?? 0) - (b.sort_order ?? 0);
            return order || String(b.updated_at || '').localeCompare(String(a.updated_at || ''));
        });
}

/** 修改任务基础信息；状态只按用户传入值修改，不自动推导。 */
async function updateTask(taskId, changes = {}) {
    const timestamp = nowIso();

    return runTransaction(
        [STORE_NAMES.tasks, STORE_NAMES.projects],
        'readwrite',
        transaction => {
            const taskStore = transaction.objectStore(STORE_NAMES.tasks);
            const projectStore = transaction.objectStore(STORE_NAMES.projects);
            const taskRequest = taskStore.get(taskId);

            return new Promise((resolve, reject) => {
                const fail = error => {
                    if (error) reject(error);
                    try { transaction.abort(); } catch (_) {}
                };

                taskRequest.onsuccess = () => {
                    const latest = taskRequest.result;
                    if (!isActive(latest)) {
                        resolve(false);
                        return;
                    }

                    // 只把本次提交的字段补丁合并到事务内读取的最新记录。
                    const updated = { ...latest };
                    for (const field of TASK_EDITABLE_FIELDS) {
                        if (Object.prototype.hasOwnProperty.call(changes, field)) {
                            updated[field] = cloneValue(changes[field]);
                        }
                    }

                    try {
                        updated.project_id =
                            updated.project_id === null ||
                            updated.project_id === undefined ||
                            updated.project_id === ''
                                ? null
                                : updated.project_id;
                        updated.task_name = requiredText(updated.task_name, '任务名称');
                        updated.status = normalizeStatus(updated.status);
                        updated.planned_start_date =
                            normalizeDate(updated.planned_start_date, '计划开始日期');
                        updated.planned_end_date =
                            normalizeDate(updated.planned_end_date, '计划结束日期');
                        validateDateRange(
                            updated.planned_start_date,
                            updated.planned_end_date
                        );
                        updated.default_observers =
                            cloneValue(updated.default_observers ?? []);
                        updated.default_identifiers =
                            cloneValue(updated.default_identifiers ?? []);
                        updated.default_recorder =
                            String(updated.default_recorder ?? '').trim();
                        updated.remark = String(updated.remark ?? '').trim();
                        updated.updated_at = timestamp;
                    } catch (error) {
                        fail(error);
                        return;
                    }

                    const saveTask = () => {
                        taskStore.put(updated);
                        resolve(updated);
                    };

                    if (!updated.project_id) {
                        saveTask();
                        return;
                    }

                    const projectRequest = projectStore.get(updated.project_id);
                    projectRequest.onsuccess = () => {
                        if (!isActive(projectRequest.result)) {
                            fail(new Error('所选项目不存在或已删除，不能关联调查任务。'));
                            return;
                        }
                        saveTask();
                    };
                };
            });
        }
    );
}

/**
 * 复制调查任务。
 * options.project_id 可明确指定新项目；传 null 表示复制为独立任务；
 * 不传该属性时沿用源任务所属项目。
 */
async function copyTask(sourceTaskId, options = {}) {
    const timestamp = nowIso();
    const storeNames = [
        STORE_NAMES.projects,
        STORE_NAMES.tasks,
        STORE_NAMES.transects,
        STORE_NAMES.counters
    ];

    return runTransaction(storeNames, 'readwrite', transaction => {
        const projectStore = transaction.objectStore(STORE_NAMES.projects);
        const taskStore = transaction.objectStore(STORE_NAMES.tasks);
        const transectStore = transaction.objectStore(STORE_NAMES.transects);
        const counterStore = transaction.objectStore(STORE_NAMES.counters);

        const sourceRequest = taskStore.get(sourceTaskId);
        const transectsRequest = transectStore.getAll();

        return new Promise((resolve, reject) => {
            let source;
            let allTransects;
            let sourceLoaded = false;
            let transectsLoaded = false;

            const finish = () => {
                if (!sourceLoaded || !transectsLoaded) return;
                if (!isActive(source)) {
                    reject(new Error('源调查任务不存在或已删除，无法复制。'));
                    return;
                }

                const targetProjectId = Object.prototype.hasOwnProperty.call(options, 'project_id')
                    ? options.project_id
                    : source.project_id;
                const createCopy = () => {
                    const sourceTransects = allTransects
                        .filter(item => item.task_id === sourceTaskId && isActive(item))
                        .sort((a, b) =>
                            (a.sort_order ?? 0) - (b.sort_order ?? 0)
                        );

                    const newTask = makeTaskRecord({
                        ...source,
                        project_id: targetProjectId === '' || targetProjectId === null || targetProjectId === undefined
                            ? null
                            : targetProjectId,
                        task_name: options.task_name ?? `${source.task_name}（副本）`,
                        status: '未开始',
                        planned_start_date: source.planned_start_date ?? null,
                        planned_end_date: source.planned_end_date ?? null,
                        default_observers: source.default_observers ?? [],
                        default_identifiers: source.default_identifiers ?? [],
                        default_recorder: source.default_recorder ?? '',
                        remark: source.remark ?? '',
                        field_config: source.field_config ?? null,
                        sort_order: source.sort_order ?? 0
                    }, timestamp);

                    const counterRequest = counterStore.get('transect_system_code');
                    counterRequest.onsuccess = () => {
                        let sequence = counterRequest.result?.value ?? 0;
                        const newTransects = [];

                        for (const sourceTransect of sourceTransects) {
                            let systemCode;
                            do {
                                sequence += 1;
                                systemCode = `T${String(sequence).padStart(4, '0')}`;
                            } while (allTransects.some(item => item.system_code === systemCode));

                            const transect = {
                                transect_record_id: createId(),
                                task_id: newTask.task_id,
                                system_code: systemCode,
                                created_at: timestamp,
                                updated_at: timestamp,
                                deleted_at: null
                            };

                            for (const field of TRANSECT_COPY_FIELDS) {
                                if (Object.prototype.hasOwnProperty.call(sourceTransect, field)) {
                                    transect[field] = cloneValue(sourceTransect[field]);
                                }
                            }
                            newTransects.push(transect);
                        }

                        taskStore.add(newTask);
                        for (const transect of newTransects) {
                            transectStore.add(transect);
                        }
                        if (newTransects.length > 0) {
                            counterStore.put({ key: 'transect_system_code', value: sequence });
                        }

                        resolve({ task: newTask, transects: newTransects });
                    };
                };

                if (targetProjectId === null || targetProjectId === undefined || targetProjectId === '') {
                    createCopy();
                    return;
                }

                const projectRequest = projectStore.get(targetProjectId);
                projectRequest.onsuccess = () => {
                    if (!isActive(projectRequest.result)) {
                        reject(new Error('目标项目不存在或已删除，无法复制调查任务。'));
                        return;
                    }
                    createCopy();
                };
            };

            sourceRequest.onsuccess = () => {
                source = sourceRequest.result;
                sourceLoaded = true;
                finish();
            };
            transectsRequest.onsuccess = () => {
                allTransects = transectsRequest.result || [];
                transectsLoaded = true;
                finish();
            };
        });
    });
}

/**
 * 软删除任务及其下属有效样线、场次、动物记录和草稿。
 * 项目级联删除已经标记的记录不会被重复标记或改变归属标记。
 */
async function softDeleteTask(taskId) {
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
        const taskStore = transaction.objectStore(STORE_NAMES.tasks);
        const taskRequest = taskStore.get(taskId);
        const requests = {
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

                const task = results.task;
                if (!isActive(task)) {
                    resolve(false);
                    return;
                }

                const transects = results.transects.filter(item =>
                    item.task_id === taskId && isActive(item)
                );
                const transectIds = new Set(transects.map(item => item.transect_record_id));
                const sessions = results.sessions.filter(item =>
                    transectIds.has(item.transect_record_id) && isActive(item)
                );
                const sessionIds = new Set(sessions.map(item => item.session_id));
                const animalRecords = results.animalRecords.filter(item =>
                    sessionIds.has(item.session_id) && isActive(item)
                );
                const drafts = results.drafts.filter(item =>
                    sessionIds.has(item.session_id) && isActive(item)
                );

                task.deleted_at = deletedAt;
                task.updated_at = deletedAt;
                taskStore.put(task);

                const groups = [
                    [STORE_NAMES.transects, transects],
                    [STORE_NAMES.sessions, sessions],
                    [STORE_NAMES.animalRecords, animalRecords],
                    [STORE_NAMES.drafts, drafts]
                ];

                let cascadedCount = 0;
                for (const [storeName, records] of groups) {
                    const store = transaction.objectStore(storeName);
                    for (const record of records) {
                        record.deleted_at = deletedAt;
                        record.deleted_by_cascade = taskId;
                        store.put(record);
                        cascadedCount += 1;
                    }
                }

                resolve({
                    task_id: taskId,
                    deleted_at: deletedAt,
                    cascaded_records: cascadedCount
                });
            };

            taskRequest.onsuccess = () => {
                results.task = taskRequest.result;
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

/** 恢复任务及本次由该任务级联删除的子记录。 */
async function restoreTask(taskId) {
    const storeNames = [
        STORE_NAMES.projects,
        STORE_NAMES.tasks,
        STORE_NAMES.transects,
        STORE_NAMES.sessions,
        STORE_NAMES.animalRecords,
        STORE_NAMES.drafts
    ];

    return runTransaction(storeNames, 'readwrite', transaction => {
        const taskStore = transaction.objectStore(STORE_NAMES.tasks);
        const taskRequest = taskStore.get(taskId);
        const requests = {
            transects: transaction.objectStore(STORE_NAMES.transects).getAll(),
            sessions: transaction.objectStore(STORE_NAMES.sessions).getAll(),
            animalRecords: transaction.objectStore(STORE_NAMES.animalRecords).getAll(),
            drafts: transaction.objectStore(STORE_NAMES.drafts).getAll()
        };

        return new Promise(resolve => {
            const results = {};
            let remaining = Object.keys(requests).length + 1;
            let finished = false;

            const restoreTaskRecords = () => {
                const task = results.task;
                const transects = results.transects.filter(record =>
                    record.deleted_by_cascade === taskId &&
                    record.task_id === taskId
                );
                const transectIds = new Set(
                    transects.map(record => record.transect_record_id)
                );

                const sessions = results.sessions.filter(record =>
                    record.deleted_by_cascade === taskId &&
                    transectIds.has(record.transect_record_id)
                );
                const sessionIds = new Set(sessions.map(record => record.session_id));

                const animalRecords = results.animalRecords.filter(record =>
                    record.deleted_by_cascade === taskId &&
                    sessionIds.has(record.session_id)
                );
                const drafts = results.drafts.filter(record =>
                    record.deleted_by_cascade === taskId &&
                    sessionIds.has(record.session_id)
                );

                task.deleted_at = null;
                task.updated_at = nowIso();
                taskStore.put(task);

                const groups = [
                    [STORE_NAMES.transects, transects],
                    [STORE_NAMES.sessions, sessions],
                    [STORE_NAMES.animalRecords, animalRecords],
                    [STORE_NAMES.drafts, drafts]
                ];

                let restoredCount = 0;
                for (const [storeName, records] of groups) {
                    const store = transaction.objectStore(storeName);
                    for (const record of records) {
                        if (record.deleted_by_cascade !== taskId) continue;
                        record.deleted_at = null;
                        delete record.deleted_by_cascade;
                        store.put(record);
                        restoredCount += 1;
                    }
                }

                resolve({ task_id: taskId, restored_records: restoredCount });
            };

            const completeOne = () => {
                remaining -= 1;
                if (remaining !== 0 || finished) return;
                finished = true;

                const task = results.task;
                if (!task?.deleted_at) {
                    resolve(false);
                    return;
                }

                if (task.project_id) {
                    const projectRequest = transaction.objectStore(STORE_NAMES.projects)
                        .get(task.project_id);
                    projectRequest.onsuccess = () => {
                        if (!isActive(projectRequest.result)) {
                            resolve(false);
                            return;
                        }
                        restoreTaskRecords();
                    };
                    return;
                }

                restoreTaskRecords();
            };

            taskRequest.onsuccess = () => {
                results.task = taskRequest.result;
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
    TASK_STATUSES,
    createTask,
    getTask,
    listTasks,
    updateTask,
    copyTask,
    softDeleteTask,
    restoreTask
};
