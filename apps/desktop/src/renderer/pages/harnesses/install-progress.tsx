import { t } from '../../i18n/locale.js';
import { downloadMetrics, type InstallTask } from './install-tasks.js';
import { cancelInstallation } from './harness-setup-progress.js';
import { useResultToast } from '../../ui/result-toast.js';
import './install-progress.css';
function stageName({ kind, phase, activity, download, queued }: InstallTask) {
  if (queued) return t('settings.install.queued');
  const archive = kind === 'pi' || kind === 'antigravity' || kind === 'codex';
  if (activity === 'retrying') return t('settings.install.retrying');
  switch (phase) {
    case 'preparing':
      if (activity === 'npm' && download) return t('settings.install.prepareNpm');
      return t(
        activity === 'node' && download
          ? 'settings.install.downloadNode'
          : 'settings.install.prepare',
      );
    case 'downloading':
      return t(
        archive ? 'settings.install.downloadPackage' : 'settings.install.downloadDependencies',
      );
    case 'installing':
      if (activity === 'verifying') return t('settings.install.verify');
      return t(
        archive ? 'settings.install.installPackage' : 'settings.install.installDependencies',
      );
    case 'checking':
      return t('settings.harnessSettings.checkingRuntimes');
    case 'succeeded':
      return t('settings.install.complete');
    case 'cancelled':
      return t('settings.install.cancelled');
    case 'failed':
      return t('settings.install.failed');
  }
}

export function installFailure(code?: string) {
  switch (code) {
    case 'harness_download_failed':
      return [t('settings.install.interrupted'), t('settings.install.downloadFailed')];
    case 'harness_install_permission':
      return [t('settings.install.failed'), t('settings.install.permissionHint')];
    case 'harness_install_disk_full':
      return [t('settings.install.failed'), t('settings.install.diskFullHint')];
    case 'harness_install_timeout':
      return [t('settings.install.timeout'), t('settings.install.timeoutHint')];
    case 'harness_install_integrity':
      return [t('settings.install.integrity'), t('settings.install.integrityHint')];
    case 'harness_install_unsupported':
      return [t('settings.install.unsupported'), t('settings.install.unsupportedHint')];
    case 'harness_install_probe_failed':
      return [t('settings.install.probeFailed'), t('settings.install.probeFailedHint')];
    default:
      return [t('settings.install.failed'), t('settings.harnessSettings.installFailed')];
  }
}

function mb(bytes: number) {
  return (bytes / 1_000_000).toFixed(1);
}

function speed(bytes?: number) {
  if (bytes === undefined) return t('settings.install.measuring');
  if (bytes > 0 && bytes < 1000) return bytes + ' B/s';
  if (bytes >= 1000 && bytes < 100000) return (bytes / 1000).toFixed(1) + ' KB/s';
  return mb(bytes) + ' MB/s';
}

function remaining(seconds: number) {
  if (seconds < 1) return t('settings.install.almostDone');
  if (seconds >= 60)
    return t('settings.install.minutesRemaining', { minutes: Math.round(seconds / 60) });
  return t('settings.install.remaining', { seconds: Math.ceil(seconds) });
}

export function RuntimeTransfer({
  progress,
  mini = false,
  showSpeed = false,
}: {
  progress: InstallTask;
  mini?: boolean;
  showSpeed?: boolean;
}) {
  const { toast, showToast } = useResultToast('danger');
  const { download, phase, kind, attemptId, cancellable, cancelling } = progress;
  const { fill, percent, seconds } = downloadMetrics(progress);
  const text = cancelling ? t('settings.install.cancelling') : stageName(progress);
  const line = (
    <span
      className="rt-bar"
      role="progressbar"
      aria-label={text}
      aria-valuenow={percent}
      data-moving={fill === undefined || undefined}
    >
      <i style={fill === undefined ? undefined : { width: fill + '%' }} />
    </span>
  );
  if (mini)
    return (
      <span className="rt-transfer-mini">
        {percent !== undefined && !cancelling ? (
          <>
            {line}
            {percent}%
            {showSpeed && !progress.stale && download?.bytesPerSecond !== undefined && (
              <span>· {speed(download.bytesPerSecond)}</span>
            )}
          </>
        ) : cancelling || progress.queued || progress.stale ? (
          text
        ) : (
          t(`settings.install.brief.${phase}`)
        )}
      </span>
    );
  return (
    <section className="rt-transfer">
      <div className="rt-transfer-label" role="status">
        <strong>{text}</strong>
        {percent !== undefined && <span>{percent}%</span>}
      </div>
      {phase !== 'succeeded' && line}
      {download && (
        <div className="rt-stats">
          <span>
            {mb(download.receivedBytes)} MB
            {percent !== undefined && download.totalBytes !== undefined && (
              <>
                {' '}
                /{' '}
                {download.totalKind === 'estimated'
                  ? t('settings.install.approximate', { size: mb(download.totalBytes) })
                  : mb(download.totalBytes) + ' MB'}
              </>
            )}
          </span>
          <span>
            {progress.stale ? t('settings.install.pending') : speed(download.bytesPerSecond)}
          </span>
        </div>
      )}
      <div className="rt-transfer-end">
        <span>{seconds !== undefined ? remaining(seconds) : null}</span>
        {cancellable && attemptId && (
          <button
            type="button"
            disabled={cancelling}
            onClick={() =>
              void cancelInstallation(kind, attemptId).catch(() =>
                showToast(t('settings.install.cancelFailed')),
              )
            }
          >
            {t('settings.install.cancel')}
          </button>
        )}
      </div>
      {toast}
    </section>
  );
}
