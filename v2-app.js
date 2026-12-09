import {
  createProject,
  getProject,
  listProjects,
  updateProject,
  softDeleteProject
} from './project-service.js';
import { createTask, getTask, listTasks, updateTask, softDeleteTask } from './task-service.js';
import {
  createTransect, getTransect, listTransects, updateTransect,
  copyTransect, getSuggestedSessionData, softDeleteTransect
} from './transect-service.js';
import {
  createSession, getSession, listSessions, updateSession,
  softDeleteSession, getBeijingDate
} from './session-service.js';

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
  addTask: $('addTaskButton'),
  addTransect: $('addTransectButton'),
  transectDialog: $('transectDialog'), transectForm: $('transectForm'),
  transectDialogTitle: $('transectDialogTitle'), transectId: $('transectId'),
  transectCode: $('transectCode'), transectName: $('transectName'),
  transectTask: $('transectTask'), transectRemark: $('transectRemark'),
  transectFormError: $('transectFormError'), saveTransect: $('saveTransectButton'),
  sessionDialog: $('sessionDialog'), sessionForm: $('sessionForm'),
  sessionDialogTitle: $('sessionDialogTitle'), sessionId: $('sessionId'),
  sessionTransectId: $('sessionTransectId'), sessionDate: $('sessionDate'),
  sessionObservers: $('sessionObservers'), sessionIdentifiers: $('sessionIdentifiers'),
  sessionRecorder: $('sessionRecorder'), sessionWeather: $('sessionWeather'),
  sessionRemark: $('sessionRemark'), sessionFormError: $('sessionFormError'),
  saveSession: $('saveSessionButton'),
  taskDialog: $('taskDialog'), taskForm: $('taskForm'), taskDialogTitle: $('taskDialogTitle'),
  taskId: $('taskId'), taskName: $('taskName'), taskProject: $('taskProject'),
  taskStatus: $('taskStatus'), taskStartDate: $('taskStartDate'), taskEndDate: $('taskEndDate'),
  taskObservers: $('taskObservers'), taskIdentifiers: $('taskIdentifiers'),
  taskRecorder: $('taskRecorder'), taskRemark: $('taskRemark'),
  taskFormError: $('taskFormError'), saveTask: $('saveTaskButton'),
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
let taskDialogMode = 'create';
let transectDialogMode = 'create';
let sessionDialogMode = 'create';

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


function renderTasks(tasks, projects) {
  if (!tasks.length) { elements.tasks.innerHTML = emptyState('暂无任务。点击“新建任务”建立调查任务。'); return; }
  const byId = new Map(projects.map(p => [p.project_id, p]));
  elements.tasks.innerHTML = tasks.map(task => {
    const project = task.project_id ? byId.get(task.project_id) : null;
    const subtitle = [project ? `项目：${project.project_name}` : '独立任务', task.planned_start_date ? `开始：${task.planned_start_date}` : '', task.planned_end_date ? `结束：${task.planned_end_date}` : ''].filter(Boolean).join(' · ');
    return `<article class="record-card task-card"><div class="record-main"><div class="record-title">${escapeHtml(task.task_name)}</div><div class="record-subtitle">${escapeHtml(subtitle)}</div>${task.remark ? `<div class="record-remark">${escapeHtml(task.remark)}</div>` : ''}</div><div class="record-actions"><span class="record-tag">${escapeHtml(task.status || '未开始')}</span><button class="button button-small button-secondary" data-task-action="view" data-id="${escapeHtml(task.task_id)}" type="button">查看</button><button class="button button-small button-secondary" data-task-action="edit" data-id="${escapeHtml(task.task_id)}" type="button">编辑</button><button class="button button-small button-danger" data-task-action="delete" data-id="${escapeHtml(task.task_id)}" type="button">删除</button></div></article>`;
  }).join('');
}
function splitPeople(value) { return String(value || '').split(/\r?\n/).map(v => v.trim()).filter(Boolean); }
function fillTaskProjects(projects, selected='') {
  elements.taskProject.innerHTML = '<option value="">独立任务（不关联项目）</option>' + projects.map(p => `<option value="${escapeHtml(p.project_id)}">${escapeHtml(p.project_name)}（${escapeHtml(p.project_code)}）</option>`).join('');
  elements.taskProject.value = selected || '';
}
function openTaskDialog(mode, task, projects) {
  taskDialogMode=mode; elements.taskForm.reset(); elements.taskFormError.textContent='';
  elements.taskId.value=task?.task_id || ''; elements.taskName.value=task?.task_name || '';
  fillTaskProjects(projects, task?.project_id || '');
  elements.taskStatus.value=task?.status || '未开始';
  elements.taskStartDate.value=task?.planned_start_date || ''; elements.taskEndDate.value=task?.planned_end_date || '';
  elements.taskObservers.value=(task?.default_observers || []).join('\n');
  elements.taskIdentifiers.value=(task?.default_identifiers || []).join('\n');
  elements.taskRecorder.value=task?.default_recorder || ''; elements.taskRemark.value=task?.remark || '';
  const ro=mode==='view'; elements.taskDialogTitle.textContent=mode==='create'?'新建任务':mode==='edit'?'编辑任务':'任务详情';
  elements.saveTask.hidden=ro; elements.saveTask.textContent=mode==='edit'?'保存修改':'保存任务';
  for(const el of elements.taskForm.querySelectorAll('input:not([type="hidden"]),textarea,select')) el.disabled=ro;
  elements.taskDialog.showModal(); if(!ro) elements.taskName.focus();
}
function closeTaskDialog(){ if(elements.taskDialog.open) elements.taskDialog.close(); }
async function handleTaskAction(action,id){
  try {
    const task=await getTask(id);
    if(!task || task.deleted_at){await loadDashboard('任务已不存在，列表已刷新。');return;}
    if(action==='view'||action==='edit'){openTaskDialog(action,task,await listProjects());return;}
    if(action==='delete'){
      if(!window.confirm(`确定删除任务“${task.task_name}”吗？\\n\\n任务删除会级联软删除其下属样线、调查场次、动物记录和草稿。`))return;
      const result=await softDeleteTask(id);
      if(!result){await loadDashboard('任务状态已变化，列表已刷新。');return;}
      await loadDashboard('任务已删除；其下属数据按级联规则软删除。');
    }
  } catch(error){console.error('任务操作失败：',error);setStatus(`任务操作失败：${error?.message || '未知错误'}`,true);}
}
async function saveTask(event){
  event.preventDefault(); if(taskDialogMode==='view')return;
  elements.saveTask.disabled=true; elements.taskFormError.textContent='';
  const data={task_name:elements.taskName.value,project_id:elements.taskProject.value || null,status:elements.taskStatus.value,
    planned_start_date:elements.taskStartDate.value || null,planned_end_date:elements.taskEndDate.value || null,
    default_observers:splitPeople(elements.taskObservers.value),default_identifiers:splitPeople(elements.taskIdentifiers.value),
    default_recorder:elements.taskRecorder.value,remark:elements.taskRemark.value};
  try{
    if(taskDialogMode==='edit'){const r=await updateTask(elements.taskId.value,data);if(!r)throw Error('任务不存在或已删除，无法修改。');}
    else await createTask(data);
    closeTaskDialog();await loadDashboard(taskDialogMode==='edit'?'任务修改已保存。':'任务创建成功。');
  }catch(error){console.error('任务保存失败：',error);elements.taskFormError.textContent=error?.message || '保存失败，请检查输入后重试。';}
  finally{elements.saveTask.disabled=false;}
}


function fillTransectTasks(tasks, selected='') {
  elements.transectTask.innerHTML = '<option value="">独立样线</option>' + tasks.map(t => `<option value="${escapeHtml(t.task_id)}">${escapeHtml(t.task_name)}</option>`).join('');
  elements.transectTask.value = selected || '';
}
function openTransectDialog(mode, transect=null, tasks=[]) {
  transectDialogMode=mode; elements.transectForm.reset(); elements.transectFormError.textContent='';
  elements.transectId.value=transect?.transect_record_id || '';
  elements.transectCode.value=transect?.transect_code || '';
  elements.transectName.value=transect?.transect_name || '';
  elements.transectRemark.value=transect?.remark || '';
  fillTransectTasks(tasks, transect?.task_id || '');
  const ro=mode==='view';
  elements.transectDialogTitle.textContent=mode==='create'?'新建样线':mode==='edit'?'编辑样线':'样线详情';
  elements.saveTransect.hidden=ro; elements.saveTransect.textContent=mode==='edit'?'保存修改':'保存样线';
  for(const el of elements.transectForm.querySelectorAll('input:not([type="hidden"]),textarea,select')) el.disabled=ro;
  elements.transectDialog.showModal(); if(!ro) elements.transectCode.focus();
}
function closeTransectDialog(){if(elements.transectDialog.open)elements.transectDialog.close();}
async function handleTransectAction(action,id) {
  try {
    const transect=await getTransect(id);
    if(!transect || transect.deleted_at){await loadDashboard('样线已不存在，列表已刷新。');return;}
    if(action==='view'||action==='edit'){openTransectDialog(action,transect,await listTasks());return;}
    if(action==='enter'){
      const sessions=await listSessions({transect_record_id:id});
      if(sessions.length){
        const latest=[...sessions].sort((a,b)=>String(b.survey_date||'').localeCompare(String(a.survey_date||''))||String(b.updated_at||'').localeCompare(String(a.updated_at||'')))[0];
        openSessionDialog('view',latest,transect);
      } else {
        const created=await createSession({transect_record_id:id});
        await loadDashboard('已为该样线创建默认调查场次。');
        openSessionDialog('edit',created,transect);
      }
      return;
    }
    if(action==='again'){
      const suggested=await getSuggestedSessionData({source_transect_id:id}) || {};
      openSessionDialog('create',{...suggested,transect_record_id:id,survey_date:getBeijingDate()},transect);
      return;
    }
    if(action==='copy'){
      const code=window.prompt('请输入复制后样线的新编号：');
      if(code===null)return;
      await copyTransect(id,{transect_code:code});
      await loadDashboard('样线复制成功。');
      return;
    }
    if(action==='delete'){
      if(!window.confirm(`确定删除样线“${transect.transect_code}”吗？\\n\\n该操作会级联软删除其下属调查场次、动物记录和草稿。`))return;
      await softDeleteTransect(id); await loadDashboard('样线及其下属数据已软删除。');
    }
  } catch(error){console.error('样线操作失败：',error);setStatus(`样线操作失败：${error?.message || '未知错误'}`,true);}
}
async function saveTransect(event){
  event.preventDefault(); if(transectDialogMode==='view')return;
  elements.saveTransect.disabled=true;elements.transectFormError.textContent='';
  const data={transect_code:elements.transectCode.value,transect_name:elements.transectName.value,
    task_id:elements.transectTask.value||null,remark:elements.transectRemark.value};
  try{
    if(transectDialogMode==='edit'){const r=await updateTransect(elements.transectId.value,data);if(!r)throw Error('样线不存在或已删除，无法修改。');}
    else await createTransect(data);
    closeTransectDialog();await loadDashboard(transectDialogMode==='edit'?'样线修改已保存。':'样线创建成功。');
  }catch(error){elements.transectFormError.textContent=error?.message||'保存失败，请检查输入。';}
  finally{elements.saveTransect.disabled=false;}
}
function openSessionDialog(mode,session,transect){
  sessionDialogMode=mode;elements.sessionForm.reset();elements.sessionFormError.textContent='';
  elements.sessionId.value=session?.session_id||'';elements.sessionTransectId.value=transect.transect_record_id;
  elements.sessionDate.value=session?.survey_date||getBeijingDate();
  elements.sessionObservers.value=(session?.observers||[]).join('\\n');
  elements.sessionIdentifiers.value=(session?.identifiers||[]).join('\\n');
  elements.sessionRecorder.value=session?.recorder||'';elements.sessionWeather.value=session?.weather||'';
  elements.sessionRemark.value=session?.remark||'';
  const ro=mode==='view';elements.sessionDialogTitle.textContent=mode==='create'?'再次调查 · 新建场次':mode==='edit'?'编辑调查场次':`场次详情 · ${session?.session_number||''}`;
  elements.saveSession.hidden=ro;elements.saveSession.textContent=mode==='edit'?'保存修改':'创建场次';
  for(const el of elements.sessionForm.querySelectorAll('input,textarea'))el.disabled=ro;
  elements.sessionDialog.showModal();
}
function closeSessionDialog(){if(elements.sessionDialog.open)elements.sessionDialog.close();}
async function saveSession(event){
  event.preventDefault();if(sessionDialogMode==='view')return;
  elements.saveSession.disabled=true;elements.sessionFormError.textContent='';
  const data={transect_record_id:elements.sessionTransectId.value,survey_date:elements.sessionDate.value,
    observers:splitPeople(elements.sessionObservers.value),identifiers:splitPeople(elements.sessionIdentifiers.value),
    recorder:elements.sessionRecorder.value,weather:elements.sessionWeather.value,remark:elements.sessionRemark.value};
  try{
    if(sessionDialogMode==='edit'){const r=await updateSession(elements.sessionId.value,data);if(!r)throw Error('场次不存在或已删除，无法修改。');}
    else await createSession(data);
    closeSessionDialog();await loadDashboard(sessionDialogMode==='edit'?'场次修改已保存。':'调查场次创建成功。');
  }catch(error){elements.sessionFormError.textContent=error?.message||'保存失败，请检查输入。';}
  finally{elements.saveSession.disabled=false;}
}
async function handleSessionAction(action,id){
  try{
    const session=await getSession(id);if(!session||session.deleted_at){await loadDashboard('场次已不存在，列表已刷新。');return;}
    const transect=await getTransect(session.transect_record_id);
    if(action==='view'||action==='edit'){openSessionDialog(action,session,transect);return;}
    if(action==='delete'){
      if(!window.confirm(`确定删除场次“${session.session_number}”（${session.survey_date}）吗？该场次下的动物记录和草稿也会被软删除。`))return;
      await softDeleteSession(id);await loadDashboard('调查场次及其下属数据已软删除。');
    }
  }catch(error){console.error('场次操作失败：',error);setStatus(`场次操作失败：${error?.message||'未知错误'}`,true);}
}

function renderTransects(transects,taskById){
  if(!transects.length){elements.transects.innerHTML=emptyState('暂无样线。点击“新建样线”建立调查样线。');return;}
  elements.transects.innerHTML=transects.map(t=>{
    const task=t.task_id?taskById.get(t.task_id):null;
    const subtitle=[`系统编号：${t.system_code}`,task?`任务：${task.task_name}`:'独立样线'].join(' · ');
    return `<article class="record-card"><div class="record-main"><div class="record-title">${escapeHtml([t.transect_code,t.transect_name].filter(Boolean).join(' · '))}</div><div class="record-subtitle">${escapeHtml(subtitle)}</div>${t.remark?`<div class="record-remark">${escapeHtml(t.remark)}</div>`:''}</div><div class="record-actions"><button class="button button-small button-primary" data-transect-action="enter" data-id="${escapeHtml(t.transect_record_id)}" type="button">进入调查</button><button class="button button-small button-secondary" data-transect-action="again" data-id="${escapeHtml(t.transect_record_id)}" type="button">再次调查</button><button class="button button-small button-secondary" data-transect-action="view" data-id="${escapeHtml(t.transect_record_id)}" type="button">查看</button><button class="button button-small button-secondary" data-transect-action="edit" data-id="${escapeHtml(t.transect_record_id)}" type="button">编辑</button><button class="button button-small button-secondary" data-transect-action="copy" data-id="${escapeHtml(t.transect_record_id)}" type="button">复制</button><button class="button button-small button-danger" data-transect-action="delete" data-id="${escapeHtml(t.transect_record_id)}" type="button">删除</button></div></article>`;
  }).join('');
}
function renderSessions(sessions,transectById){
  if(!sessions.length){elements.sessions.innerHTML=emptyState('暂无调查场次。进入样线后可创建默认场次，或选择再次调查。');return;}
  elements.sessions.innerHTML=sessions.map(s=>{
    const t=transectById.get(s.transect_record_id);
    return `<article class="record-card"><div class="record-main"><div class="record-title">${escapeHtml(`${s.survey_date} · ${s.session_number}`)}</div><div class="record-subtitle">${escapeHtml(t?`样线：${t.transect_code}`:'关联样线不可用')}${s.observers?.length?` · 调查人员：${escapeHtml(s.observers.join('、'))}`:''}</div></div><div class="record-actions"><span class="record-tag">${escapeHtml(s.weather||'未记录天气')}</span><button class="button button-small button-secondary" data-session-action="view" data-id="${escapeHtml(s.session_id)}" type="button">查看</button><button class="button button-small button-secondary" data-session-action="edit" data-id="${escapeHtml(s.session_id)}" type="button">编辑</button><button class="button button-small button-danger" data-session-action="delete" data-id="${escapeHtml(s.session_id)}" type="button">删除</button></div></article>`;
  }).join('');
}

function setStatus(message, isError = false) {
  elements.status.textContent = message;
  elements.status.classList.toggle('error', isError);
}

async function loadDashboard(successMessage = '数据读取成功。') {
  elements.refresh.disabled = true;
  elements.addProject.disabled = true;
  elements.addTask.disabled = true;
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
    fillTaskProjects(projects, elements.taskProject.value);

    renderTasks(tasks, projects);

    renderTransects(transects, taskById);
    renderSessions(sessions, transectById);

    elements.lastUpdated.textContent = `最近读取：${new Date().toLocaleString('zh-CN', { hour12: false })}`;
    setStatus(successMessage);
  } catch (error) {
    console.error('V2 数据读取失败：', error);
    setStatus(`读取失败：${error?.message || '未知错误'}。请检查数据库初始化和模块加载情况。`, true);
  } finally {
    elements.refresh.disabled = false;
    elements.addProject.disabled = false;
    elements.addTask.disabled = false;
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
elements.addTask.addEventListener('click', async () => openTaskDialog('create', null, await listProjects()));
elements.addTransect.addEventListener('click',async()=>openTransectDialog('create',null,await listTasks()));
elements.transects.addEventListener('click',event=>{const b=event.target.closest('button[data-transect-action][data-id]');if(b)handleTransectAction(b.dataset.transectAction,b.dataset.id);});
elements.sessions.addEventListener('click',event=>{const b=event.target.closest('button[data-session-action][data-id]');if(b)handleSessionAction(b.dataset.sessionAction,b.dataset.id);});
elements.transectForm.addEventListener('submit',saveTransect);
elements.sessionForm.addEventListener('submit',saveSession);
$('closeTransectDialog').addEventListener('click',closeTransectDialog);
$('cancelTransectDialog').addEventListener('click',closeTransectDialog);
$('closeSessionDialog').addEventListener('click',closeSessionDialog);
$('cancelSessionDialog').addEventListener('click',closeSessionDialog);
elements.tasks.addEventListener('click', event => { const b=event.target.closest('button[data-task-action][data-id]'); if(b) handleTaskAction(b.dataset.taskAction,b.dataset.id); });
elements.taskForm.addEventListener('submit', saveTask);
$('closeTaskDialog').addEventListener('click', closeTaskDialog);
$('cancelTaskDialog').addEventListener('click', closeTaskDialog);
elements.projects.addEventListener('click', event => {
  const button = event.target.closest('button[data-action][data-id]');
  if (!button) return;
  handleProjectAction(button.dataset.action, button.dataset.id);
});
elements.form.addEventListener('submit', saveProject);
$('closeProjectDialog').addEventListener('click', closeProjectDialog);
$('cancelProjectDialog').addEventListener('click', closeProjectDialog);

loadDashboard();
