# Cadastro e uploads: redução de espera e retomada

O teste real mediu 115,387 s: perfil/contexto 9,937 s no cliente; um upload teve
64,112 s no navegador contra 14,100 s do backend. Essa diferença ainda exige
medição real de rede/intermediários; este PR não afirma que foi eliminada.

O clique usa o contexto de UI já inicializado, sem esperar novas consultas de
perfil/contexto a cada 30s; backend mantém autenticação, assinatura, filial e
permissões atuais em toda mutação. Inicialização continua validando o perfil e
consulta o contexto auxiliar em background. O catálogo para consulta só é carregado
ao abrir Consultar, sem competir com o cadastro durante a inicialização. A isenção de testes mantém email
armazenado, papel Admin e filial ativa, agora unidos numa consulta relacional.

As versões full/medium/thumbnail sobem em paralelo (processamento CPU permanece
sequencial e com backpressure). Todos os uploads terminam antes de rollback,
impedindo arquivos órfãos por sucesso tardio. Falha de métrica de uso não remove
uma imagem já confirmada no banco.

Cada imagem recebe UUID por seleção na aba. O backend valida o UUID, associa
hash SHA-256 dos bytes e reconhece reenvios antes de verificar o limite. Após
Storage, uma transação curta bloqueia o produto e revalida replay/limite de três.
Reenvios concorrentes devolvem a mesma imagem e eliminam arquivos redundantes.
Mesma chave com conteúdo diferente falha. Chaves não sobrevivem ao fechamento da
aba; não há replay automático de mutações ou promessa de deduplicação por foto.

Sucesso parcial mantém produto/formulário/imagens e permite usar Atualizar (ou
Cadastrar, que passa a atualizar o produto criado). Somente imagens sem id são
reenviadas. Retomar imagens sem editar campos não envia PATCH. Se houver edição,
somente campos diferentes do último salvamento/consulta são enviados; estoque
inalterado no formulário não sobrescreve vendas concorrentes. Uma alteração
explícita de quantidade continua sendo uma edição administrativa normal. Substituir uma imagem inválida requer selecionar novo arquivo.
Dados seguem intactos até confirmação. JSON marca partial e registra código
seguro/contagem de imagens, bytes e Resource Timing sem URLs nem nomes/conteúdo.
Os tempos de Storage mudaram para duração da fase paralela: não somar fases
aninhadas. Respostas de erro genéricas continuam sem textos privados no arquivo.

## Deploy e comparação
Aplicar a migration 202612120001_product_upload_replay antes de implantar código,
pelo fluxo controlado de migrations existente. Dois campos opcionais e índice
único com chaves opcionais preservam imagens antigas; nenhuma backfill ou
mudança de região/conexões/plano. Não aplicar migrations automaticamente no boot.

Flags de diagnóstico do PR255 permanecem válidas. Após deploy, recarregar a página,
cadastrar com três imagens, baixar JSON antes de sair; em caso de partial, tentar
Atualizar sem cadastrar novo produto. Comparar tempos/erros com o arquivo anterior.
Se possível incluir cadastro sem imagens para isolar custo do banco. O HTTP400
anterior é compatível com limite atingido; não houve evidência para afirmar sua
causa exata e a nova resposta PRODUCT_IMAGE_LIMIT a tornará explícita.
