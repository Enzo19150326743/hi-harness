import {
  selectRuntimeModel,
  type RuntimeModel,
  type RuntimeModelSelection,
} from '@hi-harness/contracts/model';
import { t } from '../../i18n/locale.js';
import {
  modelBaseKey,
  modelSourceLabel,
  EFFORT_ORDER,
  formatEffortLabel,
  resolveEffectiveEffort,
} from './model-catalog.js';

export interface PickerGroup {
  id: string;
  models: RuntimeModel[];
}
interface PickerSource {
  id: string;
  label: string;
  order: number;
  groups: Map<string, PickerGroup>;
}

function rank(key: string) {
  const index = EFFORT_ORDER.findIndex((level) => level === key);
  return index < 0 ? EFFORT_ORDER.length : index;
}

function pickerSourceId(model: RuntimeModel) {
  return JSON.stringify([model.source, model.accountProviderId, model.catalogSource?.id]);
}

export function pickerSections(models: readonly RuntimeModel[], nativeLabel: string) {
  const sources = new Map<string, PickerSource>();
  const seen = new Set<string>();
  for (const model of models) {
    // The execution API addresses a model by this identity. Repeated IDs cannot select separate levels.
    const key = modelBaseKey(model);
    if (seen.has(key)) continue;
    seen.add(key);
    const category = model.catalogSource;
    const id = pickerSourceId(model);
    let source = sources.get(id);
    if (!source) {
      const label =
        category?.label ??
        (category?.id === 'COMPANY' ? t('desktop.modelPicker.company') : category?.id) ??
        (model.source === 'native' ? nativeLabel : modelSourceLabel(model));
      source = {
        id,
        label,
        order:
          category?.order ??
          (category || model.source === 'native' ? Number.MAX_SAFE_INTEGER : Infinity),
        groups: new Map(),
      };
      sources.set(id, source);
    }
    const groupId = model.groupKey ?? key;
    const group = source.groups.get(groupId) ?? { id: groupId, models: [] };
    group.models.push(model);
    source.groups.set(groupId, group);
  }
  for (const source of sources.values())
    for (const group of source.groups.values())
      group.models.sort((a, b) => rank(a.levelKey ?? 'default') - rank(b.levelKey ?? 'default'));
  const ordered = [...sources.values()].sort((a, b) => a.order - b.order);
  const native = sources.get(JSON.stringify(['native', null, null]));
  if (native && ordered.some((s) => s !== native && s.label === native.label)) {
    native.label = t('desktop.modelPicker.nativeSource', { name: native.label });
  }
  return ordered.map(({ id, label, groups }) => ({ id, label, groups: [...groups.values()] }));
}

// Give native the odd slot. With two sources a short list can donate its spare slots.
export function sectionLimits(sections: ReturnType<typeof pickerSections>) {
  const native = sections.find((section) => {
    const model = section.groups[0]?.models[0];
    return model?.source === 'native' && model.catalogSource?.id !== 'COMPANY';
  });
  const ordered = native ? [native, ...sections.filter((s) => s !== native)] : sections;
  return new Map(
    ordered.map((section, index) => {
      const share = Math.floor(7 / ordered.length) + Number(index < 7 % ordered.length);
      const other = ordered.length === 2 ? ordered[1 - index] : undefined;
      const minimum = other ? 7 - other.groups.length : 1;
      return [section.id, Math.min(section.groups.length, Math.max(minimum, share))];
    }),
  );
}

export function visibleGroups<G extends PickerGroup>(
  groups: G[],
  query: string,
  expanded: boolean,
  selected?: RuntimeModelSelection,
  limit = 7,
) {
  const term = query.trim().toLowerCase();
  if (term)
    return {
      items: groups.filter((group) =>
        group.models.some((m) =>
          [
            m.name,
            m.id,
            m.groupLabel,
            m.vendor,
            m.sourceName,
            m.provider,
            m.catalogSource?.label,
          ].some((value) => value?.toLowerCase().includes(term)),
        ),
      ),
      more: 0,
    };
  const keep = new Set<G>();
  for (const group of groups) {
    if (keep.size >= limit) break;
    if (group.models.some((m) => selected && modelBaseKey(m) === modelBaseKey(selected)))
      keep.add(group);
  }
  for (const group of groups) {
    if (keep.size >= limit) break;
    if (group.models.some((m) => m.isDefault)) keep.add(group);
  }
  for (const group of groups) {
    if (keep.size >= limit) break;
    keep.add(group);
  }
  return {
    items: expanded ? groups : groups.filter((group) => keep.has(group)),
    more: groups.length - keep.size,
  };
}

export function groupModel(group: PickerGroup, selected?: RuntimeModelSelection) {
  return (
    group.models.find((m) => selected && modelBaseKey(m) === modelBaseKey(selected)) ??
    group.models.find((m) => m.isDefault && m.available !== false) ??
    group.models.find((m) => m.available !== false) ??
    group.models[0]!
  );
}

export function resolvePickerLevels(group: PickerGroup, selected?: RuntimeModelSelection) {
  const model = groupModel(group, selected);
  if (group.models.length > 1)
    return group.models.map((m) => ({
      label: m.levelLabel || formatEffortLabel(m.levelKey ?? 'default'),
      selected: m === model,
      disabled: m.available === false,
      tooltip: m.unavailableReason,
      detail: m.consumptionLabel || m.budgetLabel,
      model: selectRuntimeModel(m),
    }));
  const current = resolveEffectiveEffort(model, selected);
  return [...new Set(model.reasoningEfforts)]
    .sort((a, b) => rank(a) - rank(b))
    .map((effort) => ({
      label: formatEffortLabel(effort),
      selected: effort === current,
      disabled: model.available === false,
      tooltip: model.unavailableReason,
      detail: undefined,
      model: selectRuntimeModel({ ...model, reasoningEffort: effort }),
    }));
}
