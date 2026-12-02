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

Implementada no mesmo PR. No Perfil, o administrador configura o nome, o link,
a disponibilidade e os produtos publicados em “Produtos para clientes”.
O link compartilhável `/loja/<slug>` abre sem login; os endpoints administrativos
continuam protegidos. Apenas lojas explicitamente publicadas, com filial ativa,
assinatura válida e fora do modo visualização são acessíveis. As variáveis
STOREFRONT_PUBLIC_READ_ENABLED e STOREFRONT_ORDERING_ENABLED passam a ser chaves
de desligamento: o valor literal `false` desativa; sem configuração, a publicação
explícita pelo administrador governa a disponibilidade.

Cada pedido escolhe Dinheiro ou Pix, com preços e estoque calculados no servidor,
idempotência e limite de três pedidos ativos por telefone normalizado. Pix só é
oferecido quando a filial tem chave cadastrada. QR Code e Pix Copia e Cola usam
um snapshot do valor, referência, chave e recebedor: editar a chave no Perfil não
altera pedidos já emitidos. O código é Pix estático; não há confirmação bancária
automática. Não exige nova credencial bancária.

O comprovante é **opcional**, no máximo um por pedido Pix, inclusive depois de o
cliente retornar do aplicativo bancário. JPEG, PNG e PDF têm limite de 5 MB.
Imagens são verificadas e reprocessadas; PDFs passam pelo scanner configurado.
O estado PENDING permanece visível quando não há scanner ativo; não é declarado
CLEAN. Downloads usam anexo, sem renderização inline na página. Arquivos
infectados/rejeitados são bloqueados. Upload não altera o status do pedido para
Pago. Reenviar o mesmo arquivo é idempotente; outro arquivo gera conflito.

Usa o bucket existente de despesas (SUPABASE_STORAGE_BUCKET_EXPENSE_FILES), que
**precisa ser privado**. O serviço verifica essa condição antes do upload e do
download. Objetos ficam registrados com quota e metadata privada. Nenhum caminho
ou URL permanente é publicado. Somente o token exato de cada pedido, dentro da
mesma loja/tenant/filial, autoriza acompanhamento, envio e URL temporária. Não
usa autenticação administrativa no navegador público. Trate esse token como
segredo: ele fica salvo no dispositivo para retomada; não compartilhe o perfil
do navegador com desconhecidos.

Aplicar também a migration 20261201200000_public_order_pix_receipts antes do
deploy pelo job administrativo existente. Ela adiciona o snapshot Pix e a relação
privada de comprovante, com unicidade, RLS e FKs compostas por tenant. Não altera
pagamentos de pedidos antigos. O cancelamento é revalidado na transação de vínculo
do comprovante, evitando anexá-lo a um pedido cancelado durante o upload.

Carrinho, tokens e tentativa de confirmação ficam salvos no mesmo navegador.
Após falha de rede ou recarga, “Retomar confirmação” reutiliza a mesma chave e o
mesmo conteúdo; pedidos confirmados podem ser reabertos em Meus pedidos. Pendentes
mantêm a reserva de 30 dias, com validade visível e cancelamento explícito.
A página de pagamento não tem fechamento automático. O navegador/sistema pode
encerrar a aba; nenhum site pode impedir isso, mas o acompanhamento é recuperável
no mesmo dispositivo enquanto os dados locais forem preservados. Não há polling
automático; “Atualizar situação” consulta o estado atual.

Validação: testes de payload/CRC, autorização por pedido, upload privado, conteúdo
incompatível, repetição e cancelamento concorrente; integração PostgreSQL executada
no CI para três pedidos, idempotência, snapshot e isolamento. A interface pode ser
validada em navegador com APIs simuladas sem realizar transferências bancárias.
A exibição administrativa do comprovante em Pedidos fica na execução 3.

## Execução 3 — Pedidos e confirmação

Implementada: Pedidos mostra situação financeira separada do andamento,
forma de pagamento e comprovante opcional junto ao pedido e em seus detalhes.
Consultar comprovante exige sessão e contexto autorizado de tenant/filial;
o backend gera somente URL temporária em bucket privado. Arquivos bloqueados
pelo scanner continuam indisponíveis. O recibo de venda é distinto do comprovante
bancário anexado pelo cliente.

Confirmar recebimento exige administrador e membership atual. Reutiliza o fluxo
transacional de venda por pedido, com unicidade e auditoria: repetir não cria
outra venda nem baixa estoque novamente. O upload não confirma o pagamento.
Uma entrega sem venda continua Não pago; pagar antes ou depois da entrega
preserva a indicação Pago. Venda cancelada indica reversão pendente, sem fingir
que houve estorno bancário. Confirmação automática bancária não está incluída.

Pedidos públicos preservam itens, forma e valor do Pix; alterações na compra
exigem cancelar e fazer novo pedido. Reservas expiradas não podem ser confirmadas
nem entregues. Cancelar não equivale a devolver um Pix já transferido.
Esta execução usa as relações de venda e comprovante existentes: não exige uma
terceira migration. As duas migrations anteriores e bucket privado continuam
obrigatórios antes de deploy.

O link /loja/<slug> não concede sessão administrativa. Seu token só autoriza
os próprios pedidos no escopo da loja. HTMLs estáticos de outras páginas podem
ser solicitados diretamente; seus dados e ações continuam protegidos pela API
com autenticação, papéis e contexto de tenant/filial. A página pública não carrega
sidebar nem sessão administrativa. Use o link público da filial para clientes,
não o endereço administrativo /produtos.html.

## Aparência do título público

No Perfil, o administrador edita o nome público e escolhe a cor pelo seletor
nativo de cores. A prévia muda ao digitar ou escolher a cor, sem gravar.
“Alterar cor” abre a paleta; “Padrão (preto)” restaura #000000 na prévia.
“Salvar loja pública” publica nome e cor juntos; ao recarregar aparecem os
valores salvos. A página pública aplica somente cores hexadecimais de seis
dígitos, com preto como padrão e fundo branco no título para legibilidade.
A configuração pertence à filial e segue as permissões administrativas existentes.
Aplicar a migration 20261202180000_storefront_title_color antes do deploy.
Ela preenche lojas existentes com preto e impede cores inválidas no banco.
Omitir a cor na API preserva a configuração existente.
