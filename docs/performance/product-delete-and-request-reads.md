# Cadastro: exclusão de imagens e latência

O helper do cadastro enviava `application/json` em requisições sem corpo. O parser Fastify rejeitava DELETE antes do controller. Agora esse cabeçalho só é criado para corpo JSON não vazio; FormData mantém o boundary definido pelo navegador. A exclusão pelo X continua aguardando confirmação e preserva o item se a API falhar. A consulta completa de até três imagens permanece.

Consultas e exclusões de produtos/imagens passam a entrar no diagnóstico exportado, inclusive falhas HTTP, com estágio próprio, status e request ID. O relatório não inclui caminhos, IDs de produtos, conteúdo das imagens ou dados de clientes. Trabalhos assíncronos de invalidação de cache não entram nas fases da resposta; medições encerradas após a resposta são ignoradas.

## Reuso restrito à requisição

Somente `/api/products` e seus subcaminhos iniciam um escopo novo. Leituras idênticas de filial e membership pelo mesmo TenantContextService e mesmo objeto de usuário compartilham uma Promise dentro desse escopo. Requisições, usuários e chaves diferentes não compartilham dados. Erros não são retidos. Não há cache de autenticação ou de autorização: cada chamada ainda verifica filial, tenant, tipo, modo, papel e exigência de escrita. A próxima requisição consulta as permissões atuais novamente. Não há alteração de limites de conexão nem de plano.

## Medição real depois do deploy

No cadastro, consultar um produto com três imagens, apagar uma por vez e testar uma atualização. Baixar o diagnóstico pelo botão existente na mesma página. Cadastro e atualização percorrem caminhos distintos e devem ser testados separadamente.

Para observar a configuração efetiva e tempos básicos do banco no mesmo container Railway, executar manualmente:

```sh
node scripts/maintenance/product-latency-probe.cjs
```

O script só lê, usa as regras de URL do runtime, conecta um cliente temporário e faz cinco SELECT 1, além de contar conexões visíveis. Não exporta credenciais, URL, nomes de clientes ou SQL em execução. Abre uma conexão temporária extra e não é teste de carga. Seu tempo inclui rede, espera de pool e execução; não separa essas causas. A contagem é apenas a visão disponível ao usuário do banco. Não conclua que o plano gratuito é o gargalo sem comparar essa saída com o diagnóstico da operação. Não altere o pool em produção sem avaliar o orçamento de conexões de todas as réplicas e workers.

Sem novas migrations ou variáveis obrigatórias. Nenhum dado de produção é alterado por esses testes locais.
