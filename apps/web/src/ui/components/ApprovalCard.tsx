import { View } from '../rn.js';
import { useTheme, useCopy } from '../theme/index.js';
import { Badge, Button, CodeBlock, Icon, Label, Row, styles } from '../primitives/index.js';
export type ApprovalRequest =
  | { type: 'file_edit'; path: string; diff: readonly string[] }
  | { type: 'shell_command'; command: string; cwd: string }
  | { type: 'tool_call'; tool: string; parameters: string }
  | { type: 'resource_access'; uri: string; scope: string }
  | { type: 'app_access'; app: string; permissions: readonly string[] };
export type ApprovalDecision = 'once' | 'always' | 'deny';
export interface ApprovalCardProps {
  request: ApprovalRequest;
  decision?: ApprovalDecision;
  onDecision: (decision: ApprovalDecision) => void;
}
export function ApprovalCard({ request: r, decision, onDecision }: ApprovalCardProps) {
  const t = useCopy(),
    { colors: c, radius } = useTheme();
  const titles = {
    file_edit: t('允许修改这些文件？', 'Allow file changes?'),
    shell_command: t('允许执行这条命令？', 'Run this command?'),
    tool_call: t('允许调用这个工具？', 'Allow this tool call?'),
    resource_access: t('允许访问此资源？', 'Allow resource access?'),
    app_access: t('允许访问此应用？', 'Allow app access?'),
  };
  const denied = decision === 'deny';
  return (
    <View
      style={{
        borderWidth: 1,
        borderColor: c.borderStrong,
        backgroundColor: c.surface,
        borderRadius: radius.lg,
        padding: 12,
        gap: 8,
      }}
    >
      <Row style={{ gap: 6 }}>
        <Icon name="shield-question" color={c.warning} size={18} />
        <Label variant="subtext" style={[styles.fill, { fontWeight: '600', color: c.inkStrong }]}>
          {titles[r.type]}
        </Label>
        {decision && (
          <Badge
            tone={denied ? 'danger' : 'success'}
            label={denied ? t('已拒绝', 'Denied') : t('已批准', 'Approved')}
          />
        )}
      </Row>
      {r.type === 'file_edit' && (
        <>
          <Label variant="mono">{r.path}</Label>
          <View style={{ borderRadius: 8, overflow: 'hidden' }}>
            {r.diff.map((line, i) => {
              const tone = line.startsWith('+')
                ? 'success'
                : line.startsWith('-')
                  ? 'danger'
                  : undefined;
              return (
                <Label
                  variant="mono"
                  key={i}
                  style={{
                    color: tone ? c[tone] : c.ink,
                    backgroundColor: tone ? c[`${tone}Soft`] : c.surfaceSubtle,
                    padding: 6,
                  }}
                >
                  {line}
                </Label>
              );
            })}
          </View>
        </>
      )}
      {r.type === 'shell_command' && (
        <>
          <CodeBlock text={r.command} />
          <Label variant="mono" style={{ color: c.inkMuted }}>
            {r.cwd}
          </Label>
        </>
      )}
      {r.type === 'tool_call' && (
        <>
          <Label variant="mono">{r.tool}</Label>
          <CodeBlock text={r.parameters} />
        </>
      )}
      {r.type === 'resource_access' && (
        <>
          <CodeBlock text={r.uri} />
          <Label variant="subtext">
            {t('范围', 'Scope')} · {r.scope}
          </Label>
        </>
      )}
      {r.type === 'app_access' && (
        <>
          <Label>{r.app}</Label>
          <Row style={{ flexWrap: 'wrap' }}>
            {r.permissions.map((p) => (
              <Badge key={p} label={p} />
            ))}
          </Row>
        </>
      )}
      {!decision && (
        <Row style={{ flexWrap: 'wrap', justifyContent: 'flex-end', gap: 6 }}>
          <Button
            label={t('拒绝', 'Deny')}
            variant="ghost"
            size="sm"
            onPress={() => onDecision('deny')}
          />
          <Button
            label={t('始终允许', 'Always Allow')}
            variant="secondary"
            size="sm"
            onPress={() => onDecision('always')}
          />
          <Button
            label={t('批准一次', 'Allow Once')}
            size="sm"
            onPress={() => onDecision('once')}
          />
        </Row>
      )}
    </View>
  );
}
