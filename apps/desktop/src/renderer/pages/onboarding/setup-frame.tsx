import { GatewayRecovery } from '../settings/gateway-settings.js';
import {
  Fragment,
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  type ReactNode,
} from 'react';
import { Button } from '@heroui/react/button';
import { Icon } from '../../ui/components.js';
import { PetAvatar as Avatar } from '../pets/pet-avatar.js';
import { t } from '../../i18n/locale.js';
import { LanguageSettings } from '../settings/language-settings.js';
import './setup-motion.css';

const SetupShellContext = createContext(false);

export function SetupPage({
  children,
  agentName,
  step = 1,
  busy = false,
  className = 'onboarding',
}: {
  children: ReactNode;
  agentName: string;
  step?: 1 | 2 | 3 | 4;
  busy?: boolean;
  className?: string;
}) {
  if (useContext(SetupShellContext)) return <>{children}</>;
  return (
    <SetupShellContext value={true}>
      <main className={`${className} setup-layout setup-fixed-shell`}>
        <WelcomeStory agentName={agentName} step={step} intro={step === 1} />
        <LanguageSettings login disabled={busy}>
          <GatewayRecovery />
        </LanguageSettings>
        {children}
      </main>
    </SetupShellContext>
  );
}

export function SetupPrimaryLabel({ children }: { children: ReactNode }) {
  return (
    <span className="setup-primary-label">
      {children}
      <Icon name="arrow" />
    </span>
  );
}

export function BrandMark() {
  return (
    <img
      className="setup-brand-mark"
      src="./onboarding/hi-symbol.png"
      width={24}
      height={21.8526325}
      alt="hi harness"
    />
  );
}
export function SetupProgress({
  step,
  back,
  languageInShell = false,
}: {
  step: number;
  back?: (step: number) => void;
  languageInShell?: boolean;
}) {
  const fixedShell = useContext(SetupShellContext);
  const progress = useRef<HTMLElement>(null);
  const currentStep = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const viewport = progress.current;
    const current = currentStep.current;
    if (!viewport || !current) return;

    const revealCurrentStep = () => {
      if (viewport.scrollWidth <= viewport.clientWidth) return;
      const visible = viewport.getBoundingClientRect();
      const label = current.getBoundingClientRect();
      if (label.left < visible.left) viewport.scrollLeft += label.left - visible.left;
      else if (label.right > visible.right) viewport.scrollLeft += label.right - visible.right;
    };

    revealCurrentStep();
    const resize = new ResizeObserver(revealCurrentStep);
    resize.observe(viewport);
    resize.observe(current);
    return () => resize.disconnect();
  }, [step]);

  const labels = [
    t('settings.onboarding.01GetToKnowEach'),
    t('settings.onboarding.02ChooseARuntime'),
    t('setup.accessStep'),
    t('setup.modelsStep'),
  ];
  return (
    <>
      {!fixedShell && !languageInShell && <LanguageSettings login />}
      <nav
        ref={progress}
        className="onboarding-steps setup-progress"
        aria-label={t('setup.progress')}
      >
        <div className="setup-progress-track">
          {labels.map((label, i) => (
            <Fragment key={i}>
              {i > 0 && <i aria-hidden="true" />}
              {back && i + 1 < step ? (
                <Button className="setup-step-link" variant="ghost" onPress={() => back(i + 1)}>
                  {label}
                </Button>
              ) : (
                <span
                  ref={i + 1 === step ? currentStep : undefined}
                  aria-current={i + 1 === step ? 'step' : undefined}
                  className={i + 1 === step ? 'current' : ''}
                >
                  {label}
                </span>
              )}
            </Fragment>
          ))}
        </div>
      </nav>
    </>
  );
}
const welcomeActions = { 2: 'waiting', 3: 'working', 4: 'dragRight' } as const;

export function WelcomeStory({
  agentName,
  step = 1,
  intro = false,
}: {
  agentName: string;
  step?: 1 | 2 | 3 | 4;
  intro?: boolean;
}) {
  return (
    <aside className="welcome-story" aria-label={agentName}>
      <div className="welcome-wordmark">
        <BrandMark />
      </div>
      <div className="welcome-story-content">
        <div className="welcome-companion" data-visible={!intro} aria-hidden="true">
          <div className="welcome-orbit">
            <Avatar
              action={step === 1 ? 'waiting' : welcomeActions[step]}
              eventKey={`setup-step-${Math.max(step, 2)}`}
            />
          </div>
        </div>
        <div className="welcome-copy">
          <span className="welcome-title-mark" lang="en">
            hi harness
          </span>
          <h1>
            <span data-visible={intro} aria-hidden={!intro}>
              {t('settings.installedSetup.anExtraCompanion')}
              <br />
              {t('settings.installedSetup.oneLessThingToWorry')}
            </span>
            <span data-visible={!intro} aria-hidden={intro}>
              {t('settings.onboarding.niceToMeetYou')}
              <br />
              {t('settings.onboarding.letSGetStarted')}
            </span>
          </h1>
        </div>
        <p>
          {t('settings.onboarding.talkThroughWhatSHappening')}
          <br />
          {t('settings.onboarding.workWithYourAgentTo')}
        </p>
      </div>
    </aside>
  );
}
