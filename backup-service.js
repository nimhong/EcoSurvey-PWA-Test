/**
 * EcoSurvey V2 - 完整数据备份与恢复服务
 *
 * 备份范围：所有正式数据仓库、回收站记录、草稿、设置、计数器及永久编号保留记录。
 * 导入策略：校验通过后全量替换，不与现有数据合并。
 * 安全策略：替换前先将当前完整数据写入独立的内部备份仓库；
 *           正式数据替换在单个 IndexedDB readwrite 事务中完成，失败自动回滚。
 *
 * 内部 backupSnapshots 不纳入普通备份包，避免备份文件递归包含历史备份。
 */

import {
    DB_NAME,
    STORE_NAMES,
    openDatabase,
    runTransaction,
    getRecord
} from './db.js';

const BACKUP_FORMAT = 'EcoSurveyV2_FullBackup';
const BACKUP_VERSION = 1;
const AUTO_BACKUP_ID = 'latest_before_import';

const DATA_STORES = Object.freeze([
    STORE_NAMES.meta,
    STORE_NAMES.projects,
    STORE_NAMES.tasks,
    STORE_NAMES.transects,
    STORE_NAMES.sessions,
    STORE_NAMES.animalRecords,
    STORE_NAMES.drafts,
    STORE_NAMES.settings,
    STORE_NAMES.counters,
    STORE_NAMES.reservedEventIds,
    STORE_NAMES.reservedSessionNumbers
]);

const KEY_FIELDS = Object.freeze({
    [STORE_NAMES.meta]: 'key',
    [STORE_NAMES.projects]: 'project_id',
    [STORE_NAMES.tasks]: 'task_id',
    [STORE_NAMES.transects]: 'transect_record_id',
    [STORE_NAMES.sessions]: 'session_id',
    [STORE_NAMES.animalRecords]: 'record_id',
    [STORE_NAMES.drafts]: 'draft_id',
    [STORE_NAMES.settings]: 'key',
    [STORE_NAMES.counters]: 'key',
    [STORE_NAMES.reservedEventIds]: 'event_id',
    [STORE_NAMES.reservedSessionNumbers]: 'reservation_id'
});

function cloneData(value) {
    return structuredClone(value);
}

/**
 * 在同一个只读事务中读取全部数据仓库，确保导出的各仓库来自同一数据库快照。
 */
async function readAllDataStores() {
    const db = await openDatabase();

    return new Promise((resolve, reject) => {
        const transaction = db.transaction(DATA_STORES, 'readonly');
        const stores = {};
        let failed = false;

        for (const storeName of DATA_STORES) {
            const request = transaction.objectStore(storeName).getAll();

            request.onsuccess = () => {
                stores[storeName] = request.result || [];
            };

            request.onerror = () => {
                failed = true;
            };
        }

        transaction.oncomplete = () => {
            if (!failed) resolve(stores);
        };
        transaction.onerror = () => reject(
            transaction.error || new Error('读取备份数据失败。')
        );
        transaction.onabort = () => reject(
            transaction.error || new Error('读取备份数据的事务已中止。')
        );
    });
}

/** 生成完整备份对象，不直接触发下载。 */
async function createBackup() {
    const stores = await readAllDataStores();

    return {
        backup_format: BACKUP_FORMAT,
        backup_version: BACKUP_VERSION,
        database_name: DB_NAME,
        exported_at: new Date().toISOString(),
        stores
    };
}

/** 导出并下载完整 JSON 备份文件。 */
async function downloadBackup() {
    const backup = await createBackup();
    const blob = new Blob(
        [JSON.stringify(backup, null, 2)],
        { type: 'application/json;charset=utf-8' }
    );

    const date = new Date().toISOString().slice(0, 10);
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');

    anchor.href = url;
    anchor.download = `EcoSurveyV2_Backup_${date}.json`;
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();

    // 延迟释放 URL，避免部分浏览器尚未开始下载就撤销对象 URL。
    setTimeout(() => URL.revokeObjectURL(url), 1000);

    return {
        file_name: anchor.download,
        exported_at: backup.exported_at,
        record_counts: countRecords(backup.stores)
    };
}

function countRecords(stores) {
    return Object.fromEntries(
        DATA_STORES.map(name => [name, stores[name].length])
    );
}

function assert(condition, message) {
    if (!condition) throw new Error(message);
}

/**
 * 校验备份结构、仓库主键、唯一索引及必要的父子关联。
 * 校验在写入数据库前完成，任何错误都不会触碰当前正式数据。
 */
function validateBackup(backup, options = {}) {
    const { checkRelations = true } = options;
    assert(
        backup && typeof backup === 'object' && !Array.isArray(backup),
        '备份文件内容必须是 JSON 对象。'
    );
    assert(backup.backup_format === BACKUP_FORMAT, '备份文件格式不正确。');
    assert(backup.backup_version === BACKUP_VERSION, '备份版本不受支持。');
    assert(backup.database_name === DB_NAME, '备份文件不属于当前 EcoSurvey 数据库。');
    assert(
        backup.stores && typeof backup.stores === 'object' && !Array.isArray(backup.stores),
        '备份文件缺少 stores 数据区。'
    );

    for (const storeName of DATA_STORES) {
        assert(
            Array.isArray(backup.stores[storeName]),
            `备份文件缺少数据仓库或格式错误：${storeName}`
        );
    }

    const normalizedStores = {};
    for (const storeName of DATA_STORES) {
        const records = backup.stores[storeName];
        const keyField = KEY_FIELDS[storeName];
        const seenKeys = new Set();

        normalizedStores[storeName] = records.map((record, index) => {
            assert(
                record && typeof record === 'object' && !Array.isArray(record),
                `${storeName} 第 ${index + 1} 条记录不是有效对象。`
            );

            const key = record[keyField];
            assert(
                key !== undefined && key !== null && String(key) !== '',
                `${storeName} 第 ${index + 1} 条记录缺少主键 ${keyField}。`
            );

            const normalizedKey = String(key);
            assert(
                !seenKeys.has(normalizedKey),
                `${storeName} 存在重复主键：${normalizedKey}`
            );
            seenKeys.add(normalizedKey);

            return cloneData(record);
        });
    }

    // 检查 IndexedDB 中定义的唯一索引，避免导入时才因约束冲突而失败。
    assertUniqueIndex(normalizedStores[STORE_NAMES.transects], 'system_code', '样线系统识别码');
    assertUniqueIndex(normalizedStores[STORE_NAMES.animalRecords], 'event_id', '动物事件编号');

    // 外部导入默认检查完整父子关联；内部自动快照恢复可跳过此项，
    // 以便恢复历史数据时不因既存孤儿记录而被阻断，也绝不自动删除记录。
    if (checkRelations) {
        const projectIds = new Set(normalizedStores[STORE_NAMES.projects].map(x => x.project_id));
        const taskIds = new Set(normalizedStores[STORE_NAMES.tasks].map(x => x.task_id));
        const transectIds = new Set(normalizedStores[STORE_NAMES.transects].map(x => x.transect_record_id));
        const sessionIds = new Set(normalizedStores[STORE_NAMES.sessions].map(x => x.session_id));
    
        const projectById = new Map(normalizedStores[STORE_NAMES.projects].map(item => [item.project_id, item]));
        const taskById = new Map(normalizedStores[STORE_NAMES.tasks].map(item => [item.task_id, item]));
        const transectById = new Map(normalizedStores[STORE_NAMES.transects].map(item => [item.transect_record_id, item]));
        const sessionById = new Map(normalizedStores[STORE_NAMES.sessions].map(item => [item.session_id, item]));

        const assertParentState = (child, parent, childLabel, parentLabel) => {
            assert(Boolean(parent), `${childLabel}关联的${parentLabel}不存在。`);
            assert(
                child.deleted_at || !parent.deleted_at,
                `${childLabel}处于有效状态，但关联的${parentLabel}已删除。`
            );
        };

        for (const task of normalizedStores[STORE_NAMES.tasks]) {
            if (!task.project_id) continue;
            const project = projectById.get(task.project_id);
            assertParentState(task, project, `任务 ${task.task_id}`, '项目');
        }

        for (const transect of normalizedStores[STORE_NAMES.transects]) {
            if (!transect.task_id) continue;
            const task = taskById.get(transect.task_id);
            assertParentState(transect, task, `样线 ${transect.transect_record_id}`, '任务');
        }

        for (const session of normalizedStores[STORE_NAMES.sessions]) {
            const transect = transectById.get(session.transect_record_id);
            assertParentState(session, transect, `场次 ${session.session_id}`, '样线');
        }

        for (const record of normalizedStores[STORE_NAMES.animalRecords]) {
            const session = sessionById.get(record.session_id);
            assertParentState(record, session, `动物记录 ${record.record_id}`, '调查场次');
        }

        for (const draft of normalizedStores[STORE_NAMES.drafts]) {
            assert(
                Boolean(draft.session_id),
                `草稿 ${draft.draft_id} 缺少所属调查场次。`
            );
            const session = sessionById.get(draft.session_id);
            assertParentState(draft, session, `草稿 ${draft.draft_id}`, '调查场次');
        }
    }

    return normalizedStores;
}

function assertUniqueIndex(records, field, label) {
    const seen = new Set();

    for (const record of records) {
        const value = record[field];
        if (value === undefined || value === null || value === '') continue;

        assert(!seen.has(value), `备份中存在重复的${label}：${value}`);
        seen.add(value);
    }
}

/**
 * 在一个 readwrite 事务中替换全部正式数据仓库。
 * IndexedDB 事务具有原子性：任何 clear/put 失败都会回滚整个事务。
 */
async function replaceAllData(stores) {
    // 写入函数自身再次校验，避免未来新增调用路径绕过结构、主键和唯一索引检查。
    // 此处不检查父子关联，保证内部快照可以原样恢复历史异常数据。
    const validatedStores = validateBackup({
        backup_format: BACKUP_FORMAT,
        backup_version: BACKUP_VERSION,
        database_name: DB_NAME,
        stores
    }, { checkRelations: false });

    const db = await openDatabase();

    return new Promise((resolve, reject) => {
        const transaction = db.transaction(DATA_STORES, 'readwrite');

        try {
            for (const storeName of DATA_STORES) {
                const store = transaction.objectStore(storeName);
                store.clear();

                for (const record of validatedStores[storeName]) {
                    store.put(record);
                }
            }
        } catch (error) {
            try { transaction.abort(); } catch (_) {}
            reject(error);
            return;
        }

        transaction.oncomplete = () => resolve(countRecords(validatedStores));
        transaction.onerror = () => reject(
            transaction.error || new Error('数据替换失败，原数据已回滚。')
        );
        transaction.onabort = () => reject(
            transaction.error || new Error('数据替换事务已中止，原数据已回滚。')
        );
    });
}

/** 将当前正式数据快照保存到独立仓库，作为导入前自动备份。 */
async function saveAutomaticBackup(backup) {
    const snapshot = {
        snapshot_id: AUTO_BACKUP_ID,
        created_at: new Date().toISOString(),
        reason: 'before_full_import',
        backup
    };

    await runTransaction(STORE_NAMES.backupSnapshots, 'readwrite', transaction => {
        const store = transaction.objectStore(STORE_NAMES.backupSnapshots);
        store.put(snapshot);
        return snapshot;
    });

    return snapshot;
}

/**
 * 导入完整备份。
 * 1. 先校验外部备份。
 * 2. 读取并保存当前完整数据快照。
 * 3. 在单一事务中全量替换正式数据。
 *
 * 自动备份独立保存；正式替换失败时，原正式数据由事务自动回滚，
 * 自动备份仍保留，可通过 restoreLatestAutomaticBackup() 恢复。
 */
async function importBackup(backup) {
    const validatedStores = validateBackup(backup);

    const currentBackup = await createBackup();
    await saveAutomaticBackup(currentBackup);

    const recordCounts = await replaceAllData(validatedStores);

    return {
        imported_at: new Date().toISOString(),
        record_counts: recordCounts,
        automatic_backup_created: true
    };
}

/** 读取最近一次导入前自动备份的元信息，不返回全部数据。 */
async function getLatestAutomaticBackupInfo() {
    const snapshot = await getRecord(STORE_NAMES.backupSnapshots, AUTO_BACKUP_ID);
    if (!snapshot) return null;

    return {
        snapshot_id: snapshot.snapshot_id,
        created_at: snapshot.created_at,
        reason: snapshot.reason,
        exported_at: snapshot.backup?.exported_at || null,
        record_counts: snapshot.backup?.stores
            ? countRecords(snapshot.backup.stores)
            : null
    };
}

/**
 * 恢复最近一次导入前自动备份。
 * 恢复过程同样采用全量原子替换；不覆盖自动备份本身。
 */
async function restoreLatestAutomaticBackup() {
    const snapshot = await getRecord(STORE_NAMES.backupSnapshots, AUTO_BACKUP_ID);
    if (!snapshot?.backup) {
        throw new Error('没有可恢复的导入前自动备份。');
    }

    const validatedStores = validateBackup(snapshot.backup, { checkRelations: false });
    const recordCounts = await replaceAllData(validatedStores);

    return {
        restored_at: new Date().toISOString(),
        backup_created_at: snapshot.created_at,
        record_counts: recordCounts
    };
}

/** 将 JSON 文本解析为备份对象并执行导入。 */
async function importBackupText(jsonText) {
    let backup;

    try {
        backup = JSON.parse(jsonText);
    } catch (_) {
        throw new Error('备份文件不是有效的 JSON，未修改当前数据。');
    }

    return importBackup(backup);
}

export {
    BACKUP_FORMAT,
    BACKUP_VERSION,
    createBackup,
    downloadBackup,
    validateBackup,
    importBackup,
    importBackupText,
    getLatestAutomaticBackupInfo,
    restoreLatestAutomaticBackup
};
