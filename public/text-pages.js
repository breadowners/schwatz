// Long practice text advances by buttons instead of scrolling the phone screen.
// Pages overlap by one line so text at a page boundary is never lost.
export function createTextPages(content) {
  const controls = document.createElement('nav');
  controls.className = 'text-pages'; controls.setAttribute('aria-label', 'Text pages'); controls.hidden = true;
  const previous = document.createElement('button'), next = document.createElement('button'), position = document.createElement('span');
  previous.type = next.type = 'button'; previous.className = next.className = 'text-button';
  previous.textContent = '←'; next.textContent = '→';
  previous.setAttribute('aria-label', 'Previous text page'); next.setAttribute('aria-label', 'Next text page');
  position.setAttribute('aria-live', 'polite');
  controls.append(previous, position, next); content.after(controls);
  let page = 0, count = 1, step = 1, scheduled = null;

  function update() {
    scheduled = null;
    const height = content.clientHeight, overflow = content.scrollHeight - height;
    const visible = height > 0 && overflow > 2;
    controls.hidden = !visible;
    const line = parseFloat(getComputedStyle(content).lineHeight) || 26;
    step = Math.max(1, height - Math.min(line, height / 3));
    count = visible ? Math.ceil(overflow / step) + 1 : 1;
    page = Math.min(page, count - 1);
    content.scrollTop = visible ? Math.min(page * step, overflow) : 0;
    previous.disabled = page === 0; next.disabled = page === count - 1;
    position.textContent = `${page + 1} / ${count}`;
  }
  function schedule(reset = false) {
    if (reset) page = 0;
    if (scheduled === null) scheduled = requestAnimationFrame(update);
  }
  previous.addEventListener('click', () => { page = Math.max(0, page - 1); update(); });
  next.addEventListener('click', () => { page = Math.min(count - 1, page + 1); update(); });
  const size = new ResizeObserver(() => schedule()); size.observe(content);
  const changes = new MutationObserver(() => schedule(true));
  changes.observe(content, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['hidden'] });
  schedule();
  return { refresh: () => schedule(true), reveal(element) {
    schedule();
    requestAnimationFrame(() => {
      const offset = element.getBoundingClientRect().top - content.getBoundingClientRect().top + content.scrollTop;
      page = Math.max(0, Math.min(count - 1, Math.floor(offset / step))); update();
    });
  }, destroy() {
    size.disconnect(); changes.disconnect();
    if (scheduled !== null) cancelAnimationFrame(scheduled);
    controls.remove();
  } };
}

export function watchPracticeViewport() {
  function update() {
    const height = window.visualViewport?.height || window.innerHeight;
    document.documentElement.style.setProperty('--practice-height', `${height}px`);
    const editing = document.activeElement?.matches('textarea, input:not([type=checkbox])');
    document.body.classList.toggle('keyboard-open', height < window.innerHeight * 0.78 || (editing && height < 560));
  }
  window.visualViewport?.addEventListener('resize', update);
  window.addEventListener('resize', update);
  document.addEventListener('focusin', update); document.addEventListener('focusout', update);
  update();
}
