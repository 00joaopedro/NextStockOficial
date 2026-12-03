# Disponibilidade, paginação e cliente

A política única de disponibilidade é usada pelo Perfil e pela API pública.
Ela aceita assinatura/trial autorizados, ou a autorização explícita de rollout
ROLLOUT_ENFORCEMENT_DISABLED quando o serviço de billing já liberou a empresa
sem registro de assinatura. Não estende isenções Dev à loja pública, nem libera
assinatura negada, filial inativa, loja pausada, visualização ou kill switch.
O administrador recebe código/motivo; o visitante mantém resposta genérica.

A causa dos dados de uma conta em produção exige conferência após deploy.
Foram lidas as respostas públicas antes da alteração: o domínio www devolve
404; não foi acessada a assinatura privada nem alterada configuração de produção.
Os testes demonstram a correção da divergência da política de rollout.

API products?page=N retorna 12 registros, total e totalPages. Cursor/limit
legados continuam compatíveis. Busca volta à primeira página; ordenação por
sortOrder/id, resultados antigos de busca são ignorados. Grade 3 colunas em
telas maiores, 2 até 900px e 1 até 480px. Paginação Anterior/Próxima.

Na página pública, dados são confirmados antes de adicionar produtos: nome,
telefone, email, CEP, UF, cidade, bairro, rua, número; complemento opcional.
Retirada preserva o endereço informado como contato. Requisições legadas
continuam compatíveis; endereço quando enviado é validado, e entrega exige
endereço. Página privada passa a enviar o endereço que já coletava. Ambas
persistem na coluna existente orders.delivery_address; sem migration nova.
Detalhes administrativos exibem o endereço.

Limite de 3 pedidos ativos por telefone/loja permanece transacional no servidor,
inclusive solicitações simultâneas. Retira-se o corte de createdAt de 30 dias
para não desconsiderar pedidos ainda ativos. Reservas expiradas continuam
liberadas pelo fluxo de expiração; pagamento não libera vaga até entrega.
O contador do navegador considera os tokens próprios e telefone informado,
sem permitir consultar dados de outros clientes. O servidor decide o limite
real, inclusive entre dispositivos.

Antes do merge, validar CI e integração com banco. Após deploy, validar o link
real do cliente e consultar o motivo específico no Perfil se indisponível.
