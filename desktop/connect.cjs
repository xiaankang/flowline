const { ipcRenderer } = require('electron');
window.addEventListener('DOMContentLoaded', () => {
  const form = document.querySelector('form');
  const submit = form.querySelector('[type=submit]');
  const field = document.getElementById('url');
  form.querySelector('[type=button]').onclick = () => window.close();
  form.onsubmit = async event => {
    event.preventDefault();
    submit.disabled = true;
    const message = await ipcRenderer.invoke('connect-to-flowline', field.value.trim());
    if (!message) return window.close();
    form.querySelector('output').textContent = message;
    submit.disabled = false;
    field.focus();
  };
});
