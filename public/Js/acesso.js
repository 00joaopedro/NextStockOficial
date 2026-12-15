(() => {
  const dialog = document.querySelector('dialog');
  const status = document.querySelector('#status');
  const buttons = [...document.querySelectorAll('.actions button')];
  let busy = false;

  async function post(path, payload) {
    const response = await fetch('/api/owner/plan-access' + path, {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.message || 'Não foi possível concluir a operação.');
    return data;
  }

  function confirm(account, action) {
    const module = account.systemType === 'petshop' ? 'Pet Shop' : 'Padrão';
    document.querySelector('#account').textContent =
      `${account.name} · ${account.email} · ${account.company} · ${module} · ${account.plan || 'Sem plano'}`;
    document.querySelector('#consequence').textContent = action === 'grant'
      ? 'A empresa receberá o Plano especial. A assinatura anterior será cancelada, se houver.'
      : 'O acesso operacional da empresa será revogado. O plano e a cobrança recorrente serão cancelados, se houver.';
    return new Promise(resolve => {
      dialog.returnValue = '';
      dialog.addEventListener('close', () => resolve(dialog.returnValue === 'confirm'), { once: true });
      dialog.showModal();
    });
  }

  for (const form of document.querySelectorAll('.actions form')) {
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (busy) return;
      busy = true;
      buttons.forEach(button => { button.disabled = true; });
      status.textContent = 'Consultando cadastro…';
      try {
        const email = form.elements.email.value.trim();
        const account = await post('/lookup', { email });
        const action = form.dataset.action;
        if (!(await confirm(account, action))) {
          status.textContent = 'Operação interrompida.';
          return;
        }
        status.textContent = 'Aplicando alteração…';
        const result = await post('', {
          email: account.email, profileId: account.profileId, tenantId: account.tenantId,
          action, revision: account.revision, subscriptionVersion: account.subscriptionVersion,
        });
        status.textContent = result.pending
          ? 'Cancelamento da assinatura pendente. Repita a mesma ação para verificar ou tentar novamente.'
          : action === 'grant' ? 'Plano especial liberado.' : 'Plano e acesso cancelados.';
      } catch (error) {
        status.textContent = error.message;
      } finally {
        busy = false;
        buttons.forEach(button => { button.disabled = false; });
      }
    });
  }
})();
