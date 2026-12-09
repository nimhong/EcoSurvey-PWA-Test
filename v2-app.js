import {
  createProject,
  getProject,
  listProjects,
  updateProject,
  softDeleteProject
} from './project-service.js';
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
  sessions: $('sessionsList'),
  addProject: $('addProjectButton'),
  dialog: $('projectDialog'),
  form: $('projectForm'),
  dialogTitle: $('projectDialogTitle'),
  projectId: $('projectId'),
  projectCode: $('projectCode'),
  projectName: $('projectName'),
  projectLeader: $('projectLeader'),
  projectRemark: $('projectRemark'),
  formError: $('projectFormError'),
  saveProject: $('saveProjectButton')
};

let projectDialogMode = 'create';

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

function renderProjects(projects) {
  if (!projects.length) {
    elements.projects.innerHTML = emptyState('暂无项目。点击“新建项目”开始建立项目档案。');
    return;
  }

  elements.projects.innerHTML = projects.map(project => `
    <article class="record-card project-card" data-project-id="${escapeHtml(project.project_id)}">
      <div class="record-main">
        <div class="record-title">${escapeHtml(project.project_name)}</div>
        <div class="record-subtitle">
          ${escapeHtml(project.project_code)}
          ${project.project_leader ? ` · 负责人：${escapeHtml(project.project_leader)}` : ''}
        </div>
        ${project.remark ? `<div class="record-remark">${escapeHtml(project.remark)}</div>` : ''}
      </div>
      <div class="record-actions">
        <button class="button button-small button-secondary" type="button" data-action="view" data-id="${escapeHtml(project.project_id)}">查看</button>
        <button class="button button-small button-secondary" type="button" data-action="edit" data-id="${escapeHtml(project.project_id)}">编辑</button>
        <button class="button button-small button-danger" type="button" data-action="delete" data-id="${escapeHtml(project.project_id)}">删除</button>
      </div>
    </article>
  `).join('');
}

function setStatus(message, isError = false) {
  elements.status.textContent = message;
  elements.status.classList.toggle('error', isError);
}

async function loadDashboard(successMessage = '数据读取成功。') {
  elements.refresh.disabled = true;
  elements.addProject.disabled = true;
  setStatus('正在读取 V2 数据库…');

  try {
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

    renderProjects(projects);

    renderRecords(
      elements.tasks, tasks,
      item => item.task_name,
      item => {
        const project = item.project_id ? projectById.get(item.project_id) : null;
        return [project ? `项目：${project.project_name}` : '独立任务', item.planned_start_date, item.planned_end_date].filter(Boolean).join(' · ');
      },
      item => item.status || '未设置状态',
      '暂无任务。'
    );

    renderRecords(
      elements.transects, transects,
      item => [item.transect_code, item.transect_name].filter(Boolean).join(' · '),
      item => {
        const task = item.task_id ? taskById.get(item.task_id) : null;
        return [`系统编号：${item.system_code}`, task ? `任务：${task.task_name}` : '独立样线'].join(' · ');
      },
      item => item.transect_group_id ? '分组样线' : '普通样线',
      '暂无样线。'
    );

    renderRecords(
      elements.sessions, sessions,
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
    setStatus(successMessage);
  } catch (error) {
    console.error('V2 数据读取失败：', error);
    setStatus(`读取失败：${error?.message || '未知错误'}。请检查数据库初始化和模块加载情况。`, true);
  } finally {
    elements.refresh.disabled = false;
    elements.addProject.disabled = false;
  }
}

function openProjectDialog(mode, project = null) {
  projectDialogMode = mode;
  elements.form.reset();
  elements.formError.textContent = '';
  elements.projectId.value = project?.project_id || '';
  elements.projectCode.value = project?.project_code || '';
  elements.projectName.value = project?.project_name || '';
  elements.projectLeader.value = project?.project_leader || '';
  elements.projectRemark.value = project?.remark || '';

  const readOnly = mode === 'view';
  elements.dialogTitle.textContent = mode === 'create' ? '新建项目' : mode === 'edit' ? '编辑项目' : '项目详情';
  elements.saveProject.hidden = readOnly;
  elements.saveProject.textContent = mode === 'edit' ? '保存修改' : '保存项目';

  for (const input of elements.form.querySelectorAll('input:not([type="hidden"]), textarea')) {
    input.disabled = readOnly;
  }

  elements.dialog.showModal();
  if (!readOnly) elements.projectCode.focus();
}

function closeProjectDialog() {
  if (elements.dialog.open) elements.dialog.close();
}

async function handleProjectAction(action, projectId) {
  try {
    const project = await getProject(projectId);
    if (!project || project.deleted_at) {
      await loadDashboard('项目已不存在，列表已刷新。');
      return;
    }

    if (action === 'view') {
      openProjectDialog('view', project);
      return;
    }

    if (action === 'edit') {
      openProjectDialog('edit', project);
      return;
    }

    if (action === 'delete') {
      const confirmed = window.confirm(
        `确定删除项目“${project.project_name}”（${project.project_code}）吗？\n\n项目删除会级联软删除其下属任务、样线、调查场次和动物记录。`
      );
      if (!confirmed) return;

      const result = await softDeleteProject(projectId);
      if (!result) {
        await loadDashboard('项目状态已变化，列表已刷新。');
        return;
      }
      await loadDashboard('项目已删除；其下属数据按级联规则软删除。');
    }
  } catch (error) {
    console.error('项目操作失败：', error);
    setStatus(`项目操作失败：${error?.message || '未知错误'}`, true);
  }
}

async function saveProject(event) {
  event.preventDefault();
  if (projectDialogMode === 'view') return;

  elements.saveProject.disabled = true;
  elements.formError.textContent = '';

  const changes = {
    project_code: elements.projectCode.value,
    project_name: elements.projectName.value,
    project_leader: elements.projectLeader.value,
    remark: elements.projectRemark.value
  };

  try {
    if (projectDialogMode === 'edit') {
      const updated = await updateProject(elements.projectId.value, changes);
      if (!updated) throw new Error('项目不存在或已删除，无法修改。');
    } else {
      await createProject(changes);
    }

    closeProjectDialog();
    await loadDashboard(projectDialogMode === 'edit' ? '项目修改已保存。' : '项目创建成功。');
  } catch (error) {
    console.error('项目保存失败：', error);
    elements.formError.textContent = error?.message || '保存失败，请检查输入后重试。';
  } finally {
    elements.saveProject.disabled = false;
  }
}

elements.refresh.addEventListener('click', () => loadDashboard());
elements.addProject.addEventListener('click', () => openProjectDialog('create'));
elements.projects.addEventListener('click', event => {
  const button = event.target.closest('button[data-action][data-id]');
  if (!button) return;
  handleProjectAction(button.dataset.action, button.dataset.id);
});
elements.form.addEventListener('submit', saveProject);
$('closeProjectDialog').addEventListener('click', closeProjectDialog);
$('cancelProjectDialog').addEventListener('click', closeProjectDialog);

loadDashboard();
