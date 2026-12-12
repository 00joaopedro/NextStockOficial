# Consulta completa, imagens e renovação de sessão

A listagem GET /api/products é um resumo com uma imagem. Confirmar uma seleção
agora busca GET /api/products/:id com no-store antes de preencher o formulário:
custo, margem, descrição e todas as imagens vêm do detalhe autorizado. Falha,
resposta de outro produto ou mudança de seleção/filial não preenche dados parciais.
Fechar o modal invalida uma consulta pendente. A listagem continua leve.

Excluir remove a imagem da tela somente depois da confirmação do backend. Em
falha ela permanece visível; ações simultâneas são bloqueadas durante a exclusão,
e a remoção usa identidade, não índice obsoleto. Novas fotos continuam limitadas
a três. A retomada mantém IDs/chaves e campos alterados, preservando estoque
vendido quando não houve edição explícita de quantidade (PR256).

Apenas o fluxo de produtos reutiliza renovação bem-sucedida por até 30s na memória
da aba. Não persiste tokens nem permissões; backend autentica e autoriza cada
requisição. Outros fluxos mantêm renovação por mutação. Sucesso expirado, falhas,
logout/login/mudanças de senha e respostas 401 invalidam o reaproveitamento.
Um GET 401 força renovação mesmo com sucesso recente; POST/PATCH/DELETE não são
repetidos automaticamente. JWT revogado/expirado continua sendo rejeitado pelo
backend. O prazo curto reduz round trips; não garante uma única renovação em
cadastros que ultrapassem 30s.

O JSON de diagnóstico inclui session-refresh com duração/status/reused, separado
das chamadas de produto. Reuso é indicado por reused:true/status204 sem requisição
HTTP. Tempos de refresh já fazem parte do tempo percebido da chamada externa:
não somar novamente. Novos Server-Timing: profileLookup, identityLookup,
branchLookup, membershipLookup, productLookup, imageCount e imageCommit.
Fases podem ser aninhadas e medem espera total da chamada, não isolam CPU do
Postgres, latência de rede ou fila do pool. Não exportam SQL, parâmetros ou PII.
URLs de imagens completas/miniaturas são resolvidas em lote ao formatar detalhes,
sem remover verificações de acesso ao Storage.

Sem migrations ou novas variáveis. Build frontend gera session-state.js; cadastro
recebe versão nova para atualizar o cache. Arquivos compilados sem relação com
a mudança não são incluídos. Flags existentes de diagnóstico permanecem válidas.

Após deploy, recarregar Cadastro, consultar produto de teste com três imagens,
verificar campos, atualizar só descrição, excluir fotos individualmente, adicionar
substitutas e consultar novamente. Baixar diagnóstico na mesma aba antes de sair.
Comparar com os 55,367s anteriores; não é prometido um tempo final sem teste real.
