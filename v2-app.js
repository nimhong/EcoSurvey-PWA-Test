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
  softDeleteSession, restoreSession, getBeijingDate
} from './session-service.js';
import {
  ANIMAL_GROUPS, createAnimalRecord, convertDraftToAnimalRecord, getAnimalRecord,
  listAnimalRecords, updateAnimalRecord, softDeleteAnimalRecord, restoreAnimalRecord
} from './animal-service.js';
import { createDraft, getDraft, listDrafts, updateDraft, softDeleteDraft } from './draft-service.js';
import { checkDataIntegrity } from './integrity-service.js';
import { downloadBackup, importBackupText, getLatestAutomaticBackupInfo, restoreLatestAutomaticBackup } from './backup-service.js';


const FIELD_CATALOG = Object.freeze({
  batch: [
    {key:'weather',label:'天气',template:true},
    {key:'air_temperature',label:'气温',template:true},
    {key:'water_temperature',label:'水温',herpetology:true},
    {key:'humidity',label:'湿度',herpetology:true},
    {key:'ph',label:'pH值',herpetology:true},
    {key:'observers',label:'调查人员',template:true},
    {key:'identifiers',label:'物种鉴定人员',template:true},
    {key:'recorder',label:'记录员',template:true},
    {key:'transect_code_snapshot',label:'样线编号',template:true},
    {key:'main_habitat',label:'主要生境类型',template:true},
    {key:'disturbance_type',label:'人为干扰类型',template:true},
    {key:'disturbance_level',label:'人为干扰强度',template:true}
  ],
  record: [
    {key:'animal_group',label:'动物类群',fixed:true,required:true},
    {key:'subject',label:'调查对象',fixed:true},
    {key:'total_count',label:'个体总数',fixed:true},
    {key:'male_count',label:'雄性数量',fixed:true},
    {key:'female_count',label:'雌性数量',fixed:true},
    {key:'juvenile_count',label:'幼体数量',fixed:true},
    {key:'adult_count',label:'成体数量',herpetology:true},
    {key:'subadult_count',label:'亚成体数量',herpetology:true},
    {key:'tadpole_count',label:'蝌蚪数量',herpetology:true},
    {key:'egg_count',label:'卵数量',herpetology:true},
    {key:'perpendicular_distance_m',label:'截距（m）',template:true},
    {key:'local_habitat',label:'局部生境',template:true},
    {key:'behavior_type',label:'行为类型',herpetology:true},
    {key:'evidence_type',label:'证据类型'},
    {key:'remark',label:'备注',template:true}
  ]
});
const FIELD_TEMPLATE_DEFAULTS = Object.freeze({
  general: {batch:['weather','air_temperature','observers','identifiers','recorder','transect_code_snapshot','main_habitat','disturbance_type','disturbance_level'],record:['animal_group','subject','total_count','male_count','female_count','juvenile_count','perpendicular_distance_m','local_habitat','remark']},
  herpetology: {batch:['weather','air_temperature','water_temperature','humidity','ph','observers','identifiers','recorder','transect_code_snapshot','main_habitat','disturbance_type','disturbance_level'],record:['animal_group','subject','total_count','male_count','female_count','juvenile_count','adult_count','subadult_count','tadpole_count','egg_count','perpendicular_distance_m','local_habitat','behavior_type','remark']},
  blank: {batch:[],record:['animal_group','subject','total_count','male_count','female_count','juvenile_count']}
});
function makeFieldConfig(template='general', existing=null) {
  const base=FIELD_TEMPLATE_DEFAULTS[template]||FIELD_TEMPLATE_DEFAULTS.general;
  const config={version:1,template,batch:{},record:{}};
  for(const group of ['batch','record']){
    for(const field of FIELD_CATALOG[group]){
      const enabled=base[group].includes(field.key);
      config[group][field.key]=existing?.[group]?.[field.key]
        ? {...existing[group][field.key]}
        : {enabled:field.fixed?true:enabled,required:field.fixed?Boolean(field.required):false};
      if(field.fixed){config[group][field.key].enabled=true;config[group][field.key].required=Boolean(field.required);}
    }
  }
  return config;
}
function renderFieldConfig(config, root=elements.taskFieldConfigGroups) {
  root.innerHTML=['batch','record'].map(group=>`<section class="field-config-group"><h4>${group==='batch'?'调查场次字段':'动物事件字段'}</h4><div class="field-config-list">${FIELD_CATALOG[group].map(field=>{
    const setting=config[group][field.key], fixed=Boolean(field.fixed);
    return `<div class="field-config-row"><label class="field-config-enable"><input type="checkbox" data-field-group="${group}" data-field-key="${field.key}" data-field-prop="enabled" ${setting.enabled?'checked':''} ${fixed?'disabled':''}><span>${field.label}${fixed?'（固定）':''}</span></label><label class="field-config-required"><input type="checkbox" data-field-group="${group}" data-field-key="${field.key}" data-field-prop="required" ${setting.required?'checked':''} ${fixed?'disabled':''} ${!setting.enabled||fixed?'disabled':''}>必填</label></div>`;
  }).join('')}</div></section>`).join('');
}
function readFieldConfig(templateElement=elements.taskFieldTemplate, root=elements.taskFieldConfigGroups) {
  const config=makeFieldConfig(templateElement.value);
  for(const input of root.querySelectorAll('input[data-field-group]')){
    const {fieldGroup,fieldKey,fieldProp}=input.dataset;
    config[fieldGroup][fieldKey][fieldProp]=input.checked;
  }
  return config;
}

const $ = id => document.getElementById(id);

const elements = {
  refresh: $('refreshButton'),
  integrityButton: $('integrityCheckButton'),
  integritySummary: $('integritySummary'),
  integrityResults: $('integrityResults'),
  backupExportButton: $('backupExportButton'),
  backupImportButton: $('backupImportButton'),
  backupFileInput: $('backupFileInput'),
  backupRestoreButton: $('backupRestoreButton'),
  backupInfo: $('backupInfo'),
  status: $('statusMessage'),
  lastUpdated: $('lastUpdated'),
  projects: $('projectsList'),
  tasks: $('tasksList'),
  transects: $('transectsList'),
  sessions: $('sessionsList'),
  trashSessions: $('trashSessionsList'), trashAnimals: $('trashAnimalsList'),
  trashSessionCount: $('trashSessionCount'), trashAnimalCount: $('trashAnimalCount'),
  addProject: $('addProjectButton'),
  addTask: $('addTaskButton'),
  addTransect: $('addTransectButton'),
  transectDialog: $('transectDialog'), transectForm: $('transectForm'),
  transectDialogTitle: $('transectDialogTitle'), transectId: $('transectId'),
  transectCode: $('transectCode'), transectName: $('transectName'),
  transectTask: $('transectTask'), transectRemark: $('transectRemark'),
  transectFormError: $('transectFormError'), saveTransect: $('saveTransectButton'),
  transectFieldTemplate: $('transectFieldTemplate'), transectFieldConfigGroups: $('transectFieldConfigGroups'),
  sessionDialog: $('sessionDialog'), sessionForm: $('sessionForm'),
  sessionDialogTitle: $('sessionDialogTitle'), sessionId: $('sessionId'),
  sessionTransectId: $('sessionTransectId'), sessionDate: $('sessionDate'),
  sessionObservers: $('sessionObservers'), sessionIdentifiers: $('sessionIdentifiers'),
  sessionRecorder: $('sessionRecorder'), sessionWeatherChoices: $('sessionWeatherChoices'), sessionMainHabitatChoices: $('sessionMainHabitatChoices'),
  sessionAdditionalFields: $('sessionAdditionalFields'),
  sessionRemark: $('sessionRemark'), sessionFormError: $('sessionFormError'),
  saveSession: $('saveSessionButton'),
  sessionFieldConfigSnapshot: $('sessionFieldConfigSnapshot'),
  sessionAnimalRecords: $('sessionAnimalRecords'), sessionDrafts: $('sessionDrafts'),
  animalDialog: $('animalDialog'), animalForm: $('animalForm'),
  animalDialogTitle: $('animalDialogTitle'), animalFormFields: $('animalFormFields'),
  animalFormError: $('animalFormError'), saveAnimal: $('saveAnimalButton'),
  animalRecordId: $('animalRecordId'), saveDraft: $('saveDraftButton'),
  taskDialog: $('taskDialog'), taskForm: $('taskForm'), taskDialogTitle: $('taskDialogTitle'),
  taskId: $('taskId'), taskName: $('taskName'), taskProject: $('taskProject'),
  taskStatus: $('taskStatus'), taskStartDate: $('taskStartDate'), taskEndDate: $('taskEndDate'),
  taskObservers: $('taskObservers'), taskIdentifiers: $('taskIdentifiers'),
  taskRecorder: $('taskRecorder'), taskRemark: $('taskRemark'),
  taskFormError: $('taskFormError'), saveTask: $('saveTaskButton'),
  taskFieldTemplate: $('taskFieldTemplate'), taskFieldConfigGroups: $('taskFieldConfigGroups'),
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
let transectDialogTasks = [];
let sessionDialogMode = 'create';
let animalDialogMode = 'create';
let activeAnimalSession = null;
let activeAnimalConfig = null;
let activeAnimalDraft = null;

const NAV_STORAGE_KEY = 'ecosurvey-v2-navigation';
const navState = (() => {
  try {
    const saved = JSON.parse(localStorage.getItem(NAV_STORAGE_KEY) || '{}');
    return { page: ['projects','tasks','transects','sessions','events','system'].includes(saved.page) ? saved.page : 'projects', projectId: saved.projectId || '', taskId: saved.taskId || '', transectId: saved.transectId || '', sessionId: saved.sessionId || '' };
  } catch { return { page:'projects', projectId:'', taskId:'', transectId:'', sessionId:'' }; }
})();
let dashboardData = { projects:[], tasks:[], transects:[], sessions:[], deletedSessions:[], allAnimalRecords:[] };
function saveNavigationState() { try { localStorage.setItem(NAV_STORAGE_KEY, JSON.stringify(navState)); } catch (error) { console.warn('导航状态保存失败：', error); } }
function setNavigationContext(level, id) {
  if (level === 'project') { navState.projectId=id||''; navState.taskId=''; navState.transectId=''; navState.sessionId=''; }
  if (level === 'task') {
    navState.taskId=id||''; navState.transectId=''; navState.sessionId='';
    const task=dashboardData.tasks.find(item=>item.task_id===id);
    if(task?.project_id)navState.projectId=task.project_id;
  }
  if (level === 'transect') {
    navState.transectId=id||''; navState.sessionId='';
    const transect=dashboardData.transects.find(item=>item.transect_record_id===id);
    if(transect?.task_id)navState.taskId=transect.task_id;
    const task=dashboardData.tasks.find(item=>item.task_id===navState.taskId);
    if(task?.project_id)navState.projectId=task.project_id;
  }
  if (level === 'session') navState.sessionId=id||'';
  saveNavigationState();
}
function navigateToPage(page) {
  navState.page=page; saveNavigationState();
  document.querySelectorAll('[data-page-panel]').forEach(panel => panel.classList.toggle('is-active', panel.dataset.pagePanel === page));
  document.querySelectorAll('.nav-item[data-page]').forEach(button => {
    if (button.dataset.page === page) button.setAttribute('aria-current','page');
    else button.removeAttribute('aria-current');
  });
  $('systemManagementButton')?.classList.toggle('is-active', page === 'system');
  renderPageContext();
}
function renderPageContext() {
  const host=$('pageContext'); if(!host)return;
  const config={
    tasks:{label:'当前项目',value:navState.projectId,items:dashboardData.projects.map(x=>[x.project_id,x.project_name]),placeholder:'选择项目',level:'project'},
    transects:{label:'当前任务',value:navState.taskId,items:dashboardData.tasks.filter(x=>!navState.projectId||x.project_id===navState.projectId).map(x=>[x.task_id,x.task_name]),placeholder:'选择任务',level:'task'},
    sessions:{label:'当前样线',value:navState.transectId,items:dashboardData.transects.filter(x=>!navState.taskId||x.task_id===navState.taskId).map(x=>[x.transect_record_id,[x.transect_code,x.transect_name].filter(Boolean).join(' · ')]),placeholder:'选择样线',level:'transect'},
     events:{label:'当前场次',value:navState.sessionId,items:dashboardData.sessions.filter(x=>!navState.transectId||x.transect_record_id===navState.transectId).map(x=>[x.session_id,`${x.survey_date} · ${x.session_number||'未编号'}`]),placeholder:'选择调查场次',level:'session'}
  }[navState.page];
  if(!config){host.innerHTML='';return;}
  host.innerHTML='<label class="context-picker"><span>'+config.label+'</span><select id="pageContextSelect"><option value="">'+config.placeholder+'</option>'+config.items.map(([id,label])=>'<option value="'+escapeHtml(id)+'" '+(id===config.value?'selected':'')+'>'+escapeHtml(label)+'</option>').join('')+'</select></label>';
  const select=$('pageContextSelect');
  select.addEventListener('change',()=>{
    setNavigationContext(config.level,select.value);
    renderScopedPages();
  });
}
function validateNavigationContext() {
  if(navState.projectId&&!dashboardData.projects.some(x=>x.project_id===navState.projectId))navState.projectId='';
  if(navState.taskId&&!dashboardData.tasks.some(x=>x.task_id===navState.taskId))navState.taskId='';
  if(navState.transectId&&!dashboardData.transects.some(x=>x.transect_record_id===navState.transectId))navState.transectId='';
  if(navState.sessionId&&!dashboardData.sessions.some(x=>x.session_id===navState.sessionId))navState.sessionId='';
  const task=dashboardData.tasks.find(x=>x.task_id===navState.taskId); if(task?.project_id)navState.projectId=task.project_id;
  const transect=dashboardData.transects.find(x=>x.transect_record_id===navState.transectId); if(transect?.task_id)navState.taskId=transect.task_id;
  saveNavigationState();
}
function renderScopedPages() {
  const addSessionButton=$('addSessionPageButton');
  if(addSessionButton)addSessionButton.hidden=!navState.transectId||!dashboardData.transects.some(item=>item.transect_record_id===navState.transectId);
  const tasks=navState.projectId?dashboardData.tasks.filter(x=>x.project_id===navState.projectId):[];
  const transects=navState.taskId?dashboardData.transects.filter(x=>x.task_id===navState.taskId):[];
  const sessions=navState.transectId?dashboardData.sessions.filter(x=>x.transect_record_id===navState.transectId):[];
  const taskById=new Map(dashboardData.tasks.map(x=>[x.task_id,x]));
  const transectById=new Map(dashboardData.transects.map(x=>[x.transect_record_id,x]));
  renderProjects(dashboardData.projects);
  renderTasks(tasks,dashboardData.projects);
  renderTransects(transects,taskById);
  renderSessions(sessions,transectById);
  renderPageContext();
  if(navState.page==='events') renderEventsPage();
}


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
        <button class="button button-small button-primary" type="button" data-action="open-tasks" data-id="${escapeHtml(project.project_id)}">进入任务</button><button class="button button-small button-secondary" type="button" data-action="view" data-id="${escapeHtml(project.project_id)}">查看</button>
        <button class="button button-small button-secondary" type="button" data-action="edit" data-id="${escapeHtml(project.project_id)}">编辑</button>
        <button class="button button-small button-danger" type="button" data-action="delete" data-id="${escapeHtml(project.project_id)}">删除</button>
      </div>
    </article>
  `).join('');
}


function renderTasks(tasks, projects) {
  if (!tasks.length) { elements.tasks.innerHTML = emptyState(navState.projectId?'当前项目暂无任务。点击“新建任务”建立任务。':'请先选择项目，再查看该项目下的任务。'); return; }
  const byId = new Map(projects.map(p => [p.project_id, p]));
  elements.tasks.innerHTML = tasks.map(task => {
    const project = task.project_id ? byId.get(task.project_id) : null;
    const subtitle = [project ? `项目：${project.project_name}` : '独立任务', task.planned_start_date ? `开始：${task.planned_start_date}` : '', task.planned_end_date ? `结束：${task.planned_end_date}` : ''].filter(Boolean).join(' · ');
    return `<article class="record-card task-card"><div class="record-main"><div class="record-title">${escapeHtml(task.task_name)}</div><div class="record-subtitle">${escapeHtml(subtitle)}</div>${task.remark ? `<div class="record-remark">${escapeHtml(task.remark)}</div>` : ''}</div><div class="record-actions"><span class="record-tag">${escapeHtml(task.status || '未开始')}</span><button class="button button-small button-primary" data-task-action="open-transects" data-id="${escapeHtml(task.task_id)}" type="button">进入样线</button><button class="button button-small button-secondary" data-task-action="view" data-id="${escapeHtml(task.task_id)}" type="button">查看</button><button class="button button-small button-secondary" data-task-action="edit" data-id="${escapeHtml(task.task_id)}" type="button">编辑</button><button class="button button-small button-danger" data-task-action="delete" data-id="${escapeHtml(task.task_id)}" type="button">删除</button></div></article>`;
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
  const fieldConfig=task?.field_config;
  const template=fieldConfig?.template || 'general';
  elements.taskFieldTemplate.value=FIELD_TEMPLATE_DEFAULTS[template]?template:'general';
  renderFieldConfig(makeFieldConfig(elements.taskFieldTemplate.value,fieldConfig));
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
    if(action==='open-transects'){setNavigationContext('task',id);navigateToPage('transects');renderScopedPages();return;}
    if(action==='view'||action==='edit'){openTaskDialog(action,task,await listProjects());return;}
    if(action==='delete'){
      if(!window.confirm(`确定删除任务“${task.task_name}”吗？\n\n任务删除会级联软删除其下属样线、调查场次、动物记录和草稿。`))return;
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
    default_recorder:elements.taskRecorder.value,remark:elements.taskRemark.value,field_config:readFieldConfig()};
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
function getTransectDefaultFieldConfig(taskId, transect=null) {
  if (transect?.field_config) return transect.field_config;
  const task = transectDialogTasks.find(item => item.task_id === taskId);
  return task?.field_config || makeFieldConfig('general');
}
function renderTransectFieldConfig(config) {
  const template = config?.template || 'general';
  elements.transectFieldTemplate.value = FIELD_TEMPLATE_DEFAULTS[template] ? template : 'general';
  renderFieldConfig(makeFieldConfig(elements.transectFieldTemplate.value, config), elements.transectFieldConfigGroups);
}
function openTransectDialog(mode, transect=null, tasks=[]) {
  transectDialogMode=mode; transectDialogTasks=tasks;
  elements.transectForm.reset(); elements.transectFormError.textContent='';
  elements.transectId.value=transect?.transect_record_id || '';
  elements.transectCode.value=transect?.transect_code || '';
  elements.transectName.value=transect?.transect_name || '';
  elements.transectRemark.value=transect?.remark || '';
  fillTransectTasks(tasks, transect?.task_id || '');
  renderTransectFieldConfig(getTransectDefaultFieldConfig(transect?.task_id || '', transect));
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
      setNavigationContext('transect',id);
      if(sessions.length===0){
        const created=await createSession({transect_record_id:id});
        setNavigationContext('session',created.session_id);
        await loadDashboard('已创建首次调查场次，请查看场次信息并进入动物事件记录。');
        openSessionDialog('edit',created,transect);
      }else if(sessions.length===1){
        setNavigationContext('session',sessions[0].session_id);
        openSessionDialog('view',sessions[0],transect);
      }else{
        navigateToPage('sessions');
        await loadDashboard('请选择本次要进入的调查场次。');
      }
      return;
    }
    if(action==='again'){
      setNavigationContext('transect',id);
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
      if(!window.confirm(`确定删除样线“${transect.transect_code}”吗？\n\n该操作会级联软删除其下属调查场次、动物记录和草稿。`))return;
      await softDeleteTransect(id); await loadDashboard('样线及其下属数据已软删除。');
    }
  } catch(error){console.error('样线操作失败：',error);setStatus(`样线操作失败：${error?.message || '未知错误'}`,true);}
}
async function saveTransect(event){
  event.preventDefault(); if(transectDialogMode==='view')return;
  elements.saveTransect.disabled=true;elements.transectFormError.textContent='';
  const data={transect_code:elements.transectCode.value,transect_name:elements.transectName.value,
    task_id:elements.transectTask.value||null,remark:elements.transectRemark.value,
    field_config:readFieldConfig(elements.transectFieldTemplate,elements.transectFieldConfigGroups)};
  try{
    if(transectDialogMode==='edit'){const r=await updateTransect(elements.transectId.value,data);if(!r)throw Error('样线不存在或已删除，无法修改。');}
    else await createTransect(data);
    closeTransectDialog();await loadDashboard(transectDialogMode==='edit'?'样线修改已保存。':'样线创建成功。');
  }catch(error){elements.transectFormError.textContent=error?.message||'保存失败，请检查输入。';}
  finally{elements.saveTransect.disabled=false;}
}
function renderSessionFieldConfigSnapshot(config) {
  const root = elements.sessionFieldConfigSnapshot;
  if (!root) {
    console.error('场次字段配置快照容器不存在：sessionFieldConfigSnapshot');
    return;
  }

  if (!config || typeof config !== 'object') {
    root.innerHTML = '<p class="field-config-empty">该场次没有保存字段配置快照。</p>';
    return;
  }

  const groups = [
    ['batch', '调查场次字段'],
    ['record', '动物事件字段']
  ];

  try {
    root.innerHTML = groups.map(([group, title]) => {
      const groupConfig = config[group] && typeof config[group] === 'object'
        ? config[group]
        : {};
      const fields = FIELD_CATALOG[group]
        .filter(field => groupConfig[field.key]?.enabled === true)
        .map(field => {
          const setting = groupConfig[field.key];
          return `<span class="session-field-chip">${escapeHtml(field.label)}${setting.required ? '<b>必填</b>' : ''}</span>`;
        });

      return `<section class="session-snapshot-group"><h4>${title}</h4><div class="session-snapshot-fields">${fields.length ? fields.join('') : '<span class="field-config-empty">未启用字段</span>'}</div></section>`;
    }).join('');
  } catch (error) {
    console.error('场次字段配置快照渲染失败：', error, config);
    root.innerHTML = '<p class="field-config-empty">字段配置读取异常，请刷新页面后重试。</p>';
  }
}
function renderChoiceChips(host,options,selected=[],name='choice'){
  if(!host)return;
  const chosen=new Set(selected);
  host.innerHTML=options.map(option=>`<label class="choice-chip"><input type="checkbox" name="${name}" value="${escapeHtml(option)}" ${chosen.has(option)?'checked':''}><span>${escapeHtml(option)}</span></label>`).join('');
}
function renderSessionAdditionalFields(config, session = null) {
  const host = elements.sessionAdditionalFields;
  if (!host) return;

  const additionalFields = [
    {key:'air_temperature',label:'气温',type:'number',step:'0.1'},
    {key:'water_temperature',label:'水温',type:'number',step:'0.1'},
    {key:'humidity',label:'湿度',type:'number',step:'0.1'},
    {key:'ph',label:'pH值',type:'number',step:'0.1'},
    {key:'disturbance_type',label:'人为干扰类型',type:'multi-select',options:DISTURBANCE_TYPE_OPTIONS},
    {key:'disturbance_level',label:'人为干扰程度',type:'select',options:DISTURBANCE_LEVEL_OPTIONS}
  ];

  const enabledFields = additionalFields.filter(field => config?.batch?.[field.key]?.enabled === true);
  host.innerHTML = enabledFields.map(field => {
    const setting = config.batch[field.key];
    const value = session?.[field.key] ?? '';
    const required = setting.required ? 'required' : '';
    const label = `${field.label}${setting.required ? ' <span>*</span>' : ''}`;
    if (field.type === 'multi-select') {
      const selected = Array.isArray(value) ? value : value ? [value] : [];
      return `<fieldset class="choice-panel session-multi-choice"><legend>${label}</legend><div class="choice-chip-list">${field.options.map(option => `<label class="choice-chip"><input type="checkbox" data-session-field="${field.key}" value="${escapeHtml(option)}" ${selected.includes(option) ? 'checked' : ''}><span>${escapeHtml(option)}</span></label>`).join('')}</div></fieldset>`;
    }
    if (field.type === 'select') {
      return `<label for="session_${field.key}">${label}</label><select id="session_${field.key}" data-session-field="${field.key}" ${required}><option value="">请选择</option>${field.options.map(option => `<option value="${escapeHtml(option)}" ${value === option ? 'selected' : ''}>${escapeHtml(option)}</option>`).join('')}</select>`;
    }
    const step = field.step ? `step="${field.step}"` : '';
    return `<label for="session_${field.key}">${label}</label>
      <input id="session_${field.key}" data-session-field="${field.key}" type="${field.type}" ${step} value="${escapeHtml(value)}" ${required}>`;
  }).join('');
}

function collectSessionAdditionalFields() {
  const values = {};
  const fields = [...elements.sessionAdditionalFields.querySelectorAll('[data-session-field]')];
  for (const input of fields) {
    const key = input.dataset.sessionField;
    if (input.type === 'checkbox') {
      if (!Array.isArray(values[key])) values[key] = [];
      if (input.checked) values[key].push(input.value);
    } else {
      values[key] = input.value.trim();
    }
  }
  return values;
}

function openSessionDialog(mode,session,transect){
  $('sessionEnterEventsButton').hidden=mode!=='view';
  sessionDialogMode=mode;elements.sessionForm.reset();elements.sessionFormError.textContent='';
  elements.sessionId.value=session?.session_id||'';elements.sessionTransectId.value=transect.transect_record_id;
  elements.sessionDate.value=session?.survey_date||getBeijingDate();
  elements.sessionObservers.value=(session?.observers||[]).join('\n');
  elements.sessionIdentifiers.value=(session?.identifiers||[]).join('\n');
  elements.sessionRecorder.value=session?.recorder||'';
  renderChoiceChips(elements.sessionWeatherChoices,WEATHER_OPTIONS,Array.isArray(session?.weather)?session.weather:String(session?.weather||'').split(/[、,，]/).map(v=>v.trim()).filter(Boolean),'session-weather');
  renderChoiceChips(elements.sessionMainHabitatChoices,HABITAT_OPTIONS,Array.isArray(session?.main_habitat)?session.main_habitat:[],'session-main-habitat');
  elements.sessionRemark.value=session?.remark||'';
  const sessionFieldConfig = session?.field_config_snapshot ?? transect?.field_config ?? null;
  renderSessionFieldConfigSnapshot(sessionFieldConfig);
  renderSessionAdditionalFields(sessionFieldConfig, session);
  // 新建场次尚无 session_id，必须清空上一次场次的动物记录，防止旧记录残留在新场次窗口。
  activeAnimalSession = mode === 'create' ? null : (session?.session_id || null);
  activeAnimalConfig = session?.field_config_snapshot ?? transect?.field_config ?? null;
  const addAnimalButton = elements.sessionAnimalRecords.parentElement.querySelector('[data-action="add-animal-record"]');
  if (mode === 'create') {
    elements.sessionAnimalRecords.innerHTML = emptyState('场次创建后，方可新增本场次的动物事件记录。');
    elements.sessionDrafts.innerHTML = emptyState('场次创建后，方可暂存本场次的草稿。');
    if (addAnimalButton) addAnimalButton.hidden = true;
  } else {
    if (addAnimalButton) addAnimalButton.hidden = false;
    if (activeAnimalSession) {
      loadSessionAnimalRecords(activeAnimalSession);
      loadSessionDrafts(activeAnimalSession);
    } else {
      elements.sessionAnimalRecords.innerHTML = emptyState('本场次暂无动物事件记录。');
      elements.sessionDrafts.innerHTML = emptyState('本场次暂无草稿。');
    }
  }
  const ro=mode==='view';elements.sessionDialogTitle.textContent=mode==='create'?'再次调查 · 新建场次':mode==='edit'?'编辑调查场次':`场次详情 · ${session?.session_number||''}`;
  elements.saveSession.hidden=ro;elements.saveSession.textContent=mode==='edit'?'保存修改':'创建场次';
  for(const el of elements.sessionForm.querySelectorAll('input,textarea,select'))el.disabled=ro;
  elements.sessionDialog.showModal();
}
function closeSessionDialog(){if(elements.sessionDialog.open)elements.sessionDialog.close();}
async function saveSession(event){
  event.preventDefault();if(sessionDialogMode==='view')return;
  elements.saveSession.disabled=true;elements.sessionFormError.textContent='';
  const data={transect_record_id:elements.sessionTransectId.value,survey_date:elements.sessionDate.value,
    observers:splitPeople(elements.sessionObservers.value),identifiers:splitPeople(elements.sessionIdentifiers.value),
    recorder:elements.sessionRecorder.value,weather:[...elements.sessionWeatherChoices.querySelectorAll('input:checked')].map(input=>input.value).join('、'),main_habitat:[...elements.sessionMainHabitatChoices.querySelectorAll('input:checked')].map(input=>input.value),...collectSessionAdditionalFields(),remark:elements.sessionRemark.value};
  try{
    let savedSession;
    if(sessionDialogMode==='edit'){savedSession=await updateSession(elements.sessionId.value,data);if(!savedSession)throw Error('场次不存在或已删除，无法修改。');}
    else savedSession=await createSession(data);
    setNavigationContext('session',savedSession.session_id);
    closeSessionDialog();
    await loadDashboard(sessionDialogMode==='edit'?'场次修改已保存。':'调查场次创建成功。');
    const transect=await getTransect(savedSession.transect_record_id);
    openSessionDialog('view',savedSession,transect);
  }catch(error){elements.sessionFormError.textContent=error?.message||'保存失败，请检查输入。';}
  finally{elements.saveSession.disabled=false;}
}

const HABITAT_OPTIONS = ['针叶林','针阔混交林','落叶阔叶林','常绿阔叶林','灌丛','草地','草坡','农田','果园','河流','湖泊','湿地/沼泽','裸地','裸岩','居民区','其他'];
const WEATHER_OPTIONS = ['晴','多云','阴','小雨','中雨','大雨','雷雨','雪','雾'];
const DISTURBANCE_TYPE_OPTIONS = ['道路','建筑','农业活动','放牧','采集','旅游活动','施工','其他'];
const DISTURBANCE_LEVEL_OPTIONS = ['无','轻','中','重'];
const GENERAL_BEHAVIOR_OPTIONS = ['移动','休息','觅食','饮水','发声','警戒','逃逸','争斗','繁殖','筑巢/筑穴','其他'];
const HERPETOLOGY_BEHAVIOR_OPTIONS = ['晒背','运动','交配','争斗','觅食','休息'];
const EVIDENCE_OPTIONS = ['目击','粪便','声音','痕迹','遗留物'];
const ANIMAL_FIELD_META = {
  animal_group:{label:'动物类群',type:'select',required:true},
  subject:{label:'调查对象',type:'text'},
  total_count:{label:'个体总数',type:'number'},
  male_count:{label:'雄性数量',type:'number'},
  female_count:{label:'雌性数量',type:'number'},
  adult_count:{label:'成体数量',type:'number'},
  subadult_count:{label:'亚成体数量',type:'number'},
  juvenile_count:{label:'幼体数量',type:'number'},
  tadpole_count:{label:'蝌蚪数量',type:'number'},
  egg_count:{label:'卵数量',type:'number'},
  perpendicular_distance_m:{label:'截距（m）',type:'distance'},
  local_habitat:{label:'局部生境',type:'select',options:HABITAT_OPTIONS},
  behavior_type:{label:'行为类型',type:'checks'},
  evidence_type:{label:'证据类型',type:'checks',options:EVIDENCE_OPTIONS},
  remark:{label:'备注',type:'textarea'}
};
function animalFieldConfig(config,key){
  return config?.record?.[key] || {enabled:false,required:false};
}
function renderAnimalFormFields(config,record=null){
  const host=elements.animalFormFields;
  const keys=FIELD_CATALOG.record.map(field=>field.key);
  host.innerHTML=keys.map(key=>{
    const meta=ANIMAL_FIELD_META[key];
    const setting=animalFieldConfig(config,key);
    const value=record?.[key];
    const hasOldValue=Array.isArray(value)?value.length>0:value!==null&&value!==undefined&&value!=='';
    const enabled=setting.enabled===true || (Boolean(record)&&hasOldValue);
    if(!enabled)return '';
    const locked=setting.enabled!==true && Boolean(record)&&hasOldValue;
    const required=setting.required===true && !locked;
    const label=meta.label+(required?' <span>*</span>':'')+(locked?'（历史字段，只读）':'');
    if(meta.type==='select'){
      const options=meta.options||ANIMAL_GROUPS;
      const legacyOption=value&&!options.includes(value)?`<option value="${escapeHtml(value)}" selected>${escapeHtml(value)}（历史值）</option>`:'';
      return `<label for="animal_${key}">${label}</label><select id="animal_${key}" data-animal-field="${key}" ${required?'required':''} ${locked?'disabled':''}><option value="">请选择</option>${legacyOption}${options.map(v=>`<option value="${escapeHtml(v)}" ${value===v?'selected':''}>${escapeHtml(v)}</option>`).join('')}</select>`;
    }
    if(meta.type==='checks'){
      const selected=Array.isArray(value)?value:[];
      const options=key==='behavior_type'?(config?.template==='herpetology'?HERPETOLOGY_BEHAVIOR_OPTIONS:GENERAL_BEHAVIOR_OPTIONS):(meta.options||[]);
      const legacyOptions=selected.filter(option=>!options.includes(option));
      const allOptions=[...legacyOptions,...options];
      return `<fieldset class="animal-choice-group"><legend>${label}</legend><div class="animal-choice-list choice-chips">${allOptions.map(option=>`<label><input type="checkbox" data-animal-field="${key}" value="${escapeHtml(option)}" ${selected.includes(option)?'checked':''} ${locked?'disabled':''}><span>${escapeHtml(option)}${legacyOptions.includes(option)?'（历史值）':''}</span></label>`).join('')}</div></fieldset>`;
    }
    if(locked){
      const display=meta.type==='textarea'?String(value):String(value);
      return `<label>${label}</label><div class="animal-readonly-value">${escapeHtml(display)}</div>`;
    }
    if(meta.type==='textarea'){
      return `<label for="animal_${key}">${label}</label><textarea id="animal_${key}" data-animal-field="${key}" rows="3" ${required?'required':''}>${escapeHtml(value??'')}</textarea>`;
    }
    const inputType=meta.type==='number'||meta.type==='distance'?'number':'text';
    const step=meta.type==='distance'?'0.1':'1';
    const min=inputType==='number'?'min="0"':'';
    return `<label for="animal_${key}">${label}</label><input id="animal_${key}" data-animal-field="${key}" type="${inputType}" ${inputType==='number'?min:''} ${inputType==='number'?`step="${step}"`:''} value="${escapeHtml(value??'')}" ${required?'required':''}>`;
  }).join('');
}
function openAnimalDialog(mode,record=null,draft=null){
  animalDialogMode=mode;
  activeAnimalDraft=draft;
  elements.animalForm.reset();
  elements.animalFormError.textContent='';
  elements.animalRecordId.value=record?.record_id||draft?.draft_id||'';
  const formRecord=draft?draft.form_data:record;
  elements.animalDialogTitle.textContent=mode==='edit'?'编辑动物事件':mode==='draft'?'继续填写草稿':'新增动物事件';
  renderAnimalFormFields(activeAnimalConfig,formRecord);
  elements.saveAnimal.textContent=mode==='edit'?'保存修改':mode==='draft'?'正式保存事件':'保存记录';
  elements.saveDraft.hidden=mode==='edit';
  elements.animalDialog.showModal();
}
async function loadSessionAnimalRecords(sessionId){
  const records=await listAnimalRecords({session_id:sessionId});
  if(!elements.sessionAnimalRecords)return;
  if(!records.length){
    elements.sessionAnimalRecords.innerHTML=emptyState('本场次暂无动物事件记录。');
    return;
  }
  elements.sessionAnimalRecords.innerHTML=records.map(record=>{
    const counts=[['总数',record.total_count],['雄',record.male_count],['雌',record.female_count],['幼体',record.juvenile_count]]
      .filter(([,v])=>v!==null&&v!==undefined).map(([k,v])=>`${k}：${v}`).join(' · ');
    const subtitle=[record.animal_group,record.subject,counts].filter(Boolean).join(' · ');
    return `<article class="record-card animal-record-card"><div class="record-main"><div class="record-title">${escapeHtml(record.event_id||'未分配编号')}</div><div class="record-subtitle">${escapeHtml(subtitle||'未填写对象信息')}</div>${record.remark?`<div class="record-remark">${escapeHtml(record.remark)}</div>`:''}</div><div class="record-actions"><button class="button button-small button-secondary" data-animal-action="copy-note" data-id="${escapeHtml(record.record_id)}" type="button">复制备注</button><button class="button button-small button-secondary" data-animal-action="edit" data-id="${escapeHtml(record.record_id)}" type="button">编辑</button><button class="button button-small button-danger" data-animal-action="delete" data-id="${escapeHtml(record.record_id)}" type="button">删除</button></div></article>`;
  }).join('');
}
function collectAnimalFormData(){
  const data={...(activeAnimalDraft?.form_data||{}),session_id:activeAnimalSession};
  for(const key of Object.keys(ANIMAL_FIELD_META)){
    const meta=ANIMAL_FIELD_META[key];
    if(meta.type==='checks'){
      const inputs=elements.animalFormFields.querySelectorAll(`input[data-animal-field="${key}"]`);
      if(inputs.length || !Object.prototype.hasOwnProperty.call(data,key)){
        data[key]=[...elements.animalFormFields.querySelectorAll(`input[data-animal-field="${key}"]:checked`)].map(input=>input.value);
      }
    }else{
      const input=elements.animalFormFields.querySelector(`[data-animal-field="${key}"]`);
      if(input)data[key]=input.value;
    }
  }
  return data;
}

async function saveDraft(){
  elements.saveDraft.disabled=true;
  elements.animalFormError.textContent='';
  try{
    const data=collectAnimalFormData();
    const saved=activeAnimalDraft
      ? await updateDraft(activeAnimalDraft.draft_id,{form_data:data})
      : await createDraft({session_id:activeAnimalSession,form_data:data});
    if(!saved)throw new Error('草稿不存在或已删除，无法保存。');
    if(elements.animalDialog.open)elements.animalDialog.close();
    activeAnimalDraft=null;
    await loadSessionDrafts(activeAnimalSession);
    if(navState.page==='events')await renderEventsPage();
    setStatus('草稿已暂存，尚未生成事件编号。');
  }catch(error){
    console.error('草稿暂存失败：',error);
    elements.animalFormError.textContent=error?.message||'草稿暂存失败，请重试。';
  }finally{elements.saveDraft.disabled=false;}
}

async function saveAnimal(event){
  event.preventDefault();
  elements.saveAnimal.disabled=true;
  elements.animalFormError.textContent='';
  const data=collectAnimalFormData();
  for(const [key,meta] of Object.entries(ANIMAL_FIELD_META)){
    if(!animalFieldConfig(activeAnimalConfig,key).required || meta.type!=='checks')continue;
    if(!data[key]?.length){
      elements.animalFormError.textContent=`${meta.label}至少选择一项。`;
      elements.saveAnimal.disabled=false;
      return;
    }
  }
  try{
    if(animalDialogMode==='edit'){
      const updated=await updateAnimalRecord(elements.animalRecordId.value,data);
      if(!updated)throw new Error('动物记录不存在或已删除，无法修改。');
    }else if(animalDialogMode==='draft'){
      const converted=await convertDraftToAnimalRecord(elements.animalRecordId.value,data);
      if(!converted)throw new Error('草稿已不存在或已转换，请刷新后核对记录。');
    }else{
      await createAnimalRecord(data);
    }
    if(elements.animalDialog.open)elements.animalDialog.close();
    activeAnimalDraft=null;
    await loadSessionAnimalRecords(activeAnimalSession);
    await loadSessionDrafts(activeAnimalSession);
    await loadDashboard(animalDialogMode==='draft'?'草稿已正式保存为动物事件。':'动物事件记录已保存。');
  }catch(error){
    console.error('动物事件保存失败：',error);
    elements.animalFormError.textContent=error?.message||'保存失败，请检查填写内容。';
  }finally{elements.saveAnimal.disabled=false;}
}
async function renderEventsPage(){
  const summary=$('eventSessionSummary'),list=$('eventsList'),draftsHost=$('eventDraftsList');
  if(!summary||!list||!draftsHost)return;
  const session=navState.sessionId?dashboardData.sessions.find(item=>item.session_id===navState.sessionId):null;
  if(!session){activeAnimalSession=null;activeAnimalConfig=null;$('eventMeta').textContent='未选择场次';summary.innerHTML=emptyState('请先选择调查场次，再查看或新增动物事件记录。');list.innerHTML='';draftsHost.innerHTML='';$('addEventPageButton').disabled=true;return;}
  const transect=dashboardData.transects.find(item=>item.transect_record_id===session.transect_record_id);
  activeAnimalSession=session.session_id;activeAnimalConfig=session.field_config_snapshot??transect?.field_config??null;
  $('eventMeta').textContent='当前场次记录';
  summary.innerHTML=`<div class="event-context-card"><strong>当前调查：${escapeHtml(session.survey_date)} · ${escapeHtml(transect?.transect_code||session.transect_code_snapshot||'样线不可用')}</strong><span><b>调查场次：</b>${escapeHtml(session.session_number||'未编号')}</span><span>调查人员：${escapeHtml((session.observers||[]).join('、')||'未填写')}</span></div>`;
  $('addEventPageButton').disabled=false;
  const [records,drafts]=await Promise.all([listAnimalRecords({session_id:session.session_id}),listDrafts({session_id:session.session_id})]);
  list.innerHTML=records.length?records.map(record=>`<article class="record-card animal-record-card"><div class="record-main"><div class="record-title">${escapeHtml(record.event_id||'未分配编号')}</div><div class="record-subtitle">${escapeHtml([record.animal_group,record.subject].filter(Boolean).join(' · ')||'未填写调查对象')}</div></div><div class="record-actions"><button class="button button-small button-primary" data-animal-action="copy-note" data-id="${escapeHtml(record.record_id)}" type="button">复制文本</button><button class="button button-small button-secondary" data-animal-action="edit" data-id="${escapeHtml(record.record_id)}" type="button">编辑</button><button class="button button-small button-danger" data-animal-action="delete" data-id="${escapeHtml(record.record_id)}" type="button">删除</button></div></article>`).join(''):emptyState('本场次暂无动物事件记录。点击“新建事件”开始记录。');
  draftsHost.innerHTML=drafts.length?drafts.map(draft=>{const data=draft.form_data||{};return `<article class="record-card draft-record-card"><div class="record-main"><div class="record-title">未完成草稿</div><div class="record-subtitle">${escapeHtml([data.animal_group,data.subject].filter(Boolean).join(' · ')||'尚未填写调查对象')}</div></div><div class="record-actions"><button class="button button-small button-secondary" data-draft-action="edit" data-id="${escapeHtml(draft.draft_id)}" type="button">继续填写</button><button class="button button-small button-danger" data-draft-action="delete" data-id="${escapeHtml(draft.draft_id)}" type="button">删除草稿</button></div></article>`;}).join(''):emptyState('本场次暂无未完成草稿。');
}
function buildAnimalNote(record){
  return FIELD_CATALOG.record.filter(field=>{const value=record[field.key];return Array.isArray(value)?value.length>0:value!==null&&value!==undefined&&String(value).trim()!=='';}).map(field=>field.label+'：'+(Array.isArray(record[field.key])?record[field.key].join('、'):record[field.key])).join('\n');
}

async function loadSessionDrafts(sessionId){
  const drafts=await listDrafts({session_id:sessionId});
  if(!elements.sessionDrafts)return;
  if(!drafts.length){elements.sessionDrafts.innerHTML=emptyState('本场次暂无草稿。');return;}
  elements.sessionDrafts.innerHTML=drafts.map(draft=>{
    const data=draft.form_data||{};
    const summary=[data.animal_group,data.subject].filter(Boolean).join(' · ')||'尚未填写调查对象';
    const updated=draft.updated_at?new Date(draft.updated_at).toLocaleString('zh-CN',{hour12:false}):'';
    return `<article class="record-card animal-record-card draft-record-card"><div class="record-main"><div class="record-title">未完成草稿</div><div class="record-subtitle">${escapeHtml(summary)}</div><div class="record-subtitle">最近暂存：${escapeHtml(updated)}</div></div><div class="record-actions"><button class="button button-small button-secondary" data-draft-action="edit" data-id="${escapeHtml(draft.draft_id)}" type="button">继续填写</button><button class="button button-small button-danger" data-draft-action="delete" data-id="${escapeHtml(draft.draft_id)}" type="button">删除草稿</button></div></article>`;
  }).join('');
}

async function handleDraftAction(action,id){
  try{
    const draft=await getDraft(id);
    if(!draft){await loadSessionDrafts(activeAnimalSession);return;}
    if(action==='edit'){openAnimalDialog('draft',null,draft);return;}
    if(action==='delete'){
      if(!window.confirm('确定删除这份草稿吗？草稿删除后不会生成动物事件，也不会占用事件编号。'))return;
      const removed=await softDeleteDraft(id);
      if(!removed)throw new Error('草稿不存在或已删除。');
      await loadSessionDrafts(activeAnimalSession);
      if(navState.page==='events')await renderEventsPage();
      setStatus('草稿已删除。');
    }
  }catch(error){
    console.error('草稿操作失败：',error);
    setStatus(`草稿操作失败：${error?.message||'未知错误'}`,true);
  }
}

function buildSessionNote(session,transect){
  const values={...session,transect_code_snapshot:transect?.transect_code||session.transect_code_snapshot||''};
  return FIELD_CATALOG.batch.filter(field=>{
    const value=values[field.key];
    if(field.key==='transect_code_snapshot')return true;
    return Array.isArray(value)?value.length>0:value!==null&&value!==undefined&&String(value).trim()!=='';
  }).map(field=>{
    const value=values[field.key];
    return field.label+'：'+(Array.isArray(value)?value.join('、'):String(value??'').trim());
  }).join('\n');
}

async function copyTextToClipboard(text){
  if(navigator.clipboard&&window.isSecureContext){await navigator.clipboard.writeText(text);return;}
  const field=document.createElement('textarea');
  field.value=text;field.setAttribute('readonly','');
  field.style.position='fixed';field.style.opacity='0';field.style.pointerEvents='none';
  document.body.appendChild(field);field.select();
  const copied=document.execCommand('copy');field.remove();
  if(!copied)throw new Error('当前浏览器不允许复制到剪贴板。');
}

async function handleAnimalAction(action,id){
  try{
    const record=await getAnimalRecord(id);
    if(!record||record.deleted_at)return;
    if(action==='copy-note'){
      const note=buildAnimalNote(record);
      if(!note){setStatus('当前事件没有已填写的字段可复制。',true);return;}
      try{await copyTextToClipboard(note);setStatus('已复制全部已填写字段，可粘贴到两步路备注。');}
      catch(error){setStatus(`复制失败：${error?.message||'请检查浏览器剪贴板权限。'}`,true);}
      return;
    }
    if(action==='edit'){openAnimalDialog('edit',record);return;}
    if(action==='delete'){
      if(!window.confirm(`确定删除事件记录“${record.event_id}”吗？事件编号将永久保留，不会重新使用。`))return;
      await softDeleteAnimalRecord(id);
      await loadSessionAnimalRecords(activeAnimalSession);
      await loadDashboard('动物事件记录已删除。');
      if(navState.page==='events')await renderEventsPage();
    }
  }catch(error){console.error('动物事件操作失败：',error);setStatus(`动物事件操作失败：${error?.message||'未知错误'}`,true);}
}

async function handleSessionAction(action,id){
  try{
    const session=await getSession(id);if(!session||session.deleted_at){await loadDashboard('场次已不存在，列表已刷新。');return;}
    const transect=await getTransect(session.transect_record_id);
    if(action==='copy-note'){
      const note=buildSessionNote(session,transect);
      try{await copyTextToClipboard(note);setStatus('已复制调查场次信息，包含样线编号，可粘贴到两步路备注。');}
      catch(error){setStatus(`复制失败：${error?.message||'请检查浏览器剪贴板权限。'}`,true);}
      return;
    }
    if(action==='enter'){setNavigationContext('session',id);navigateToPage('events');renderScopedPages();return;}
    if(action==='view'||action==='edit'){openSessionDialog(action,session,transect);return;}
    if(action==='delete'){
      if(!window.confirm(`确定删除场次“${session.session_number}”（${session.survey_date}）吗？该场次下的动物记录和草稿也会被软删除。`))return;
      await softDeleteSession(id);await loadDashboard('调查场次及其下属数据已软删除。');
    }
  }catch(error){console.error('场次操作失败：',error);setStatus(`场次操作失败：${error?.message||'未知错误'}`,true);}
}

function renderTransects(transects,taskById){
  if(!transects.length){elements.transects.innerHTML=emptyState(navState.taskId?'当前任务暂无样线。点击“新建样线”建立调查样线。':'请先选择任务，再查看该任务下的样线。');return;}
  elements.transects.innerHTML=transects.map(t=>{
    const task=t.task_id?taskById.get(t.task_id):null;
    const subtitle=[`系统编号：${t.system_code}`,task?`任务：${task.task_name}`:'独立样线'].join(' · ');
    return `<article class="record-card"><div class="record-main"><div class="record-title">${escapeHtml([t.transect_code,t.transect_name].filter(Boolean).join(' · '))}</div><div class="record-subtitle">${escapeHtml(subtitle)}</div>${t.remark?`<div class="record-remark">${escapeHtml(t.remark)}</div>`:''}</div><div class="record-actions"><button class="button button-small button-primary" data-transect-action="enter" data-id="${escapeHtml(t.transect_record_id)}" type="button">进入调查</button><button class="button button-small button-secondary" data-transect-action="again" data-id="${escapeHtml(t.transect_record_id)}" type="button">再次调查</button><button class="button button-small button-secondary" data-transect-action="view" data-id="${escapeHtml(t.transect_record_id)}" type="button">查看</button><button class="button button-small button-secondary" data-transect-action="edit" data-id="${escapeHtml(t.transect_record_id)}" type="button">编辑</button><button class="button button-small button-secondary" data-transect-action="copy" data-id="${escapeHtml(t.transect_record_id)}" type="button">复制</button><button class="button button-small button-danger" data-transect-action="delete" data-id="${escapeHtml(t.transect_record_id)}" type="button">删除</button></div></article>`;
  }).join('');
}
function renderSessions(sessions,transectById){
  if(!sessions.length){elements.sessions.innerHTML=emptyState('当前样线暂无调查场次。请返回样线管理，点击“进入调查”开始首次调查。');return;}
  elements.sessions.innerHTML=sessions.map(s=>{
    const t=transectById.get(s.transect_record_id);
    const primaryTitle = `${s.survey_date} · ${t?.transect_code || '样线不可用'}`;
    const subtitle = [`调查场次：${s.session_number || '未编号'}`,s.observers?.length?`调查人员：${s.observers.join('、')}`:'' ].filter(Boolean).join(' · ');
    return `<article class="record-card"><div class="record-main"><div class="record-title">${escapeHtml(primaryTitle)}</div><div class="record-subtitle">${escapeHtml(subtitle)}</div></div><div class="record-actions"><span class="record-tag">${escapeHtml(s.weather||'未记录天气')}</span><button class="button button-small button-primary" data-session-action="copy-note" data-id="${escapeHtml(s.session_id)}" type="button">复制文本</button><button class="button button-small button-secondary" data-session-action="enter" data-id="${escapeHtml(s.session_id)}" type="button">进入调查</button><button class="button button-small button-secondary" data-session-action="view" data-id="${escapeHtml(s.session_id)}" type="button">查看</button><button class="button button-small button-secondary" data-session-action="edit" data-id="${escapeHtml(s.session_id)}" type="button">编辑</button><button class="button button-small button-danger" data-session-action="delete" data-id="${escapeHtml(s.session_id)}" type="button">删除</button></div></article>`;
  }).join('');
}


function renderTrash(deletedSessions,deletedAnimals,activeSessions,transectById){
  elements.trashSessionCount.textContent=String(deletedSessions.length);
  elements.trashAnimalCount.textContent=String(deletedAnimals.length);
  if(!deletedSessions.length){
    elements.trashSessions.innerHTML=emptyState('没有已删除的调查场次。');
  }else{
    elements.trashSessions.innerHTML=deletedSessions.map(session=>{
      const transect=transectById.get(session.transect_record_id);
      const cascaded=Number(session.deleted_at?1:0);
      return `<article class="record-card trash-record-card"><div class="record-main"><div class="record-title">${escapeHtml(session.survey_date)} · ${escapeHtml(transect?.transect_code||'样线不可用')} · ${escapeHtml(session.session_number||'')}</div><div class="record-subtitle">调查场次已删除 · ${escapeHtml(session.deleted_at||'')}</div></div><div class="record-actions"><button class="button button-small button-primary" data-trash-action="restore-session" data-id="${escapeHtml(session.session_id)}" type="button">恢复场次及其记录</button></div></article>`;
    }).join('');
  }
  if(!deletedAnimals.length){
    elements.trashAnimals.innerHTML=emptyState('没有单独删除的动物事件记录。');
  }else{
    const sessionById=new Map([...activeSessions].map(item=>[item.session_id,item]));
    elements.trashAnimals.innerHTML=deletedAnimals.map(record=>{
      const session=sessionById.get(record.session_id);
      const title=record.event_id||'未分配编号';
      const subtitle=[record.animal_group,record.subject,session?`${session.survey_date} · ${session.session_number}`:'所属场次已删除'].filter(Boolean).join(' · ');
      return `<article class="record-card trash-record-card"><div class="record-main"><div class="record-title">${escapeHtml(title)}</div><div class="record-subtitle">${escapeHtml(subtitle)}</div></div><div class="record-actions"><button class="button button-small button-primary" data-trash-action="restore-animal" data-id="${escapeHtml(record.record_id)}" type="button" ${session?'':'disabled'}>恢复记录</button></div></article>`;
    }).join('');
  }
}
async function handleTrashAction(action,id){
  try{
    if(action==='restore-session'){
      const confirmed=window.confirm('恢复该调查场次？本次由场次级联删除的动物事件记录和草稿也会一并恢复。');
      if(!confirmed)return;
      const result=await restoreSession(id);
      if(!result)throw new Error('无法恢复。请先恢复所属项目、任务和样线，再恢复该场次。');
      await loadDashboard('调查场次及其级联记录已恢复。');
      return;
    }
    if(action==='restore-animal'){
      const confirmed=window.confirm('确定恢复这条动物事件记录吗？');
      if(!confirmed)return;
      const result=await restoreAnimalRecord(id);
      if(!result)throw new Error('该记录已不存在或当前状态无法恢复。');
      await loadDashboard('动物事件记录已恢复。');
    }
  }catch(error){
    console.error('回收站操作失败：',error);
    setStatus(`回收站操作失败：${error?.message||'未知错误'}`,true);
  }
}



async function refreshBackupInfo() {
  const info = await getLatestAutomaticBackupInfo();
  if (!info) {
    elements.backupInfo.textContent = '尚无导入前自动备份。';
    elements.backupRestoreButton.disabled = true;
    return;
  }
  const count = Object.values(info.record_counts || {}).reduce((sum, value) => sum + value, 0);
  elements.backupInfo.textContent = `最近自动备份：${new Date(info.created_at).toLocaleString('zh-CN', {hour12:false})} · ${count} 条记录`;
  elements.backupRestoreButton.disabled = false;
}

async function handleBackupExport() {
  elements.backupExportButton.disabled = true;
  try {
    const result = await downloadBackup();
    setStatus(`完整备份已导出：${result.file_name}`);
  } catch (error) {
    console.error('备份导出失败：', error);
    setStatus(`备份导出失败：${error?.message || '未知错误'}`, true);
  } finally {
    elements.backupExportButton.disabled = false;
  }
}

async function handleBackupImport(file) {
  if (!file) return;
  const confirmed = window.confirm(
    '导入备份将完整替换当前 V2 数据。系统会先自动保存当前全部数据，导入失败时由数据库事务回滚。\n\n确定继续吗？'
  );
  if (!confirmed) {
    elements.backupFileInput.value = '';
    return;
  }
  elements.backupImportButton.disabled = true;
  try {
    const text = await file.text();
    const result = await importBackupText(text);
    await loadDashboard('备份导入成功，当前数据已全量替换。');
    await refreshBackupInfo();
    setStatus(`备份导入成功，共导入 ${Object.values(result.record_counts).reduce((sum,value)=>sum+value,0)} 条记录；导入前自动备份已保存。`);
  } catch (error) {
    console.error('备份导入失败：', error);
    setStatus(`备份导入失败：${error?.message || '未知错误'}；当前正式数据未被替换。`, true);
    await refreshBackupInfo().catch(() => {});
  } finally {
    elements.backupImportButton.disabled = false;
    elements.backupFileInput.value = '';
  }
}

async function handleBackupRestore() {
  const confirmed = window.confirm(
    '恢复将用最近一次导入前自动备份完整替换当前 V2 数据。此操作会覆盖当前数据，确定恢复吗？'
  );
  if (!confirmed) return;
  elements.backupRestoreButton.disabled = true;
  try {
    const result = await restoreLatestAutomaticBackup();
    await loadDashboard('最近一次导入前自动备份已恢复。');
    await refreshBackupInfo();
    setStatus(`自动备份恢复成功，共恢复 ${Object.values(result.record_counts).reduce((sum,value)=>sum+value,0)} 条记录。`);
  } catch (error) {
    console.error('自动备份恢复失败：', error);
    setStatus(`自动备份恢复失败：${error?.message || '未知错误'}`, true);
  } finally {
    elements.backupRestoreButton.disabled = false;
  }
}

function renderIntegrityResult(result) {
  const counts = result.record_counts;
  const total = Object.values(counts).reduce((sum, value) => sum + value, 0);
  elements.integritySummary.innerHTML = `
    <div class="integrity-stats">
      <span>检查记录：<strong>${total}</strong></span>
      <span>发现异常：<strong class="${result.issue_count ? 'integrity-error-count' : 'integrity-ok-count'}">${result.issue_count}</strong></span>
    </div>
    <p class="integrity-timestamp">检查时间：${escapeHtml(new Date(result.checked_at).toLocaleString('zh-CN', {hour12:false}))}</p>
    <div class="integrity-counts">${[
      ['项目',counts.projects],['任务',counts.tasks],['样线',counts.transects],
      ['调查场次',counts.sessions],['动物事件',counts.animal_records],['草稿',counts.drafts]
    ].map(([name,count])=>`<span>${name}：${count}</span>`).join('')}</div>`;
  if (!result.issues.length) {
    elements.integrityResults.innerHTML = '<div class="empty-state integrity-clean">未发现父子关联异常。</div>';
    return;
  }
  elements.integrityResults.innerHTML = result.issues.map(issue => `
    <article class="integrity-issue">
      <div class="integrity-issue-heading">
        <strong>${escapeHtml(issue.entity_type)} · ${escapeHtml(issue.record_id || '缺少记录编号')}</strong>
        <span class="record-tag">${issue.deleted ? '回收站记录' : '有效记录'}</span>
      </div>
      <p>${escapeHtml(issue.message)}</p>
      <small>异常代码：${escapeHtml(issue.code)} · 关联对象：${escapeHtml(issue.related_type)} · 关联编号：${escapeHtml(issue.related_id || '未填写')}</small>
    </article>`).join('');
}

async function runIntegrityCheck() {
  elements.integrityButton.disabled = true;
  elements.integritySummary.innerHTML = '<p class="field-config-hint">正在读取数据库并检查关联……</p>';
  elements.integrityResults.innerHTML = '';
  try {
    const result = await checkDataIntegrity();
    renderIntegrityResult(result);
    setStatus(result.issue_count ? `完整性检查完成，发现 ${result.issue_count} 项异常；未修改任何数据。` : '完整性检查完成，未发现异常；未修改任何数据。');
  } catch (error) {
    console.error('数据完整性检查失败：', error);
    elements.integritySummary.innerHTML = '<p class="form-error">检查失败，请查看控制台错误信息。</p>';
    setStatus(`完整性检查失败：${error?.message || '未知错误'}`, true);
  } finally {
    elements.integrityButton.disabled = false;
  }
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
    const [projects, tasks, transects, sessions, deletedSessions, allAnimalRecords] = await Promise.all([
      listProjects(),
      listTasks(),
      listTransects(),
      listSessions(),
      listSessions({includeDeleted:true}),
      listAnimalRecords({includeDeleted:true})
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

    dashboardData={projects,tasks,transects,sessions,deletedSessions,allAnimalRecords};
    validateNavigationContext();
    navigateToPage(navState.page);
    renderScopedPages();
    fillTaskProjects(projects, elements.taskProject.value);
    renderTrash(deletedSessions.filter(item=>item.deleted_at),allAnimalRecords.filter(item=>item.deleted_at&&!item.deleted_by_cascade),sessions,transectById);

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

    if (action === 'open-tasks') { setNavigationContext('project', projectId); navigateToPage('tasks'); renderScopedPages(); return; }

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
elements.integrityButton.addEventListener('click', runIntegrityCheck);
elements.backupExportButton.addEventListener('click', handleBackupExport);
elements.backupImportButton.addEventListener('click', () => elements.backupFileInput.click());
elements.backupFileInput.addEventListener('change', event => handleBackupImport(event.target.files?.[0]));
elements.backupRestoreButton.addEventListener('click', handleBackupRestore);
elements.addProject.addEventListener('click', () => openProjectDialog('create'));
elements.addTask.addEventListener('click', async () => openTaskDialog('create', {project_id:navState.projectId||''}, await listProjects()));
elements.addTransect.addEventListener('click',async()=>openTransectDialog('create',{task_id:navState.taskId||''},await listTasks()));
$('addSessionPageButton').addEventListener('click',async()=>{
  try{
    const transect=navState.transectId?await getTransect(navState.transectId):null;
    if(!transect||transect.deleted_at){setStatus('请先在样线管理中选择一条有效样线。',true);return;}
    const suggested=await getSuggestedSessionData({source_transect_id:transect.transect_record_id})||{};
    openSessionDialog('create',{...suggested,transect_record_id:transect.transect_record_id,survey_date:getBeijingDate()},transect);
  }catch(error){console.error('打开新建调查失败：',error);setStatus(`无法新建调查：${error?.message||'未知错误'}`,true);}
});
elements.transects.addEventListener('click',event=>{const b=event.target.closest('button[data-transect-action][data-id]');if(b)handleTransectAction(b.dataset.transectAction,b.dataset.id);});
elements.sessions.addEventListener('click',event=>{const b=event.target.closest('button[data-session-action][data-id]');if(b)handleSessionAction(b.dataset.sessionAction,b.dataset.id);});
$('addEventPageButton').addEventListener('click',()=>{if(activeAnimalSession)openAnimalDialog('create');});
$('eventsList').addEventListener('click',event=>{const b=event.target.closest('button[data-animal-action][data-id]');if(b)handleAnimalAction(b.dataset.animalAction,b.dataset.id);});
$('eventDraftsList').addEventListener('click',event=>{const b=event.target.closest('button[data-draft-action][data-id]');if(b)handleDraftAction(b.dataset.draftAction,b.dataset.id);});
$('trashBin').addEventListener('click',event=>{
  const button=event.target.closest('button[data-trash-action][data-id]');
  if(button)handleTrashAction(button.dataset.trashAction,button.dataset.id);
});
elements.transectForm.addEventListener('submit',saveTransect);
elements.sessionForm.addEventListener('submit',saveSession);
elements.animalForm.addEventListener('submit',saveAnimal);
elements.saveDraft.addEventListener('click',saveDraft);
// 新增按钮位于记录列表容器的同级标题区，因此事件委托绑定到整个场次动物记录面板。
elements.sessionAnimalRecords.parentElement.addEventListener('click',event=>{
  const add=event.target.closest('[data-action="add-animal-record"]');
  if(add){openAnimalDialog('create');return;}
  const draftButton=event.target.closest('button[data-draft-action][data-id]');
  if(draftButton){handleDraftAction(draftButton.dataset.draftAction,draftButton.dataset.id);return;}
  const button=event.target.closest('button[data-animal-action][data-id]');
  if(button)handleAnimalAction(button.dataset.animalAction,button.dataset.id);
});
$('closeAnimalDialog').addEventListener('click',()=>elements.animalDialog.close());
$('cancelAnimalDialog').addEventListener('click',()=>elements.animalDialog.close());
$('closeTransectDialog').addEventListener('click',closeTransectDialog);
$('cancelTransectDialog').addEventListener('click',closeTransectDialog);
$('closeSessionDialog').addEventListener('click',closeSessionDialog);
$('sessionEnterEventsButton').addEventListener('click',()=>{
  if(!activeAnimalSession)return;
  closeSessionDialog();
  navigateToPage('events');
  renderScopedPages();
});
$('cancelSessionDialog').addEventListener('click',closeSessionDialog);
elements.tasks.addEventListener('click', event => { const b=event.target.closest('button[data-task-action][data-id]'); if(b) handleTaskAction(b.dataset.taskAction,b.dataset.id); });
elements.taskFieldTemplate.addEventListener('change',()=>renderFieldConfig(makeFieldConfig(elements.taskFieldTemplate.value)));
elements.transectTask.addEventListener('change',()=>{
  const task=transectDialogTasks.find(item=>item.task_id===elements.transectTask.value);
  renderTransectFieldConfig(task?.field_config || makeFieldConfig('general'));
});
elements.transectFieldTemplate.addEventListener('change',()=>{
  renderFieldConfig(makeFieldConfig(elements.transectFieldTemplate.value),elements.transectFieldConfigGroups);
});
elements.transectFieldConfigGroups.addEventListener('change',event=>{
  const input=event.target.closest('input[data-field-group][data-field-prop="enabled"]');
  if(!input)return;
  const required=elements.transectFieldConfigGroups.querySelector(`input[data-field-group="${input.dataset.fieldGroup}"][data-field-key="${input.dataset.fieldKey}"][data-field-prop="required"]`);
  if(required){required.disabled=!input.checked;if(!input.checked)required.checked=false;}
});
elements.taskFieldConfigGroups.addEventListener('change',event=>{
  const input=event.target.closest('input[data-field-group][data-field-prop="enabled"]');
  if(!input)return;
  const required=elements.taskFieldConfigGroups.querySelector(`input[data-field-group="${input.dataset.fieldGroup}"][data-field-key="${input.dataset.fieldKey}"][data-field-prop="required"]`);
  if(required){required.disabled=!input.checked;if(!input.checked)required.checked=false;}
});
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

document.querySelectorAll('.nav-item[data-page]').forEach(button=>button.addEventListener('click',()=>{
  navigateToPage(button.dataset.page);
  renderScopedPages();
}));
$('systemManagementButton').addEventListener('click',()=>navigateToPage('system'));

loadDashboard();
refreshBackupInfo().catch(error => console.error('读取自动备份信息失败：', error));
