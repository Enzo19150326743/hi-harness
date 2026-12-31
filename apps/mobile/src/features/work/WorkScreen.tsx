import { createDeviceClient } from '@hi-harness/client-sdk';
import { useConnection, isAuthError } from '../../session/connection-manager';
import { syncDelivered } from '../../session/push-inbox';
import { useDetailBack } from '../../ui/NavigationPage';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type {
  Goal,
  GoalProgress,
  GoalSummary,
  GoalUpdate,
  Schedule,
  Task,
} from '@hi-harness/contracts';
import { useSchedulePages } from '../schedules/schedule-pages';
import { useTheme } from '../../theme/theme';
import { useLocale } from '../../i18n/locale';
import { useChatCoordinator } from '../../session/chat-coordinator';
import {
  AppBar,
  AppBottomSheet,
  Button,
  Divider,
  ErrorState,
  FieldInput,
  IconButton,
  ListRow,
  MobileIcon,
  SectionHeader,
  UnderlineTabs,
} from '../../ui';
import { MarkdownView } from '../../ui/MarkdownView';

export type WorkTab = 'goals' | 'tasks' | 'progress';
type TaskFilter = 'needs_me' | 'all' | 'human' | 'agent';

function formatRelativeDateTime(iso: string | null | undefined, isZh: boolean): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const now = new Date();
  const timeStr = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) return isZh ? `今天 ${timeStr}` : `Today at ${timeStr}`;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate()
  ) {
    return isZh ? `昨天 ${timeStr}` : `Yesterday at ${timeStr}`;
  }
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  if (
    date.getFullYear() === tomorrow.getFullYear() &&
    date.getMonth() === tomorrow.getMonth() &&
    date.getDate() === tomorrow.getDate()
  ) {
    return isZh ? `明天 ${timeStr}` : `Tomorrow at ${timeStr}`;
  }
  const monthsEn = [
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'May',
    'Jun',
    'Jul',
    'Aug',
    'Sep',
    'Oct',
    'Nov',
    'Dec',
  ];
  if (isZh) return `${date.getMonth() + 1}月${date.getDate()}日 ${timeStr}`;
  return `${monthsEn[date.getMonth()]} ${date.getDate()} at ${timeStr}`;
}

function summarizeScheduleRule(schedule: Schedule, isZh: boolean): string {
  const { rule } = schedule;
  if (rule.kind === 'cron') return rule.expression;
  if (rule.kind === 'once') return formatRelativeDateTime(rule.at, isZh);
  const mins = Math.round(rule.seconds / 60);
  if (mins >= 1440 && mins % 1440 === 0) {
    const days = mins / 1440;
    return isZh ? `每 ${days} 天` : days === 1 ? 'Every day' : `Every ${days} days`;
  }
  if (mins >= 60 && mins % 60 === 0) {
    const hrs = mins / 60;
    return isZh ? `每 ${hrs} 小时` : hrs === 1 ? 'Every hour' : `Every ${hrs} hours`;
  }
  return isZh ? `每 ${Math.max(1, mins)} 分钟` : `Every ${Math.max(1, mins)} min`;
}

export function WorkScreen({
  initialTab = 'goals',
  initialGoalId,
  initialTaskId,
  initialProgressId,
  onOpenDrawer,
  onBack,
  onOpenGoalChat,
  onOpenSchedule,
}: {
  initialTab?: WorkTab;
  initialGoalId?: string | null;
  initialTaskId?: string | null;
  initialProgressId?: string | undefined;
  onOpenDrawer(): void;
  onBack(): void;
  onOpenGoalChat(goalId: string, title?: string): void;
  onOpenSchedule?(schedule: Schedule, goalTitle?: string): void;
}) {
  const { theme } = useTheme();
  const { language, t } = useLocale();
  const isZh = language === 'zh-CN';
  const { session, foregroundCount, isNetworkOnline, isOfflineBrowsing, handleAuthInvalidated } =
    useConnection();
  const { client, refreshWorkspaceLists } = useChatCoordinator();

  const [tab, setTab] = useState<WorkTab>(initialTab);
  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);
  const [taskFilter, setTaskFilter] = useState<TaskFilter>('needs_me');
  const [filterSheetOpen, setFilterSheetOpen] = useState(false);

  const [goals, setGoals] = useState<GoalSummary[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [updates, setUpdates] = useState<GoalUpdate[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [selectedGoalId, setSelectedGoalId] = useState<string | null>(initialGoalId ?? null);
  const [goalDetail, setGoalDetail] = useState<Goal | null>(null);
  const [goalProgress, setGoalProgress] = useState<GoalProgress[]>([]);
  const [goalTasks, setGoalTasks] = useState<Task[]>([]);
  const detailRequest = useRef(0);
  const schedules = useSchedulePages(client, selectedGoalId);
  const goalSchedules = schedules.page?.items ?? [];
  const [goalActionsOpen, setGoalActionsOpen] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);

  const [selectedTask, setSelectedTask] = useState<Task | null>(null);
  const [replySheetOpen, setReplySheetOpen] = useState(false);
  const [replyFeedback, setReplyFeedback] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const [selectedProgress, setSelectedProgress] = useState<{
    id: string;
    title: string;
    content: string;
    at: string;
    goalId: string;
    goalTitle?: string | undefined;
  } | null>(null);

  useEffect(() => {
    if (initialGoalId) setSelectedGoalId(initialGoalId);
  }, [initialGoalId]);

  useEffect(() => {
    if (!client || !session || (!initialTaskId && !initialProgressId)) return;
    let current = true;
    async function load() {
      if (!client || !session) return;
      try {
        if (initialTaskId) {
          const task = await client.task(initialTaskId);
          if (current) setSelectedTask(task);
        } else if (initialProgressId) {
          const update = await client.goalUpdateDetailV2(initialProgressId);
          if (current)
            setSelectedProgress({
              id: update.updateId,
              title: update.title,
              content: update.content,
              at: update.publishedAt,
              goalId: update.goalId,
              goalTitle: update.goalTitle,
            });
        }
      } catch (error) {
        if (!current) return;
        if (isAuthError(error)) void handleAuthInvalidated(session, error.message);
        else setError(t('common.loadError'));
      }
    }
    void load();
    return () => {
      current = false;
    };
  }, [client, initialTaskId, initialProgressId, session, handleAuthInvalidated, t]);

  const readKind = selectedProgress ? 'progress' : 'todo';
  const readId = selectedProgress?.id ?? selectedTask?.taskId;
  useEffect(() => {
    if (
      !readId ||
      !session ||
      isOfflineBrowsing ||
      !isNetworkOnline ||
      AppState.currentState !== 'active'
    )
      return;
    void createDeviceClient(session.transport)
      .markItemsRead(readKind, [readId])
      .then(() => syncDelivered(session))
      .catch((error) => {
        if (isAuthError(error)) void handleAuthInvalidated(session, error.message);
        else console.warn('Could not mark the displayed item as read');
      });
  }, [
    readId,
    readKind,
    session,
    isOfflineBrowsing,
    isNetworkOnline,
    foregroundCount,
    handleAuthInvalidated,
  ]);

  const goalTitleMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const g of goals) map.set(g.goalId, g.title);
    if (goalDetail) map.set(goalDetail.goalId, goalDetail.title);
    return map;
  }, [goalDetail, goals]);

  const loadAll = useCallback(
    async (isRefresh = false) => {
      if (!client) {
        setLoading(false);
        return;
      }
      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        const [goalsPage, tasksPage, updatesPage] = await Promise.all([
          client.goals(undefined, 100),
          client.allTasks(undefined, 100, taskFilter),
          client.goalUpdates(),
        ]);
        setGoals([...goalsPage.items]);
        setTasks([...tasksPage.items]);
        setUpdates([...updatesPage.items]);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load work');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [client, taskFilter],
  );

  useEffect(() => {
    void loadAll(false);
  }, [loadAll]);

  const loadGoalDetails = useCallback(
    async (goalId: string) => {
      if (!client) return;
      const request = ++detailRequest.current;
      setDetailLoading(true);
      try {
        const [goal, progPage, tasksPage] = await Promise.all([
          client.goal(goalId),
          client.progress(goalId),
          client.tasks(goalId),
        ]);
        if (request !== detailRequest.current || goal.goalId !== goalId) return;
        setGoalDetail(goal);
        setGoalProgress([...progPage.items]);
        setGoalTasks([...tasksPage.items]);
      } catch (err) {
        if (request !== detailRequest.current) return;
        setError(err instanceof Error ? err.message : 'Failed to load goal');
      } finally {
        if (request === detailRequest.current) setDetailLoading(false);
      }
    },
    [client],
  );

  useLayoutEffect(() => {
    setGoalDetail(null);
    setGoalProgress([]);
    setGoalTasks([]);
    setGoalActionsOpen(false);
    setDetailLoading(false);
    if (selectedGoalId) void loadGoalDetails(selectedGoalId);
    return () => {
      detailRequest.current++;
    };
  }, [loadGoalDetails, selectedGoalId]);

  const canToggleGoal =
    goalDetail?.goalId === selectedGoalId &&
    (goalDetail.state === 'active' || goalDetail.state === 'paused');

  const handleToggleGoalState = async () => {
    if (!client || !canToggleGoal || submitting) return;
    const request = detailRequest.current;
    setSubmitting(true);
    try {
      const nextState = goalDetail.state === 'active' ? 'paused' : 'active';
      const updated = await client.setGoalState(goalDetail.goalId, nextState, goalDetail.revision);
      if (request !== detailRequest.current || updated.goalId !== selectedGoalId) return;
      setGoalDetail(updated);
      setGoalActionsOpen(false);
      await Promise.all([loadAll(true), refreshWorkspaceLists()]);
    } catch (err) {
      if (request !== detailRequest.current) return;
      setError(err instanceof Error ? err.message : 'Unable to update goal');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCompleteTask = async (task: Task) => {
    if (!client || submitting) return;
    const request = detailRequest.current;
    setSubmitting(true);
    try {
      const updated = task.goalId
        ? await client.setTaskState(task.taskId, 'done', task.revision)
        : await client.completeConversationTask(task.taskId, task.revision);
      if (request !== detailRequest.current) return;
      setSelectedTask(updated);
      await loadAll(true);
      if (selectedGoalId && request === detailRequest.current)
        await loadGoalDetails(selectedGoalId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to complete task');
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmTask = async (decision: 'approve' | 'revise') => {
    if (!client || !selectedTask?.confirmation || submitting) return;
    if (decision === 'revise' && !replyFeedback.trim()) return;
    const request = detailRequest.current;
    setSubmitting(true);
    try {
      await client.confirmTask(selectedTask.taskId, {
        confirmationId: selectedTask.confirmation.confirmationId,
        expectedRevision: selectedTask.revision,
        decision,
        feedback: replyFeedback.trim(),
      });
      setReplySheetOpen(false);
      setReplyFeedback('');
      const refreshed = await client.task(selectedTask.taskId);
      if (request !== detailRequest.current) return;
      setSelectedTask(refreshed);
      await loadAll(true);
      if (selectedGoalId && request === detailRequest.current)
        await loadGoalDetails(selectedGoalId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to submit response');
    } finally {
      setSubmitting(false);
    }
  };

  function closeDetail() {
    if (selectedProgress) setSelectedProgress(null);
    else if (selectedTask) setSelectedTask(null);
    else if (initialGoalId) onBack();
    else setSelectedGoalId(null);
  }
  useDetailBack(
    selectedProgress || selectedTask || (selectedGoalId && !initialGoalId) ? closeDetail : null,
  );

  if (selectedProgress) {
    const linkedTitle =
      selectedProgress.goalTitle ??
      goalTitleMap.get(selectedProgress.goalId) ??
      selectedProgress.goalId;
    return (
      <SafeAreaView
        style={[styles.screen, { backgroundColor: theme.colors.canvas }]}
        edges={['top', 'bottom']}
      >
        <AppBar
          title={t('work.progressDetails')}
          left={
            <IconButton
              icon="chevron-left"
              onPress={closeDetail}
              accessibilityLabel={t('common.back')}
            />
          }
        />
        <ScrollView contentContainerStyle={styles.detailScroll}>
          <Text style={[styles.detailHeading, { color: theme.colors.inkStrong }]}>
            {selectedProgress.title}
          </Text>
          <Text style={[styles.detailMeta, { color: theme.colors.inkMuted }]}>
            {formatRelativeDateTime(selectedProgress.at, isZh)}
          </Text>
          <View style={styles.detailBody}>
            <MarkdownView content={selectedProgress.content} />
          </View>
          <SectionHeader label={t('work.relatedGoal')} />
          <ListRow
            title={linkedTitle}
            icon="target"
            showChevron
            onPress={() => {
              const gid = selectedProgress.goalId;
              setSelectedProgress(null);
              setSelectedGoalId(gid);
            }}
          />
        </ScrollView>
      </SafeAreaView>
    );
  }

  if (selectedTask) {
    const isPending = selectedTask.state === 'awaiting_confirmation';
    const isDone = selectedTask.state === 'done' || selectedTask.state === 'closed';
    const statusText = isPending
      ? t('work.pending')
      : isDone
        ? t('work.completed')
        : t('work.todo');
    const relatedTitle = selectedTask.goalId ? goalTitleMap.get(selectedTask.goalId) : undefined;

    return (
      <SafeAreaView
        style={[styles.screen, { backgroundColor: theme.colors.canvas }]}
        edges={['top', 'bottom']}
      >
        <AppBar
          title={t('work.taskDetails')}
          left={
            <IconButton
              icon="chevron-left"
              onPress={closeDetail}
              accessibilityLabel={t('common.back')}
            />
          }
        />
        <ScrollView contentContainerStyle={styles.detailScroll}>
          <Text style={[styles.detailHeading, { color: theme.colors.inkStrong }]}>
            {selectedTask.title}
          </Text>
          <Text
            style={[
              styles.detailMeta,
              { color: isPending ? theme.colors.warning : theme.colors.inkMuted },
            ]}
          >
            {statusText}
          </Text>
          {selectedTask.description ? (
            <Text style={[styles.bodyCopy, { color: theme.colors.ink }]}>
              {selectedTask.description}
            </Text>
          ) : null}

          {selectedTask.confirmation ? (
            <View
              style={[
                styles.confirmBox,
                { backgroundColor: theme.colors.surfaceSubtle, borderColor: theme.colors.border },
              ]}
            >
              <Text style={[styles.confirmLabel, { color: theme.colors.calloutBar }]}>
                {t('work.yourDecision')}
              </Text>
              <Text style={[styles.confirmQuestion, { color: theme.colors.inkStrong }]}>
                {selectedTask.confirmation.question}
              </Text>
              {selectedTask.confirmation.recommendation ? (
                <Text style={[styles.confirmSub, { color: theme.colors.inkSecondary }]}>
                  {selectedTask.confirmation.recommendation}
                </Text>
              ) : null}
            </View>
          ) : null}

          <View style={styles.metaTable}>
            <View style={[styles.metaRow, { borderBottomColor: theme.colors.border }]}>
              <Text style={[styles.metaKey, { color: theme.colors.inkMuted }]}>
                {t('work.assignedTo')}
              </Text>
              <Text style={[styles.metaVal, { color: theme.colors.inkStrong }]}>
                {selectedTask.worker === 'human'
                  ? t('work.assignedMe')
                  : t('work.assignedAssistant')}
              </Text>
            </View>
            {selectedTask.dueAt ? (
              <View style={[styles.metaRow, { borderBottomColor: theme.colors.border }]}>
                <Text style={[styles.metaKey, { color: theme.colors.inkMuted }]}>
                  {t('work.due')}
                </Text>
                <Text style={[styles.metaVal, { color: theme.colors.inkStrong }]}>
                  {formatRelativeDateTime(selectedTask.dueAt, isZh)}
                </Text>
              </View>
            ) : null}
          </View>

          {selectedTask.goalId ? (
            <>
              <SectionHeader label={t('work.relatedGoal')} />
              <ListRow
                title={relatedTitle ?? selectedTask.goalId}
                icon="target"
                showChevron
                onPress={() => {
                  const gid = selectedTask.goalId!;
                  setSelectedTask(null);
                  setSelectedGoalId(gid);
                }}
              />
            </>
          ) : null}
        </ScrollView>

        {!isDone ? (
          <View style={[styles.bottomCtaBar, { borderTopColor: theme.colors.border }]}>
            {isPending && selectedTask.confirmation ? (
              <Button
                label={t('work.reply')}
                variant="primary"
                fullWidth
                disabled={submitting}
                onPress={() => setReplySheetOpen(true)}
              />
            ) : (
              <Button
                label={t('work.markComplete')}
                variant="primary"
                fullWidth
                disabled={submitting}
                onPress={() => void handleCompleteTask(selectedTask)}
              />
            )}
          </View>
        ) : null}

        <AppBottomSheet
          visible={replySheetOpen}
          title={t('work.yourDecision')}
          onClose={() => setReplySheetOpen(false)}
        >
          {selectedTask.confirmation ? (
            <View style={styles.replySheetBody}>
              <Text style={[styles.confirmQuestion, { color: theme.colors.inkStrong }]}>
                {selectedTask.confirmation.question}
              </Text>
              <FieldInput
                value={replyFeedback}
                onChangeText={setReplyFeedback}
                placeholder={
                  isZh ? '补充说明或调整意见（修改时必填）' : 'Add a note or requested changes'
                }
                placeholderTextColor={theme.colors.inkFaint}
                multiline
                style={[
                  styles.replyInput,
                  {
                    backgroundColor: theme.colors.inputBackground,
                    borderColor: theme.colors.border,
                    color: theme.colors.inkStrong,
                  },
                ]}
              />
              <View style={styles.replyButtons}>
                <View style={styles.replyBtnFlex}>
                  <Button
                    label={isZh ? '要求调整' : 'Request changes'}
                    variant="secondary"
                    fullWidth
                    disabled={!replyFeedback.trim() || submitting}
                    onPress={() => void handleConfirmTask('revise')}
                  />
                </View>
                <View style={styles.replyBtnFlex}>
                  <Button
                    label={isZh ? '确认同意' : 'Approve'}
                    variant="primary"
                    fullWidth
                    disabled={submitting}
                    onPress={() => void handleConfirmTask('approve')}
                  />
                </View>
              </View>
            </View>
          ) : null}
        </AppBottomSheet>
      </SafeAreaView>
    );
  }

  if (selectedGoalId) {
    const title = goalDetail?.title ?? goalTitleMap.get(selectedGoalId) ?? '';
    const stateLabel =
      goalDetail?.state === 'paused'
        ? t('work.paused')
        : goalDetail?.state === 'achieved'
          ? t('work.completed')
          : t('work.active');
    return (
      <SafeAreaView
        style={[styles.screen, { backgroundColor: theme.colors.canvas }]}
        edges={['top', 'bottom']}
      >
        <AppBar
          title={t('work.goalDetails')}
          left={
            <IconButton
              icon="chevron-left"
              onPress={closeDetail}
              accessibilityLabel={t('common.back')}
            />
          }
          right={
            canToggleGoal ? (
              <IconButton
                icon="more"
                onPress={() => setGoalActionsOpen(true)}
                accessibilityLabel={t('work.goalActions')}
              />
            ) : undefined
          }
        />

        {!goalDetail && !detailLoading ? (
          <ErrorState onRetry={() => void loadGoalDetails(selectedGoalId)} />
        ) : detailLoading && !goalDetail ? (
          <View style={styles.centered}>
            <ActivityIndicator color={theme.colors.calloutBar} />
          </View>
        ) : (
          <ScrollView contentContainerStyle={styles.detailScroll}>
            <Text style={[styles.detailHeading, { color: theme.colors.inkStrong }]}>{title}</Text>
            <Text style={[styles.detailMeta, { color: theme.colors.inkMuted }]}>{stateLabel}</Text>
            {goalDetail?.description ? (
              <Text style={[styles.bodyCopy, { color: theme.colors.ink }]}>
                {goalDetail.description}
              </Text>
            ) : null}

            {goalProgress.length > 0 ? (
              <>
                <SectionHeader label={t('work.updates')} />
                {goalProgress.slice(0, 5).map((item, idx) => (
                  <ListRow
                    key={item.progressId}
                    title={item.summary}
                    subtitle={formatRelativeDateTime(
                      (item as unknown as { recordedAt?: string }).recordedAt,
                      isZh,
                    )}
                    showChevron
                    showDivider={idx < Math.min(goalProgress.length, 5) - 1}
                    onPress={() =>
                      setSelectedProgress({
                        id: item.progressId,
                        title: item.summary,
                        content: item.content,
                        at: (item as unknown as { recordedAt?: string }).recordedAt ?? '',
                        goalId: selectedGoalId,
                        goalTitle: title,
                      })
                    }
                  />
                ))}
              </>
            ) : null}

            {goalTasks.length > 0 ? (
              <>
                <SectionHeader label={t('work.relatedTasks')} />
                {goalTasks.map((task, idx) => (
                  <ListRow
                    key={task.taskId}
                    title={task.title}
                    subtitle={task.dueAt ? formatRelativeDateTime(task.dueAt, isZh) : undefined}
                    leading={
                      <MobileIcon
                        name={
                          task.state === 'done'
                            ? 'check-circle'
                            : task.state === 'awaiting_confirmation'
                              ? 'pause-circle'
                              : 'circle'
                        }
                        size={18}
                        color={
                          task.state === 'awaiting_confirmation'
                            ? theme.colors.warning
                            : task.state === 'done'
                              ? theme.colors.success
                              : theme.colors.inkMuted
                        }
                      />
                    }
                    trailingText={
                      task.state === 'awaiting_confirmation' ? t('work.pending') : undefined
                    }
                    showChevron={task.state !== 'awaiting_confirmation'}
                    showDivider={idx < goalTasks.length - 1}
                    onPress={() => setSelectedTask(task)}
                  />
                ))}
              </>
            ) : null}

            {goalSchedules.length > 0 || schedules.pending || schedules.failed ? (
              <>
                <SectionHeader label={t('work.schedules')} />
                {goalSchedules.map((sched, idx) => (
                  <ListRow
                    key={sched.scheduleId}
                    title={sched.instruction.split('\n')[0] ?? sched.instruction}
                    subtitle={summarizeScheduleRule(sched, isZh)}
                    icon="calendar"
                    showChevron
                    showDivider={idx < goalSchedules.length - 1}
                    onPress={() => onOpenSchedule?.(sched, title)}
                  />
                ))}
                {schedules.failed ? (
                  <ErrorState onRetry={schedules.page ? schedules.loadMore : schedules.refresh} />
                ) : schedules.pending ? (
                  <ActivityIndicator color={theme.colors.calloutBar} />
                ) : schedules.page?.nextCursor ? (
                  <Button
                    variant="ghost"
                    label={t('schedules.loadMore')}
                    onPress={schedules.loadMore}
                  />
                ) : null}
              </>
            ) : null}
          </ScrollView>
        )}

        <View style={[styles.bottomCtaBar, { borderTopColor: theme.colors.border }]}>
          <Button
            label={t('work.openGoalChat')}
            variant="primary"
            fullWidth
            onPress={() => onOpenGoalChat(selectedGoalId, title)}
          />
        </View>

        <AppBottomSheet
          visible={goalActionsOpen && canToggleGoal}
          title={title}
          onClose={() => setGoalActionsOpen(false)}
        >
          <ListRow
            title={goalDetail?.state === 'paused' ? t('work.resumeGoal') : t('work.pauseGoal')}
            icon="pause-circle"
            onPress={() => void handleToggleGoalState()}
          />
        </AppBottomSheet>
      </SafeAreaView>
    );
  }

  const activeGoals = goals.filter((g) => g.state === 'active');
  const pausedGoals = goals.filter((g) => g.state === 'paused');
  const openTasks = tasks.filter((item) => item.state !== 'done' && item.state !== 'closed');
  const completedTasks = tasks.filter((item) => item.state === 'done' || item.state === 'closed');

  const filterLabel =
    taskFilter === 'needs_me'
      ? t('work.filterNeedsMe')
      : taskFilter === 'human'
        ? t('work.filterHuman')
        : taskFilter === 'agent'
          ? t('work.filterAgent')
          : t('work.filterAll');

  return (
    <SafeAreaView style={[styles.screen, { backgroundColor: theme.colors.canvas }]} edges={['top']}>
      <AppBar
        title={t('work.title')}
        left={
          <IconButton icon="menu" onPress={onOpenDrawer} accessibilityLabel={t('common.menu')} />
        }
      />

      <UnderlineTabs<WorkTab>
        tabs={[
          { id: 'goals', label: t('work.tab.goals') },
          { id: 'tasks', label: t('work.tab.tasks') },
          { id: 'progress', label: t('work.tab.progress') },
        ]}
        value={tab}
        onChange={setTab}
      />

      {error ? (
        <View style={[styles.errorBanner, { backgroundColor: theme.colors.dangerSoft }]}>
          <Text style={[styles.errorText, { color: theme.colors.danger }]}>{error}</Text>
        </View>
      ) : null}

      {loading ? (
        <View style={styles.centered}>
          <ActivityIndicator color={theme.colors.calloutBar} />
        </View>
      ) : (
        <ScrollView
          contentContainerStyle={styles.listScroll}
          refreshControl={
            <RefreshControl refreshing={refreshing} onRefresh={() => void loadAll(true)} />
          }
        >
          {tab === 'goals' ? (
            goals.length === 0 ? (
              <View style={styles.emptyBox}>
                <MobileIcon name="target" size={28} color={theme.colors.inkFaint} />
                <Text style={[styles.emptyText, { color: theme.colors.inkMuted }]}>
                  {t('work.emptyGoals')}
                </Text>
              </View>
            ) : (
              <View style={styles.paddedList}>
                {activeGoals.length > 0 ? (
                  <>
                    <SectionHeader label={t('work.active')} />
                    {activeGoals.map((goal, idx) => (
                      <ListRow
                        key={goal.goalId}
                        title={goal.title}
                        subtitle={goal.description || undefined}
                        showChevron
                        showDivider={idx < activeGoals.length - 1}
                        onPress={() => setSelectedGoalId(goal.goalId)}
                      />
                    ))}
                  </>
                ) : null}
                {pausedGoals.length > 0 ? (
                  <>
                    <SectionHeader label={t('work.paused')} />
                    {pausedGoals.map((goal, idx) => (
                      <ListRow
                        key={goal.goalId}
                        title={goal.title}
                        subtitle={goal.description || undefined}
                        showChevron
                        showDivider={idx < pausedGoals.length - 1}
                        onPress={() => setSelectedGoalId(goal.goalId)}
                      />
                    ))}
                  </>
                ) : null}
              </View>
            )
          ) : null}

          {tab === 'tasks' ? (
            <View style={styles.paddedList}>
              <Pressable
                onPress={() => setFilterSheetOpen(true)}
                style={styles.filterRow}
                accessibilityRole="button"
              >
                <Text style={[styles.filterText, { color: theme.colors.inkSecondary }]}>
                  {filterLabel}
                </Text>
                <MobileIcon name="chevron-down" size={14} color={theme.colors.inkSecondary} />
              </Pressable>
              {tasks.length === 0 ? (
                <View style={styles.emptyBox}>
                  <MobileIcon name="check-circle" size={28} color={theme.colors.inkFaint} />
                  <Text style={[styles.emptyText, { color: theme.colors.inkMuted }]}>
                    {t('work.emptyTasks')}
                  </Text>
                </View>
              ) : (
                <>
                  {openTasks.length > 0 ? (
                    <>
                      <SectionHeader label={t('work.open')} />
                      {openTasks.map((task, idx) => {
                        const gName = task.goalId ? goalTitleMap.get(task.goalId) : undefined;
                        const dueStr = task.dueAt ? formatRelativeDateTime(task.dueAt, isZh) : '';
                        const sub = [gName, dueStr].filter(Boolean).join(' · ') || undefined;
                        const isPending = task.state === 'awaiting_confirmation';
                        return (
                          <ListRow
                            key={task.taskId}
                            title={task.title}
                            subtitle={sub}
                            leading={
                              <MobileIcon
                                name={isPending ? 'pause-circle' : 'circle'}
                                size={18}
                                color={isPending ? theme.colors.warning : theme.colors.inkMuted}
                              />
                            }
                            trailingText={isPending ? t('work.pending') : undefined}
                            showChevron={!isPending}
                            showDivider={idx < openTasks.length - 1}
                            onPress={() => setSelectedTask(task)}
                          />
                        );
                      })}
                    </>
                  ) : null}
                  {completedTasks.length > 0 ? (
                    <>
                      <SectionHeader label={t('work.completed')} />
                      {completedTasks.map((task, idx) => {
                        const gName = task.goalId ? goalTitleMap.get(task.goalId) : undefined;
                        return (
                          <ListRow
                            key={task.taskId}
                            title={task.title}
                            subtitle={gName}
                            leading={
                              <MobileIcon
                                name="check-circle"
                                size={18}
                                color={theme.colors.success}
                              />
                            }
                            showChevron
                            showDivider={idx < completedTasks.length - 1}
                            onPress={() => setSelectedTask(task)}
                          />
                        );
                      })}
                    </>
                  ) : null}
                </>
              )}
            </View>
          ) : null}

          {tab === 'progress' ? (
            updates.length === 0 ? (
              <View style={styles.emptyBox}>
                <MobileIcon name="work" size={28} color={theme.colors.inkFaint} />
                <Text style={[styles.emptyText, { color: theme.colors.inkMuted }]}>
                  {t('work.emptyProgress')}
                </Text>
              </View>
            ) : (
              updates.map((upd, idx) => (
                <View key={upd.updateId}>
                  <Pressable
                    onPress={() =>
                      setSelectedProgress({
                        id: upd.updateId,
                        title: upd.title,
                        content: upd.content,
                        at: upd.publishedAt,
                        goalId: upd.goalId,
                        goalTitle: upd.goalTitle,
                      })
                    }
                    style={({ pressed }) => [styles.progressRow, pressed && { opacity: 0.7 }]}
                  >
                    <View style={styles.progressHeader}>
                      <Text
                        style={[styles.progressGoal, { color: theme.colors.inkMuted }]}
                        numberOfLines={1}
                      >
                        {upd.goalTitle}
                      </Text>
                      <Text style={[styles.progressTime, { color: theme.colors.inkMuted }]}>
                        {formatRelativeDateTime(upd.publishedAt, isZh)}
                      </Text>
                    </View>
                    <Text style={[styles.progressTitle, { color: theme.colors.inkStrong }]}>
                      {upd.title}
                    </Text>
                    <Text
                      style={[styles.progressPreview, { color: theme.colors.inkSecondary }]}
                      numberOfLines={2}
                    >
                      {upd.content}
                    </Text>
                  </Pressable>
                  {idx < updates.length - 1 ? <Divider insetLeft={20} /> : null}
                </View>
              ))
            )
          ) : null}
        </ScrollView>
      )}

      <AppBottomSheet
        visible={filterSheetOpen}
        title={t('work.tab.tasks')}
        onClose={() => setFilterSheetOpen(false)}
      >
        {(
          [
            ['needs_me', t('work.filterNeedsMe')],
            ['all', t('work.filterAll')],
            ['human', t('work.filterHuman')],
            ['agent', t('work.filterAgent')],
          ] as const
        ).map(([val, label], idx, arr) => (
          <ListRow
            key={val}
            title={label}
            selected={taskFilter === val}
            showDivider={idx < arr.length - 1}
            onPress={() => {
              setTaskFilter(val);
              setFilterSheetOpen(false);
            }}
          />
        ))}
      </AppBottomSheet>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  listScroll: { paddingBottom: 32 },
  paddedList: { paddingHorizontal: 16 },
  detailScroll: { paddingHorizontal: 20, paddingTop: 18, paddingBottom: 40 },
  detailHeading: { fontSize: 22, fontWeight: '700', lineHeight: 28, letterSpacing: -0.3 },
  detailMeta: { fontSize: 13, marginTop: 6 },
  bodyCopy: { fontSize: 15, lineHeight: 23, marginTop: 18 },
  detailBody: { marginTop: 18, marginBottom: 8 },
  metaTable: { marginTop: 20 },
  metaRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  metaKey: { fontSize: 14 },
  metaVal: { fontSize: 14, fontWeight: '500' },
  confirmBox: {
    marginTop: 18,
    padding: 14,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    gap: 6,
  },
  confirmLabel: { fontSize: 12, fontWeight: '600' },
  confirmQuestion: { fontSize: 15, fontWeight: '600', lineHeight: 21 },
  confirmSub: { fontSize: 14, lineHeight: 20 },
  bottomCtaBar: {
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  filterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 4,
    paddingTop: 14,
    paddingBottom: 6,
  },
  filterText: { fontSize: 14, fontWeight: '500' },
  progressRow: { paddingHorizontal: 20, paddingVertical: 16, gap: 4 },
  progressHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  progressGoal: { fontSize: 12.5, flex: 1 },
  progressTime: { fontSize: 12 },
  progressTitle: { fontSize: 15, fontWeight: '600', lineHeight: 21 },
  progressPreview: { fontSize: 13.5, lineHeight: 19 },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  emptyBox: { alignItems: 'center', justifyContent: 'center', paddingTop: 88, gap: 12 },
  emptyText: { fontSize: 14 },
  errorBanner: { paddingHorizontal: 20, paddingVertical: 10 },
  errorText: { fontSize: 13 },
  replySheetBody: { paddingHorizontal: 4, paddingBottom: 12, gap: 14 },
  replyInput: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 12,
    padding: 12,
    minHeight: 84,
    textAlignVertical: 'top',
    fontSize: 15,
  },
  replyButtons: { flexDirection: 'row', gap: 10 },
  replyBtnFlex: { flex: 1 },
});
