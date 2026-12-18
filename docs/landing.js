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
})();
