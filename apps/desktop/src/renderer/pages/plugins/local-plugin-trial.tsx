import { useRef, useState } from 'react';
import { Checkbox } from '@heroui/react/checkbox';
import { Label } from '@heroui/react/label';
import type { PluginTrialInput, PluginTrialReview } from '@hi-harness/contracts';
import { client } from '../../host/chat-client.js';
import { t } from '../../i18n/locale.js';
import { Icon } from '../../ui/components.js';
import { FeedbackToast } from '../../ui/result-toast.js';
import { SettingsFormDialog } from '../settings/settings-form-dialog.js';
import { readTrialFiles } from './trial-files.js';

export function LocalPluginTrial({
  disabled,
  onChanged,
}: {
  disabled: boolean;
  onChanged: () => Promise<void>;
}) {
  const folder = useRef<HTMLInputElement>(null);
  const archive = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [selection, setSelection] = useState<{ input: PluginTrialInput; name: string }>();
  const [review, setReview] = useState<PluginTrialReview>();
  const [trusted, setTrusted] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  function close() {
    setOpen(false);
    setReview(undefined);
    setSelection(undefined);
    setTrusted(false);
    setError('');
  }
  async function choose(input: HTMLInputElement, packed: boolean) {
    const files = Array.from(input.files ?? []);
    input.value = '';
    if (!files[0]) return;
    setBusy(true);
    setError('');
    setSelection(undefined);
    try {
      const name = packed ? files[0].name : files[0].webkitRelativePath.split('/')[0]!;
      setSelection({ name, input: await readTrialFiles(files, packed) });
    } catch (e) {
      setError(
        t(
          e instanceof Error && e.message === 'too_large'
            ? 'plugins.trial.tooLarge'
            : 'plugins.trial.invalidSelection',
        ),
      );
    } finally {
      setBusy(false);
    }
  }
  async function submit() {
    if (!selection || busy || disabled) return;
    setBusy(true);
    setError('');
    try {
      if (!review) {
        setReview(await client.inspectPluginTrial(selection.input));
        return;
      }
      if (!trusted) return;
      const installed = await client.startPluginTrial(selection.input);
      close();
      setNotice(t('plugins.trial.success', { name: installed.name, version: installed.version }));
      await onChanged();
    } catch (e) {
      const reason = e instanceof Error ? e.message : e;
      if (reason === 'forbidden') setError(t('plugins.permissionDenied'));
      else if (reason === 'conflict')
        setError(t(review ? 'plugins.trial.conflict' : 'plugins.trial.compatibility'));
      else if (reason === 'invalid_request') setError(t('plugins.trial.invalidPackage'));
      else if (!review) setError(t('plugins.trial.inspectFailure'));
      else if (reason === 'unavailable')
        setError(t('plugins.activationFailed', { name: review.name }));
      else {
        close();
        setError(t('plugins.actionUnconfirmed'));
        await onChanged();
      }
    } finally {
      setBusy(false);
    }
  }
  const feedback = error && (
    <FeedbackToast tone="danger" onDismiss={() => setError('')}>
      {error}
    </FeedbackToast>
  );
  return (
    <>
      <button
        type="button"
        className="pill plugin-trial"
        aria-haspopup="dialog"
        aria-label={t('plugins.trial.open')}
        data-ui-tooltip={t('plugins.trial.hint')}
        disabled={disabled || busy}
        onClick={() => {
          setError('');
          setNotice('');
          setOpen(true);
        }}
      >
        <Icon name="folder" />
        <span>{t('plugins.trial.open')}</span>
      </button>
      {!open && feedback}
      {notice && <FeedbackToast tone="default">{notice}</FeedbackToast>}
      {open && (
        <SettingsFormDialog
          title={t(review ? 'plugins.reviewPermissions' : 'plugins.trial.open')}
          onSubmit={submit}
          onClose={() => {
            if (!busy) close();
          }}
          busy={busy}
          submitDisabled={disabled || !selection || Boolean(review && !trusted)}
          submitLabel={t(
            busy ? 'plugins.working' : review ? 'plugins.trial.start' : 'plugins.trial.inspect',
          )}
        >
          {review ? (
            <>
              <strong>
                {review.name}@{review.version}
              </strong>
              <p className="plugin-note">
                {review.pluginId ?? t('plugins.trial.dynamicId')} ·{' '}
                {t(review.kind === 'extension' ? 'plugins.kind.extension' : 'plugins.kind.channel')}
                {review.runtimeApi ? ' · Runtime API ' + review.runtimeApi : ''}
              </p>
              {review.permissions.length > 0 && (
                <ul>
                  {review.permissions.map((permission) => (
                    <li key={permission}>
                      <code>{permission}</code>
                    </li>
                  ))}
                </ul>
              )}
              <p className="plugin-note">{t('plugins.trial.lifetime')}</p>
              <p className="plugin-note">{t('plugins.trial.warning')}</p>
              <Checkbox isDisabled={busy} isSelected={trusted} onChange={setTrusted}>
                <Checkbox.Control>
                  <Checkbox.Indicator />
                </Checkbox.Control>
                <Checkbox.Content>
                  <Label>{t('plugins.trial.trust')}</Label>
                </Checkbox.Content>
              </Checkbox>
            </>
          ) : (
            <>
              <p className="plugin-note">{t('plugins.trial.selectionHelp')}</p>
              <div className="plugin-actions">
                <button
                  type="button"
                  className="settings-row-action"
                  disabled={busy}
                  onClick={() => folder.current?.click()}
                >
                  {t('plugins.trial.directory')}
                </button>
                <button
                  type="button"
                  className="settings-row-action"
                  disabled={busy}
                  onClick={() => archive.current?.click()}
                >
                  {t('plugins.trial.archive')}
                </button>
              </div>
              <input
                type="file"
                ref={folder}
                hidden
                multiple
                aria-label={t('plugins.trial.directory')}
                {...{ webkitdirectory: '' }}
                onChange={(e) => void choose(e.currentTarget, false)}
              />
              <input
                type="file"
                ref={archive}
                hidden
                accept=".tgz"
                aria-label={t('plugins.trial.archive')}
                onChange={(e) => void choose(e.currentTarget, true)}
              />
              {selection &&
                ('files' in selection.input ? (
                  <details>
                    <summary>
                      {selection.name} ·{' '}
                      {t('plugins.trial.fileCount', { count: selection.input.files.length })}
                    </summary>
                    <ul>
                      {selection.input.files.map((f) => (
                        <li key={f.path}>
                          <code>{f.path}</code>
                        </li>
                      ))}
                    </ul>
                  </details>
                ) : (
                  <strong>{selection.name}</strong>
                ))}
              <p className="plugin-note">{t('plugins.trial.transfer')}</p>
            </>
          )}
          {feedback}
        </SettingsFormDialog>
      )}
    </>
  );
}
