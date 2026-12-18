// Mobile menu and the offline approval example. Nothing here talks to a server.
(() => {
  const menu = document.querySelector('.menu');
  const close = () => { menu.open = false; };
  menu.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !menu.open) return;
    close();
    menu.querySelector('summary').focus();
  });
  menu.addEventListener('focusout', (event) => {
    if (event.relatedTarget && !menu.contains(event.relatedTarget)) close();
  });
  document.addEventListener('click', (event) => {
    if (!menu.contains(event.target) || event.target.closest('a')) close();
  });

  const example = document.querySelector('.example');
  const button = document.getElementById('approve');
  const start = button.innerHTML;
  button.addEventListener('click', () => {
    const done = example.classList.toggle('approved');
    example.querySelector('.tests .eyebrow').textContent = done ? 'Linked tests' : 'Test drafts';
    example.querySelector('.approve b').textContent = done ? 'Simulated: both links read back.' : 'Preview only. No changes saved.';
    button.innerHTML = done ? 'Reset example' : start;
  });
  document.body.classList.add('ready');

  // Motion helpers. Without them the page is complete; only elements below the fold are ever hidden.
  if (!('IntersectionObserver' in window)) return;
  const pause = new IntersectionObserver((entries) => {
    entries.forEach((entry) => entry.target.classList.toggle('is-offscreen', !entry.isIntersecting));
  });
  document.querySelectorAll('.example, .galaxy').forEach((element) => pause.observe(element));
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

  const reveal = new IntersectionObserver((entries) => {
    entries.filter((entry) => entry.isIntersecting).forEach(({ target }, index) => {
      reveal.unobserve(target);
      if (target.matches('.compare-cards')) { target.classList.add('grow'); return; }
      target.style.transitionDelay = `${index * 80}ms`;
      target.classList.add('in');
      // Drop the helper classes afterwards so hover effects keep their own transitions.
      setTimeout(() => {
        target.classList.remove('wait', 'in');
        target.style.transitionDelay = '';
      }, 700 + index * 80);
    });
  }, { rootMargin: '0px 0px -8% 0px' });
  const below = (element) => element.getBoundingClientRect().top > window.innerHeight;
  document.querySelectorAll('.demo .section-heading, .demo-video, .quickstart > *, .setup-section > .section-heading, .path-entries, .galaxy-stage, .faq-section .section-heading, .faq-list details, .capabilities .section-heading, .feature-card, .topics-label, .carousel, .community-invite > *, .comparison .section-heading, .compare-card, .comparison-note').forEach((element) => {
    if (!below(element)) return;
    element.classList.add('wait');
    reveal.observe(element);
  });
  document.querySelectorAll('.compare-cards').forEach((element) => reveal.observe(element));
})();
