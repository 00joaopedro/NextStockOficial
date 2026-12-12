# Sidebar e acesso efetivo

Sintoma: perfil carregava normalmente, mas sidebar exibia apenas Perfil. O guard
usava BillingEntitlementService.forUser (incluindo isenção de diagnóstico), enquanto
GET /api/billing/subscription retornava só a avaliação financeira forTenant. O menu
interpretava a assinatura não paga como negação, apesar do acesso autorizado.

O endpoint agora resolve tenant/filial com TenantContextService e avalia a política
forUser com esse contexto. `entitlement` descreve acesso efetivo para consumidores
existentes (sidebar); `financialEntitlement` preserva a avaliação financeira original.
A resposta usa Cache-Control: no-store para não reaproveitar permissões antigas.
`subscription` não é modificada e nenhum pagamento/assinatura fictício é criado.
As consultas de snapshot financeiro e acesso são independentes e executadas juntas.

Sem mudanças em visibilidade por papel, páginas Dev, autorização de APIs, flags,
assinaturas, banco ou migrations. A isenção segue exigindo a conta configurada,
empresa correta e membership Admin em filial ativa. Outras contas sem assinatura
permanecem bloqueadas, filial estrangeira é negada e desligar o diagnóstico revoga
a exceção. Assinaturas pagas/trial e exceções Dev usam a política canônica existente.

Depois do deploy, recarregar a página. A sidebar revalida o snapshot de navegação
existente e substitui o menu parcial pela resposta atual do backend. Não é necessário
apagar dados do navegador ou alterar a assinatura para restaurar o menu.
