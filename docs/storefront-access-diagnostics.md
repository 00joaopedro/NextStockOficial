# Acesso à loja pública e diagnóstico

## Correção

O interceptor privado ignorava exigências financeiras quando
BILLING_ENFORCEMENT_ENABLED não era true. A vitrine ainda avaliava uma assinatura
existente e vencida: o rollout anterior só cobria empresas sem assinatura.
forTenantAccess agora aplica a política de acesso do rollout tanto a assinaturas
existentes quanto ausentes. forTenant/evaluate continuam expondo o estado
financeiro real; não há alteração de status, cobrança ou pagamento no banco.
Quando enforcement está ativo, assinatura negada continua bloqueada. Nenhuma
isenção pessoal de Dev é transferida para visitantes anônimos.

Perfil e API pública usam essa política e os dados reais da filial/empresa.
Salvar retorna disponibilidade; o Perfil diferencia salvar de estar disponível.
Respostas públicas continuam genéricas, com código de atendimento (requestId).
O log storefront_public_unavailable contém apenas reason e requestId sanitizado.
O motivo detalhado de assinatura, filial, publicação ou visualização fica no
Perfil autenticado. Publicar uma configuração não sobrepõe bloqueios legítimos.

## Verificação no banco efetivamente usado pelo servidor

Após compilar (já ocorre no build do deploy), executar no console do serviço:

```sh
npm run storefront:diagnostic -- maximus-4
```

O comando usa DATABASE_URL do próprio processo e abre uma transação com
SET TRANSACTION READ ONLY. Não aplica migrations, não altera configurações,
assinaturas, estoque, loja ou Pix. Não imprime conexões, IDs privados, clientes,
chaves Pix ou registros de assinatura. Em caso de erro não imprime exceção Prisma.
Saída: found, status, branchActive, mode, billingEnforced, publicReadEnabled,
financialReason, accessReason, availability, productCount, publicProductCount e
catalogComplete. Resolve aliases permanentes, assim como a API pública.

Exit 0: disponível e contagens de catálogo correspondentes; 2: indisponível ou
catálogo incompleto; 1: diagnóstico não concluído. Uma loja legitimamente sem
produtos tem contagens zero/zero; estar disponível não implica ter produtos.
O diagnóstico não atesta processamento Pix ou disponibilidade de imagens.

- NOT_FOUND: conferir o link salvo na filial e o banco/ambiente em uso. Não criar
  outra loja automaticamente nem procurar dados de outro tenant por aproximação.
- NOT_PUBLISHED/INACTIVE_BRANCH/PREVIEW: corrigir o estado autorizado no Perfil.
- DISABLED: revisar a configuração operacional, sem remover o kill switch.
- NO_SUBSCRIPTION/TRIAL_EXPIRED/PAST_DUE/SUBSCRIPTION_*: quando enforcement é true,
  verificar a assinatura real e o fluxo de cobrança. Não fabricar pagamento ou
  ativar a assinatura com SQL para esconder o erro.
- AVAILABLE com catalogComplete false: verificar a migration de catálogo
  automático e os triggers antes de qualquer reparo/backfill.

## Domínios

Links do Perfil usam o endereço público retornado pelo servidor a partir de
PUBLIC_APP_URL. O alias conhecido nextstocks.online é normalizado para
www.nextstocks.online, domínio confirmado no serviço Railway. Outros domínios
configurados são preservados. URLs com credenciais/protocolo impróprio são
rejeitadas; HTTPS é exigido em produção. Sem configuração válida, o Perfil
mantém o endereço da origem atual como compatibilidade.

GET/HEAD de /loja/:slug que alcançar a aplicação por um alias é redirecionado
308 para a origem configurada, sem alterar API, login ou páginas privadas.
O destino não é extraído de Host/X-Forwarded-Host, evitando redirecionamento aberto.

**Limite de infraestrutura:** na investigação de 03/12/2026, o apex sem www
retornava um 404 externo, antes de chegar à aplicação. Código não corrige esse
roteamento. No provedor que atende nextstocks.online, configurar o domínio/TLS
para encaminhar ao mesmo serviço ou um redirecionamento HTTPS para www,
preservando o caminho. DNS isoladamente não emite redirecionamentos HTTP.
Nenhuma configuração de domínio de produção foi alterada neste PR.

## Aceite depois do deploy

Verificar anonimamente, sem cookies administrativos:

```sh
curl -i https://www.nextstocks.online/api/public/storefronts/maximus-4
curl -i 'https://www.nextstocks.online/api/public/storefronts/maximus-4/products?page=1'
curl -I https://nextstocks.online/loja/maximus-4
```

Loja publicada/autorizada: HTTP 200, nome correto e produtos atuais. Testar
segunda página quando houver mais de 12 itens; criar/editar um produto pelo
sistema deve refletir no catálogo da mesma filial. Layout permanece 3 colunas
em telas largas, 2 até 900px e 1 até 480px. Dados do cliente e limite de três
pedidos ativos permanecem protegidos pelo servidor. Não criar pedidos reais
para smoke sem intenção de compra; os testes usam banco local isolado.

O PR corrige uma divergência reproduzida e adiciona diagnóstico verificável.
Não afirma que essa é a condição real da Maximus 4: a leitura de configuração
pela conexão Railway ocultava valores e logs não estavam habilitados. O aceite
em produção exige observar o relatório/Perfil e a resposta pública após deploy.

## Entrada do cliente em todas as lojas públicas

Todas as rotas /loja/:slug usam o mesmo HTML/JS. Após carregar uma loja
que aceite pedidos, a página pergunta “Deseja fazer um pedido?” uma vez por
abertura da página. Sim abre diretamente os dados do cliente; Não, Escape ou
fechar a pergunta deixam o catálogo livre. Busca e paginação não repetem a
pergunta. Uma falha de carregamento apresenta erro/repetição, sem pedir dados;
se a tentativa seguinte funcionar, apresenta a pergunta normalmente.

O formulário inicial mostra email, nome, celular e endereço, com complemento
opcional, revisão, confirmação e Fechar. Não mostra carrinho vazio nem
pagamento nesse momento. Os dados usam os mesmos campos do checkout, sem
cópias divergentes e sem gravar um novo cadastro. Confirmá-los não cria pedido;
o carrinho continua exigindo uma confirmação própria. Enter no formulário de
dados também não envia pedido. O cliente pode fechar e navegar; se resolver
adicionar depois, o formulário reaparece. Dados do cliente continua disponível
para edição. Alterar pagamento ou observação não invalida os dados pessoais
já confirmados. A validação e o limite de pedidos no servidor permanecem iguais.

QA em Chromium mobile (390px) e desktop (1200px), com API local simulada:
loja existente, nova e indisponível recuperada; Sim/Não/Escape/Fechar; validação
de campos obrigatórios; confirmação sem POST de pedido; submissão no formulário
de dados sem criar pedido; compra explícita preservando email/endereço;
paginação 12 itens e grade 3 colunas; ausência de nova pergunta na busca/paginação.
Nenhum pedido de produção foi criado nesses testes.
