import { pathBlocked, routeAround, simplifyPath, pathWithJumps, cubicMidpoint, curveSegmentsThrough } from './connector-routing.js';
// The portable document format shared by storage, the editor and SVG export.
import { SHAPE_CATALOG, SHAPE_GROUPS } from './shape-catalog.js';
export { SHAPE_CATALOG, SHAPE_GROUPS };
export const SHAPES = SHAPE_CATALOG.map(shape => shape.id);
export const isContainerShape = shape => ['container', 'swimlane-h', 'swimlane-v'].includes(shape);
const ARROWS = ['auto', 'none', 'arrow', 'open', 'triangle', 'diamond', 'circle'];
export const TEMPLATES = [
  { id: 'blank', name: '空白流程图', description: '自由添加图形，连接你的第一步', kind: 'flow', category: 'work', tags: [], blank: true },
  { id: 'blank-mind', name: '空白思维导图', description: '从一个中心主题向外展开', kind: 'mind', category: 'life', tags: [], blank: true },
  { id: 'flow', name: '内容发布流程', description: '从灵感、初稿到发布与反馈', kind: 'flow', category: 'work', tags: ['内容创作', '发布', '流程'] },
  { id: 'approval', name: '申请审批', description: '资料补全、审批通过与退回处理', kind: 'flow', category: 'work', tags: ['审核', '审批', '申请'] },
  { id: 'troubleshoot', name: '问题排查', description: '复现问题、验证假设，留下解决记录', kind: 'flow', category: 'work', tags: ['故障', '调试', '排查'] },
  { id: 'feedback', name: '用户反馈处理', description: '分流问题与建议，让反馈有回音', kind: 'flow', category: 'work', tags: ['用户', '反馈', '客服'] },
  { id: 'iteration', name: '产品迭代', description: '明确范围、评审验收，再发布复盘', kind: 'flow', category: 'work', tags: ['产品', '研发', '迭代'] },
  { id: 'project', name: '项目计划', description: '梳理成果、里程碑、资源与风险', kind: 'mind', category: 'work', tags: ['项目', '计划', '协作'] },
  { id: 'mind', name: '灵感地图', description: '挖掘动机、发散可能，找到下一步', kind: 'mind', category: 'life', tags: ['灵感', '头脑风暴', '思考'] },
  { id: 'week', name: '每周计划', description: '留出重点工作，也安排休息与复盘', kind: 'mind', category: 'life', tags: ['时间管理', '每周', '计划'] },
  { id: 'reading', name: '读书笔记', description: '提炼观点、记录疑问，把阅读用起来', kind: 'mind', category: 'life', tags: ['阅读', '知识', '笔记'] },
  { id: 'learning', name: '学习路线', description: '从基础到练习，再用小项目验证掌握', kind: 'mind', category: 'life', tags: ['学习', '技能', '练习'] },
  { id: 'goals', name: '目标拆解', description: '把愿望转成可衡量的阶段与日常行动', kind: 'mind', category: 'life', tags: ['目标', '行动', '习惯'] },
  { id: 'story', name: '故事构思', description: '连接人物欲望、世界规则与核心冲突', kind: 'mind', category: 'writing', tags: ['小说', '故事', '构思'] },
  { id: 'characters', name: '人物设定', description: '梳理欲望、弱点、关系与成长变化', kind: 'mind', category: 'writing', tags: ['人物', '关系', '角色'] },
  { id: 'chapters', name: '章节大纲', description: '安排开场、推进、转折与章末钩子', kind: 'mind', category: 'writing', tags: ['章节', '大纲', '情节'] },
];
const SIDES = ['top', 'right', 'bottom', 'left'];
const DEFAULTS = { w: 168, h: 64, fill: '#ffffff', stroke: '#cbd0df', textColor: '#30364c', fontSize: 15, bold: false };
const SHAPE_LABELS = { rect: '处理步骤', round: '开始 / 结束', diamond: '判断条件', ellipse: '主题', database: '数据', note: '写下你的想法', text: '添加文字', actor: '' };
export const uid = () => globalThis.crypto?.randomUUID?.() || `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
export const clone = obj => JSON.parse(JSON.stringify(obj));
const xml = value => String(value).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
const num = value => Math.round(value * 100) / 100;

export function createNode(shape = 'rect', x = 0, y = 0, overrides = {}) {
  shape = SHAPES.includes(shape) ? shape : 'rect';
  const metadata = SHAPE_CATALOG.find(item => item.id === shape);
  return { id: uid(), shape, x, y, ...DEFAULTS, ...metadata.preset, label: SHAPE_LABELS[shape] ?? metadata.label, ...overrides };
}

export function createEdge(source, target, overrides = {}) {
  return { id: uid(), source, target, sourceSide: 'bottom', targetSide: 'top', label: '', color: '#9197aa', style: 'solid', route: 'orthogonal', lineWidth: 1.8, startArrow: 'auto', endArrow: 'auto', ...overrides };
}

export function edgeAppearance(edge, kind = 'flow') {
  const lineWidth = Number.isFinite(edge.lineWidth) ? Math.max(1, Math.min(8, edge.lineWidth)) : 1.8;
  const dashArray = ({ solid: '', dashed: '7 5', dotted: '1 5', dashdot: '8 4 1 4' })[edge.style] || '';
  const arrow = (value, end) => !value || value === 'auto' ? end && kind !== 'mind' ? 'arrow' : 'none' : ARROWS.includes(value) ? value : 'none';
  return { lineWidth, dashArray, startArrow: arrow(edge.startArrow, false), endArrow: arrow(edge.endArrow, true) };
}

export function edgeMarkerMarkup(id, type, markerColor) {
  if (!ARROWS.includes(type) || type === 'none' || type === 'auto') return '';
  const paint = xml(color(markerColor, '#9197aa'));
  const body = type === 'open' ? `<path d="M 1 1 L 9 5 L 1 9" fill="none" stroke="${paint}" stroke-width="1.5" stroke-linejoin="round"/>`
    : type === 'circle' ? `<circle cx="5" cy="5" r="4" fill="${paint}"/>`
    : `<path d="${type === 'diamond' ? 'M 0 5 L 5 1 L 10 5 L 5 9 Z' : type === 'triangle' ? 'M 1 1 L 9 5 L 1 9 Z' : 'M 0 0 L 10 5 L 0 10 L 2.5 5 Z'}" fill="${paint}"/>`;
  return `<marker id="${xml(id)}" viewBox="-1 -1 12 12" markerWidth="10" markerHeight="10" refX="9" refY="5" orient="auto-start-reverse" markerUnits="userSpaceOnUse">${body}</marker>`;
}

function contentFlowTemplate() {
  const specs = [
    ['start', 'round', 314, 20, '有一个好想法', { fill: '#7864d9', stroke: '#7864d9', textColor: '#ffffff', bold: true }],
    ['ideas', 'rect', 308, 120, '收集素材与灵感', {}],
    ['draft', 'rect', 308, 238, '完成内容初稿', {}],
    ['review', 'diamond', 302, 356, '内容是否就绪？', {}],
    ['revise', 'rect', 28, 380, '修改与完善', { fill: '#fff9ec', stroke: '#e7c879' }],
    ['publish', 'rect', 308, 526, '发布内容', { fill: '#f0edff', stroke: '#ad9ee9' }],
    ['end', 'round', 302, 644, '记录反馈，继续创作', { w: 180, fill: '#e4f4ed', stroke: '#7dbca2', textColor: '#31775b' }],
    ['note', 'note', 580, 164, '让每一个想法\n都有下一步。', { w: 180, h: 120, fontSize: 16 }],
  ];
  const nodes = specs.map(([key, shape, x, y, label, props]) => ({ ...createNode(shape, x, y, { label, ...props }), _key: key }));
  const ids = Object.fromEntries(nodes.map(n => [n._key, n.id]));
  nodes.forEach(n => delete n._key);
  const connect = (a, b, opts) => createEdge(ids[a], ids[b], opts);
  return { nodes, edges: [connect('start', 'ideas'), connect('ideas', 'draft'), connect('draft', 'review'), connect('review', 'publish', { label: '是，准备发布', color: '#9686d6' }), connect('publish', 'end'), connect('review', 'revise', { sourceSide: 'left', targetSide: 'right', label: '否，继续打磨', color: '#c2a253' }), connect('revise', 'draft', { sourceSide: 'top', targetSide: 'left', color: '#c2a253' })] };
}

const START_STYLE = { fill: '#7864d9', stroke: '#7864d9', textColor: '#ffffff', bold: true };
const END_STYLE = { fill: '#e4f4ed', stroke: '#7dbca2', textColor: '#31775b' };
const RETRY_STYLE = { fill: '#fff9ec', stroke: '#e7c879' };

// Flow templates use explicit lanes: one forward path, short side branches.
// Logical keys are resolved to fresh ids every time a template is instantiated.
function buildFlow(nodeSpecs, edgeSpecs) {
  const nodes = nodeSpecs.map(([key, shape, x, y, label, style = {}]) => {
    const dimensions = shape === 'diamond' ? { w: 200, h: 112 } : { w: 184, h: shape === 'round' ? 52 : 64 };
    return { key, ...createNode(shape, x, y, { ...dimensions, label, ...style }) };
  });
  const ids = new Map(nodes.map(node => [node.key, node.id]));
  const edges = edgeSpecs.map(([source, target, options = {}]) => createEdge(ids.get(source), ids.get(target), options));
  nodes.forEach(node => { delete node.key; });
  return { nodes, edges };
}

function flowTemplate(template) {
  if (template === 'approval') return buildFlow([
    ['start', 'round', 356, 0, '提交申请', START_STYLE],
    ['complete', 'diamond', 348, 104, '资料是否齐全？'],
    ['supplement', 'rect', 40, 128, '补全资料与依据', RETRY_STYLE],
    ['review', 'rect', 356, 284, '负责人评估申请'],
    ['approved', 'diamond', 348, 412, '申请是否批准？'],
    ['execute', 'rect', 356, 588, '执行事项并留档'],
    ['done', 'round', 356, 716, '通知申请人完成', END_STYLE],
    ['reason', 'rect', 680, 436, '说明退回原因', RETRY_STYLE],
    ['returned', 'round', 680, 588, '申请退回，待修改', { fill: '#fcecec', stroke: '#dba7a7', textColor: '#9b5959' }],
  ], [
    ['start', 'complete'], ['complete', 'review', { label: '是' }],
    ['complete', 'supplement', { sourceSide: 'left', targetSide: 'right', label: '否' }],
    ['supplement', 'start', { sourceSide: 'top', targetSide: 'left' }], ['review', 'approved'],
    ['approved', 'execute', { label: '是' }], ['execute', 'done'],
    ['approved', 'reason', { sourceSide: 'right', targetSide: 'left', label: '否' }], ['reason', 'returned'],
  ]);
  if (template === 'troubleshoot') return buildFlow([
    ['start', 'round', 356, 0, '发现异常', START_STYLE],
    ['evidence', 'rect', 356, 104, '记录症状、环境与日志'],
    ['reproduce', 'diamond', 348, 228, '能稳定复现？'],
    ['collect', 'rect', 40, 252, '补充现场与操作信息', RETRY_STYLE],
    ['isolate', 'rect', 356, 404, '缩小范围，验证假设'],
    ['fixed', 'diamond', 348, 528, '问题已解决？'],
    ['retry', 'rect', 40, 552, '调整假设，继续定位', RETRY_STYLE],
    ['record', 'rect', 356, 704, '记录原因与预防措施'],
    ['done', 'round', 356, 828, '回归验证并关闭', END_STYLE],
  ], [
    ['start', 'evidence'], ['evidence', 'reproduce'], ['reproduce', 'isolate', { label: '是' }],
    ['reproduce', 'collect', { sourceSide: 'left', targetSide: 'right', label: '否' }],
    ['collect', 'evidence', { sourceSide: 'top', targetSide: 'left' }], ['isolate', 'fixed'],
    ['fixed', 'record', { label: '是' }], ['record', 'done'],
    ['fixed', 'retry', { sourceSide: 'left', targetSide: 'right', label: '否' }],
    ['retry', 'isolate', { sourceSide: 'top', targetSide: 'left' }],
  ]);
  if (template === 'feedback') return buildFlow([
    ['start', 'round', 356, 0, '收到用户反馈', START_STYLE],
    ['clarify', 'rect', 356, 104, '补充场景与预期结果'],
    ['bug', 'diamond', 348, 228, '属于可复现故障？'],
    ['issue', 'rect', 356, 404, '登记缺陷与优先级'],
    ['fix', 'rect', 356, 528, '安排修复并回归验证'],
    ['classify', 'rect', 680, 252, '归类为建议或咨询', { fill: '#eef3ff', stroke: '#a4b7df' }],
    ['plan', 'rect', 680, 404, '答复方案或加入需求池', { fill: '#eef3ff', stroke: '#a4b7df' }],
    ['reply', 'rect', 356, 652, '向用户说明处理结果'],
    ['done', 'round', 356, 776, '回访并归档', END_STYLE],
  ], [
    ['start', 'clarify'], ['clarify', 'bug'], ['bug', 'issue', { label: '是' }],
    ['issue', 'fix'], ['fix', 'reply'], ['reply', 'done'],
    ['bug', 'classify', { sourceSide: 'right', targetSide: 'left', label: '否' }],
    ['classify', 'plan'], ['plan', 'reply', { sourceSide: 'bottom', targetSide: 'right' }],
  ]);
  if (template === 'iteration') return buildFlow([
    ['start', 'round', 356, 0, '收集需求与问题', START_STYLE],
    ['scope', 'rect', 356, 104, '明确本次目标与范围'],
    ['review', 'diamond', 348, 228, '方案评审通过？'],
    ['refine', 'rect', 40, 252, '补足方案，调整范围', RETRY_STYLE],
    ['develop', 'rect', 356, 404, '开发、联调与自测'],
    ['accept', 'diamond', 348, 528, '达到验收标准？'],
    ['fix', 'rect', 680, 552, '修复问题，补充验证', RETRY_STYLE],
    ['release', 'rect', 356, 704, '发布并观察关键指标'],
    ['done', 'round', 356, 828, '复盘并更新后续计划', END_STYLE],
  ], [
    ['start', 'scope'], ['scope', 'review'], ['review', 'develop', { label: '是' }],
    ['review', 'refine', { sourceSide: 'left', targetSide: 'right', label: '否' }],
    ['refine', 'scope', { sourceSide: 'top', targetSide: 'left' }], ['develop', 'accept'],
    ['accept', 'release', { label: '是' }], ['release', 'done'],
    ['accept', 'fix', { sourceSide: 'right', targetSide: 'left', label: '否' }],
    ['fix', 'develop', { sourceSide: 'top', targetSide: 'right' }],
  ]);
  return contentFlowTemplate();
}

const MIND_CONTENT = {
  mind: ['一个新想法', [
    ['为什么做', ['我在意的真实问题', '谁会从中受益']],
    ['可能的方向', ['已有经验能否迁移', '大胆但可验证的假设', '换一个角度重新定义']],
    ['下一步实验', ['用最小行动试一次', '记录结果与新的疑问']],
  ]],
  project: ['我的新项目', [
    ['目标与交付', ['要解决的具体问题', '交付物与验收标准']],
    ['关键里程碑', ['启动：确认范围与负责人', '中期：检查进度与阻塞', '收尾：验收并沉淀经验']],
    ['资源与分工', ['谁负责，谁提供支持', '预算、工具与时间安排']],
    ['风险与沟通', ['最可能延误的环节', '同步频率与备选方案']],
  ]],
  story: ['我的故事', [
    ['人物与欲望', ['主角最想得到什么', '对手为何阻止主角']],
    ['世界与规则', ['力量、身份或资源的规则', '突破规则要付出什么']],
    ['冲突与变化', ['打破日常的事件', '困难升级与关键选择', '结局兑现怎样的变化']],
    ['主题与期待', ['读者最想看到的场面', '故事反复追问的问题']],
  ]],
  week: ['这一周', [
    ['三件重点事', ['最重要的成果', '必须推进的长期事项', '需要按时交付的任务']],
    ['时间安排', ['预约不被打扰的专注时间', '集中处理沟通与琐事']],
    ['生活与恢复', ['运动、睡眠与休息', '留给家人朋友的时间']],
    ['周末复盘', ['完成了什么，卡在哪里', '下周保留与调整的安排']],
  ]],
  reading: ['一本书的收获', [
    ['核心主张', ['作者在回答什么问题', '最重要的三个观点']],
    ['证据与结构', ['观点之间怎样关联', '案例或论据是否充分']],
    ['疑问与联想', ['我不同意或没理解的地方', '与已有知识的联系']],
    ['转化为行动', ['用自己的话写一段总结', '选一个场景尝试应用', '记录应用后的新认识']],
  ]],
  learning: ['掌握一项新技能', [
    ['明确起点', ['用一个小任务测试现状', '确定目标与每周可用时间']],
    ['搭建基础', ['列出必须掌握的概念', '选定一份主要学习材料']],
    ['练习与反馈', ['从模仿到独立完成练习', '记录错误并针对性重练']],
    ['项目与巩固', ['做一个能展示成果的小项目', '请他人使用并收集反馈', '定期回顾，形成自己的笔记']],
  ]],
  goals: ['我的阶段目标', [
    ['定义成功', ['具体要达到什么结果', '用什么指标判断完成']],
    ['拆成阶段', ['第一阶段：建立基础', '第二阶段：完成关键突破', '最后阶段：检查与交付']],
    ['落实行动', ['本周可以开始的最小步骤', '固定执行时间与触发条件']],
    ['检查与调整', ['每周看一次进度和证据', '遇到阻碍时调整方法']],
  ]],
  characters: ['一个有生命的人物', [
    ['欲望与底线', ['表面想要什么，内心缺什么', '绝不愿意付出的代价']],
    ['弱点与成长', ['旧经历留下的错误信念', '压力下会做出的错误选择', '结局要学会或失去什么']],
    ['关键关系', ['盟友：信任建立在什么上', '对手：目标如何互相冲突', '亲近者：隐藏的期待与亏欠']],
    ['识别与表现', ['说话习惯与标志性动作', '用行动暴露性格的场景']],
  ]],
  chapters: ['这一章要完成什么', [
    ['开场接续', ['接住上一章留下的悬念', '明确当下目标与处境']],
    ['推进冲突', ['让人物采取具体行动', '设置阻碍与新的信息', '使行动产生可见后果']],
    ['转折与收获', ['出乎意料但有依据的变化', '兑现一个期待或阶段成果']],
    ['章末牵引', ['留下必须面对的新问题', '让下一步行动迫在眉睫']],
  ]],
};

function mindRoot(label, x = 500, y = 220) {
  return createNode('round', x, y, { label, w: 216, h: 80, ...START_STYLE, fontSize: 19 });
}

function mindTemplate(template) {
  const [title, branches] = MIND_CONTENT[template] || MIND_CONTENT.mind;
  const palettes = [['#f0edff', '#aa9be1', '#6955b4'], ['#e8f4ef', '#8dbba6', '#3b7e60'], ['#fff4df', '#d9ba7a', '#957336'], ['#edf3ff', '#9fb7df', '#4b6c9c']];
  const divide = Math.ceil(branches.length / 2), sides = [branches.slice(0, divide), branches.slice(divide)];
  const heightOf = side => side.reduce((sum, [, leaves]) => sum + leaves.length * 84, 0) + Math.max(0, side.length - 1) * 44;
  const height = Math.max(...sides.map(heightOf));
  const root = mindRoot(title, 500, 20 + height / 2 - 40), nodes = [root], edges = [];
  sides.forEach((side, sideIndex) => {
    const right = sideIndex === 0, sourceSide = right ? 'right' : 'left', targetSide = right ? 'left' : 'right';
    let top = 20 + (height - heightOf(side)) / 2;
    side.forEach(([label, leaves], branchIndex) => {
      const [fill, stroke, textColor] = palettes[branchIndex + (right ? 0 : divide)];
      const span = leaves.length * 84, branch = createNode('round', right ? 830 : 190, top + span / 2 - 31, { label, w: 180, h: 62, fill, stroke, textColor, bold: true });
      nodes.push(branch); edges.push(createEdge(root.id, branch.id, { sourceSide, targetSide, route: 'curve', color: stroke }));
      leaves.forEach((text, index) => {
        const leaf = createNode('rect', right ? 1130 : -130, top + index * 84 + 11, { label: text, w: 214, h: 62, fill: '#ffffff', stroke, textColor, fontSize: 14 });
        nodes.push(leaf); edges.push(createEdge(branch.id, leaf.id, { sourceSide, targetSide, route: 'curve', color: stroke }));
      });
      top += span + 44;
    });
  });
  return { nodes, edges };
}

export function createDiagram(template = 'flow') {
  const meta = TEMPLATES.find(t => t.id === template) || TEMPLATES.find(t => t.id === 'flow');
  const graph = meta.id === 'blank' ? { nodes: [], edges: [] }
    : meta.id === 'blank-mind' ? { nodes: [mindRoot('中心主题', 320, 220)], edges: [] }
    : meta.kind === 'mind' ? mindTemplate(meta.id) : flowTemplate(meta.id);
  return { version: 1, id: uid(), name: meta.name, kind: meta.kind, ...graph, updatedAt: new Date().toISOString() };
}

function object(value, name) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${name}格式不正确`);
}
function string(value, name, max, fallback) {
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value !== 'string' || value.length > max) throw new Error(`${name}须为不超过 ${max} 字的文字`);
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
}
function numeric(value, name, min, max, fallback) {
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) throw new Error(`${name}须在 ${min} 到 ${max} 之间`);
  return value;
}
function choice(value, allowed, name, fallback) {
  if (value === undefined && fallback !== undefined) return fallback;
  if (!allowed.includes(value)) throw new Error(`${name}不受支持`);
  return value;
}
function color(value, fallback) {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !/^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(value)) throw new Error('颜色必须使用十六进制格式');
  return value;
}
function nodeExtras(node) {
  const extra = {};
  if (node.parentId !== undefined && node.parentId !== '') { if(typeof node.parentId !== 'string' || node.parentId.length > 128)throw new Error('容器编号无效');extra.parentId=node.parentId; }
  if (node.groupId !== undefined && node.groupId !== '') { if(typeof node.groupId !== 'string' || !node.groupId.trim() || node.groupId.length > 128 || /[\u0000-\u001f]/.test(node.groupId))throw new Error('组合编号无效');extra.groupId=node.groupId; }
  for(const key of ['locked','isGroup'])if(node[key]!==undefined){if(typeof node[key]!=='boolean')throw new Error('图形状态无效');if(node[key])extra[key]=true;}
  if(extra.isGroup&&!isContainerShape(node.shape))throw new Error('分组必须使用容器图形');
  return extra;
}
function edgeExtras(edge) {
  const extra = {};
  if(edge.waypoints!==undefined){if(!Array.isArray(edge.waypoints)||edge.waypoints.length>64)throw new Error('一条连线最多支持 64 个折点');if(edge.waypoints.length)extra.waypoints=edge.waypoints.map(p=>{if(!p||!Number.isFinite(p.x)||!Number.isFinite(p.y)||Math.abs(p.x)>100000||Math.abs(p.y)>100000)throw new Error('连线折点无效');return {x:p.x,y:p.y};});}
  for(const key of ['labelOffsetX','labelOffsetY'])if(edge[key]!==undefined){if(!Number.isFinite(edge[key])||Math.abs(edge[key])>100000)throw new Error('连线文字位置无效');if(edge[key])extra[key]=edge[key];}
  for(const key of ['autoRoute','lineJump'])if(edge[key]!==undefined){if(typeof edge[key]!=='boolean')throw new Error('连线状态无效');if(edge[key])extra[key]=true;}
  return extra;
}
function validateParents(nodes){
  const byId=new Map(nodes.map(n=>[n.id,n]));
  for(const node of nodes){const seen=new Set([node.id]);let current=node,depth=0;while(current.parentId){const parent=byId.get(current.parentId);if(!parent||!isContainerShape(parent.shape))throw new Error('图形引用了不存在的容器');if(seen.has(parent.id)||++depth>32)throw new Error('容器不能循环嵌套，最多支持 32 层');seen.add(parent.id);current=parent;}}
}

export function validateDiagram(data) {
  object(data, '文件');
  if (data.version !== 1) throw new Error('文件版本不受支持，请导入 Flowline 导出的 JSON 文件');
  if (!Array.isArray(data.nodes) || !Array.isArray(data.edges)) throw new Error('文件缺少图形或连线列表');
  if (data.nodes.length > 1000 || data.edges.length > 3000) throw new Error('单张画布最多支持 1000 个图形和 3000 条连线');
  const ids = new Set();
  const uniqueId = (value, name) => {
    const id = string(value, name, 128);
    if (!id.trim() || ids.has(id)) throw new Error(`${name}为空或重复`);
    ids.add(id);
    return id;
  };
  const nodes = data.nodes.map(node => {
    object(node, '图形');
    return { id: uniqueId(node.id, '图形标识'), shape: choice(node.shape, SHAPES, '图形类型'), x: numeric(node.x, '横坐标', -100000, 100000), y: numeric(node.y, '纵坐标', -100000, 100000), w: numeric(node.w, '宽度', 40, 4000, 168), h: numeric(node.h, '高度', 24, 4000, 64), label: string(node.label, '图形文字', 4000, ''), fill: color(node.fill, DEFAULTS.fill), stroke: color(node.stroke, DEFAULTS.stroke), textColor: color(node.textColor, DEFAULTS.textColor), fontSize: numeric(node.fontSize, '字号', 10, 72, 15), bold: node.bold === true, ...nodeExtras(node) };
  });
  validateParents(nodes);
  const nodeIds = new Set(nodes.map(n => n.id));
  const edges = data.edges.map(edge => {
    object(edge, '连线');
    const id = uniqueId(edge.id, '连线标识');
    if (!nodeIds.has(edge.source) || !nodeIds.has(edge.target)) throw new Error('连线引用了不存在的图形');
    return { id, source: edge.source, target: edge.target, sourceSide: choice(edge.sourceSide, SIDES, '连线起点', 'bottom'), targetSide: choice(edge.targetSide, SIDES, '连线终点', 'top'), label: string(edge.label, '连线文字', 500, ''), color: color(edge.color, '#9197aa'), style: choice(edge.style, ['solid', 'dashed', 'dotted', 'dashdot'], '线条样式', 'solid'), route: choice(edge.route, ['orthogonal', 'curve', 'straight'], '连线类型', 'orthogonal'), lineWidth: numeric(edge.lineWidth, '线条粗细', 1, 8, 1.8), startArrow: choice(edge.startArrow, ARROWS, '起点箭头', 'auto'), endArrow: choice(edge.endArrow, ARROWS, '终点箭头', 'auto'), ...edgeExtras(edge) };
  });
  const date = typeof data.updatedAt === 'string' && Number.isFinite(Date.parse(data.updatedAt)) ? new Date(data.updatedAt).toISOString() : new Date().toISOString();
  return { version: 1, id: string(data.id, '文件标识', 128), name: string(data.name, '文件名称', 120, '未命名画布'), kind: choice(data.kind, ['flow', 'mind'], '画布类型', 'flow'), nodes, edges, updatedAt: date };
}
export const serializeDiagram = doc => JSON.stringify(validateDiagram(doc), null, 2);

function wrapText(text, width, fontSize, height) {
  const result = [];
  for (const paragraph of String(text).split('\n')) {
    let line = '', used = 0;
    for (const char of paragraph) {
      const size = /[\u0000-\u00ff]/.test(char) ? fontSize * 0.57 : fontSize;
      if (used + size > width && line) { result.push(line); line = ''; used = 0; }
      line += char; used += size;
    }
    result.push(line);
  }
  const count = Math.max(1, Math.floor(height / (fontSize * 1.45)));
  if (result.length > count) { result.length = count; result[count - 1] = result[count - 1].slice(0, -1) + '…'; }
  return result;
}

// Shared by SVG rendering and the in-place editor so text stays in its shape.
export function nodeTextLayout(node) {
  const { w, h, shape } = node;
  let x = w / 2, y = h / 2, width = w - 28, height = h - 18;
  if (['diamond', 'triangle', 'extract', 'merge', 'pentagon'].includes(shape)) { width = w * .52; height = h * .45; }
  if (['triangle', 'extract'].includes(shape)) y = h * .66;
  if (shape === 'merge') y = h * .34;
  if (shape === 'diamond') { width = w * .6; height = h * .62; }
  if (['parallelogram', 'hexagon', 'trapezoid'].includes(shape)) width = w * .64;
  if (shape === 'manual-input') { y = h * .58; height = h * .65; }
  if (shape.startsWith('arrow-')) { width = w * .53; height = h * .46; x = w * (shape === 'arrow-right' ? .34 : .66); }
  if (shape === 'callout') { y = h * .4; height = h * .65; }
  if (shape === 'ellipse' || shape === 'circle') {
    const rx = shape === 'circle' ? Math.min(w, h) / 2 : w / 2, ry = shape === 'circle' ? rx : h / 2;
    width = rx * 1.48; height = ry * 1.4;
  }
  if (shape === 'database') { const cap = Math.min(13, h * .2); height = h - cap * 2.6; y += cap / 2; }
  if (shape === 'document' || shape === 'multidocument') {
    if (shape === 'multidocument') x = (w - Math.min(18, w / 5)) / 2;
    height = h * .64; y = h * .43;
  }
  if (shape === 'predefined') width = w * .7;
  if (shape === 'delay') { width = w * .66; x = w * .42; }
  if (shape === 'display') width = w * .6;
  if (shape === 'stored-data') { width = w * .64; x = w * .45; }
  if (shape === 'cloud') { width = w * .62; height = h * .44; }
  if (shape === 'actor') { width = w; height = h * .22; y = h * .9; }
  if (isContainerShape(shape)) {
    const vertical = shape === 'swimlane-v', header = vertical ? Math.min(48, w / 3) : Math.min(40, h / 3);
    width = vertical ? h - 24 : w - 24; height = header - 8;
    x = vertical ? header / 2 : w / 2; y = vertical ? h / 2 : header / 2;
  }
  return { x, y, width: Math.max(1, width), height: Math.max(1, height), rotation: shape === 'swimlane-v' ? -90 : 0 };
}

export function nodeMarkup(node, { selected = false, highlighted = false, zoom = 1, interactive = false } = {}) {
  const { w, h, shape, fill, fontSize, textColor, label, bold } = node;
  const active = selected || highlighted, container = isContainerShape(shape);
  const stroke = active ? '#5264ed' : node.stroke;
  const activeStroke = active ? ' stroke-width="2.5" vector-effect="non-scaling-stroke"' : ' stroke-width="1.5"';
  const attrs = `data-shape-outline="true" fill="${xml(fill)}" stroke="${xml(stroke)}"${activeStroke}${container && interactive ? ' pointer-events="none"' : ''}`;
  const detail = `fill="none" stroke="${xml(node.stroke)}" stroke-width="1.5" pointer-events="none"`;
  const p = (x, y) => `${num(x * w)} ${num(y * h)}`;
  const path = d => `<path d="${d}" ${attrs}/>`;
  const polygon = polygonPoints(shape, w, h);
  let outline = '';
  const { x: textX, y: textY, width, height } = nodeTextLayout(node);
  if (polygon) {
    outline = path(polygon.map((point, i) => `${i ? 'L' : 'M'} ${num(point.x)} ${num(point.y)}`).join(' ') + ' Z');
  } else if (shape === 'ellipse' || shape === 'circle') {
    const rx = shape === 'circle' ? Math.min(w, h) / 2 : w / 2, ry = shape === 'circle' ? rx : h / 2;
    outline = shape === 'circle' ? `<circle cx="${w / 2}" cy="${h / 2}" r="${rx}" ${attrs}/>` : `<ellipse cx="${w / 2}" cy="${h / 2}" rx="${rx}" ry="${ry}" ${attrs}/>`;
  } else if (shape === 'database') {
    const cap = Math.min(13, h * .2);
    outline = path(`M 0 ${cap} C 0 ${-cap / 3} ${w} ${-cap / 3} ${w} ${cap} L ${w} ${h - cap} C ${w} ${h + cap / 3} 0 ${h + cap / 3} 0 ${h - cap} Z`) + `<path d="M 0 ${cap} C 0 ${cap * 2.3} ${w} ${cap * 2.3} ${w} ${cap}" ${detail}/>`;
  } else if (shape === 'note') {
    const fold = Math.min(20, w / 4, h / 4);
    outline = path(`M 0 0 H ${w - fold} L ${w} ${fold} V ${h} H 0 Z`) + `<path d="M ${w - fold} 0 V ${fold} H ${w}" ${detail}/>`;
  } else if (shape === 'document' || shape === 'multidocument') {
    const sheet = (x, y, sw, sh) => `M ${x} ${y} H ${x + sw} V ${y + sh * .9} C ${x + sw * .75} ${y + sh * .62} ${x + sw * .25} ${y + sh * 1.18} ${x} ${y + sh * .9} Z`;
    if (shape === 'document') outline = path(sheet(0, 0, w, h));
    else {
      const dx = Math.min(18, w / 5), dy = Math.min(16, h / 5);
      outline = path(sheet(dx, 0, w - dx, h - dy)) + path(sheet(dx / 2, dy / 2, w - dx, h - dy)) + path(sheet(0, dy, w - dx, h - dy));
    }
  } else if (shape === 'predefined') {
    outline = `<rect width="${w}" height="${h}" ${attrs}/><path d="M ${w * .12} 0 V ${h} M ${w * .88} 0 V ${h}" ${detail}/>`;
  } else if (shape === 'delay') {
    outline = path(`M 0 0 H ${w / 2} A ${w / 2} ${h / 2} 0 0 1 ${w / 2} ${h} H 0 Z`);
  } else if (shape === 'display') {
    outline = path(`M ${p(0, .5)} L ${p(.18, 0)} H ${w * .72} A ${w * .28} ${h / 2} 0 0 1 ${w * .72} ${h} H ${w * .18} Z`);
  } else if (shape === 'stored-data') {
    outline = path(`M ${p(.14, 0)} H ${w} C ${p(.813333333, .2)} ${p(.813333333, .8)} ${p(1, 1)} H ${w * .14} C ${p(-.046666667, 1)} ${p(-.046666667, 0)} ${p(.14, 0)} Z`);
  } else if (shape === 'cloud') {
    outline = path(`M ${p(0, .5)} C ${p(0, .32)} ${p(.14, .29)} ${p(.2, .32)} C ${p(.16, .14)} ${p(.34, .02)} ${p(.42, .12)} C ${p(.43, .04)} ${p(.46, 0)} ${p(.5, 0)} C ${p(.65, 0)} ${p(.72, .08)} ${p(.74, .2)} C ${p(.9, .12)} ${p(1, .3)} ${p(.92, .4)} C ${p(.97, .4)} ${p(1, .44)} ${p(1, .5)} C ${p(1, .7)} ${p(.86, .78)} ${p(.78, .72)} C ${p(.75, .94)} ${p(.6, 1)} ${p(.5, 1)} C ${p(.32, 1)} ${p(.24, .9)} ${p(.24, .8)} C ${p(.1, .86)} ${p(0, .72)} ${p(0, .5)} Z`);
  } else if (shape === 'actor') {
    outline = `<ellipse cx="${w / 2}" cy="${h * .15}" rx="${w * .16}" ry="${h * .13}" ${attrs}/><path data-shape-outline="true" d="M ${p(.5, .28)} V ${h * .58} M ${p(.18, .42)} H ${w * .82} M ${p(.24, .76)} L ${p(.5, .58)} L ${p(.76, .76)}" fill="none" stroke="${xml(stroke)}"${activeStroke} stroke-linecap="round"/>`;
    if (interactive) outline += `<rect data-actor-label-hit="true" x="0" y="${h * .79}" width="${w}" height="${h * .22}" fill="transparent" pointer-events="all"/>`;
  } else if (container) {
    const header = shape === 'swimlane-v' ? Math.min(48, w / 3) : Math.min(40, h / 3);
    const vertical = shape === 'swimlane-v';
    outline = `<rect data-container-body="true" width="${w}" height="${h}" rx="${shape === 'container' ? 8 : 0}" ${attrs}/><path d="${vertical ? `M ${header} 0 V ${h}` : `M 0 ${header} H ${w}`}" ${detail}/>`;
    if (interactive) outline += `<rect data-container-hit="border" width="${w}" height="${h}" fill="none" stroke="transparent" stroke-width="10" pointer-events="stroke" vector-effect="non-scaling-stroke"/><rect data-container-hit="title" width="${vertical ? header : w}" height="${vertical ? h : header}" fill="transparent" pointer-events="all"/>`;
  } else if (shape === 'text') outline = `<rect data-shape-outline="true" width="${w}" height="${h}" fill="transparent" stroke="${active ? xml(stroke) : 'none'}"${active ? activeStroke : ''}/>`;
  else outline = `<rect width="${w}" height="${h}" rx="${shape === 'round' ? Math.min(h / 2, 26) : 8}" ${attrs}/>`;
  const lines = wrapText(label, Math.max(1, width), fontSize, Math.max(1, height));
  const lineHeight = fontSize * 1.45, y = textY - (lines.length - 1) * lineHeight / 2 + fontSize * .35;
  const rotation = shape === 'swimlane-v' ? ` transform="rotate(-90 ${textX} ${textY})"` : '';
  return `${outline}<text text-anchor="middle" fill="${xml(textColor)}" font-size="${fontSize}" font-weight="${bold ? 600 : 400}" font-family="-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif" pointer-events="none"${rotation}>${lines.map((line, i) => `<tspan x="${textX}" y="${num(y + i * lineHeight)}">${xml(line)}</tspan>`).join('')}</text>`;
}

export function diagramBounds(nodes, padding = 60) {
  if (!nodes.length) return { x: -padding, y: -padding, width: 800 + padding * 2, height: 600 + padding * 2 };
  const left = Math.min(...nodes.map(n => n.x)), top = Math.min(...nodes.map(n => n.y));
  const right = Math.max(...nodes.map(n => n.x + n.w)), bottom = Math.max(...nodes.map(n => n.y + n.h));
  return { x: left - padding, y: top - padding, width: right - left + padding * 2, height: bottom - top + padding * 2 };
}
const vectors = { top: { x: 0, y: -1 }, right: { x: 1, y: 0 }, bottom: { x: 0, y: 1 }, left: { x: -1, y: 0 } };
function polygonPoints(shape, w, h) {
  const points = {
    diamond: [[.5, 0], [1, .5], [.5, 1], [0, .5]],
    parallelogram: [[.2, 0], [1, 0], [.8, 1], [0, 1]],
    trapezoid: [[.18, 0], [.82, 0], [1, 1], [0, 1]],
    hexagon: [[.18, 0], [.82, 0], [1, .5], [.82, 1], [.18, 1], [0, .5]],
    triangle: [[.5, 0], [1, 1], [0, 1]], extract: [[.5, 0], [1, 1], [0, 1]],
    merge: [[0, 0], [1, 0], [.5, 1]],
    pentagon: [[.5, 0], [1, .38], [.81, 1], [.19, 1], [0, .38]],
    'manual-input': [[0, .25], [1, 0], [1, 1], [0, 1]],
    'arrow-right': [[0, .25], [.65, .25], [.65, 0], [1, .5], [.65, 1], [.65, .75], [0, .75]],
    'arrow-left': [[1, .25], [.35, .25], [.35, 0], [0, .5], [.35, 1], [.35, .75], [1, .75]],
    callout: [[0, 0], [1, 0], [1, .8], [.4, .8], [.2, 1], [.2, .8], [0, .8]],
  }[shape];
  return points?.map(([x, y]) => ({ x: x * w, y: y * h }));
}

export function nodeAnchor(node, side) {
  const { w, h, shape } = node;
  let x = side === 'left' ? 0 : side === 'right' ? w : w / 2;
  let y = side === 'top' ? 0 : side === 'bottom' ? h : h / 2;
  const polygon = polygonPoints(shape, w, h);
  if (polygon) {
    const horizontal = side === 'left' || side === 'right', center = horizontal ? h / 2 : w / 2, hits = [];
    polygon.forEach((a, index) => {
      const b = polygon[(index + 1) % polygon.length], start = horizontal ? a.y : a.x, end = horizontal ? b.y : b.x;
      if (start === end) return;
      const t = (center - start) / (end - start);
      if (t >= 0 && t <= 1) hits.push(horizontal ? a.x + t * (b.x - a.x) : a.y + t * (b.y - a.y));
    });
    if (hits.length) { const value = side === 'left' || side === 'top' ? Math.min(...hits) : Math.max(...hits); if (horizontal) x = value; else y = value; }
  } else if (shape === 'circle') {
    const r = Math.min(w, h) / 2;
    x = w / 2 + (side === 'left' ? -r : side === 'right' ? r : 0);
    y = h / 2 + (side === 'top' ? -r : side === 'bottom' ? r : 0);
  } else if (shape === 'document' && side === 'bottom') y = h * .9;
  else if (shape === 'multidocument') {
    if (side === 'left') x = 0;
    if (side === 'right') x = w;
    if (side === 'bottom') {
      const dx = Math.min(18, w / 5), dy = Math.min(16, h / 5), width = w - dx, height = h - dy;
      let lo = 0, hi = 1;
      const cubic = (t, a, b, c, d) => (1 - t) ** 3 * a + 3 * (1 - t) ** 2 * t * b + 3 * (1 - t) * t ** 2 * c + t ** 3 * d;
      for (let i = 0; i < 32; i++) { const t = (lo + hi) / 2; if (cubic(t, width, width * .75, width * .25, 0) > x) lo = t; else hi = t; }
      y = dy + cubic((lo + hi) / 2, height * .9, height * .62, height * 1.18, height * .9);
    }
  } else if (shape === 'stored-data' && side === 'right') x = w * .86;
  else if (shape === 'actor') {
    if (side === 'left') { x = w * .18; y = h * .42; }
    if (side === 'right') { x = w * .82; y = h * .42; }
    if (side === 'bottom') y = h * .58;
    if (side === 'top') y = h * .02;
  }
  return { x: node.x + x, y: node.y + y };
}
function simplify(points) {
  const clean = points.filter((p, i) => !i || p.x !== points[i - 1].x || p.y !== points[i - 1].y);
  return clean.filter((p, i) => {
    if (!i || i === clean.length - 1) return true;
    const before = clean[i - 1], after = clean[i + 1];
    // Only remove a point lying between its neighbours. A collinear reversal
    // is a real turn and must not silently change which port an edge uses.
    const vertical = before.x === p.x && p.x === after.x && (p.y - before.y) * (after.y - p.y) >= 0;
    const horizontal = before.y === p.y && p.y === after.y && (p.x - before.x) * (after.x - p.x) >= 0;
    return !vertical && !horizontal;
  });
}
function crossesNode(a, b, node) {
  if (a.x === b.x) return a.x > node.x && a.x < node.x + node.w && Math.max(a.y, b.y) > node.y && Math.min(a.y, b.y) < node.y + node.h;
  return a.y > node.y && a.y < node.y + node.h && Math.max(a.x, b.x) > node.x && Math.min(a.x, b.x) < node.x + node.w;
}
function portStub(point, vector, obstacle) {
  let gap = 24;
  // Closely spaced nodes need shorter exit segments. A fixed 24 px stub can
  // already be inside the other node before routing has a chance to turn.
  if (vector.x && point.y > obstacle.y && point.y < obstacle.y + obstacle.h) {
    const distance = vector.x > 0 ? obstacle.x - point.x : point.x - obstacle.x - obstacle.w;
    if (distance >= 0) gap = Math.min(gap, distance / 2);
  }
  if (vector.y && point.x > obstacle.x && point.x < obstacle.x + obstacle.w) {
    const distance = vector.y > 0 ? obstacle.y - point.y : point.y - obstacle.y - obstacle.h;
    if (distance >= 0) gap = Math.min(gap, distance / 2);
  }
  return { x: point.x + vector.x * gap, y: point.y + vector.y * gap };
}
function safeOrthogonalPoints(a, aa, middle, bb, b, source, target, av, bv) {
  const candidates = [middle, [{ x: bb.x, y: aa.y }], [{ x: aa.x, y: bb.y }]];
  const xs = [(aa.x + bb.x) / 2, Math.min(source.x, target.x) - 24, Math.max(source.x + source.w, target.x + target.w) + 24];
  const ys = [(aa.y + bb.y) / 2, Math.min(source.y, target.y) - 24, Math.max(source.y + source.h, target.y + target.h) + 24];
  for (const x of xs) candidates.push([{ x, y: aa.y }, { x, y: bb.y }]);
  for (const y of ys) candidates.push([{ x: aa.x, y }, { x: bb.x, y }]);
  let best, bestScore = Infinity;
  for (const candidate of candidates) {
    const points = simplify([a, aa, ...candidate, bb, b]);
    let score = points.length * 5;
    for (let i = 1; i < points.length; i++) {
      const p = points[i - 1], q = points[i];
      score += Math.abs(q.x - p.x) + Math.abs(q.y - p.y);
      if (crossesNode(p, q, source)) score += 1e9;
      if (crossesNode(p, q, target)) score += 1e9;
    }
    const first = points[1], last = points[points.length - 2];
    if (first && ((first.x - a.x) * av.x + (first.y - a.y) * av.y <= 0)) score += 1e8;
    if (last && ((last.x - b.x) * bv.x + (last.y - b.y) * bv.y <= 0)) score += 1e8;
    if (score < bestScore) { best = points; bestScore = score; }
  }
  return best;
}
function midpoint(points) {
  const lengths = points.slice(1).map((p, i) => Math.abs(p.x - points[i].x) + Math.abs(p.y - points[i].y));
  let remaining = lengths.reduce((a, b) => a + b, 0) / 2;
  for (let i = 0; i < lengths.length; i++) {
    if (remaining <= lengths[i]) { const ratio = lengths[i] ? remaining / lengths[i] : 0; return { x: points[i].x + (points[i + 1].x - points[i].x) * ratio, y: points[i].y + (points[i + 1].y - points[i].y) * ratio }; }
    remaining -= lengths[i];
  }
  return points[0];
}

function baseEdgeGeometry(edge, nodes, index) {
  const source = index ? index.get(edge.source) : nodes.find(n => n.id === edge.source);
  const target = index ? index.get(edge.target) : nodes.find(n => n.id === edge.target);
  if (!source || !target) return { d: '', labelX: 0, labelY: 0 };
  const ss = edge.sourceSide || 'bottom', ts = edge.targetSide || 'top';
  const a = nodeAnchor(source, ss), b = nodeAnchor(target, ts), av = vectors[ss], bv = vectors[ts];
  if (edge.waypoints?.length) {
    const points = [a, ...edge.waypoints, b];
    if (edge.route === 'curve') {
      const segments = curveSegmentsThrough(points, av, bv);
      const segmentHandles = segments.map(({ a, c, d, b }) => cubicMidpoint(a, c, d, b));
      const middle = segments.length / 2;
      const center = Number.isInteger(middle) ? points[middle] : segmentHandles[Math.floor(middle)];
      return { d: `M ${num(a.x)} ${num(a.y)}` + segments.map(({ c, d, b }) => ` C ${num(c.x)} ${num(c.y)} ${num(d.x)} ${num(d.y)} ${num(b.x)} ${num(b.y)}`).join(''), labelX: center.x, labelY: center.y, editPoints: points, segmentHandles };
    }
    const center = midpoint(points);
    return { d: points.map((p, i) => `${i ? 'L' : 'M'} ${num(p.x)} ${num(p.y)}`).join(' '), labelX: center.x, labelY: center.y, points };
  }
  if (edge.route === 'straight') return { points: [a,b], d: `M ${num(a.x)} ${num(a.y)} L ${num(b.x)} ${num(b.y)}`, labelX: num((a.x + b.x) / 2), labelY: num((a.y + b.y) / 2) };
  if (edge.route === 'curve') {
    let gap = Math.max(48, Math.min(180, (Math.abs(a.x - b.x) + Math.abs(a.y - b.y)) * 0.45));
    // Facing ports have only the gap between them available for their handles.
    // A large offset on the other axis must not make the curve double back.
    if (av.x && av.x === -bv.x && (b.x - a.x) * av.x > 0) gap = Math.min(gap, Math.abs(b.x - a.x) / 2);
    if (av.y && av.y === -bv.y && (b.y - a.y) * av.y > 0) gap = Math.min(gap, Math.abs(b.y - a.y) / 2);
    const c = { x: a.x + av.x * gap, y: a.y + av.y * gap }, d = { x: b.x + bv.x * gap, y: b.y + bv.y * gap };
    const center = cubicMidpoint(a, c, d, b);
    return { d: `M ${num(a.x)} ${num(a.y)} C ${num(c.x)} ${num(c.y)} ${num(d.x)} ${num(d.y)} ${num(b.x)} ${num(b.y)}`, labelX: num(center.x), labelY: num(center.y), editPoints: [a, b], segmentHandles: [center] };
  }
  const gap = 24;
  const aa = portStub(a, av, target), bb = portStub(b, bv, source);
  let middle;
  if (av.x && bv.x) {
    const facing = av.x !== bv.x && (bb.x - aa.x) * av.x >= 0;
    if (facing) { const x = (aa.x + bb.x) / 2; middle = [{ x, y: aa.y }, { x, y: bb.y }]; }
    else if (ss === ts) { const x = av.x > 0 ? Math.max(aa.x, bb.x) + gap : Math.min(aa.x, bb.x) - gap; middle = [{ x, y: aa.y }, { x, y: bb.y }]; }
    else { const y = Math.min(source.y, target.y) - 40; middle = [{ x: aa.x, y }, { x: bb.x, y }]; }
  } else if (av.y && bv.y) {
    const facing = av.y !== bv.y && (bb.y - aa.y) * av.y >= 0;
    if (facing) { const y = (aa.y + bb.y) / 2; middle = [{ x: aa.x, y }, { x: bb.x, y }]; }
    else if (ss === ts) { const y = av.y > 0 ? Math.max(aa.y, bb.y) + gap : Math.min(aa.y, bb.y) - gap; middle = [{ x: aa.x, y }, { x: bb.x, y }]; }
    else { const x = Math.max(source.x + source.w, target.x + target.w) + 40; middle = [{ x, y: aa.y }, { x, y: bb.y }]; }
  } else middle = av.x ? [{ x: bb.x, y: aa.y }] : [{ x: aa.x, y: bb.y }];
  let points = safeOrthogonalPoints(a, aa, middle, bb, b, source, target, av, bv), routingFailed=false, detoured=false;
  if(edge.autoRoute){
    const obstacles=nodes.filter(n=>n.id!==source.id&&n.id!==target.id&&!isContainerShape(n.shape)&&n.shape!=='text');
    if(pathBlocked(points,obstacles)){
      const detour=routeAround(aa,bb,[...obstacles,source,target]);
      if (detour && !pathBlocked([a,...detour,b], obstacles)) {
        points = simplifyPath([a,...detour,b]); detoured = true;
      } else routingFailed = true;
    }
  }
  const center = midpoint(points);
  return { d: points.map((p, i) => `${i ? 'L' : 'M'} ${num(p.x)} ${num(p.y)}`).join(' '), labelX: num(center.x), labelY: num(center.y), points, routingFailed, detoured };
}

export function edgeGeometry(edge,nodes,index){const geometry=baseEdgeGeometry(edge,nodes,index);return {...geometry,labelX:Number(geometry.labelX)+(edge.labelOffsetX||0),labelY:Number(geometry.labelY)+(edge.labelOffsetY||0)};}
// Only vertical segments can produce a bridge. Curves expose editing knots,
// not line segments. Re-evaluate bridges after routing all changed paths so a
// moved vertical line can affect a completely unrelated horizontal edge.
function withLineJumps(values) {
  if (!values.some(value => value.edge.lineJump && value.points)) return values;
  const verticals = [];
  for (const {edge, points} of values) {
    if (!points) continue;
    for (let i = 1; i < points.length; i++) {
      const a = points[i-1], b = points[i];
      if (a.x === b.x && a.y !== b.y) verticals.push([a, b, edge.id]);
    }
  }
  return values.map(value => {
    if (!value.edge.lineJump || !value.points) return value;
    const d = pathWithJumps(value.points, verticals.filter(line => line[2] !== value.edge.id));
    return d === value.d ? value : { ...value, d };
  });
}

export function edgeGeometries(doc) {
  const index = new Map(doc.nodes.map(node => [node.id,node]));
  return withLineJumps(doc.edges.map(edge => ({ edge, ...edgeGeometry(edge,doc.nodes,index) })));
}

/** Only for translations in a stable scene. A previously clear auto-route
 * can only become blocked by a moved obstacle. For an existing detour or a
 * failed route, re-run the router even when the old path is now unobstructed:
 * moving an obstacle away can restore a shorter route. */
export function movedEdgeGeometries(doc, previous, index, moving) {
  const obstacles = [...moving].map(id => index.get(id)).filter(n => !isContainerShape(n.shape) && n.shape !== 'text');
  const next = doc.edges.map(edge => {
    const old = previous.get(edge.id);
    if (old?.edge === edge && !moving.has(edge.source) && !moving.has(edge.target)) {
      const routes = edge.autoRoute && edge.route === 'orthogonal' && !edge.waypoints?.length;
      if (!routes || !obstacles.length || (!old.detoured && !old.routingFailed && old.points && !pathBlocked(old.points, obstacles))) return old;
    }
    return { edge, ...edgeGeometry(edge,doc.nodes,index) };
  });
  return withLineJumps(next);
}

export function diagramToSvg(input) {
  const doc = validateDiagram(input);
  const geometry = edgeGeometries(doc);
  // A curve may bow outside the nodes. Include its control hull and label in
  // the export bounds so edges cannot disappear at the image boundary.
  const exportItems = [...doc.nodes];
  for (const { edge, d, labelX, labelY } of geometry) {
    const coordinates = d.match(/-?\d+(?:\.\d+)?/g)?.map(Number) || [];
    for (let i = 0; i + 1 < coordinates.length; i += 2) exportItems.push({ x: coordinates[i], y: coordinates[i + 1], w: 1, h: 1 });
    if (edge.label) {
      const width = [...edge.label].reduce((sum, c) => sum + (/[\u0000-\u00ff]/.test(c) ? 7.4 : 13), 0);
      exportItems.push({ x: labelX - width / 2, y: labelY - 24, w: width, h: 20 });
    }
  }
  const bounds = diagramBounds(exportItems, 64);
  // SVGs are also embedded together in the file/template picker. Their IDs
  // must remain unique at document scope, not only within each SVG element.
  const prefix = `flowline-${uid().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const markers = geometry.map(({ edge }, index) => {
    const appearance = edgeAppearance(edge, doc.kind);
    return edgeMarkerMarkup(`${prefix}-start-${index}`, appearance.startArrow, edge.color) + edgeMarkerMarkup(`${prefix}-end-${index}`, appearance.endArrow, edge.color);
  }).join('');
  const edgeMarkup = geometry.map(({ edge, d, labelX, labelY }, index) => {
    const appearance = edgeAppearance(edge, doc.kind);
    return `<g><path d="${d}" fill="none" stroke="${xml(edge.color)}" stroke-width="${appearance.lineWidth}" stroke-linecap="round" stroke-linejoin="round"${appearance.dashArray ? ` stroke-dasharray="${appearance.dashArray}"` : ''}${appearance.startArrow === 'none' ? '' : ` marker-start="url(#${prefix}-start-${index})"`}${appearance.endArrow === 'none' ? '' : ` marker-end="url(#${prefix}-end-${index})"`}/>${edge.label ? `<text x="${labelX}" y="${labelY - 9}" text-anchor="middle" font-size="13" fill="#656b80" stroke="#ffffff" stroke-width="6" paint-order="stroke">${xml(edge.label)}</text>` : ''}</g>`;
  }).join('');
  const drawNodes = nodes => nodes.map(node => `<g transform="translate(${num(node.x)} ${num(node.y)})">${nodeMarkup(node)}</g>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${num(bounds.width)}" height="${num(bounds.height)}" viewBox="${num(bounds.x)} ${num(bounds.y)} ${num(bounds.width)} ${num(bounds.height)}" role="img" aria-labelledby="${prefix}-title" font-family="-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif"><title id="${prefix}-title">${xml(doc.name)}</title><defs>${markers}</defs><rect x="${bounds.x}" y="${bounds.y}" width="${bounds.width}" height="${bounds.height}" fill="#ffffff"/>${drawNodes(doc.nodes.filter(node => isContainerShape(node.shape)))}${edgeMarkup}${drawNodes(doc.nodes.filter(node => !isContainerShape(node.shape)))}</svg>`;
}
