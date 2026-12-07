/**
 * EcoSurvey V2 - 全库关联完整性检查
 *
 * 只读取数据并报告父子关联异常，不修改、恢复或删除任何记录。
 * 检查范围包括软删除记录，避免回收站中的异常关系被遗漏。
 */

import {
    STORE_NAMES,
    runTransaction
} from './db.js';

const CHECK_STORES = Object.freeze([
    STORE_NAMES.projects,
    STORE_NAMES.tasks,
    STORE_NAMES.transects,
    STORE_NAMES.sessions,
    STORE_NAMES.animalRecords,
    STORE_NAMES.drafts
]);

const ENTITY_ID_FIELDS = Object.freeze({
    project: 'project_id',
    task: 'task_id',
    transect: 'transect_record_id',
    session: 'session_id',
    animal_record: 'record_id',
    draft: 'draft_id'
});

function createIssue({
    code,
    entityType,
    record,
    relatedType,
    relatedId,
    message
}) {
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

/**
 * 对传入的数据执行纯关联分析。
 * 不访问数据库，也不修改传入的数据，便于使用独立测试数据验证。
 */
function analyzeDataIntegrity(data = {}) {
    const projects = data.projects || [];
    const tasks = data.tasks || [];
    const transects = data.transects || [];
    const sessions = data.sessions || [];
    const animalRecords = data.animalRecords || [];
    const drafts = data.drafts || [];

    const projectIds = new Set(projects.map(item => item.project_id));
    const taskIds = new Set(tasks.map(item => item.task_id));
    const transectIds = new Set(transects.map(item => item.transect_record_id));
    const sessionIds = new Set(sessions.map(item => item.session_id));

    const issues = [];

    for (const task of tasks) {
        if (task.project_id && !projectIds.has(task.project_id)) {
            issues.push(createIssue({
                code: 'TASK_PROJECT_NOT_FOUND',
                entityType: 'task',
                record: task,
                relatedType: 'project',
                relatedId: task.project_id,
                message: `任务 ${task.task_id} 关联的项目不存在。`
            }));
        }
    }

    for (const transect of transects) {
        if (transect.task_id && !taskIds.has(transect.task_id)) {
            issues.push(createIssue({
                code: 'TRANSECT_TASK_NOT_FOUND',
                entityType: 'transect',
                record: transect,
                relatedType: 'task',
                relatedId: transect.task_id,
                message: `样线 ${transect.transect_record_id} 关联的任务不存在。`
            }));
        }
    }

    for (const session of sessions) {
        if (!session.transect_record_id || !transectIds.has(session.transect_record_id)) {
            issues.push(createIssue({
                code: 'SESSION_TRANSECT_NOT_FOUND',
                entityType: 'session',
                record: session,
                relatedType: 'transect',
                relatedId: session.transect_record_id,
                message: `场次 ${session.session_id} 关联的样线不存在。`
            }));
        }
    }

    for (const record of animalRecords) {
        if (!record.session_id || !sessionIds.has(record.session_id)) {
            issues.push(createIssue({
                code: 'ANIMAL_SESSION_NOT_FOUND',
                entityType: 'animal_record',
                record,
                relatedType: 'session',
                relatedId: record.session_id,
                message: `动物记录 ${record.record_id} 关联的场次不存在。`
            }));
        }
    }

    for (const draft of drafts) {
        if (draft.session_id && !sessionIds.has(draft.session_id)) {
            issues.push(createIssue({
                code: 'DRAFT_SESSION_NOT_FOUND',
                entityType: 'draft',
                record: draft,
                relatedType: 'session',
                relatedId: draft.session_id,
                message: `草稿 ${draft.draft_id} 关联的场次不存在。`
            }));
        }
    }

    return {
        checked_at: new Date().toISOString(),
        record_counts: {
            projects: projects.length,
            tasks: tasks.length,
            transects: transects.length,
            sessions: sessions.length,
            animal_records: animalRecords.length,
            drafts: drafts.length
        },
        issue_count: issues.length,
        issues
    };
}

/**
 * 从正式数据库读取一致快照，再交由纯分析函数检查。
 * 数据库事务为 readonly，不写入任何对象仓库。
 */
async function checkDataIntegrity() {
    const data = await runTransaction(
        CHECK_STORES,
        'readonly',
        transaction => Promise.all(
            CHECK_STORES.map(storeName =>
                new Promise((resolve, reject) => {
                    const request = transaction.objectStore(storeName).getAll();
                    request.onsuccess = () => resolve(request.result || []);
                    request.onerror = () => reject(
                        request.error || new Error(`读取 ${storeName} 失败。`)
                    );
                })
            )
        )
    );

    const [
        projects,
        tasks,
        transects,
        sessions,
        animalRecords,
        drafts
    ] = data;

    return analyzeDataIntegrity({
        projects,
        tasks,
        transects,
        sessions,
        animalRecords,
        drafts
    });
}

export {
    analyzeDataIntegrity,
    checkDataIntegrity
};
