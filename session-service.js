/**
 * EcoSurvey V2 - 调查场次业务服务
 *
 * 负责场次新增、读取、查询、修改、复制、软删除和恢复。
 *
 * 场次编号规则：
 * - 同一条样线、同一调查日期内递增：S01、S02……
 * - 不同日期从 S01 重新开始。
 * - 已分配编号永久保留，删除或修改场次后均不回收。
 * - 调整日期或所属样线时，为场次重新分配编号。
 *
 * 日期默认值使用北京时间（Asia/Shanghai），不依赖设备所在时区。
 * created_at、updated_at、deleted_at 等审计时间统一保存 ISO UTC 时间。
 *
 * 场次字段配置保存快照；样线配置变化不会自动改变历史场次。
 */

import {
    STORE_NAMES,
    runTransaction,
    getRecord,
    getAllRecords,
    putRecord,
    nextCounter
} from './db.js';

const SESSION_EDITABLE_FIELDS = Object.freeze([
    'transect_record_id',
    'survey_date',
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
    'remark',
    'field_config_snapshot'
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

/** 返回北京时间日历日期，格式 YYYY-MM-DD。 */
function getBeijingDate() {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Shanghai',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).formatToParts(new Date());

    const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
    return `${values.year}-${values.month}-${values.day}`;
}

function createId() {
    if (!globalThis.crypto?.randomUUID) {
        throw new Error('当前浏览器不支持安全 UUID 生成，无法创建调查场次。');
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

function normalizeDate(value) {
    const result = String(value ?? '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(result)) {
        throw new Error('调查日期必须使用 YYYY-MM-DD 格式。');
    }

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
        throw new Error('调查日期不是有效日期。');
    }

    return result;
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

function normalizeOptionalText(value) {
    return String(value ?? '').trim();
}

function normalizeOptionalNumber(value, label) {
    if (value === undefined || value === null || value === '') return null;

    const number = Number(value);
    if (!Number.isFinite(number)) {
        throw new Error(`${label}必须为有效数字。`);
    }
    return number;
}

async function validateTransect(transectRecordId) {
    if (!transectRecordId) {
        throw new Error('调查场次必须关联一条样线。');
    }

    const transect = await getRecord(STORE_NAMES.transects, transectRecordId);
    if (!isActive(transect)) {
        throw new Error('所选样线不存在或已删除，不能创建调查场次。');
    }

    return transect;
}

/**
 * 为指定样线和日期分配永久场次编号。
 * 计数器键包含样线 UUID 和日期，因此不同日期从 S01 开始。
 * 计数器先递增并持久化，后续即使场次创建失败也不会回收编号。
 */
async function allocateSessionNumber(transectRecordId, surveyDate) {
    const counterKey = `session_number:${transectRecordId}:${surveyDate}`;
    const sequence = await nextCounter(counterKey, 0);
    const sessionNumber = `S${String(sequence).padStart(2, '0')}`;
    const reservationId = `${transectRecordId}|${surveyDate}|${sessionNumber}`;

    await putRecord(STORE_NAMES.reservedSessionNumbers, {
        reservation_id: reservationId,
        transect_record_id: transectRecordId,
        survey_date: surveyDate,
        session_number: sessionNumber,
        reserved_at: nowIso()
    });

    return sessionNumber;
}

async function getLatestSession(transectRecordId) {
    const sessions = (await getAllRecords(STORE_NAMES.sessions))
        .filter(item =>
            item.transect_record_id === transectRecordId &&
            isActive(item)
        )
        .sort((a, b) =>
            String(b.survey_date || '').localeCompare(String(a.survey_date || '')) ||
            String(b.updated_at || '').localeCompare(String(a.updated_at || ''))
        );

    return sessions[0] ?? null;
}

async function getDefaultSessionValues(transect) {
    const previous = await getLatestSession(transect.transect_record_id);

    if (previous) {
        const values = {};
        for (const field of SESSION_COPY_FIELDS) {
            if (Object.prototype.hasOwnProperty.call(previous, field)) {
                values[field] = cloneValue(previous[field]);
            }
        }
        return values;
    }

    if (transect.task_id) {
        const task = await getRecord(STORE_NAMES.tasks, transect.task_id);
        if (isActive(task)) {
            return {
                observers: cloneValue(task.default_observers ?? []),
                identifiers: cloneValue(task.default_identifiers ?? []),
                recorder: String(task.default_recorder ?? '')
            };
        }
    }

    return {};
}

function makeSessionRecord(input, transect, sessionNumber, timestamp) {
    const fieldConfig = input.field_config_snapshot !== undefined
        ? input.field_config_snapshot
        : transect.field_config ?? null;

    return {
        session_id: createId(),
        transect_record_id: transect.transect_record_id,
        transect_code_snapshot: transect.transect_code,
        system_code_snapshot: transect.system_code,
        session_number: sessionNumber,
        survey_date: normalizeDate(input.survey_date ?? getBeijingDate()),
        observers: normalizeStringArray(input.observers, '调查人员'),
        identifiers: normalizeStringArray(input.identifiers, '鉴定人员'),
        recorder: normalizeOptionalText(input.recorder),
        weather: normalizeOptionalText(input.weather),
        air_temperature: normalizeOptionalNumber(input.air_temperature, '气温'),
        water_temperature: normalizeOptionalNumber(input.water_temperature, '水温'),
        humidity: normalizeOptionalNumber(input.humidity, '湿度'),
        ph: normalizeOptionalNumber(input.ph, 'pH'),
        main_habitat: normalizeStringArray(input.main_habitat, '主要生境'),
        disturbance_type: normalizeStringArray(input.disturbance_type, '人为干扰类型'),
        disturbance_level: normalizeOptionalText(input.disturbance_level),
        remark: normalizeOptionalText(input.remark),
        field_config_snapshot: cloneValue(fieldConfig),
        created_at: timestamp,
        updated_at: timestamp,
        deleted_at: null
    };
}

/**
 * 新建调查场次。
 * 默认日期为北京时间当天。
 * 默认人员优先沿用同一样线最近场次；没有历史场次时使用任务默认人员。
 * 环境信息默认沿用同一样线最近场次。
 */
async function createSession(input = {}) {
    const transect = await validateTransect(input.transect_record_id);
    const surveyDate = normalizeDate(input.survey_date ?? getBeijingDate());
    const defaults = await getDefaultSessionValues(transect);
    const mergedInput = { ...defaults, ...input, survey_date: surveyDate };

    // 场次编号永久保留；若后续创建失败，允许产生编号空号。
    const sessionNumber = await allocateSessionNumber(
        transect.transect_record_id,
        surveyDate
    );

    const timestamp = nowIso();
    const session = makeSessionRecord(
        mergedInput,
        transect,
        sessionNumber,
        timestamp
    );

    const storeNames = [
        STORE_NAMES.sessions,
        STORE_NAMES.transects,
        STORE_NAMES.tasks,
        STORE_NAMES.projects
    ];

    await runTransaction(storeNames, 'readwrite', transaction => {
        const sessionStore = transaction.objectStore(STORE_NAMES.sessions);
        const transectStore = transaction.objectStore(STORE_NAMES.transects);
        const taskStore = transaction.objectStore(STORE_NAMES.tasks);
        const projectStore = transaction.objectStore(STORE_NAMES.projects);

        const transectRequest = transectStore.get(session.transect_record_id);
        const sourceSessionRequest = input._source_session_id
            ? sessionStore.get(input._source_session_id)
            : null;

        let transectLoaded = false;
        let sourceSessionLoaded = !sourceSessionRequest;
        let latestTransect = null;
        let sourceSession = null;
        let creationStarted = false;

        const abort = () => {
            try { transaction.abort(); } catch (_) {}
        };

        const continueCreate = () => {
            if (creationStarted || !transectLoaded || !sourceSessionLoaded) return;
            creationStarted = true;

            if (!isActive(latestTransect)) {
                abort();
                return;
            }
            if (sourceSessionRequest && !isActive(sourceSession)) {
                abort();
                return;
            }

            const saveSession = () => {
                // 使用事务内最新样线快照，避免父级检查后使用过期信息。
                session.transect_code_snapshot = latestTransect.transect_code;
                session.system_code_snapshot = latestTransect.system_code;
                session.field_config_snapshot =
                    mergedInput.field_config_snapshot !== undefined
                        ? cloneValue(mergedInput.field_config_snapshot)
                        : cloneValue(latestTransect.field_config ?? null);

                sessionStore.add(session);
            };

            if (!latestTransect.task_id) {
                saveSession();
                return;
            }

            const taskRequest = taskStore.get(latestTransect.task_id);
            taskRequest.onsuccess = () => {
                const task = taskRequest.result;
                if (!isActive(task)) {
                    abort();
                    return;
                }

                const saveAfterProjectCheck = () => {
                    task.status = '进行中';
                    task.updated_at = timestamp;
                    taskStore.put(task);
                    saveSession();
                };

                if (!task.project_id) {
                    saveAfterProjectCheck();
                    return;
                }

                const projectRequest = projectStore.get(task.project_id);
                projectRequest.onsuccess = () => {
                    if (!isActive(projectRequest.result)) {
                        abort();
                        return;
                    }
                    saveAfterProjectCheck();
                };
            };
        };

        // 所有初始请求均在创建后立即绑定回调，避免请求完成后才绑定处理器。
        transectRequest.onsuccess = () => {
            latestTransect = transectRequest.result;
            transectLoaded = true;
            continueCreate();
        };

        if (sourceSessionRequest) {
            sourceSessionRequest.onsuccess = () => {
                sourceSession = sourceSessionRequest.result;
                sourceSessionLoaded = true;
                continueCreate();
            };
        }

        return session;
    });

    return session;
}

/** 读取单条场次。 */
async function getSession(sessionId) {
    return getRecord(STORE_NAMES.sessions, sessionId);
}

/** 查询场次，可按样线、日期筛选；默认只返回未删除场次。 */
async function listSessions(options = {}) {
    const {
        transect_record_id,
        survey_date,
        includeDeleted = false
    } = options;

    const sessions = await getAllRecords(STORE_NAMES.sessions);

    return sessions
        .filter(item => includeDeleted || isActive(item))
        .filter(item =>
            transect_record_id === undefined ||
            item.transect_record_id === transect_record_id
        )
        .filter(item =>
            survey_date === undefined ||
            item.survey_date === survey_date
        )
        .sort((a, b) =>
            String(b.survey_date || '').localeCompare(String(a.survey_date || '')) ||
            String(a.session_number || '').localeCompare(String(b.session_number || ''))
        );
}

/**
 * 修改场次。
 * 日期或所属样线变化时重新分配场次编号，session_id 保持不变。
 * 场次字段配置快照只在用户明确传入 field_config_snapshot 时修改。
 * 日期或所属样线变化时，在同一个 IndexedDB 事务中更新场次、
 * 永久场次编号、下属有效动物记录的事件编号及编号保留记录。
 * 任一写入失败时，所有变更一并回滚。
 */
async function updateSession(sessionId, changes = {}) {
    const timestamp = nowIso();
    const storeNames = [
        STORE_NAMES.sessions,
        STORE_NAMES.transects,
        STORE_NAMES.tasks,
        STORE_NAMES.projects,
        STORE_NAMES.animalRecords,
        STORE_NAMES.counters,
        STORE_NAMES.reservedSessionNumbers,
        STORE_NAMES.reservedEventIds
    ];

    return runTransaction(storeNames, 'readwrite', transaction => {
        const sessionStore = transaction.objectStore(STORE_NAMES.sessions);
        const transectStore = transaction.objectStore(STORE_NAMES.transects);
        const taskStore = transaction.objectStore(STORE_NAMES.tasks);
        const projectStore = transaction.objectStore(STORE_NAMES.projects);
        const recordStore = transaction.objectStore(STORE_NAMES.animalRecords);
        const counterStore = transaction.objectStore(STORE_NAMES.counters);
        const sessionReservationStore =
            transaction.objectStore(STORE_NAMES.reservedSessionNumbers);
        const eventReservationStore =
            transaction.objectStore(STORE_NAMES.reservedEventIds);

        const latestRequest = sessionStore.get(sessionId);

        return new Promise((resolve, reject) => {
            let latestLoaded = false;
            let transectLoaded = false;
            let parentCheckStarted = false;
            let latest;
            let updatedSession;
            let targetTransect;
            let needsReassignment = false;

            const fail = error => {
                if (error) reject(error);
                try { transaction.abort(); } catch (_) {}
            };

            const performUpdate = () => {
                if (!needsReassignment) {
                    sessionStore.put(updatedSession);
                    resolve(updatedSession);
                    return;
                }

                const sessionCounterKey =
                    `session_number:${updatedSession.transect_record_id}:${updatedSession.survey_date}`;
                const sessionCounterRequest = counterStore.get(sessionCounterKey);

                sessionCounterRequest.onsuccess = () => {
                    const nextSessionSequence =
                        (sessionCounterRequest.result?.value ?? 0) + 1;
                    const nextSessionNumber =
                        `S${String(nextSessionSequence).padStart(2, '0')}`;
                    const sessionReservationId =
                        `${updatedSession.transect_record_id}|${updatedSession.survey_date}|${nextSessionNumber}`;

                    const recordsRequest = recordStore.getAll();
                    recordsRequest.onsuccess = () => {
                        const records = (recordsRequest.result || [])
                            .filter(record =>
                                record.session_id === sessionId && isActive(record)
                            )
                            .sort((a, b) =>
                                String(a.created_at || '').localeCompare(String(b.created_at || '')) ||
                                String(a.record_id).localeCompare(String(b.record_id))
                            );

                        updatedSession.session_number = nextSessionNumber;
                        updatedSession.transect_code_snapshot = targetTransect.transect_code;
                        updatedSession.system_code_snapshot = targetTransect.system_code;

                        counterStore.put({
                            key: sessionCounterKey,
                            value: nextSessionSequence
                        });
                        sessionReservationStore.add({
                            reservation_id: sessionReservationId,
                            transect_record_id: updatedSession.transect_record_id,
                            survey_date: updatedSession.survey_date,
                            session_number: nextSessionNumber,
                            reserved_at: timestamp
                        });
                        sessionStore.put(updatedSession);

                        const eventCounterKey = `event_number:${sessionId}`;
                        const eventCounterRequest = counterStore.get(eventCounterKey);
                        eventCounterRequest.onsuccess = () => {
                            let sequence = eventCounterRequest.result?.value ?? 0;
                            for (const record of records) {
                                sequence += 1;
                                const datePart = String(updatedSession.survey_date)
                                    .replaceAll('-', '').slice(2);
                                const eventId =
                                    `${datePart}-${updatedSession.system_code_snapshot}-${updatedSession.session_number}-E${String(sequence).padStart(3, '0')}`;

                                eventReservationStore.add({
                                    event_id: eventId,
                                    record_id: record.record_id,
                                    reserved_at: timestamp
                                });
                                record.event_id = eventId;
                                record.updated_at = timestamp;
                                recordStore.put(record);
                            }
                            if (records.length) {
                                counterStore.put({
                                    key: eventCounterKey,
                                    value: sequence
                                });
                            }
                            resolve(updatedSession);
                        };
                    };
                };
            };

            const checkProject = task => {
                if (!task.project_id) {
                    performUpdate();
                    return;
                }

                const projectRequest = projectStore.get(task.project_id);
                projectRequest.onsuccess = () => {
                    if (!isActive(projectRequest.result)) {
                        fail(new Error('所属项目不存在或已删除，不能保存调查场次。'));
                        return;
                    }
                    performUpdate();
                };
            };

            const checkParentChain = () => {
                if (parentCheckStarted) return;
                parentCheckStarted = true;

                if (!targetTransect.task_id) {
                    performUpdate();
                    return;
                }

                const taskRequest = taskStore.get(targetTransect.task_id);
                taskRequest.onsuccess = () => {
                    const task = taskRequest.result;
                    if (!isActive(task)) {
                        fail(new Error('所属任务不存在或已删除，不能保存调查场次。'));
                        return;
                    }
                    checkProject(task);
                };
            };

            const continueUpdate = () => {
                if (!latestLoaded || !transectLoaded) return;

                if (!isActive(latest)) {
                    resolve(false);
                    return;
                }
                if (!isActive(targetTransect)) {
                    fail(new Error('所选样线不存在或已删除，不能保存调查场次。'));
                    return;
                }

                // 在同一读写事务内核验样线所属任务及项目。
                checkParentChain();
            };

            latestRequest.onsuccess = () => {
                latest = latestRequest.result;
                if (!isActive(latest)) {
                    resolve(false);
                    return;
                }

                // 仅应用本次提交字段，保留事务内最新记录的其他字段。
                updatedSession = { ...latest };
                for (const field of SESSION_EDITABLE_FIELDS) {
                    if (Object.prototype.hasOwnProperty.call(changes, field)) {
                        updatedSession[field] = cloneValue(changes[field]);
                    }
                }

                try {
                    updatedSession.survey_date = normalizeDate(updatedSession.survey_date);
                    updatedSession.observers =
                        normalizeStringArray(updatedSession.observers, '调查人员');
                    updatedSession.identifiers =
                        normalizeStringArray(updatedSession.identifiers, '鉴定人员');
                    updatedSession.recorder = normalizeOptionalText(updatedSession.recorder);
                    updatedSession.weather = normalizeOptionalText(updatedSession.weather);
                    updatedSession.air_temperature =
                        normalizeOptionalNumber(updatedSession.air_temperature, '气温');
                    updatedSession.water_temperature =
                        normalizeOptionalNumber(updatedSession.water_temperature, '水温');
                    updatedSession.humidity =
                        normalizeOptionalNumber(updatedSession.humidity, '湿度');
                    updatedSession.ph = normalizeOptionalNumber(updatedSession.ph, 'pH');
                    updatedSession.main_habitat =
                        normalizeStringArray(updatedSession.main_habitat, '主要生境');
                    updatedSession.disturbance_type =
                        normalizeStringArray(updatedSession.disturbance_type, '人为干扰类型');
                    updatedSession.disturbance_level =
                        normalizeOptionalText(updatedSession.disturbance_level);
                    updatedSession.remark = normalizeOptionalText(updatedSession.remark);
                } catch (error) {
                    fail(error);
                    return;
                }

                needsReassignment =
                    updatedSession.transect_record_id !== latest.transect_record_id ||
                    updatedSession.survey_date !== latest.survey_date;
                updatedSession.updated_at = timestamp;

                const transectRequest =
                    transectStore.get(updatedSession.transect_record_id);
                transectRequest.onsuccess = () => {
                    targetTransect = transectRequest.result;
                    transectLoaded = true;
                    continueUpdate();
                };

                latestLoaded = true;
                continueUpdate();
            };
        });
    });
}

/**
 * 复制场次人员和环境信息。
 * 日期默认北京时间当天；不复制场次编号、动物记录和草稿。
 * 可从同一样线或其他样线的场次复制。
 */
async function copySession(sourceSessionId, options = {}) {
    const source = await getRecord(STORE_NAMES.sessions, sourceSessionId);
    if (!isActive(source)) {
        throw new Error('来源场次不存在或已删除，无法复制。');
    }

    const targetTransectId = options.transect_record_id ??
        source.transect_record_id;

    const transect = await validateTransect(targetTransectId);
    const values = {};

    for (const field of SESSION_COPY_FIELDS) {
        if (Object.prototype.hasOwnProperty.call(source, field)) {
            values[field] = cloneValue(source[field]);
        }
    }

    return createSession({
        ...values,
        transect_record_id: targetTransectId,
        survey_date: options.survey_date ?? getBeijingDate(),
        field_config_snapshot: options.field_config_snapshot ??
            transect.field_config ?? source.field_config_snapshot,
        _source_session_id: sourceSessionId
    });
}

/**
 * 软删除场次及其下属有效动物记录和草稿。
 * 不删除编号保留信息，场次编号永久不回收。
 */
async function softDeleteSession(sessionId) {
    const deletedAt = nowIso();
    const storeNames = [
        STORE_NAMES.sessions,
        STORE_NAMES.animalRecords,
        STORE_NAMES.drafts
    ];

    return runTransaction(storeNames, 'readwrite', transaction => {
        const sessionStore = transaction.objectStore(STORE_NAMES.sessions);
        const sessionRequest = sessionStore.get(sessionId);
        const recordRequest = transaction.objectStore(STORE_NAMES.animalRecords).getAll();
        const draftRequest = transaction.objectStore(STORE_NAMES.drafts).getAll();

        return new Promise(resolve => {
            let sessionLoaded = false;
            let recordsLoaded = false;
            let draftsLoaded = false;
            let session;
            let records = [];
            let drafts = [];

            const finish = () => {
                if (!sessionLoaded || !recordsLoaded || !draftsLoaded) return;
                if (!isActive(session)) {
                    resolve(false);
                    return;
                }

                session.deleted_at = deletedAt;
                session.updated_at = deletedAt;
                sessionStore.put(session);

                let cascadedCount = 0;
                const recordStore = transaction.objectStore(STORE_NAMES.animalRecords);
                for (const record of records) {
                    if (record.session_id !== sessionId || !isActive(record)) continue;
                    record.deleted_at = deletedAt;
                    record.deleted_by_cascade = sessionId;
                    recordStore.put(record);
                    cascadedCount += 1;
                }

                const draftStore = transaction.objectStore(STORE_NAMES.drafts);
                for (const draft of drafts) {
                    if (draft.session_id !== sessionId || !isActive(draft)) continue;
                    draft.deleted_at = deletedAt;
                    draft.deleted_by_cascade = sessionId;
                    draftStore.put(draft);
                    cascadedCount += 1;
                }

                resolve({
                    session_id: sessionId,
                    deleted_at: deletedAt,
                    cascaded_records: cascadedCount
                });
            };

            sessionRequest.onsuccess = () => {
                session = sessionRequest.result;
                sessionLoaded = true;
                finish();
            };
            recordRequest.onsuccess = () => {
                records = recordRequest.result || [];
                recordsLoaded = true;
                finish();
            };
            draftRequest.onsuccess = () => {
                drafts = draftRequest.result || [];
                draftsLoaded = true;
                finish();
            };
        });
    });
}

/** 恢复场次及本次由该场次级联删除的动物记录和草稿。 */
async function restoreSession(sessionId) {
    const storeNames = [
        STORE_NAMES.projects,
        STORE_NAMES.tasks,
        STORE_NAMES.transects,
        STORE_NAMES.sessions,
        STORE_NAMES.animalRecords,
        STORE_NAMES.drafts
    ];

    return runTransaction(storeNames, 'readwrite', transaction => {
        const sessionStore = transaction.objectStore(STORE_NAMES.sessions);
        const sessionRequest = sessionStore.get(sessionId);
        const recordRequest = transaction.objectStore(STORE_NAMES.animalRecords).getAll();
        const draftRequest = transaction.objectStore(STORE_NAMES.drafts).getAll();

        return new Promise(resolve => {
            let sessionLoaded = false;
            let recordsLoaded = false;
            let draftsLoaded = false;
            let session;
            let records = [];
            let drafts = [];

            const restoreSessionRecords = () => {
                session.deleted_at = null;
                session.updated_at = nowIso();
                sessionStore.put(session);

                let restoredCount = 0;
                const recordStore = transaction.objectStore(STORE_NAMES.animalRecords);
                for (const record of records) {
                    if (
                        record.deleted_by_cascade !== sessionId ||
                        record.session_id !== sessionId
                    ) continue;
                    record.deleted_at = null;
                    delete record.deleted_by_cascade;
                    recordStore.put(record);
                    restoredCount += 1;
                }

                const draftStore = transaction.objectStore(STORE_NAMES.drafts);
                for (const draft of drafts) {
                    if (
                        draft.deleted_by_cascade !== sessionId ||
                        draft.session_id !== sessionId
                    ) continue;
                    draft.deleted_at = null;
                    delete draft.deleted_by_cascade;
                    draftStore.put(draft);
                    restoredCount += 1;
                }

                resolve({ session_id: sessionId, restored_records: restoredCount });
            };

            const checkTaskAndProject = transect => {
                if (!transect.task_id) {
                    restoreSessionRecords();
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
                        restoreSessionRecords();
                        return;
                    }

                    const projectRequest = transaction.objectStore(STORE_NAMES.projects)
                        .get(task.project_id);
                    projectRequest.onsuccess = () => {
                        if (!isActive(projectRequest.result)) {
                            resolve(false);
                            return;
                        }
                        restoreSessionRecords();
                    };
                };
            };

            const checkTransect = () => {
                const transectRequest = transaction.objectStore(STORE_NAMES.transects)
                    .get(session.transect_record_id);
                transectRequest.onsuccess = () => {
                    const transect = transectRequest.result;
                    if (!isActive(transect)) {
                        resolve(false);
                        return;
                    }
                    checkTaskAndProject(transect);
                };
            };

            const finish = () => {
                if (!sessionLoaded || !recordsLoaded || !draftsLoaded) return;
                if (!session?.deleted_at) {
                    resolve(false);
                    return;
                }
                checkTransect();
            };

            sessionRequest.onsuccess = () => {
                session = sessionRequest.result;
                sessionLoaded = true;
                finish();
            };
            recordRequest.onsuccess = () => {
                records = recordRequest.result || [];
                recordsLoaded = true;
                finish();
            };
            draftRequest.onsuccess = () => {
                drafts = draftRequest.result || [];
                draftsLoaded = true;
                finish();
            };
        });
    });
}

export {
    getBeijingDate,
    allocateSessionNumber,
    createSession,
    getSession,
    listSessions,
    updateSession,
    copySession,
    softDeleteSession,
    restoreSession
};
