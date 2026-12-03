# Filtros de preço máximo e marca na loja pública

A atualização usa o mesmo /loja/:slug para lojas existentes e novas. Nenhuma
migração, novo cadastro de marca ou recriação de link é necessária. Não adiciona
filtro de categoria à interface. Não altera Pix, pedidos, carrinho ou a ativação
operacional já aplicada na Railway.

## API

GET /api/public/storefronts/:slug/products?page=1&maxPriceCents=5000&brand=nike

maxPriceCents é opcional, inteiro entre 0 e 2147483647. O limite é inclusivo e
compara salePriceCents atual do produto. Zero permite buscar produtos gratuitos;
ausência não limita preço. Valores negativos, fracionários em centavos, texto ou
fora do limite são rejeitados pelo DTO. O formulário aceita reais com vírgula
ou ponto e até duas casas, por exemplo 50,00 ou 50.00. Não aceita notação
científica ou separadores de milhar ambíguos. A conversão não usa float monetário.

brand é opcional, até 100 caracteres, e representa uma marca completa. Espaços
nas extremidades são removidos, espaços internos repetidos são agrupados e
maiúsculas/minúsculas são comparadas sem distinção. Não remove acentos nem
agrupa nomes diferentes por aproximação. Nike e Nike Sports permanecem distintas.

Uma consulta groupBy de marcas é limitada à empresa, filial e listings da loja
resolvida pelo servidor. Não varre catálogos privados ou outras lojas. Agrupa
variantes antigas de caixa/espaços e mantém seus valores originais para a
consulta Prisma parametrizada. Não modifica marcas salvas nem depende de
extensão SQL ou normalização exclusiva no navegador.

brands retorna opções {value,label} de todo o catálogo daquela loja, sem
limitar à página, ao texto pesquisado ou ao preço máximo. Marcas nulas/vazias
não viram opção. Os filtros de nome, marca e preço compõem a mesma condição
usada em count e findMany, antes de skip/take; a paginação mantém 12 por página.
Sem marca selecionada, produtos sem marca participam normalmente. Marca
inexistente devolve lista vazia; nunca ignora silenciosamente o filtro.

## Interface e navegação

Pesquisar produtos, Preço máximo e Marca ficam no painel de filtros responsivo.
Aplicar filtros (ou Enter) valida o preço, aplica os valores e volta à página 1.
Próxima/Anterior preservam os filtros aplicados, sem aplicar rascunhos ainda não
confirmados. Limpar filtros zera pesquisa/preço/marca e volta à página 1, sem
apagar o carrinho. Resultados vazios explicam como ajustar/limpar. Sem marcas
cadastradas, o seletor fica indisponível e os produtos continuam visíveis.
Se uma marca selecionada desaparecer após edição, sua opção é mantida como
não disponível até o cliente alterar/limpar, evitando filtro invisível.
Respostas antigas de busca continuam sendo ignoradas pelo identificador de
requisição. Os assets da página recebem versões atualizadas para os links já
existentes carregarem a interface nova após deploy.

## Validação

Testes PostgreSQL: 25 produtos elegíveis distribuídos em 12/12/1; variantes de
marca/espacos; limite inclusivo e um produto um centavo acima; busca combinada;
marca inexistente; produto sem marca; preço zero; edição de marca; rejeição de
valores inválidos; exclusão de marca/produto pertencentes a outra loja.
Testes de DTO e agrupamento normalizado complementam a validação.

QA Chromium em 390px e 1200px com API local simulada: filtros combinados,
paginação persistente, rascunho não aplicado na troca de página, retorno à
primeira página, limpar preservando carrinho, conversão vírgula/ponto, rejeição
de texto, resultado vazio, loja sem marcas e ausência de rolagem horizontal.
Nenhum produto ou pedido de produção foi criado para validar filtros.
