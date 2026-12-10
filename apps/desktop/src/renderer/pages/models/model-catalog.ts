import { t } from '../../i18n/locale.js';
import type { RuntimeModel, RuntimeModelSelection } from '@hh/contracts';

export const modelKey = (model: RuntimeModelSelection) =>
  model.configurationId ??
  JSON.stringify([
    model.accountProviderId ?? null,
    model.provider ?? null,
    model.id,
    ...(model.reasoningEffort ? [model.reasoningEffort] : []),
  ]);

const effortKeys = {
  default: 'desktop.modelPicker.effort.default',
  off: 'desktop.modelPicker.effort.off',
  none: 'desktop.modelPicker.effort.none',
  minimal: 'desktop.modelPicker.effort.minimal',
  low: 'desktop.modelPicker.effort.low',
  medium: 'desktop.modelPicker.effort.medium',
  high: 'desktop.modelPicker.effort.high',
  xhigh: 'desktop.modelPicker.effort.xhigh',
  max: 'desktop.modelPicker.effort.max',
  ultra: 'desktop.modelPicker.effort.ultra',
} as const;

function effortLabel(level: string) {
  return Object.hasOwn(effortKeys, level) ? t(effortKeys[level as keyof typeof effortKeys]) : level;
}

export function runtimeModelChoices(
  models: readonly RuntimeModel[],
  kind?: import('@hh/contracts').RuntimeKind,
): RuntimeModel[] {
  // ACP exposes each Antigravity effort as a distinct model ID. Group only IDs
  // actually returned by the runtime and keep each ID as the execution identity.
  const variants = new Map<string, number>();
  const variant = (model: RuntimeModel) => {
    if (kind !== 'antigravity' || model.source !== 'native' || model.reasoningEfforts?.length)
      return undefined;
    const name = /^(.*?)\s+\((Low|Medium|High|XHigh)\)$/i.exec(model.name);
    const id = /^(.*)-(low|medium|high|xhigh)$/i.exec(model.id);
    if (!name || !id || name[2]!.toLowerCase() !== id[2]!.toLowerCase()) return undefined;
    return { baseId: id[1]!, label: name[1]!, level: id[2]!.toLowerCase() };
  };
  for (const model of models) {
    const entry = variant(model);
    if (entry) variants.set(entry.baseId, (variants.get(entry.baseId) ?? 0) + 1);
  }
  return models.flatMap((original) => {
    const entry = variant(original);
    const model =
      entry && (variants.get(entry.baseId) ?? 0) > 1
        ? {
            ...original,
            groupKey: `antigravity:${entry.baseId}`,
            groupLabel: entry.label,
            levelKey: entry.level,
            levelLabel: effortLabel(entry.level),
          }
        : original;
    if (!model.reasoningEfforts?.length) return [model];
    const group = {
      groupKey: model.groupKey ?? modelKey(model),
      groupLabel: model.groupLabel ?? model.name,
    };
    const choices = model.reasoningEfforts.map((level) => ({
      ...model,
      ...group,
      reasoningEffort: level,
      levelKey: level,
      levelLabel: effortLabel(level),
      name: `${model.name} · ${effortLabel(level)}`,
    }));
    return model.reasoningEfforts.includes(model.defaultReasoningEffort ?? '')
      ? choices
      : [
          { ...model, ...group, levelKey: 'default', levelLabel: effortLabel('default') },
          ...choices,
        ];
  });
}

export function currentModelChoice(
  choices: readonly RuntimeModel[],
  current?: RuntimeModelSelection,
) {
  if (!current) return undefined;
  const key = modelKey(current);
  return (
    choices.find((m) => modelKey(m) === key) ??
    choices.find(
      ({ reasoningEffort, ...base }) =>
        !!reasoningEffort &&
        reasoningEffort === base.defaultReasoningEffort &&
        modelKey(base) === key,
    )
  );
}

export function modelSourceLabel(model: RuntimeModel) {
  if (model.source === 'native' && model.sourceName) return model.sourceName;
  if (model.source === 'native') return t('desktop.chat.nativeRuntimeModel');
  if (model.configurationId && !model.accountProviderId) return t('desktop.chat.customService');
  return model.sourceName ?? t('desktop.chat.customService');
}

export interface ModelCatalog {
  profileId: string;
  items: RuntimeModel[];
  error?: string;
}
