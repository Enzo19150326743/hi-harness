import githubPrReview from '../templates/ideas/github-pr-review.v1.md?raw';
import githubPrReviewEn from '../templates/ideas/github-pr-review.en.v1.md?raw';
import syncMemory from '../templates/ideas/sync-memory.v1.md?raw';
import introWork from '../templates/ideas/intro-work.v1.md?raw';
import projects from '../templates/ideas/projects.v1.md?raw';
import messages from '../templates/ideas/messages.v1.1.md?raw';
import meetings from '../templates/ideas/meetings.v1.2.md?raw';
import industryWatch from '../templates/ideas/industry-watch.v1.md?raw';
import deadlines from '../templates/ideas/deadlines.v1.md?raw';
import dailyPlan from '../templates/ideas/daily-plan.v1.md?raw';
import weeklyReport from '../templates/ideas/weekly-report.v1.md?raw';
import cleanBacklog from '../templates/ideas/clean-backlog.v1.md?raw';
import documents from '../templates/ideas/documents.v1.1.md?raw';
import todos from '../templates/ideas/todos.v1.md?raw';
import inspection from '../templates/ideas/inspection.v1.md?raw';
import discover from '../templates/ideas/discover.v1.md?raw';
import approvals from '../templates/ideas/approvals.v1.md?raw';

import syncMemoryEn from '../templates/ideas/sync-memory.en.v1.md?raw';
import introWorkEn from '../templates/ideas/intro-work.en.v1.md?raw';
import projectsEn from '../templates/ideas/projects.en.v1.md?raw';
import messagesEn from '../templates/ideas/messages.en.v1.1.md?raw';
import meetingsEn from '../templates/ideas/meetings.en.v1.2.md?raw';
import industryWatchEn from '../templates/ideas/industry-watch.en.v1.md?raw';
import deadlinesEn from '../templates/ideas/deadlines.en.v1.md?raw';
import dailyPlanEn from '../templates/ideas/daily-plan.en.v1.md?raw';
import weeklyReportEn from '../templates/ideas/weekly-report.en.v1.md?raw';
import cleanBacklogEn from '../templates/ideas/clean-backlog.en.v1.md?raw';
import documentsEn from '../templates/ideas/documents.en.v1.1.md?raw';
import todosEn from '../templates/ideas/todos.en.v1.md?raw';
import inspectionEn from '../templates/ideas/inspection.en.v1.md?raw';
import discoverEn from '../templates/ideas/discover.en.v1.md?raw';
import approvalsEn from '../templates/ideas/approvals.en.v1.md?raw';

/** Short user requests bundled by the desktop's Vite build. */
export const ideaPrompts = {
  'sync-memory': syncMemory.trim(),
  'intro-work': introWork.trim(),
  'github-pr-review': githubPrReview
    .trim()
    .replace('{{repository}}', 'https://github.com/hi-harness/hi-harness')
    .replace('{{timezoneInstruction}}', '无法获取本地时区，请向我询问')
    .replace('{{schedule}}', '每小时 :20 和 :50')
    .replace('{{reviewLanguage}}', '英语')
    .replace('{{notificationLanguage}}', '中文'),
  projects: projects.trim(),
  messages: messages.trim(),
  meetings: meetings.trim(),
  'industry-watch': industryWatch.trim(),
  deadlines: deadlines.trim(),
  'daily-plan': dailyPlan.trim(),
  'weekly-report': weeklyReport.trim(),
  'clean-backlog': cleanBacklog.trim(),
  documents: documents.trim(),
  todos: todos.trim(),
  inspection: inspection.trim(),
  discover: discover.trim(),
  approvals: approvals.trim(),
} as const;

export const ideaPromptsByLocale = {
  'zh-CN': ideaPrompts,
  en: {
    'sync-memory': syncMemoryEn.trim(),
    'intro-work': introWorkEn.trim(),
    'github-pr-review': githubPrReviewEn
      .trim()
      .replace('{{repository}}', 'https://github.com/hi-harness/hi-harness')
      .replace(
        '{{timezoneInstruction}}',
        'The local time zone could not be determined; ask me for it',
      )
      .replace('{{schedule}}', 'At :20 and :50 every hour')
      .replace('{{reviewLanguage}}', 'English')
      .replace('{{notificationLanguage}}', 'Chinese'),
    projects: projectsEn.trim(),
    messages: messagesEn.trim(),
    meetings: meetingsEn.trim(),
    'industry-watch': industryWatchEn.trim(),
    deadlines: deadlinesEn.trim(),
    'daily-plan': dailyPlanEn.trim(),
    'weekly-report': weeklyReportEn.trim(),
    'clean-backlog': cleanBacklogEn.trim(),
    documents: documentsEn.trim(),
    todos: todosEn.trim(),
    inspection: inspectionEn.trim(),
    discover: discoverEn.trim(),
    approvals: approvalsEn.trim(),
  },
} satisfies Record<'zh-CN' | 'en', typeof ideaPrompts>;
