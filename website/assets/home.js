const opening = document.querySelector('.masthead');
const hero = opening.querySelector('.hero');
const demoStage = document.querySelector('.demo-stage');
const motion = matchMedia('(prefers-reduced-motion: no-preference)');
let scrollFrame = 0;
let lastProgress = -1;

function updateOpening() {
  scrollFrame = 0;
  const progress = Math.max(0, Math.min(1, window.scrollY / opening.offsetHeight));
  if (progress === lastProgress) return;
  lastProgress = progress;
  hero.style.setProperty('--hero-exit', progress);
  demoStage.style.setProperty('--demo-inset', Math.max(0, 1 - progress / 0.7));
}
function scheduleOpening() {
  if (!scrollFrame) scrollFrame = requestAnimationFrame(updateOpening);
}
function syncOpeningMotion() {
  if (motion.matches) {
    updateOpening();
    window.addEventListener('scroll', scheduleOpening, { passive: true });
    window.addEventListener('resize', scheduleOpening);
    window.addEventListener('pageshow', scheduleOpening);
  } else {
    window.removeEventListener('scroll', scheduleOpening);
    window.removeEventListener('resize', scheduleOpening);
    window.removeEventListener('pageshow', scheduleOpening);
    cancelAnimationFrame(scrollFrame);
    scrollFrame = 0;
  }
}
motion.addEventListener('change', syncOpeningMotion);
syncOpeningMotion();

const imageView = document.getElementById('image-view');
for (const trigger of document.querySelectorAll('.enlarge')) {
  trigger.addEventListener('click', () => {
    const image = trigger.querySelector('img:not([hidden])');
    const preview = imageView.querySelector('img');
    preview.src = image.src;
    preview.alt = image.alt;
    document.getElementById('image-title').textContent = trigger
      .closest('article')
      .querySelector('h3').textContent;
    imageView.showModal();
    imageView.querySelector('.image-scroll').scrollLeft = 0;
  });
}
imageView.querySelector('button').addEventListener('click', () => imageView.close());

const quietToggle = document.getElementById('quiet-toggle');
quietToggle.addEventListener('click', () => {
  const quiet = quietToggle.getAttribute('aria-pressed') === 'false';
  quietToggle.setAttribute('aria-pressed', String(quiet));
  quietToggle.querySelector('span').textContent = quiet
    ? quietToggle.dataset.resume
    : quietToggle.dataset.pause;
  document.getElementById('companion-content').hidden = quiet;
  document.getElementById('quiet-content').hidden = !quiet;
});

const download = document.querySelector('.download-cta');
const requirements = document.querySelector('.download-requirements');
const platformButton = document.querySelector('.platform-trigger');
const platforms = document.getElementById('platforms');
const ua = navigator.userAgent;
const android = /Android/.test(ua);
const ios = /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);

const mac = !android && !ios && /Macintosh|Mac OS X/.test(ua);
if (!mac) {
  const os = android ? 'android' : ios ? 'ios' : /Windows/.test(ua) ? 'windows' : '';
  const platform = platforms.querySelector(`[data-os="${os}"]`);
  requirements.textContent = platform?.dataset.hint ?? requirements.dataset.default;
  if (platform?.dataset.label) {
    download.href = platform.href;
    download.querySelector('use').setAttribute('href', '#os-' + os);
    download.querySelector('span').textContent = platform.dataset.label;
  } else {
    download.hidden = true;
    platformButton.querySelector('span').textContent = platformButton.dataset.choose;
  }
}

// Keep the native popover clear of the requirements and guide links.
function positionPlatforms() {
  const button = platformButton.getBoundingClientRect();
  const links = document.querySelector('.download-links').getBoundingClientRect();
  const { offsetHeight: height, offsetWidth: width } = platforms;
  const narrow = innerWidth <= 540;
  const anchor = narrow ? (innerWidth - width) / 2 : button.left;
  const left = Math.max(12, Math.min(anchor, innerWidth - width - 12));
  const below = Math.max(button.bottom, links.bottom);
  const above = below + height + 20 > innerHeight && button.top > innerHeight - below;
  const top = above ? button.top - height - 8 : below + 8;
  platforms.style.top = scrollY + Math.max(12, Math.min(top, innerHeight - height - 12)) + 'px';
  platforms.style.left = left + 'px';
}

function syncPlatformMenu() {
  if (platforms.matches(':popover-open')) {
    positionPlatforms();
    platforms.style.visibility = 'visible';
    window.addEventListener('resize', positionPlatforms);
  } else {
    platforms.style.visibility = '';
    window.removeEventListener('resize', positionPlatforms);
  }
}

if ('popover' in platforms) {
  platforms.classList.add('anchored');
  platforms.addEventListener('toggle', syncPlatformMenu);
  syncPlatformMenu();
}
platforms.addEventListener('click', (event) => {
  if (event.target.closest('a')) platforms.hidePopover();
});
