/**
 * EcoSurvey V2 - IndexedDB 数据存储基础
 *
 * 本模块只负责数据库初始化和通用读写，不包含界面及业务流程。
 * 业务实体的字段由各业务模块负责；此处只定义对象仓库和必要索引。
 *
 * 注意：
 * 1. IndexedDB 是 V2 的正式数据存储。
 * 2. 软删除记录仍保留在对应对象仓库中。
 * 3. 永久删除后仍需保留的编号，单独存放在编号保留仓库中。
 * 4. 本模块不会读取、迁移或删除 V1 的 localStorage 数据。
 */

const DB_NAME = 'EcoSurveyV2';
const DB_VERSION = 2;

const STORE_NAMES = Object.freeze({
    meta: 'meta',
    projects: 'projects',
    tasks: 'tasks',
    transects: 'transects',
    sessions: 'sessions',
    animalRecords: 'animalRecords',
    drafts: 'drafts',
    settings: 'settings',
    counters: 'counters',
    reservedEventIds: 'reservedEventIds',
    reservedSessionNumbers: 'reservedSessionNumbers',
    backupSnapshots: 'backupSnapshots'
});

let databasePromise = null;

/**
 * 在数据库升级时创建对象仓库及索引。
 * 只在对象仓库不存在时创建，不覆盖已有数据。
 */
function createStore(db, transaction, name, options, indexes = []) {
    const store = db.objectStoreNames.contains(name)
        ? transaction.objectStore(name)
        : db.createObjectStore(name, options);

    indexes.forEach(({ name: indexName, keyPath, options: indexOptions = {} }) => {
        if (!store.indexNames.contains(indexName)) {
            store.createIndex(indexName, keyPath, indexOptions);
        }
    });

    return store;
}

/**
 * 打开数据库。
 * 首次打开时创建全部对象仓库；后续版本升级应提高 DB_VERSION，
 * 并在 onupgradeneeded 中追加迁移逻辑，不能删除用户数据。
 */
function openDatabase() {
    if (databasePromise) return databasePromise;

    if (!('indexedDB' in globalThis)) {
        return Promise.reject(new Error('当前浏览器不支持 IndexedDB，无法保存调查数据。'));
    }

    databasePromise = new Promise((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, DB_VERSION);

        request.onupgradeneeded = event => {
            const db = event.target.result;
            const transaction = event.target.transaction;

            createStore(db, transaction, STORE_NAMES.meta, { keyPath: 'key' });

            createStore(db, transaction, STORE_NAMES.projects, { keyPath: 'project_id' }, [
                { name: 'project_code', keyPath: 'project_code' },
                { name: 'updated_at', keyPath: 'updated_at' }
            ]);

            createStore(db, transaction, STORE_NAMES.tasks, { keyPath: 'task_id' }, [
                { name: 'project_id', keyPath: 'project_id' },
                { name: 'status', keyPath: 'status' },
                { name: 'updated_at', keyPath: 'updated_at' }
            ]);

            createStore(db, transaction, STORE_NAMES.transects, { keyPath: 'transect_record_id' }, [
                { name: 'task_id', keyPath: 'task_id' },
                { name: 'transect_group_id', keyPath: 'transect_group_id' },
                { name: 'system_code', keyPath: 'system_code', options: { unique: true } },
                { name: 'deleted_at', keyPath: 'deleted_at' }
            ]);

            createStore(db, transaction, STORE_NAMES.sessions, { keyPath: 'session_id' }, [
                { name: 'transect_record_id', keyPath: 'transect_record_id' },
                { name: 'survey_date', keyPath: 'survey_date' },
                { name: 'transect_date', keyPath: ['transect_record_id', 'survey_date'] },
                { name: 'deleted_at', keyPath: 'deleted_at' }
            ]);

            createStore(db, transaction, STORE_NAMES.animalRecords, { keyPath: 'record_id' }, [
                { name: 'session_id', keyPath: 'session_id' },
                { name: 'event_id', keyPath: 'event_id', options: { unique: true } },
                { name: 'deleted_at', keyPath: 'deleted_at' }
            ]);

            createStore(db, transaction, STORE_NAMES.drafts, { keyPath: 'draft_id' }, [
                { name: 'session_id', keyPath: 'session_id' },
                { name: 'updated_at', keyPath: 'updated_at' }
            ]);

            createStore(db, transaction, STORE_NAMES.settings, { keyPath: 'key' });
            createStore(db, transaction, STORE_NAMES.counters, { keyPath: 'key' });

            createStore(db, transaction, STORE_NAMES.reservedEventIds, { keyPath: 'event_id' });

            createStore(db, transaction, STORE_NAMES.reservedSessionNumbers, { keyPath: 'reservation_id' }, [
                { name: 'transect_date', keyPath: ['transect_record_id', 'survey_date'] }
            ]);

            // 内部自动备份仓库，不参与普通业务数据导出，避免备份文件递归膨胀。
            createStore(db, transaction, STORE_NAMES.backupSnapshots, { keyPath: 'snapshot_id' });
        };

        request.onsuccess = () => {
            const db = request.result;

            db.onversionchange = () => {
                db.close();
                databasePromise = null;
            };

            resolve(db);
        };

        request.onerror = () => {
            databasePromise = null;
            reject(request.error || new Error('打开本地数据库失败。'));
        };

        request.onblocked = () => {
            console.warn('EcoSurvey 数据库升级被其他打开的页面阻止，请关闭其他 EcoSurvey 页面后重试。');
        };
    });

    return databasePromise;
}

/**
 * 执行 IndexedDB 事务。
 * action 必须同步创建并返回请求结果；不要在 action 内跨 await 操作事务。
 */
async function runTransaction(storeNames, mode, action) {
    const db = await openDatabase();

    return new Promise((resolve, reject) => {
        let result;
        let actionError = null;
        const transaction = db.transaction(storeNames, mode);

        transaction.oncomplete = () => resolve(result);
        transaction.onerror = () => reject(transaction.error || new Error('数据库事务失败。'));
        transaction.onabort = () => reject(
            actionError || transaction.error || new Error('数据库事务已中止。')
        );

        try {
            result = action(transaction);
        } catch (error) {
            actionError = error;
            transaction.abort();
        }
    });
}

function requestToPromise(request) {
    return new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error || new Error('数据库请求失败。'));
    });
}

/** 读取单条记录。 */
async function getRecord(storeName, key) {
    return runTransaction(storeName, 'readonly', transaction =>
        requestToPromise(transaction.objectStore(storeName).get(key))
    );
}

/** 读取对象仓库中的全部记录。 */
async function getAllRecords(storeName) {
    return runTransaction(storeName, 'readonly', transaction =>
        requestToPromise(transaction.objectStore(storeName).getAll())
    );
}

/** 新增或更新记录。 */
async function putRecord(storeName, record) {
    return runTransaction(storeName, 'readwrite', transaction =>
        requestToPromise(transaction.objectStore(storeName).put(record))
    );
}

/**
 * 通用物理删除仅允许用于非业务核心仓库。
 * 项目、任务、样线、场次、动物记录和草稿必须通过各自业务服务处理，
 * 避免绕过级联删除、恢复标记及永久编号保留规则。
 * counters 和编号保留仓库也不允许通过此通用入口删除。
 */
const DIRECT_DELETE_ALLOWED_STORES = new Set([
    STORE_NAMES.meta,
    STORE_NAMES.settings
]);

async function deleteRecord(storeName, key) {
    if (!DIRECT_DELETE_ALLOWED_STORES.has(storeName)) {
        throw new Error(
            `禁止通过通用接口物理删除仓库“${storeName}”。请使用对应业务服务。`
        );
    }

    return runTransaction(storeName, 'readwrite', transaction =>
        requestToPromise(transaction.objectStore(storeName).delete(key))
    );
}

/**
 * 原子递增计数器。
 * 用于生成系统样线识别码等连续编号，避免并发操作取得相同序号。
 */
async function nextCounter(key, initialValue = 0) {
    const db = await openDatabase();

    return new Promise((resolve, reject) => {
        const transaction = db.transaction(STORE_NAMES.counters, 'readwrite');
        const store = transaction.objectStore(STORE_NAMES.counters);
        const request = store.get(key);
        let nextValue = null;

        request.onsuccess = () => {
            const current = request.result?.value ?? initialValue;
            nextValue = current + 1;
            store.put({ key, value: nextValue });
        };

        transaction.oncomplete = () => resolve(nextValue);
        transaction.onerror = () => reject(transaction.error || new Error('计数器更新失败。'));
        transaction.onabort = () => reject(transaction.error || new Error('计数器更新已中止。'));
    });
}

/**
 * 永久保留事件编号。
 * 使用 add 而非 put：如果编号已存在，IndexedDB 会拒绝重复写入。
 */
async function reserveEventId(eventId, recordId = null) {
    return runTransaction(STORE_NAMES.reservedEventIds, 'readwrite', transaction =>
        requestToPromise(
            transaction.objectStore(STORE_NAMES.reservedEventIds).add({
                event_id: eventId,
                record_id: recordId,
                reserved_at: new Date().toISOString()
            })
        )
    );
}

/**
 * 请求浏览器保留本地存储空间。
 * 不支持或用户拒绝时返回 false，由应用层向用户提示。
 */
async function requestPersistentStorage() {
    if (!navigator.storage?.persist) return false;

    try {
        return await navigator.storage.persist();
    } catch (error) {
        console.warn('申请持久化存储失败：', error);
        return false;
    }
}

export {
    DB_NAME,
    DB_VERSION,
    STORE_NAMES,
    openDatabase,
    runTransaction,
    getRecord,
    getAllRecords,
    putRecord,
    deleteRecord,
    nextCounter,
    reserveEventId,
    requestPersistentStorage
};
