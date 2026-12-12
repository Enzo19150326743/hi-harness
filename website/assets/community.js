(() => {
  const modal = document.querySelector('.wechat-dialog');
  const close = modal.querySelector('.close-group');
  let previousHash = '';
  let opener;
  function sync() {
    if (location.hash === '#wechat') {
      if (!modal.open) modal.showModal();
    } else {
      previousHash = location.hash;
      if (modal.open) modal.close();
    }
  }
  for (const button of document.querySelectorAll('[data-wechat]')) {
    button.addEventListener('click', (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      e.preventDefault();
      previousHash = location.hash;
      opener = button;
      history.replaceState(null, '', '#wechat');
      sync();
    });
  }
  close.addEventListener('click', () => modal.close());
  modal.addEventListener('click', (e) => {
    const b = modal.getBoundingClientRect();
    if (
      e.target === modal &&
      (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom)
    )
      modal.close();
  });
  modal.addEventListener('close', () => {
    if (location.hash === '#wechat')
      history.replaceState(null, '', location.pathname + location.search + previousHash);
    opener?.focus({ preventScroll: true });
    opener = undefined;
  });
  addEventListener('hashchange', sync);
  addEventListener('pageshow', sync);
  sync();
})();
