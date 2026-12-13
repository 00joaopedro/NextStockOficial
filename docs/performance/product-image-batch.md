# Cadastro e atualização: lote de imagens

O cadastro envia uma requisição multipart POST `/api/products/:id/images/batch` para até três imagens, identificadas por UUID persistente no fieldname. Os arquivos já confirmados não são reenviados. O endpoint individual permanece compatível. Ambos usam as mesmas regras de filial/tenant e trava de produto na persistência.

O lote autentica uma vez, resolve contexto uma vez e lê produto + imagens existentes antes do Storage. A gravação dos metadados compartilha uma transação curta com lock de linha, nova leitura de slots/chaves e createMany. Storage e decodificação ficam fora da transação, sequenciais para limitar RAM. Não há transação distribuída com o Storage: arquivos rejeitados ou de transações revertidas têm remoção tentada; falhas externas de limpeza devem ser acompanhadas pelo relatório de órfãos existente.

A resposta fornece um resultado por UUID, com imagem confirmada ou código genérico de falha. Reenvio do mesmo UUID/bytes recupera a imagem; UUID reutilizado com bytes diferentes é rejeitado. Falha de uma imagem não remove sucessos de outras. Concorrência com endpoints individuais mantém o limite de três.

Limites de transporte: três arquivos/partes, sem campos de texto, até PRODUCT_IMAGE_MAX_SIZE_MB por arquivo (padrão 5 MB). Até 15 MB de buffers de entrada no padrão, além da imagem em processamento; o coordenador de processamento existente permanece ativo. Não foi habilitado paralelismo irrestrito de imagens nem alterado o pool de conexões.

O diagnóstico inclui batchLookup, batchStorage e batchCommit, além das fases internas do Storage e contagem de sucessos/falhas no navegador. Fases aninhadas não devem ser somadas como tempos independentes. A renovação de sessão existente continua ocorrendo antes da mutação; a operação de imagens agora exige uma única requisição, reduzindo a possibilidade de renovações entre arquivos. Não há replay automático de mutações após 401.

## Validação de produção após deploy

Repetir cadastro e atualização com três fotos; consultar as três; excluir uma/duas/três; simular falha e reenviar somente pendências. Baixar o diagnóstico no botão existente da página Cadastro. Comparar operações equivalentes, com as mesmas fotos e conexão; referência anterior: 46,094 segundos no fluxo completo. O ganho em produção não foi medido por testes locais.

## Infraestrutura

O probe do container forneceu round trips estáveis de 652–655 ms, pool cliente 3 e uma conexão ativa visível. Isso não separa rede, pool e banco e não prova saturação do plano gratuito. Não aumentar pool, contratar plano ou mudar região automaticamente.

Para avaliar regiões, executar o mesmo probe em um ambiente temporário autorizado próximo ao banco e comparar com o container atual, preservando os mesmos parâmetros e horário. Não publicar credenciais, não mudar DNS nem mover produção nessa avaliação. Neste PR não foi criado esse ambiente externo nem alterada infraestrutura. Uma eventual aproximação de regiões é operacional e depende da comparação, não é uma garantia deste código.

Sem migrations ou variáveis obrigatórias novas.
