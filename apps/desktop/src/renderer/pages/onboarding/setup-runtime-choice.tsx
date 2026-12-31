import type { InstallableHarnessKind } from '@hi-harness/contracts';
import type { ReactNode } from 'react';
import { harnessLabels, runtimeIcons } from '../harnesses/runtime-labels.js';
import { LoadingSpinner } from '../../ui/loading.js';
import './setup-runtime-choice.css';

// The installed app also shows the pending scan during the handoff to the Runtime.
export function SetupRuntimeChoice({
  kind,
  profileId,
  profileLabel,
  checked,
  disabled,
  missing,
  pending,
  status,
  progress,
  onSelect,
  action,
  children,
}: {
  kind: InstallableHarnessKind;
  profileId?: string | undefined;
  profileLabel?: string | undefined;
  checked?: boolean;
  disabled?: boolean;
  missing?: boolean;
  pending?: boolean;
  status: string;
  progress?: ReactNode;
  onSelect?(profileId: string): void;
  action?: ReactNode;
  children?: ReactNode;
}) {
  const title = profileLabel ? harnessLabels[kind] + ' · ' + profileLabel : harnessLabels[kind];
  return (
    <div
      className="gd-item"
      data-id={kind}
      data-open={Boolean(children)}
      data-selected={Boolean(checked)}
      data-state={profileId ? 'ready' : missing ? 'missing' : undefined}
    >
      <div className="gd-line">
        <label className="gd-label">
          <span className="gd-logo" data-id={kind}>
            <img src={runtimeIcons[kind]} alt="" />
          </span>
          <span className="gd-identity">
            <strong title={title}>{title}</strong>
            <small>
              {progress ?? (
                <>
                  {pending ? <LoadingSpinner /> : !missing ? <i /> : null}
                  <span className="gd-model" title={status}>
                    {status}
                  </span>
                </>
              )}
            </small>
          </span>
          {!missing && (
            <>
              <input
                type="radio"
                name="guide-runtime"
                disabled={!profileId || disabled}
                checked={Boolean(checked)}
                value={profileId ?? kind}
                onChange={() => profileId && onSelect?.(profileId)}
                aria-label={title}
              />
              <span className="gd-check" aria-hidden="true" />
            </>
          )}
        </label>
        {action}
      </div>
      {children}
    </div>
  );
}
