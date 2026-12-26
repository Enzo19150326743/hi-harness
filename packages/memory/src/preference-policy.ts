import type {
  AutomaticPreference,
  MemoryCandidate,
  MemoryDocument,
  MemorySource,
  PreferenceAssessment,
} from './generation-api.js';

const ongoing =
  /^(?:(?:请)?记住[：:,，]\s*)?(?:我\s*)?(?:以后|今后|平时|每次|从现在起|长期|默认|一律|始终|from now on\b|by default\b|always\b)/iu;
const temporary =
  /本次|这次|这回|今天|这周|这条|先临时|暂时|赶时间|仅限今日|\b(?:this time|today|for now|this week|temporar(?:y|ily))\b/iu;
const sideRequest =
  /[，,；;。.!！]\s*(?:顺便|另外|然后|帮我|请把|also (?:help|please)|and please)/iu;
const anotherRequest =
  /(?:帮我|请把|顺便|并把|[，,](?:再|并且?|接着|然后)\s*(?:整理|处理|发送|发给|上传|下载|删除|移动|复制|检查|保存|归档)|附件整理一下|\bplease (?:sort|file|organize)\b)/iu;
const scoped =
  /项目|仓库|客户|团队|仅在|只在|只对|仅限|只用于|专用于|适用于|面向|回复给|发给|交给|(?:什么|情况|场景)下|(?:的时候|时[，,])|\b[A-Za-z][\w-]*\s*(?:的\s*)?(?:周报|月报)|\b(?:project|repository|client|team|only|unless|when)\b/iu;
const correction =
  /^(?:(?:把|将)(.+?)(?:改成|改为|改用)[：:]?|(?:更正|纠正)[：:]|replace (.+?) with)\s*(.+)$/iu;
const explicitGlobal =
  /^(?:以后|今后|从现在起|平时|默认|一律|长期|from now on|always|by default)\s*(?:所有(?:任务|对话|会话|回复|回答)|每次(?:回答|回复|对话)|一律|always|in all (?:conversations|tasks)|every (?:reply|response))/iu;
const language =
  /^(?:默认\s*)?(?:一律\s*)?(?:用|使用|以|采用|回复用|答复用)\s*(?:简体中文|繁体中文|中文|普通话|英文|英语|日语|法语|德语)(?:回复|回答|答复|交流)?$|^(?:use|answer in|reply in)\s+(?:English|Simplified Chinese|Traditional Chinese|Chinese|French|German|Japanese)$/iu;
const globalStructure =
  /^(?:(?:都要|一律|默认)\s*)?(?:结论先行|(?:先(?:给出?|说|讲|写|列出?|强调)|写出)\s*(?:结论|风险|要点|背景|过程|数据来源)(?:[，,]\s*再(?:给出?|补充?|写|说明|展开)\s*(?:背景|依据|细节|数据来源|过程))?|(?:回复|回答|答复)(?:保持)?(?:简洁|简短|详细)(?:一点)?)$/iu;
const scopePrefix =
  /^(?:(?:麻烦|请|帮我|给我|准备|生成|产出|撰写|写一份|写|做一份|做|针对|给|把|为|将|draft\b|write\b|prepare\b|for\b|the\b|please\b)\s*)*/iu;
const uncertainScope =
  /不是|(?:不|别)(?:要)?(?:用|做|写|处理|涉及)|无关|忽略|除外|提到|引用|对比|模板|示例|参考|文档里|发给|转给|误用|不要按|别按|不能按|替换掉|来自|迁移到|使用.*作为|附件|文件名|在哪|路径|(?:明天|稍后|下周)再|(?:已|已经)(?:完成|写完|发了|发送|交付|做好)|完成了|崩了|故障|排查|\b(?:not|except|instead|unrelated|compare|quoted?|example|template)\b/iu;
const terminalMark = /[。.!！?？]+$/u;

export type EvaluatedPreference = {
  policy: AutomaticPreference;
  content: string;
  evidence: MemoryCandidate['evidence'];
  sources: MemorySource[];
  correction: { previous: string } | null;
};

function normalize(text: string) {
  return text.trim().replace(terminalMark, '').trim();
}

function leadingRule(text: string) {
  const value = text.trim();
  return value.replace(ongoing, '').trimStart();
}

const projectTasks = '周报|月报|述职|汇报|代码审查|评审|复盘';

function projectScope(text: string, label: string) {
  if (/^(?:这个|该|本|当前|所有|每个|某个)$/u.test(label)) return;
  const value = leadingRule(text).replace(scopePrefix, '');
  const prefix = new RegExp(
    '^(?:' +
      label +
      '\\s*项目(?:的)?|project\\s+' +
      label +
      '(?![\\p{L}\\p{N}_-])|' +
      label +
      '\\s*(?:的)?(?=\\s*(?:' +
      projectTasks +
      ')))\\s*',
    'iu',
  );
  if (!prefix.test(value)) return;
  if ((value.match(/项目|\bproject\b/giu)?.length ?? 0) > 1) return;
  const rest = value.replace(prefix, '');
  const task = new RegExp('^(?:' + projectTasks + ')', 'u').exec(rest)?.[0];
  return { task, projectWide: /^所有(?:任务|回复|对话|事项)/u.test(rest) };
}

export function preferenceApplies(policy: AutomaticPreference, trigger: string) {
  if (policy.scope === 'general') return true;
  if (uncertainScope.test(trigger)) return false;
  const label = policy.label;
  if (!label || !/^[\p{L}\p{N} _-]+$/u.test(label)) return false;
  if (policy.scope === 'project') {
    const project = projectScope(trigger, label);
    return (
      !!project &&
      (policy.task
        ? project.task === policy.task
        : !/[，,；;。.!！?？][\s\S]+$/u.test(trigger.trim()))
    );
  }
  const task = label === '汇报' ? '(?:汇报|周报|月报|述职)' : label;
  const prefix = '^(?:(?:[\\p{L}\\p{N}_-]+\\s*项目(?:的)?|[A-Za-z][\\w-]*\\s*的)\\s*)?';
  return new RegExp(prefix + task, 'iu').test(trigger.trim().replace(scopePrefix, ''));
}

function directSource(source: MemorySource) {
  return (
    source.role === 'user' &&
    source.origin === 'session' &&
    source.preferenceEligible === true &&
    !!source.conversationId
  );
}

export function shortLivedPreference(candidate: MemoryCandidate, sources: readonly MemorySource[]) {
  const evidence = new Set(candidate.evidence.map(({ sourceId }) => sourceId));
  const text = sources.filter((source) => evidence.has(source.sourceId));
  return (
    text.length > 0 &&
    text.every(
      ({ text }) =>
        temporary.test(text) || (!ongoing.test(text.trim()) && anotherRequest.test(text)),
    )
  );
}

function directRule(text: string, assessment: PreferenceAssessment) {
  const raw = text.trim();
  if (/[\r\n<>?？]|假设|例如|引用|\b(?:hypothetically|for example)\b/iu.test(raw)) return;
  const side = sideRequest.exec(raw);
  if (side && scoped.test(raw.slice(side.index))) return;
  const statement = side ? raw.slice(0, side.index).trim() : raw;
  if (temporary.test(statement)) return;
  const change = correction.exec(statement);
  const content = (change?.[3] ?? statement).trim();
  if (
    !assessment.quote ||
    normalize(content) !== normalize(assessment.quote) ||
    !content.includes(assessment.quote) ||
    !ongoing.test(content) ||
    anotherRequest.test(content) ||
    /[；;。.!！]/u.test(normalize(content))
  )
    return;
  const label = assessment.label;
  let task: string | undefined;
  if (assessment.scope === 'project') {
    if (!label || explicitGlobal.test(content)) return;
    const previous = change?.[1] ?? change?.[2];
    const currentProject = projectScope(content, label);
    const previousProject = previous ? projectScope(previous, label) : undefined;
    if (previous && !previousProject) return;
    const project = currentProject ?? previousProject;
    if (!project || (!project.task && !project.projectWide)) return;
    if (previousProject && currentProject && previousProject.task !== currentProject.task) return;
    if (
      !currentProject &&
      (scoped.test(content) ||
        (project.task && !new RegExp('^' + project.task, 'u').test(leadingRule(content))))
    )
      return;
    task = project.task;
  } else if (assessment.scope === 'task') {
    if (!label || scoped.test(statement) || explicitGlobal.test(content)) return;
    const subject = leadingRule(content).replace(/^(?:默认|所有|每次|每逢)\s*/u, '');
    const taskSuffix = new RegExp('(?:' + projectTasks + '|邮件|文档|测试|方案|研究)$', 'u');
    const remainder = subject.slice(label.length).trimStart();
    if (
      !taskSuffix.test(label) ||
      !subject.toLowerCase().startsWith(label.toLowerCase()) ||
      !/^(?:时[，,]?\s*)?(?:先|优先|默认|按|用|使用|采用|保持|结论先行|都要|一律|每次|固定|统一)/u.test(
        remainder,
      )
    )
      return;
  } else {
    if (label !== null || scoped.test(statement)) return;
    const body = normalize(leadingRule(content));
    if (
      !language.test(body) &&
      (!explicitGlobal.test(content) ||
        !globalStructure.test(normalize(content.replace(explicitGlobal, ''))))
    )
      return;
  }
  return {
    content: assessment.quote,
    evidence: change ? statement : assessment.quote,
    previous: change?.[1] ?? change?.[2] ?? '',
    isCorrection: !!change,
    ...(task ? { task } : {}),
  };
}

export function evaluatePreference(
  candidate: MemoryCandidate,
  assessment: PreferenceAssessment,
  sources: readonly MemorySource[],
  currentIds: ReadonlySet<string>,
): EvaluatedPreference | undefined {
  if (assessment.confidence === 'low' || assessment.counterEvidence || candidate.uncertainty)
    return;
  if (
    assessment.label !== null &&
    (!/^[\p{L}\p{N} _-]{2,80}$/u.test(assessment.label) ||
      assessment.label.trim() !== assessment.label)
  )
    return;
  const policy: AutomaticPreference = {
    confidence: assessment.confidence,
    scope: assessment.scope,
    label: assessment.label,
  };
  const cited = new Set(candidate.evidence.map(({ sourceId }) => sourceId));
  const ids = new Set(assessment.sourceIds);
  const available = sources.filter(
    (source) => ids.has(source.sourceId) && cited.has(source.sourceId) && directSource(source),
  );
  if (
    available.length !== ids.size ||
    ids.size !== assessment.sourceIds.length ||
    !available.some((source) => currentIds.has(source.sourceId))
  )
    return;

  if (assessment.confidence === 'high') {
    if (available.length !== 1) return;
    const source = available[0]!;
    const direct = directRule(source.text, assessment);
    if (!direct) return;
    return {
      policy: { ...policy, ...(direct.task ? { task: direct.task } : {}) },
      content: direct.content,
      evidence: [{ sourceId: source.sourceId, quote: direct.evidence }],
      sources: [{ ...source, text: direct.evidence }],
      correction: direct.isCorrection ? { previous: direct.previous.trim() } : null,
    };
  }

  // Inferences are searchable evidence. Only an explicit continuing instruction
  // can enter USER.md or the automatic task rules.
  return;
}

export function preferenceFacet(text: string) {
  const value = normalize(text);
  if (/语言|简体中文|繁体中文|用中文|用英文|用英语|\b(?:language|English|Chinese)\b/iu.test(value))
    return 'language';
  if (/顺序|先(?:给|说|写|讲)(?:结论|背景|风险)|结论先行/iu.test(value)) return 'order';
  if (/分组|分块|按模块|\bgroup(?:ing)?\b/iu.test(value)) return 'grouping';
  return undefined;
}

export function samePreferenceScope(left: AutomaticPreference, right: AutomaticPreference) {
  return (
    left.scope === right.scope &&
    left.label?.toLowerCase() === right.label?.toLowerCase() &&
    left.task === right.task
  );
}

export function matchesCorrection(rule: EvaluatedPreference, old: MemoryDocument) {
  const previous = rule.correction?.previous;
  if (
    !previous ||
    !old.automaticPreference ||
    !samePreferenceScope(rule.policy, old.automaticPreference)
  )
    return false;
  if (
    normalize(previous) === normalize(old.content) ||
    normalize(previous) === normalize(leadingRule(old.content))
  )
    return true;
  const facet = preferenceFacet(rule.content);
  if (!facet || facet !== preferenceFacet(old.content)) return false;
  const subject = normalize(previous);
  if (rule.policy.scope === 'general')
    return facet === 'language' && /^(?:默认|通用|回复|答复)(?:的)?语言$/u.test(subject);
  const label = rule.policy.task ?? rule.policy.label;
  if (!label) return false;
  const suffix =
    facet === 'order'
      ? '(?:的)?(?:顺序|结构)'
      : facet === 'grouping'
        ? '(?:的)?(?:分组|分组方式|分组规则)'
        : '(?:的)?语言';
  if (rule.policy.scope === 'task')
    return new RegExp('^' + label + suffix + '$', 'iu').test(subject);
  const project = rule.policy.label;
  return (
    !!project &&
    new RegExp('^' + project + '\\s*(?:项目)?(?:的)?\\s*' + label + suffix + '$', 'iu').test(
      subject,
    )
  );
}

export function preferenceIdentity(policy: AutomaticPreference, content: string) {
  return [
    policy.scope,
    policy.label?.toLowerCase() ?? null,
    policy.task ?? null,
    normalize(content),
  ];
}

export function samePreferenceText(left: string, right: string) {
  return normalize(left) === normalize(right);
}

/** Match older records only by a supported literal rule. Never infer a correction target from a title. */
export function automaticPreferenceTarget(
  rule: EvaluatedPreference,
  records: readonly MemoryDocument[],
  activeIds: ReadonlySet<string>,
  previouslySuggested: string | null,
): MemoryDocument | null | undefined {
  const comparable = records.filter((entry) => {
    if (entry.type !== 'user') return false;
    if (entry.automaticPreference)
      return samePreferenceScope(entry.automaticPreference, rule.policy);
    if (!entry.preferenceScope) return false;
    const raw = entry.content.trim();
    const parsed = directRule(raw, {
      ...rule.policy,
      quote: raw,
      sourceIds: [],
      counterEvidence: null,
    });
    return !!parsed && parsed.task === rule.policy.task;
  });
  const active = comparable.filter((entry) => activeIds.has(entry.memoryId));
  const exact = comparable.filter((entry) => samePreferenceText(entry.content, rule.content));
  const facet = preferenceFacet(rule.content);
  if (rule.correction) {
    const matchTarget = (entry: MemoryDocument) =>
      matchesCorrection(rule, {
        ...entry,
        automaticPreference: entry.automaticPreference ?? rule.policy,
      });
    const activeTargets = active.filter(matchTarget);
    const targets =
      activeTargets.length > 0 || rule.policy.scope !== 'general'
        ? activeTargets
        : comparable.filter((entry) => !activeIds.has(entry.memoryId) && matchTarget(entry));
    if (
      targets.length !== 1 ||
      (previouslySuggested && targets[0]!.memoryId !== previouslySuggested)
    )
      return;
    const target = targets[0]!;
    if (
      active.some(
        (entry) =>
          entry.memoryId !== target.memoryId &&
          (samePreferenceText(entry.content, rule.content) ||
            (!!facet && preferenceFacet(entry.content) === facet)),
      )
    )
      return;
    return target;
  }
  if (
    previouslySuggested ||
    exact.length > 1 ||
    active.some(
      (entry) =>
        facet &&
        preferenceFacet(entry.content) === facet &&
        !samePreferenceText(entry.content, rule.content),
    )
  )
    return;
  return exact[0] ?? null;
}
