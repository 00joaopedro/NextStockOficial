# Pix e pedidos públicos

## Execução 1 — Perfil

Uma configuração Pix por filial, administrada no Perfil. Cadastro, edição e
exclusão exigem administrador e contexto autorizado de tenant/filial.
O tipo de chave, a chave e o recebedor são validados e normalizados. A revisão
impede sobrescrever ou excluir uma alteração concorrente. A auditoria participa
da mesma transação e não armazena a chave, nome ou cidade nos eventos.

Aplicar a migration 20261201190000_branch_pix_settings antes do deploy, pelo
job administrativo de migrations existente. A tabela tem relação composta com
a filial, unicidade por filial e RLS sem acesso direto de anon/authenticated.
O backend usa sua conexão PostgreSQL administrativa existente. Não exige nova
credencial bancária. A validação de formato não verifica titularidade no banco.

## Execução 2 — Produtos públicos e pagamento

Usar o isolamento e as rotas da vitrine pública para o catálogo da loja.
Criar pedido no servidor com preço e estoque autoritativos, idempotência e
token privado de acompanhamento. Oferecer Dinheiro ou Pix por pedido, mantendo
o limite de três pedidos ativos. Exibir QR Code, valor e Pix Copia e Cola.
Preservar um snapshot dos dados de recebimento de cada pedido ao gerar o Pix.

Adicionar envio **opcional** de comprovante ao pedido, inclusive após o cliente
voltar do aplicativo bancário. O upload não confirma pagamento. Reutilizar
armazenamento privado, limites de upload, validação de conteúdo e varredura
existentes. Aceitar inicialmente PDF, JPEG e PNG até 5 MB. Autorizar upload e
leitura pelo token do pedido, escopo da loja e permissão do administrador.
Não publicar anexos em URLs permanentes. Evitar duplicação ao repetir o envio.

Persistir pedido e acesso de acompanhamento para retomada no mesmo dispositivo.
Adotar 30 dias para o pedido pendente, com validade visível, cancelamento
explícito e restauração de estoque consistente. O navegador pode fechar a aba;
o acesso de retomada deve continuar disponível dentro da validade.

## Execução 3 — Pedidos e validação completa

Mostrar forma de pagamento, situação financeira (não pago/pago), andamento e
comprovante junto do pedido na página Pedidos. Autorizar abertura do anexo
privado somente para quem pode acessar aquele pedido. Administrador confirma
recebimento manualmente nesta versão. Cliente não pode marcar um pedido pago.
Confirmação automática depende de integração bancária/provedor verificada.

Cancelamento após transferência não equivale a estorno. Evitar regressões em
pedidos antigos, pagamentos já existentes, limite de três pedidos, concorrência,
reenvio de upload, cancelamento, expiração, estoque e isolamento entre lojas.
Validar o fluxo em tela pequena e ao retornar do aplicativo do banco.
