# Acesso aos planos pelo proprietário

Após aplicar a migration pelo fluxo normal de deploy, configure `PLAN_ACCESS_OWNER_PROFILE_ID` no serviço da API com o UUID do perfil interno do proprietário (campo `id` retornado ao próprio usuário em `/api/auth/profile`). A conta também precisa ser Dev SuperAdmin na lista configurada do servidor. Sem o identificador específico, a página e os endpoints negam acesso.

Com a sessão do proprietário aberta, acesse `/acesso.html`. Confirme o nome, e-mail, empresa, módulo e plano exibidos antes de liberar ou cancelar. A decisão vale para toda a empresa que o e-mail identifica. Um cadastro com mais de uma empresa exige resolver a ambiguidade antes da operação.

O Plano especial permite acesso até revogação administrativa e preserva o modo e o tipo de sistema cadastrado. O perfil exibe Plano especial. Parcelas e acertos são tratados fora do NextStock. O atalho **Acesso aos planos** aparece no Painel Dev e na barra lateral do proprietário após a confirmação de sua permissão pelo servidor.

A revogação bloqueia operações de uso e a loja pública independentemente do estado financeiro. O perfil e o histórico continuam disponíveis. O serviço usa o cancelamento financeiro existente para a assinatura atual da empresa. Se o provedor não confirmar, a tela informa pendência. Consulte o e-mail e repita a mesma ação para tentar concluir. Operações ambíguas de checkout precisam ser conciliadas antes da troca de acesso. O cancelamento da recorrência não realiza estorno. Após revogação, a reabertura pelo proprietário é feita pelo botão de Plano especial.

As transições e pendências ficam em `billing_events` com origem `owner_plan_access`. Notificações financeiras continuam sendo registradas e não escrevem no estado de acesso administrado.
