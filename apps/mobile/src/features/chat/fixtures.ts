import type {
  ChatMessage,
  ConversationArtifact,
  RuntimeApproval,
  RuntimeUserInputRequest,
} from '@hi-harness/contracts';
import type { MobileLanguage } from '../../i18n/locale';
import type { FailedSendItem } from '../../state/app-state';
import type { DerivedRunStep } from './chat-projection';
import type { PendingAttachmentChip } from './Composer';

export type ChatDemoMode = 'default' | 'running' | 'approval';

export interface WorkbenchFixtures {
  readonly userMessage: ChatMessage;
  readonly assistantMessage: ChatMessage;
  readonly sampleArtifacts: readonly ConversationArtifact[];
  readonly failedSend: FailedSendItem;
  readonly commandApproval: RuntimeApproval;
  readonly fileChangeApproval: RuntimeApproval;
  readonly oneTimeApproval: RuntimeApproval;
  readonly userInputRequest: RuntimeUserInputRequest & { runId: string };
  readonly runSteps: readonly DerivedRunStep[];
  readonly sampleAttachment: PendingAttachmentChip;
}

export function getChatFixtures(language: MobileLanguage): WorkbenchFixtures {
  const isZh = language === 'zh-CN';
  const now = '2026-12-12T08:12:00.000Z';

  return {
    userMessage: {
      id: 'wb-msg-user-1',
      role: 'user',
      text: isZh
        ? '帮我整理下周产品发版清单，并检查移动端安全直连的验收项，生成一份可直接分享的 Markdown 报告。顺便把需要我确认的高风险操作单独列出来，方便我在手机上快速核对和审批。'
        : 'Prepare next week’s release checklist, verify mobile direct-access acceptance items, and generate a shareable Markdown report. Call out any high-risk operations separately so I can review and approve them from my phone.',
      createdAt: now,
    },
    assistantMessage: {
      id: 'wb-msg-assistant-1',
      role: 'assistant',
      runId: 'wb-run-1',
      text: isZh
        ? '### 本周发版与验收摘要\n\n已完成核对，关键结果如下：\n\n- **安全直连**：TLS 公钥指纹校验、设备授权与独立撤销均已通过。\n- **移动端核心**：主聊、旁聊、目标、通知与附件流转正常。\n\n验收进度\n| 模块 | 状态 | 平台 | 负责人 | 备注 |\n| --- | --- | --- | --- | --- |\n| 直连 | **完成** | iOS | 林 | A\\|B |\n| 抽屉 | 复测 | Android | 陈 | `左|右` |\n\n[核对报告](reports/release-checklist.md)\n\n```bash\npnpm --filter @hi-harness/mobile test:unit && pnpm mobile:check\npnpm check\n```'
        : '### Release & Verification Summary\n\nChecklist completed with two highlights:\n\n- **Direct secure access**: Pinned TLS, device grants, and revocation passed.\n- **Mobile core**: Main chat, side chats, work, notifications, and attachments verified.\n\nProgress\n| Module | Status | Platform | Owner | Notes |\n| --- | --- | --- | --- | --- |\n| Direct | **Done** | iOS | Lin | A\\|B |\n| Drawer | Retest | Android | Chen | `left|right` |\n\n[Report](reports/release-checklist.md)\n\n```bash\npnpm --filter @hi-harness/mobile test:unit && pnpm mobile:check\npnpm check\n```',
      createdAt: now,
    },
    sampleArtifacts: [
      {
        id: 'wb-art-1',
        runId: 'wb-run-1',
        type: 'doc',
        title: isZh ? '发版核对报告.md' : 'release-checklist.md',
        summary: isZh ? '包含双端验证结论与遗留项' : 'Includes iOS/Android verification results',
        createdAt: now,
      },
    ],
    failedSend: {
      clientMessageId: 'wb-failed-1',
      conversationId: 'main',
      text: isZh ? '把这份报告同步给桌面端' : 'Sync this report back to desktop',
      attachmentIds: ['00000000-0000-4000-8000-000000000001'],
      quoteText: isZh ? '本周发版与验收摘要' : 'Release & Verification Summary',
      failedAt: now,
      errorMessage: isZh ? '网络连接已断开' : 'Network unavailable',
    },
    commandApproval: {
      id: 'wb-appr-cmd',
      kind: 'command',
      source: 'native',
      scope: 'session',
      continuation: 'same-run',
      details: {
        command: 'pnpm --filter @hi-harness/mobile test:unit',
        cwd: 'workspace',
        reason: isZh
          ? '运行移动端单元测试以核对修复结果'
          : 'Run mobile unit tests to verify the fix',
      },
    },
    fileChangeApproval: {
      id: 'wb-appr-file',
      kind: 'file-change',
      source: 'native',
      scope: 'session',
      continuation: 'same-run',
      details: {
        files: ['reports/release-checklist.md', 'docs/changelog.md'],
        cwd: 'workspace',
        reason: isZh
          ? '写入本轮生成的发版核对报告'
          : 'Write the generated release checklist report',
      },
    },
    oneTimeApproval: {
      id: 'wb-appr-once',
      kind: 'resource',
      source: 'tool',
      scope: 'run',
      continuation: 'same-run',
      details: {
        url: 'https://status.example.com/health',
        reason: isZh
          ? '检查外部服务状态（仅单次授权）'
          : 'Check external service status (one-time only)',
      },
    },
    userInputRequest: {
      id: 'wb-ui-req-1',
      callId: 'wb-call-1',
      runId: 'wb-run-2',
      questions: [
        {
          id: 'target-env',
          header: isZh ? '部署目标' : 'Target environment',
          question: isZh
            ? '这份清单面向哪个发布渠道？'
            : 'Which release track is this checklist for?',
          options: [
            {
              label: isZh ? '内部灰度' : 'Internal beta',
              description: isZh ? '仅团队成员可见' : 'Visible to team members only',
            },
            {
              label: isZh ? '公开发布' : 'Public release',
              description: isZh
                ? '面向所有桌面与移动端用户'
                : 'Ships to all desktop & mobile users',
            },
          ],
        },
      ],
    },
    runSteps: [
      {
        id: 'wb-step-1',
        title: isZh ? '开始执行' : 'Started run',
        status: 'done',
        time: '16:10:02',
      },
      {
        id: 'wb-step-2',
        title: 'workspace_read',
        status: 'done',
        time: '16:10:04',
        detail: '{"path": "reports/release-checklist.md"}',
        output: 'Read 1,420 bytes from reports/release-checklist.md',
      },
      {
        id: 'wb-step-3',
        title: 'present_artifacts',
        status: 'done',
        time: '16:10:07',
        detail: '{"title": "release-checklist.md", "type": "doc"}',
        output: '{"status": "saved"}',
      },
      {
        id: 'wb-step-4',
        title: isZh ? '执行出错（示例）' : 'Tool failed (sample)',
        status: 'failed',
        time: '16:10:09',
        output: 'Exit code 1: sample error output for timeline inspection',
      },
    ],
    sampleAttachment: {
      attachmentId: '00000000-0000-4000-8000-000000000002',
      name: isZh ? '验收截图.png' : 'verification.png',
      kind: 'image',
    },
  };
}
