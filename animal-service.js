/**
 * EcoSurvey V2 - 动物记录业务服务
 *
 * 每条动物记录必须归属一个有效调查场次。
 * 一条记录对应一个调查对象，不进行物种自动识别或名称标准化。
 *
 * 事件编号格式：YYMMDD-TXXXX-SXX-EXXX
 * - YYMMDD：所属场次调查日期
 * - TXXXX：所属场次保存的样线系统识别码
 * - SXX：所属场次编号
 * - EXXX：当前场次内递增的事件序号
 *
 * event_id 永久保留。删除记录或移动记录后，旧编号不回收。
 * 移动到其他场次时，保留 record_id，重新分配 event_id。
 */

import {
    STORE_NAMES,
    runTransaction,
    getRecord,
    getAllRecords,
    reserveEventId
} from './db.js';
import { nextCounter } from './db.js';

const ANIMAL_GROUPS = Object.freeze([
    '鸟类',
    '哺乳类',
    '爬行类',
    '两栖类'
]);

const COUNT_FIELDS = Object.freeze([
    'total_count',
    'male_count',
    'female_count',
    'adult_count',
    'subadult_count',
    'juvenile_count',
    'tadpole_count',
    'egg_count'
]);

const ANIMAL_EDITABLE_FIELDS = Object.freeze([
    'session_id',
    'animal_group',
    'subject',
    ...COUNT_FIELDS,
    'perpendicular_distance_m',
    'local_habitat',
    'behavior_type',
    'evidence_type',
    'remark'
]);

function nowIso() {
    return new Date().toISOString();
}

function createId() {
    if (!globalThis.crypto?.randomUUID) {
        throw new Error('当前浏览器不支持安全 UUID 生成，无法创建动物记录。');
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

function normalizeOptionalCount(value, label) {
    if (value === undefined || value === null || value === '') return null;

    const number = Number(value);
    if (!Number.isInteger(number) || number < 0) {
        throw new Error(`${label}必须为非负整数。`);
    }
    return number;
}

function normalizeOptionalDistance(value, label) {
    if (value === undefined || value === null || value === '') return null;

    const number = Number(value);
    if (
        !Number.isFinite(number) ||
        number < 0 ||
        Math.abs(number * 10 - Math.round(number * 10)) > 1e-8
    ) {
        throw new Error(`${label}必须为非负数，最多保留一位小数。`);
    }
    return Math.round(number * 10) / 10;
}

function normalizeStringArray(value, label) {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value)) {
        throw new Error(`${label}必须为数组。`);
    }

    return [...new Set(
        value.map(item => String(item ?? '').trim()).filter(Boolean)
    )];
}

function normalizeAnimalGroup(value) {
    const group = requiredText(value, '动物类群');
    if (!ANIMAL_GROUPS.includes(group)) {
        throw new Error('动物类群只能选择：鸟类、哺乳类、爬行类或两栖类。');
    }
    return group;
}

/**
 * 数量校验：
 * 1. 性别数量之和不超过总数（相关字段均填写时）。
 * 2. 年龄数量之和不超过总数（相关字段均填写时）。
 * 3. total_count 为空时不进行分类数量比较。
 * 4. 蝌蚪数和卵数不参与年龄数量之和。
 * 5. 性别、年龄分别校验，分类数量不要求等于总数。
 */
function validateCounts(record) {
    const total = record.total_count;

    if (total === null || total === undefined) return;

    // 只汇总实际填写的分类数量；未填写项不影响校验。
    const sexTotal = [record.male_count, record.female_count]
        .filter(value => value !== null && value !== undefined)
        .reduce((sum, value) => sum + value, 0);
    if (sexTotal > total) {
        throw new Error('雄性数量与雌性数量之和不能超过个体总数。');
    }

    // 年龄分类仅统计成体、亚成体和幼体；蝌蚪、卵不参与此项校验。
    const ageTotal = [
        record.adult_count,
        record.subadult_count,
        record.juvenile_count
    ]
        .filter(value => value !== null && value !== undefined)
        .reduce((sum, value) => sum + value, 0);
    if (ageTotal > total) {
        throw new Error('成体、亚成体和幼体数量之和不能超过个体总数。');
    }
}

async function validateSession(sessionId) {
    if (!sessionId) {
        throw new Error('动物记录必须归属一个调查场次。');
    }

    const session = await getRecord(STORE_NAMES.sessions, sessionId);
    if (!isActive(session)) {
        throw new Error('所选调查场次不存在或已删除，不能保存动物记录。');
    }

    if (
        !session.survey_date ||
        !session.system_code_snapshot ||
        !session.session_number
    ) {
        throw new Error('调查场次缺少日期、样线系统识别码或场次编号，无法生成事件编号。');
    }

    return session;
}

function makeEventId(session, sequence) {
    const datePart = String(session.survey_date).replaceAll('-', '').slice(2);
    const systemCode = requiredText(session.system_code_snapshot, '样线系统识别码');
    const sessionNumber = requiredText(session.session_number, '场次编号');

    return `${datePart}-${systemCode}-${sessionNumber}-E${String(sequence).padStart(3, '0')}`;
}

/** 为指定场次分配一个新事件编号，并永久保留。 */
async function allocateEventId(session, recordId = null) {
    const counterKey = `event_number:${session.session_id}`;
    const sequence = await nextCounter(counterKey, 0);
    const eventId = makeEventId(session, sequence);

    await reserveEventId(eventId, recordId);
    return eventId;
}

function normalizeAnimalRecord(input, sessionId) {
    const record = {
        session_id: sessionId,
        record_type: 'animal_event',
        animal_group: normalizeAnimalGroup(input.animal_group),
        subject: normalizeOptionalText(input.subject),
        total_count: normalizeOptionalCount(input.total_count, '个体总数'),
        male_count: normalizeOptionalCount(input.male_count, '雄性数量'),
        female_count: normalizeOptionalCount(input.female_count, '雌性数量'),
        adult_count: normalizeOptionalCount(input.adult_count, '成体数量'),
        subadult_count: normalizeOptionalCount(input.subadult_count, '亚成体数量'),
        juvenile_count: normalizeOptionalCount(input.juvenile_count, '幼体数量'),
        tadpole_count: normalizeOptionalCount(input.tadpole_count, '蝌蚪数量'),
        egg_count: normalizeOptionalCount(input.egg_count, '卵数量'),
        perpendicular_distance_m: normalizeOptionalDistance(
            input.perpendicular_distance_m,
            '垂直距离'
        ),
        local_habitat: normalizeOptionalText(input.local_habitat),
        behavior_type: normalizeStringArray(input.behavior_type, '行为类型'),
        evidence_type: normalizeStringArray(
            input.evidence_type === undefined ? ['目击'] : input.evidence_type,
            '证据类型'
        ),
        remark: normalizeOptionalText(input.remark)
    };

    validateCounts(record);
    return record;
}

/** 新增动物调查事件。 */
async function createAnimalRecord(input = {}) {
    if (!input.session_id) {
        throw new Error('动物记录必须归属一个调查场次。');
    }

    const normalized = normalizeAnimalRecord(input, input.session_id);
    const recordId = createId();
    const timestamp = nowIso();
    const counterKey = `event_number:${input.session_id}`;

    const storeNames = [
        STORE_NAMES.sessions,
        STORE_NAMES.transects,
        STORE_NAMES.tasks,
        STORE_NAMES.projects,
        STORE_NAMES.counters,
        STORE_NAMES.reservedEventIds,
        STORE_NAMES.animalRecords
    ];

    const record = {
        record_id: recordId,
        event_id: null,
        ...normalized,
        created_at: timestamp,
        updated_at: timestamp,
        deleted_at: null
    };

    return runTransaction(storeNames, 'readwrite', transaction => {
        const sessionStore = transaction.objectStore(STORE_NAMES.sessions);
        const transectStore = transaction.objectStore(STORE_NAMES.transects);
        const taskStore = transaction.objectStore(STORE_NAMES.tasks);
        const projectStore = transaction.objectStore(STORE_NAMES.projects);
        const counterStore = transaction.objectStore(STORE_NAMES.counters);
        const reservationStore = transaction.objectStore(STORE_NAMES.reservedEventIds);
        const animalStore = transaction.objectStore(STORE_NAMES.animalRecords);

        const sessionRequest = sessionStore.get(input.session_id);

        sessionRequest.onsuccess = () => {
            const session = sessionRequest.result;
            if (
                !isActive(session) ||
                !session.survey_date ||
                !session.system_code_snapshot ||
                !session.session_number
            ) {
                transaction.abort();
                return;
            }

            const transectRequest = transectStore.get(session.transect_record_id);
            transectRequest.onsuccess = () => {
                const transect = transectRequest.result;
                if (!isActive(transect)) {
                    transaction.abort();
                    return;
                }

                const createRecord = () => {
                    const counterRequest = counterStore.get(counterKey);
                    counterRequest.onsuccess = () => {
                        const sequence = (counterRequest.result?.value ?? 0) + 1;
                        const eventId = makeEventId(session, sequence);
                        record.event_id = eventId;

                        reservationStore.add({
                            event_id: eventId,
                            record_id: recordId,
                            reserved_at: timestamp
                        });
                        counterStore.put({ key: counterKey, value: sequence });
                        animalStore.add(record);
                    };
                };

                if (!transect.task_id) {
                    createRecord();
                    return;
                }

                const taskRequest = taskStore.get(transect.task_id);
                taskRequest.onsuccess = () => {
                    const task = taskRequest.result;
                    if (!isActive(task)) {
                        transaction.abort();
                        return;
                    }

                    if (!task.project_id) {
                        createRecord();
                        return;
                    }

                    const projectRequest = projectStore.get(task.project_id);
                    projectRequest.onsuccess = () => {
                        if (!isActive(projectRequest.result)) {
                            transaction.abort();
                            return;
                        }
                        createRecord();
                    };
                };
            };
        };

        return record;
    });
}

/**
 * 将草稿原子转换为正式动物事件。
 * 正式事件创建、事件编号保留和草稿软删除在同一 IndexedDB 事务中完成。
 * 同一草稿只能成功转换一次；重复提交会因草稿已失效而停止。
 */
async function convertDraftToAnimalRecord(draftId, input = {}) {
    const timestamp = nowIso();
    const recordId = createId();
    const storeNames = [
        STORE_NAMES.drafts,
        STORE_NAMES.sessions,
        STORE_NAMES.transects,
        STORE_NAMES.tasks,
        STORE_NAMES.projects,
        STORE_NAMES.counters,
        STORE_NAMES.reservedEventIds,
        STORE_NAMES.animalRecords
    ];

    return runTransaction(storeNames, 'readwrite', transaction => {
        const draftStore = transaction.objectStore(STORE_NAMES.drafts);
        const sessionStore = transaction.objectStore(STORE_NAMES.sessions);
        const transectStore = transaction.objectStore(STORE_NAMES.transects);
        const taskStore = transaction.objectStore(STORE_NAMES.tasks);
        const projectStore = transaction.objectStore(STORE_NAMES.projects);
        const counterStore = transaction.objectStore(STORE_NAMES.counters);
        const reservationStore = transaction.objectStore(STORE_NAMES.reservedEventIds);
        const animalStore = transaction.objectStore(STORE_NAMES.animalRecords);

        return new Promise(resolve => {
        const draftRequest = draftStore.get(draftId);
        draftRequest.onsuccess = () => {
            const draft = draftRequest.result;
            if (!isActive(draft)) {
                transaction.abort();
                return;
            }

            if (!draft.session_id || input.session_id !== draft.session_id) {
                transaction.abort();
                return;
            }

            let normalized;
            try {
                normalized = normalizeAnimalRecord(input, draft.session_id);
            } catch (error) {
                transaction.abort();
                return;
            }

            const sessionRequest = sessionStore.get(draft.session_id);
            sessionRequest.onsuccess = () => {
                const session = sessionRequest.result;
                if (
                    !isActive(session) ||
                    !session.survey_date ||
                    !session.system_code_snapshot ||
                    !session.session_number
                ) {
                    transaction.abort();
                    return;
                }

                const transectRequest = transectStore.get(session.transect_record_id);
                transectRequest.onsuccess = () => {
                    const transect = transectRequest.result;
                    if (!isActive(transect)) {
                        transaction.abort();
                        return;
                    }

                    const createRecord = () => {
                        const counterKey = `event_number:${session.session_id}`;
                        const counterRequest = counterStore.get(counterKey);
                        counterRequest.onsuccess = () => {
                            const sequence = (counterRequest.result?.value ?? 0) + 1;
                            const eventId = makeEventId(session, sequence);
                            const record = {
                                record_id: recordId,
                                event_id: eventId,
                                ...normalized,
                                created_at: timestamp,
                                updated_at: timestamp,
                                deleted_at: null
                            };

                            reservationStore.add({
                                event_id: eventId,
                                record_id: recordId,
                                reserved_at: timestamp
                            });
                            counterStore.put({ key: counterKey, value: sequence });
                            animalStore.add(record);

                            draft.deleted_at = timestamp;
                            draft.updated_at = timestamp;
                            draftStore.put(draft);
                            resolve(record);
                        };
                    };

                    if (!transect.task_id) {
                        createRecord();
                        return;
                    }

                    const taskRequest = taskStore.get(transect.task_id);
                    taskRequest.onsuccess = () => {
                        const task = taskRequest.result;
                        if (!isActive(task)) {
                            transaction.abort();
                            return;
                        }

                        if (!task.project_id) {
                            createRecord();
                            return;
                        }

                        const projectRequest = projectStore.get(task.project_id);
                        projectRequest.onsuccess = () => {
                            if (!isActive(projectRequest.result)) {
                                transaction.abort();
                                return;
                            }
                            createRecord();
                        };
                    };
                };
            };
        };
        });
    });
}

/** 读取单条动物记录。 */
async function getAnimalRecord(recordId) {
    return getRecord(STORE_NAMES.animalRecords, recordId);
}

/** 查询动物记录，可按场次、类群筛选。 */
async function listAnimalRecords(options = {}) {
    const {
        session_id,
        animal_group,
        includeDeleted = false
    } = options;

    const records = await getAllRecords(STORE_NAMES.animalRecords);

    return records
        .filter(item => includeDeleted || isActive(item))
        .filter(item => session_id === undefined || item.session_id === session_id)
        .filter(item => animal_group === undefined || item.animal_group === animal_group)
        .sort((a, b) =>
            String(a.event_id || '').localeCompare(String(b.event_id || ''))
        );
}

/**
 * 修改动物记录。
 * 修改字段不改变 record_id 和 event_id。
 * 更改所属场次时保留 record_id，但为新场次分配新事件编号。
 * animal_group 改变时不自动清除其他字段，仍执行数量校验。
 */
async function updateAnimalRecord(recordId, changes = {}) {
    const timestamp = nowIso();
    const storeNames = [
        STORE_NAMES.animalRecords,
        STORE_NAMES.sessions,
        STORE_NAMES.transects,
        STORE_NAMES.tasks,
        STORE_NAMES.projects,
        STORE_NAMES.counters,
        STORE_NAMES.reservedEventIds
    ];

    return runTransaction(storeNames, 'readwrite', transaction => {
        const recordStore = transaction.objectStore(STORE_NAMES.animalRecords);
        const sessionStore = transaction.objectStore(STORE_NAMES.sessions);
        const transectStore = transaction.objectStore(STORE_NAMES.transects);
        const taskStore = transaction.objectStore(STORE_NAMES.tasks);
        const projectStore = transaction.objectStore(STORE_NAMES.projects);
        const counterStore = transaction.objectStore(STORE_NAMES.counters);
        const reservationStore = transaction.objectStore(STORE_NAMES.reservedEventIds);
        const recordRequest = recordStore.get(recordId);

        return new Promise((resolve, reject) => {
            recordRequest.onsuccess = () => {
                const current = recordRequest.result;
                if (!isActive(current)) {
                    resolve(false);
                    return;
                }

                const merged = { ...current };
                for (const field of ANIMAL_EDITABLE_FIELDS) {
                    if (Object.prototype.hasOwnProperty.call(changes, field)) {
                        merged[field] = cloneValue(changes[field]);
                    }
                }

                if (!merged.session_id) {
                    reject(new Error('动物记录必须归属一个调查场次。'));
                    return;
                }

                const targetSessionRequest = sessionStore.get(merged.session_id);
                targetSessionRequest.onsuccess = () => {
                    const targetSession = targetSessionRequest.result;
                    if (!isActive(targetSession)) {
                        reject(new Error('所选调查场次不存在或已删除，不能保存动物记录。'));
                        return;
                    }
                    if (
                        !targetSession.survey_date ||
                        !targetSession.system_code_snapshot ||
                        !targetSession.session_number
                    ) {
                        reject(new Error('调查场次缺少日期、样线系统识别码或场次编号，无法生成事件编号。'));
                        return;
                    }

                    const transectRequest = transectStore.get(targetSession.transect_record_id);
                    transectRequest.onsuccess = () => {
                        const transect = transectRequest.result;
                        if (!isActive(transect)) {
                            reject(new Error('所属样线不存在或已删除，不能保存动物记录。'));
                            return;
                        }

                        const continueAfterParentChecks = () => {
                            let normalized;
                            try {
                                normalized = normalizeAnimalRecord(merged, targetSession.session_id);
                            } catch (error) {
                                reject(error);
                                return;
                            }

                            const sessionChanged = targetSession.session_id !== current.session_id;
                            const saveUpdatedRecord = eventId => {
                                const updated = {
                                    ...current,
                                    ...normalized,
                                    event_id: eventId,
                                    updated_at: timestamp
                                };
                                recordStore.put(updated);
                                resolve(updated);
                            };

                            if (!sessionChanged) {
                                saveUpdatedRecord(current.event_id);
                                return;
                            }

                            const counterKey = `event_number:${targetSession.session_id}`;
                            const counterRequest = counterStore.get(counterKey);
                            counterRequest.onsuccess = () => {
                                const sequence = (counterRequest.result?.value ?? 0) + 1;
                                let eventId;
                                try {
                                    eventId = makeEventId(targetSession, sequence);
                                } catch (error) {
                                    reject(error);
                                    return;
                                }
                                reservationStore.add({
                                    event_id: eventId,
                                    record_id: recordId,
                                    reserved_at: timestamp
                                });
                                counterStore.put({ key: counterKey, value: sequence });
                                saveUpdatedRecord(eventId);
                            };
                        };

                        if (!transect.task_id) {
                            continueAfterParentChecks();
                            return;
                        }

                        const taskRequest = taskStore.get(transect.task_id);
                        taskRequest.onsuccess = () => {
                            const task = taskRequest.result;
                            if (!isActive(task)) {
                                reject(new Error('所属任务不存在或已删除，不能保存动物记录。'));
                                return;
                            }
                            if (!task.project_id) {
                                continueAfterParentChecks();
                                return;
                            }

                            const projectRequest = projectStore.get(task.project_id);
                            projectRequest.onsuccess = () => {
                                if (!isActive(projectRequest.result)) {
                                    reject(new Error('所属项目不存在或已删除，不能保存动物记录。'));
                                    return;
                                }
                                continueAfterParentChecks();
                            };
                        };
                    };
                };
            };
        });
    });
}

/**
 * 重新分配某场次下全部有效动物记录的事件编号。
 * 供场次日期或所属样线变化后调用。
 * 原 event_id 已在 reservedEventIds 中保留，不会回收。
 */
async function reassignSessionEventIds(sessionId) {
    const storeNames = [
        STORE_NAMES.sessions,
        STORE_NAMES.counters,
        STORE_NAMES.reservedEventIds,
        STORE_NAMES.animalRecords
    ];
    const timestamp = nowIso();
    const counterKey = `event_number:${sessionId}`;

    return runTransaction(storeNames, 'readwrite', transaction => {
        const sessionStore = transaction.objectStore(STORE_NAMES.sessions);
        const counterStore = transaction.objectStore(STORE_NAMES.counters);
        const reservationStore = transaction.objectStore(STORE_NAMES.reservedEventIds);
        const recordStore = transaction.objectStore(STORE_NAMES.animalRecords);
        const sessionRequest = sessionStore.get(sessionId);
        const recordsRequest = recordStore.getAll();

        return new Promise((resolve, reject) => {
            let session;
            let records;
            let sessionLoaded = false;
            let recordsLoaded = false;

            const finish = () => {
                if (!sessionLoaded || !recordsLoaded) return;
                if (!isActive(session)) {
                    reject(new Error('调查场次不存在或已删除，不能重新分配事件编号。'));
                    return;
                }
                if (!session.survey_date || !session.system_code_snapshot || !session.session_number) {
                    reject(new Error('调查场次缺少日期、样线系统识别码或场次编号。'));
                    return;
                }

                const activeRecords = records
                    .filter(item => item.session_id === sessionId && isActive(item))
                    .sort((a, b) =>
                        String(a.created_at || '').localeCompare(String(b.created_at || '')) ||
                        String(a.record_id).localeCompare(String(b.record_id))
                    );

                const counterRequest = counterStore.get(counterKey);
                counterRequest.onsuccess = () => {
                    let sequence = counterRequest.result?.value ?? 0;
                    const assignments = [];

                    try {
                        for (const record of activeRecords) {
                            sequence += 1;
                            const eventId = makeEventId(session, sequence);
                            reservationStore.add({
                                event_id: eventId,
                                record_id: record.record_id,
                                reserved_at: timestamp
                            });
                            assignments.push({
                                record_id: record.record_id,
                                old_event_id: record.event_id,
                                new_event_id: eventId
                            });
                        }

                        if (assignments.length === 0) {
                            resolve([]);
                            return;
                        }

                        counterStore.put({ key: counterKey, value: sequence });
                        for (const assignment of assignments) {
                            const record = activeRecords.find(
                                item => item.record_id === assignment.record_id
                            );
                            record.event_id = assignment.new_event_id;
                            record.updated_at = timestamp;
                            recordStore.put(record);
                        }

                        resolve(assignments);
                    } catch (error) {
                        reject(error);
                        try { transaction.abort(); } catch (_) {}
                    }
                };
            };

            sessionRequest.onsuccess = () => {
                session = sessionRequest.result;
                sessionLoaded = true;
                finish();
            };
            recordsRequest.onsuccess = () => {
                records = recordsRequest.result || [];
                recordsLoaded = true;
                finish();
            };
        });
    });
}


/** 软删除单条动物记录。事件编号永久保留。 */
async function softDeleteAnimalRecord(recordId) {
    const timestamp = nowIso();

    return runTransaction(STORE_NAMES.animalRecords, 'readwrite', transaction => {
        const store = transaction.objectStore(STORE_NAMES.animalRecords);
        const request = store.get(recordId);

        return new Promise(resolve => {
            request.onsuccess = () => {
                const record = request.result;
                if (!isActive(record)) {
                    resolve(false);
                    return;
                }

                record.deleted_at = timestamp;
                record.updated_at = timestamp;
                store.put(record);
                resolve(record);
            };
        });
    });
}

/** 恢复单条动物记录；所属场次仍须有效。 */
async function restoreAnimalRecord(recordId) {
    const storeNames = [
        STORE_NAMES.projects,
        STORE_NAMES.tasks,
        STORE_NAMES.transects,
        STORE_NAMES.sessions,
        STORE_NAMES.animalRecords
    ];

    return runTransaction(storeNames, 'readwrite', transaction => {
        const recordStore = transaction.objectStore(STORE_NAMES.animalRecords);
        const recordRequest = recordStore.get(recordId);

        return new Promise((resolve, reject) => {
            recordRequest.onsuccess = () => {
                const record = recordRequest.result;
                if (!record?.deleted_at) {
                    resolve(false);
                    return;
                }
                if (!record.session_id) {
                    reject(new Error('动物记录必须归属一个调查场次。'));
                    return;
                }

                const sessionRequest = transaction.objectStore(STORE_NAMES.sessions)
                    .get(record.session_id);
                sessionRequest.onsuccess = () => {
                    const session = sessionRequest.result;
                    if (!isActive(session)) {
                        reject(new Error('所属调查场次不存在或已删除，不能恢复动物记录。'));
                        return;
                    }
                    if (
                        !session.survey_date ||
                        !session.system_code_snapshot ||
                        !session.session_number
                    ) {
                        reject(new Error('调查场次缺少日期、样线系统识别码或场次编号，无法恢复动物记录。'));
                        return;
                    }

                    const transectRequest = transaction.objectStore(STORE_NAMES.transects)
                        .get(session.transect_record_id);
                    transectRequest.onsuccess = () => {
                        const transect = transectRequest.result;
                        if (!isActive(transect)) {
                            reject(new Error('所属样线不存在或已删除，不能恢复动物记录。'));
                            return;
                        }

                        const restoreRecord = () => {
                            record.deleted_at = null;
                            delete record.deleted_by_cascade;
                            record.updated_at = nowIso();
                            recordStore.put(record);
                            resolve(record);
                        };

                        if (!transect.task_id) {
                            restoreRecord();
                            return;
                        }

                        const taskRequest = transaction.objectStore(STORE_NAMES.tasks)
                            .get(transect.task_id);
                        taskRequest.onsuccess = () => {
                            const task = taskRequest.result;
                            if (!isActive(task)) {
                                reject(new Error('所属任务不存在或已删除，不能恢复动物记录。'));
                                return;
                            }
                            if (!task.project_id) {
                                restoreRecord();
                                return;
                            }

                            const projectRequest = transaction.objectStore(STORE_NAMES.projects)
                                .get(task.project_id);
                            projectRequest.onsuccess = () => {
                                if (!isActive(projectRequest.result)) {
                                    reject(new Error('所属项目不存在或已删除，不能恢复动物记录。'));
                                    return;
                                }
                                restoreRecord();
                            };
                        };
                    };
                };
            };
        });
    });
}


export {
    ANIMAL_GROUPS,
    COUNT_FIELDS,
    createAnimalRecord,
    convertDraftToAnimalRecord,
    getAnimalRecord,
    listAnimalRecords,
    updateAnimalRecord,
    reassignSessionEventIds,
    softDeleteAnimalRecord,
    restoreAnimalRecord
};
