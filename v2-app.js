import { listProjects } from './project-service.js';
import { listTasks } from './task-service.js';
import { listTransects } from './transect-service.js';
import { listSessions } from './session-service.js';

const $ = id => document.getElementById(id);

const elements = {
  refresh: $('refreshButton'),
  status: $('statusMessage'),
  lastUpdated: $('lastUpdated'),
  projects: $('projectsList'),
  tasks: $('tasksList'),
  transects: $('transectsList'),
  sessions: $('sessionsList')
};

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, character => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[character]);
}

function emptyState(message) {
  return `<div class="empty-state">${escapeHtml(message)}</div>`;
}

function renderRecords(target, records, getTitle, getSubtitle, getTag, emptyMessage) {
  if (!records.length) {
    target.innerHTML = emptyState(emptyMessage);
    return;
  }

  target.innerHTML = records.map(record => `
    <article class="record-card">
      <div class="record-main">
        <div class="record-title">${escapeHtml(getTitle(record))}</div>
        <div class="record-subtitle">${escapeHtml(getSubtitle(record) || '暂无补充信息')}</div>
      </div>
      <span class="record-tag">${escapeHtml(getTag(record) || '未设置')}</span>
    </article>
  `).join('');
}

function setStatus(message, isError = false) {
  elements.status.textContent = message;
  elements.status.classList.toggle('error', isError);
}

async function loadDashboard() {
  elements.refresh.disabled = true;
  setStatus('正在读取 V2 数据库…');

  try {
    // 页面只调用业务服务模块，不直接访问 IndexedDB。
    const [projects, tasks, transects, sessions] = await Promise.all([
      listProjects(),
      listTasks(),
      listTransects(),
      listSessions()
    ]);

    const projectById = new Map(projects.map(item => [item.project_id, item]));
    const taskById = new Map(tasks.map(item => [item.task_id, item]));
    const transectById = new Map(transects.map(item => [item.transect_record_id, item]));

    $('projectCount').textContent = projects.length;
    $('taskCount').textContent = tasks.length;
    $('transectCount').textContent = transects.length;
    $('sessionCount').textContent = sessions.length;

    $('projectMeta').textContent = `${projects.length} 个有效项目`;
    $('taskMeta').textContent = `${tasks.length} 个有效任务`;
    $('transectMeta').textContent = `${transects.length} 条有效样线`;
    $('sessionMeta').textContent = `${sessions.length} 个有效场次`;

    renderRecords(
      elements.projects,
      projects,
      item => item.project_name,
      item => [item.project_code, item.project_leader && `负责人：${item.project_leader}`].filter(Boolean).join(' · '),
      item => item.project_code,
      '暂无项目。V2 数据库目前没有有效项目。'
    );

    renderRecords(
      elements.tasks,
      tasks,
      item => item.task_name,
      item => {
        const project = item.project_id ? projectById.get(item.project_id) : null;
        return [project ? `项目：${project.project_name}` : '独立任务', item.planned_start_date, item.planned_end_date].filter(Boolean).join(' · ');
      },
      item => item.status || '未设置状态',
      '暂无任务。'
    );

    renderRecords(
      elements.transects,
      transects,
      item => [item.transect_code, item.transect_name].filter(Boolean).join(' · '),
      item => {
        const task = item.task_id ? taskById.get(item.task_id) : null;
        return [`系统编号：${item.system_code}`, task ? `任务：${task.task_name}` : '独立样线'].join(' · ');
      },
      item => item.transect_group_id ? '分组样线' : '普通样线',
      '暂无样线。'
    );

    renderRecords(
      elements.sessions,
      sessions,
      item => `${item.survey_date} · ${item.session_number}`,
      item => {
        const transect = transectById.get(item.transect_record_id);
        return [
          transect ? `样线：${transect.transect_code}` : '关联样线不可用',
          item.observers?.length ? `调查人员：${item.observers.join('、')}` : ''
        ].filter(Boolean).join(' · ');
      },
      item => item.weather || '未记录天气',
      '暂无调查场次。'
    );

    elements.lastUpdated.textContent = `最近读取：${new Date().toLocaleString('zh-CN', { hour12: false })}`;
    setStatus('读取成功。当前页面为只读接入阶段，尚未开放新增、编辑和删除操作。');
  } catch (error) {
    console.error('V2 数据读取失败：', error);
    setStatus(`读取失败：${error?.message || '未知错误'}。请检查数据库初始化和模块加载情况。`, true);
  } finally {
    elements.refresh.disabled = false;
  }
}

elements.refresh.addEventListener('click', loadDashboard);
loadDashboard();
