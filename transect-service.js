/**
 * EcoSurvey V2 - 样线业务服务
 *
 * 负责样线新增、读取、查询、修改归属、排序、复制、软删除和恢复。
 *
 * 样线编号 transect_code 是用户填写的业务编号；
 * system_code 是系统生成的永久识别码，两者相互独立。
 *
 * system_code 格式：T0001、T0002……
 * 使用全局原子计数器生成，并检查唯一索引占用情况。
 *
 * 任务内样线业务编号仅要求在同一任务内唯一；
 * 独立样线之间唯一；独立样线与任务内样线允许同号。
 *
 * 删除样线时级联软删除其场次、动物记录和草稿。
 * deleted_by_cascade 保存触发级联删除的样线 ID，
 * 只恢复本次样线删除实际标记的子记录。
 */

import {
    STORE_NAMES,
    runTransaction,
    getRecord,
    getAllRecords,
    putRecord,
    nextCounter
} from './db.js';

const TRANSECT_EDITABLE_FIELDS = Object.freeze([
    'transect_code',
    'transect_name',
    'remark',
    'task_id',
    'transect_group_id',
    'sort_order',
    'field_config'
]);

const SESSION_COPY_FIELDS = Object.freeze([
    'observers',
    'identifiers',
    'recorder',
    'weather',
    'air_temperature',
    'water_temperature',
    'humidity',
    'ph',
    'main_habitat',
    'disturbance_type',
    'disturbance_level',
    'remark'
]);

function nowIso() {
    return new Date().toISOString();
}

function createId() {
    if (!globalThis.crypto?.randomUUID) {
        throw new Error('当前浏览器不支持安全 UUID 生成，无法创建样线。');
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

function normalizeOptionalText(value) {
    return String(value ?? '').trim();
}


function hasTransectCodeConflict(records, code, taskId, excludeTransectId = null) {
    return records.some(item => {
        if (!isActive(item)) return false;
        if (item.transect_record_id === excludeTransectId) return false;
        if (item.transect_code !== code) return false;

        const sameScope = taskId
            ? item.task_id === taskId
            : !item.task_id;

        return sameScope;
    });
}

async function validateTask(taskId) {
    if (taskId === null || taskId === undefined || taskId === '') return null;

    const task = await getRecord(STORE_NAMES.tasks, taskId);
    if (!isActive(task)) {
        throw new Error('所选调查任务不存在或已删除，不能归属该任务。');
    }
    return taskId;
}

/**
 * 业务编号作用域：
 * - 有 task_id：仅与同一任务下的样线比较；
 * - 无 task_id：与所有独立样线比较。
 * 同一条样线自身不参与冲突判断。
 */
async function ensureTransectCodeAvailable({
    transectCode,
    taskId = null,
    excludeTransectId = null
}) {
    const code = requiredText(transectCode, '样线编号');
    const allTransects = await getAllRecords(STORE_NAMES.transects);

    const conflict = allTransects.some(item => {
        if (!isActive(item)) return false;
        if (item.transect_record_id === excludeTransectId) return false;
        if (item.transect_code !== code) return false;

        const sameScope = taskId
            ? item.task_id === taskId
            : !item.task_id;

        return sameScope;
    });

    if (conflict) {
        throw new Error(
            taskId
                ? '该样线编号已在当前调查任务中使用。'
                : '该样线编号已被其他独立样线使用。'
        );
    }

    return code;
}

/** 生成全局唯一、永久稳定的系统样线识别码。 */
async function generateSystemCode() {
    while (true) {
        const sequence = await nextCounter('transect_system_code', 0);
        const systemCode = `T${String(sequence).padStart(4, '0')}`;

        const existing = (await getAllRecords(STORE_NAMES.transects))
            .some(item => item.system_code === systemCode);

        if (!existing) return systemCode;
    }
}

/**
 * 新增样线。
 * task_id 为空表示独立样线；transect_group_id 可用于归入独立样线组。
 * 创建任务下样线后，任务状态自动调整为“进行中”。
 */
async function createTransect(input = {}) {
    const taskId = await validateTask(input.task_id ?? null);
    const transectCode = await ensureTransectCodeAvailable({
        transectCode: input.transect_code,
        taskId
    });

    const timestamp = nowIso();
    const transect = {
        transect_record_id: createId(),
        system_code: await generateSystemCode(),
        task_id: taskId,
        transect_group_id: input.transect_group_id ?? null,
        transect_code: transectCode,
        transect_name: normalizeOptionalText(input.transect_name),
        remark: normalizeOptionalText(input.remark),
        sort_order: Number.isFinite(input.sort_order) ? input.sort_order : 0,
        field_config: cloneValue(input.field_config ?? null),
        created_at: timestamp,
        updated_at: timestamp,
        deleted_at: null
    };

    const storeNames = [
        STORE_NAMES.transects,
        STORE_NAMES.tasks,
        STORE_NAMES.projects
    ];

    await runTransaction(storeNames, 'readwrite', transaction => {
        const transectStore = transaction.objectStore(STORE_NAMES.transects);
        const taskStore = transaction.objectStore(STORE_NAMES.tasks);
        const projectStore = transaction.objectStore(STORE_NAMES.projects);
        const allRequest = transectStore.getAll();

        return new Promise((resolve, reject) => {
            let allTransects;
            let allLoaded = false;
            let parentLoaded = !taskId;
            let targetTask = null;
            let finished = false;

            const tryCreate = () => {
                if (finished || !allLoaded || !parentLoaded) return;

                if (input._source_transect_id) {
                    const source = allTransects.find(
                        item => item.transect_record_id === input._source_transect_id
                    );
                    if (!isActive(source)) {
                        finished = true;
                        try { transaction.abort(); } catch (_) {}
                        return;
                    }
                }

                if (hasTransectCodeConflict(allTransects, transectCode, taskId)) {
                    finished = true;
                    try { transaction.abort(); } catch (_) {}
                    return;
                }

                if (taskId) {
                    if (!isActive(targetTask)) {
                        finished = true;
                        try { transaction.abort(); } catch (_) {}
                        return;
                    }
                    if (input.field_config === undefined) {
                        transect.field_config = cloneValue(targetTask.field_config ?? null);
                    }
                    targetTask.status = '进行中';
                    targetTask.updated_at = timestamp;
                    taskStore.put(targetTask);
                }

                finished = true;
                transectStore.add(transect);
                resolve(transect);
            };

            allRequest.onsuccess = () => {
                allTransects = allRequest.result || [];
                allLoaded = true;
                tryCreate();
            };

            if (taskId) {
                const taskRequest = taskStore.get(taskId);
                taskRequest.onsuccess = () => {
                    targetTask = taskRequest.result;
                    if (!isActive(targetTask)) {
                        finished = true;
                        try { transaction.abort(); } catch (_) {}
                        return;
                    }

                    if (!targetTask.project_id) {
                        parentLoaded = true;
                        tryCreate();
                        return;
                    }

                    const projectRequest = projectStore.get(targetTask.project_id);
                    projectRequest.onsuccess = () => {
                        if (!isActive(projectRequest.result)) {
                            finished = true;
                            try { transaction.abort(); } catch (_) {}
                            return;
                        }
                        parentLoaded = true;
                        tryCreate();
                    };
                };
            }
        });
    });

    return transect;
}

/** 读取单条样线。 */
async function getTransect(transectRecordId) {
    return getRecord(STORE_NAMES.transects, transectRecordId);
}

/** 查询样线；可按任务或独立样线组筛选。 */
async function listTransects(options = {}) {
    const {
        task_id,
        transect_group_id,
        includeDeleted = false
    } = options;

    const transects = await getAllRecords(STORE_NAMES.transects);

    return transects
        .filter(item => includeDeleted || isActive(item))
        .filter(item => task_id === undefined || item.task_id === task_id)
        .filter(item =>
            transect_group_id === undefined ||
            item.transect_group_id === transect_group_id
        )
        .sort((a, b) =>
            (a.sort_order ?? 0) - (b.sort_order ?? 0) ||
            String(a.transect_code || '').localeCompare(String(b.transect_code || ''), 'zh-CN')
        );
}

/**
 * 修改样线基础信息或归属。
 * 修改 task_id 时保持 transect_record_id 和 system_code 不变。
 * 归属变化前检查目标任务内的业务编号冲突。
 */
async function updateTransect(transectRecordId, changes = {}) {
    const timestamp = nowIso();
    const storeNames = [
        STORE_NAMES.transects,
        STORE_NAMES.tasks,
        STORE_NAMES.projects
    ];

    return runTransaction(storeNames, 'readwrite', transaction => {
        const transectStore = transaction.objectStore(STORE_NAMES.transects);
        const taskStore = transaction.objectStore(STORE_NAMES.tasks);
        const projectStore = transaction.objectStore(STORE_NAMES.projects);
        const request = transectStore.get(transectRecordId);
        const allRequest = transectStore.getAll();

        return new Promise((resolve, reject) => {
            let latest;
            let allRecords;
            let latestLoaded = false;
            let allLoaded = false;
            let parentCheckStarted = false;

            const fail = error => {
                if (error) reject(error);
                try { transaction.abort(); } catch (_) {}
            };

            const tryUpdate = () => {
                if (!latestLoaded || !allLoaded) return;

                if (!isActive(latest)) {
                    resolve(false);
                    return;
                }

                // 基于事务内最新记录应用字段补丁，避免覆盖并发修改的其他字段。
                const updated = { ...latest };
                for (const field of TRANSECT_EDITABLE_FIELDS) {
                    if (Object.prototype.hasOwnProperty.call(changes, field)) {
                        updated[field] = cloneValue(changes[field]);
                    }
                }

                try {
                    updated.task_id =
                        updated.task_id === null ||
                        updated.task_id === undefined ||
                        updated.task_id === ''
                            ? null
                            : updated.task_id;
                    updated.transect_code = requiredText(
                        updated.transect_code,
                        '样线编号'
                    );
                    updated.transect_name = normalizeOptionalText(updated.transect_name);
                    updated.remark = normalizeOptionalText(updated.remark);
                    updated.sort_order = Number.isFinite(updated.sort_order)
                        ? updated.sort_order
                        : 0;
                    updated.updated_at = timestamp;
                } catch (error) {
                    fail(error);
                    return;
                }

                if (hasTransectCodeConflict(
                    allRecords,
                    updated.transect_code,
                    updated.task_id,
                    transectRecordId
                )) {
                    fail(new Error(
                        updated.task_id
                            ? '该样线编号已在当前调查任务中使用。'
                            : '该样线编号已被其他独立样线使用。'
                    ));
                    return;
                }

                const saveTransect = () => {
                    transectStore.put(updated);
                    resolve(updated);
                };

                if (!updated.task_id) {
                    saveTransect();
                    return;
                }

                if (parentCheckStarted) return;
                parentCheckStarted = true;

                const targetRequest = taskStore.get(updated.task_id);
                targetRequest.onsuccess = () => {
                    const targetTask = targetRequest.result;
                    if (!isActive(targetTask)) {
                        fail(new Error('所选调查任务不存在或已删除，不能归属该任务。'));
                        return;
                    }

                    const saveAfterProjectCheck = () => {
                        targetTask.status = '进行中';
                        targetTask.updated_at = timestamp;
                        taskStore.put(targetTask);
                        saveTransect();
                    };

                    if (!targetTask.project_id) {
                        saveAfterProjectCheck();
                        return;
                    }

                    const projectRequest = projectStore.get(targetTask.project_id);
                    projectRequest.onsuccess = () => {
                        if (!isActive(projectRequest.result)) {
                            fail(new Error('所属项目不存在或已删除，不能保存样线。'));
                            return;
                        }
                        saveAfterProjectCheck();
                    };
                };
            };

            request.onsuccess = () => {
                latest = request.result;
                latestLoaded = true;
                tryUpdate();
            };
            allRequest.onsuccess = () => {
                allRecords = allRequest.result || [];
                allLoaded = true;
                tryUpdate();
            };
        });
    });
}

/** 批量调整同一列表内的样线排序，sort_order 从 1 开始。 */
async function reorderTransects(orderedTransectIds = []) {
    if (!Array.isArray(orderedTransectIds)) {
        throw new Error('样线排序参数必须是数组。');
    }

    const ids = [...orderedTransectIds];
    if (new Set(ids).size !== ids.length) {
        throw new Error('样线排序列表中存在重复 ID。');
    }

    return runTransaction(STORE_NAMES.transects, 'readwrite', transaction => {
        const store = transaction.objectStore(STORE_NAMES.transects);
        const requests = ids.map(id => store.get(id));

        return new Promise((resolve, reject) => {
            const records = new Array(requests.length);
            let remaining = requests.length;

            if (remaining === 0) {
                resolve([]);
                return;
            }

            requests.forEach((request, index) => {
                request.onsuccess = () => {
                    const record = request.result;
                    if (!isActive(record)) {
                        reject(new Error(`样线不存在或已删除：${ids[index]}`));
                        transaction.abort();
                        return;
                    }

                    records[index] = record;
                    remaining -= 1;

                    if (remaining === 0) {
                        const timestamp = nowIso();
                        records.forEach((item, position) => {
                            item.sort_order = position + 1;
                            item.updated_at = timestamp;
                            store.put(item);
                        });
                        resolve(records);
                    }
                };
            });
        });
    });
}

/**
 * 复制样线基础信息。
 * 必须由用户重新提供新的业务编号；不复制场次、动物记录和草稿。
 * 可指定目标任务或独立样线组。
 */
async function copyTransect(sourceTransectId, options = {}) {
    const source = await getRecord(STORE_NAMES.transects, sourceTransectId);
    if (!isActive(source)) {
        throw new Error('源样线不存在或已删除，无法复制。');
    }

    const targetTaskId = Object.prototype.hasOwnProperty.call(options, 'task_id')
        ? options.task_id
        : source.task_id;

    const validTaskId = await validateTask(targetTaskId);
    const newCode = await ensureTransectCodeAvailable({
        transectCode: options.transect_code,
        taskId: validTaskId
    });

    return createTransect({
        task_id: validTaskId,
        transect_group_id: Object.prototype.hasOwnProperty.call(options, 'transect_group_id')
            ? options.transect_group_id
            : source.transect_group_id,
        transect_code: newCode,
        transect_name: Object.prototype.hasOwnProperty.call(options, 'transect_name')
            ? options.transect_name
            : source.transect_name,
        remark: Object.prototype.hasOwnProperty.call(options, 'remark')
            ? options.remark
            : source.remark,
        sort_order: Object.prototype.hasOwnProperty.call(options, 'sort_order')
            ? options.sort_order
            : source.sort_order,
        field_config: cloneValue(source.field_config),
        _source_transect_id: sourceTransectId
    });
}

/**
 * 获取新场次可沿用的人员和环境信息。
 * 优先使用 source_session_id；未指定时取来源样线最近的有效场次。
 * 仅返回允许复制的人员、环境字段，不复制日期、编号、记录或草稿。
 */
async function getSuggestedSessionData(options = {}) {
    let sourceSession = null;

    if (options.source_session_id) {
        sourceSession = await getRecord(STORE_NAMES.sessions, options.source_session_id);
        if (!isActive(sourceSession)) {
            throw new Error('指定的来源场次不存在或已删除。');
        }
    } else if (options.source_transect_id) {
        const sessions = (await getAllRecords(STORE_NAMES.sessions))
            .filter(item =>
                item.transect_record_id === options.source_transect_id &&
                isActive(item)
            )
            .sort((a, b) =>
                String(b.survey_date || '').localeCompare(String(a.survey_date || '')) ||
                String(b.updated_at || '').localeCompare(String(a.updated_at || ''))
            );
        sourceSession = sessions[0] ?? null;
    } else if (options.task_id !== undefined) {
        const transectIds = new Set(
            (await listTransects({ task_id: options.task_id }))
                .map(item => item.transect_record_id)
        );
        const sessions = (await getAllRecords(STORE_NAMES.sessions))
            .filter(item => transectIds.has(item.transect_record_id) && isActive(item))
            .sort((a, b) =>
                String(b.survey_date || '').localeCompare(String(a.survey_date || '')) ||
                String(b.updated_at || '').localeCompare(String(a.updated_at || ''))
            );
        sourceSession = sessions[0] ?? null;
    }

    if (!sourceSession) return null;

    const suggested = {};
    for (const field of SESSION_COPY_FIELDS) {
        if (Object.prototype.hasOwnProperty.call(sourceSession, field)) {
            suggested[field] = cloneValue(sourceSession[field]);
        }
    }

    return suggested;
}

/**
 * 软删除样线及其下属有效场次、动物记录和草稿。
 * 所有操作在同一事务中完成。
 */
async function softDeleteTransect(transectRecordId) {
    const deletedAt = nowIso();
    const storeNames = [
        STORE_NAMES.transects,
        STORE_NAMES.sessions,
        STORE_NAMES.animalRecords,
        STORE_NAMES.drafts
    ];

    return runTransaction(storeNames, 'readwrite', transaction => {
        const transectStore = transaction.objectStore(STORE_NAMES.transects);
        const transectRequest = transectStore.get(transectRecordId);
        const requests = {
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

                const transect = results.transect;
                if (!isActive(transect)) {
                    resolve(false);
                    return;
                }

                const sessions = results.sessions.filter(item =>
                    item.transect_record_id === transectRecordId && isActive(item)
                );
                const sessionIds = new Set(sessions.map(item => item.session_id));
                const animalRecords = results.animalRecords.filter(item =>
                    sessionIds.has(item.session_id) && isActive(item)
                );
                const drafts = results.drafts.filter(item =>
                    sessionIds.has(item.session_id) && isActive(item)
                );

                transect.deleted_at = deletedAt;
                transect.updated_at = deletedAt;
                transectStore.put(transect);

                const groups = [
                    [STORE_NAMES.sessions, sessions],
                    [STORE_NAMES.animalRecords, animalRecords],
                    [STORE_NAMES.drafts, drafts]
                ];

                let cascadedCount = 0;
                for (const [storeName, records] of groups) {
                    const store = transaction.objectStore(storeName);
                    for (const record of records) {
                        record.deleted_at = deletedAt;
                        record.deleted_by_cascade = transectRecordId;
                        store.put(record);
                        cascadedCount += 1;
                    }
                }

                resolve({
                    transect_record_id: transectRecordId,
                    deleted_at: deletedAt,
                    cascaded_records: cascadedCount
                });
            };

            transectRequest.onsuccess = () => {
                results.transect = transectRequest.result;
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

/** 恢复样线及本次样线删除级联标记的场次、记录和草稿。 */
async function restoreTransect(transectRecordId) {
    const storeNames = [
        STORE_NAMES.projects,
        STORE_NAMES.tasks,
        STORE_NAMES.transects,
        STORE_NAMES.sessions,
        STORE_NAMES.animalRecords,
        STORE_NAMES.drafts
    ];

    return runTransaction(storeNames, 'readwrite', transaction => {
        const transectStore = transaction.objectStore(STORE_NAMES.transects);
        const transectRequest = transectStore.get(transectRecordId);
        const requests = {
            sessions: transaction.objectStore(STORE_NAMES.sessions).getAll(),
            animalRecords: transaction.objectStore(STORE_NAMES.animalRecords).getAll(),
            drafts: transaction.objectStore(STORE_NAMES.drafts).getAll()
        };

        return new Promise(resolve => {
            const results = {};
            let remaining = Object.keys(requests).length + 1;
            let finished = false;

            const restoreChildren = transect => {
                const sessions = results.sessions.filter(record =>
                    record.deleted_by_cascade === transectRecordId &&
                    record.transect_record_id === transectRecordId
                );
                const sessionIds = new Set(sessions.map(record => record.session_id));

                const animalRecords = results.animalRecords.filter(record =>
                    record.deleted_by_cascade === transectRecordId &&
                    sessionIds.has(record.session_id)
                );
                const drafts = results.drafts.filter(record =>
                    record.deleted_by_cascade === transectRecordId &&
                    sessionIds.has(record.session_id)
                );

                transect.deleted_at = null;
                transect.updated_at = nowIso();
                transectStore.put(transect);

                const groups = [
                    [STORE_NAMES.sessions, sessions],
                    [STORE_NAMES.animalRecords, animalRecords],
                    [STORE_NAMES.drafts, drafts]
                ];
                let restoredCount = 0;

                for (const [storeName, records] of groups) {
                    const store = transaction.objectStore(storeName);
                    for (const record of records) {
                        if (record.deleted_by_cascade !== transectRecordId) continue;
                        record.deleted_at = null;
                        delete record.deleted_by_cascade;
                        store.put(record);
                        restoredCount += 1;
                    }
                }

                resolve({
                    transect_record_id: transectRecordId,
                    restored_records: restoredCount
                });
            };

            const checkParentTask = transect => {
                if (!transect.task_id) {
                    restoreChildren(transect);
                    return;
                }

                const taskRequest = transaction.objectStore(STORE_NAMES.tasks)
                    .get(transect.task_id);
                taskRequest.onsuccess = () => {
                    const task = taskRequest.result;
                    if (!isActive(task)) {
                        resolve(false);
                        return;
                    }

                    if (!task.project_id) {
                        restoreChildren(transect);
                        return;
                    }

                    const projectRequest = transaction.objectStore(STORE_NAMES.projects)
                        .get(task.project_id);
                    projectRequest.onsuccess = () => {
                        if (!isActive(projectRequest.result)) {
                            resolve(false);
                            return;
                        }
                        restoreChildren(transect);
                    };
                };
            };

            const completeOne = () => {
                remaining -= 1;
                if (remaining !== 0 || finished) return;
                finished = true;

                const transect = results.transect;
                if (!transect?.deleted_at) {
                    resolve(false);
                    return;
                }
                checkParentTask(transect);
            };

            transectRequest.onsuccess = () => {
                results.transect = transectRequest.result;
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
    createTransect,
    getTransect,
    listTransects,
    updateTransect,
    reorderTransects,
    copyTransect,
    getSuggestedSessionData,
    softDeleteTransect,
    restoreTransect
};
