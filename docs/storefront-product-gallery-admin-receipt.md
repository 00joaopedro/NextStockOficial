# Detalhes públicos e anexo pelo administrador

O cartão público agora mostra estoque e unidade, antes de abrir detalhes.
A quantidade exata não era exibida: havia apenas disponibilidade. Usa quantity
ou quantityDecimal conforme o produto; a API continua validando estoque no pedido.

A API consulta até três imagens tanto na listagem quanto nos detalhes. Imagem,
cartão ou Ver detalhes abre modal acessível, com botões anterior/próxima e
contador; sem imagens mostra Sem imagem. Há fechamento por X, Escape e fundo.
Informações comerciais: nome, preço, código SKU quando cadastrado, categoria,
estoque, descrição, marca, tamanho, peso e altura. Dados ausentes são omitidos.
Não expõe custos, margem, fornecedor, credenciais ou IDs privados. Imagens e
informações são consultadas do produto atual da mesma empresa/filial da loja.
Os controles de galeria ficam desativados quando há zero/uma imagem.

POST /api/orders/:id/payment-receipt permite Admin autenticado anexar um
comprovante ao pedido público ou interno da empresa/filial autorizada. Vendedor,
modo de visualização e pedidos fora do escopo são bloqueados. A página de pedidos
exibe Anexar comprovante apenas para Admin e quando não existe comprovante.
O seletor aceita JPG/PNG/PDF até 5 MB; cancelar seleção não envia. Após sucesso,
a lista é atualizada e oferece Consultar comprovante. Assets recebem nova versão.

Reutiliza a rotina transacional de upload de comprovantes: validação do conteúdo,
limite, quota, scanner, arquivo privado, bloqueio da linha do pedido, referência
única e limpeza segura de upload não anexado. Não substitui comprovante existente;
o mesmo conteúdo pode ser repetido com segurança. Anexo administrativo registra
actorProfileId na auditoria. Pedido cancelado/estornado/reversão pendente não
aceita anexo novo. Upload não confirma pagamento, não cria venda nem altera
estoque ou entrega. Confirmar recebimento e Marcar como entregue seguem separados.

Validação: bootstrap real dos módulos, testes de autorização Admin/Vendedor e
pedido fora do escopo; upload com PostgreSQL real preservando estado pending e
sem venda; auditoria do responsável; testes anteriores de Pix, idempotência e
isolamento. QA Chromium 390px verificou estoque, detalhes, três imagens,
rotação e fechamento. Sem alterações de produção ou merge nesta execução.
Não houve alteração de schema nem necessidade de migration.
