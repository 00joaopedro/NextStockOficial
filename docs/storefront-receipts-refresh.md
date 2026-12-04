# Comprovante e atualização de pedidos públicos

## Atualização sem cartões duplicados

A lista era limpa antes da espera pelas respostas. Duas atualizações simultâneas
podiam acrescentar o mesmo pedido duas vezes. Agora uma fila compartilhada
permite uma única atualização por vez. Pedidos novos de atualização durante a
espera são agrupados em uma última consulta; respostas superadas não desenham
cartões. A atualização final substitui a lista em uma única operação DOM.

Entradas do armazenamento local são normalizadas por referência, preservando
pedidos distintos e a entrada mais recente (ordem já usada no armazenamento).
Entradas inválidas são ignoradas; o armazenamento é deduplicado após consulta.
Botões mostram Atualizando e ficam indisponíveis durante o trabalho; falhas
liberam os controles para repetir. Isso não cria, cancela ou modifica pedidos.
O servidor continua responsável pelo limite de três pedidos ativos.

O helper público storefront-ui.js é carregado antes de storefront.js, ambos com
versão de asset. Seus testes executam o código real no Node: deduplicação,
chamadas concorrentes, descarte de resultado antigo, ausência de consultas
paralelas entre atualizações e recuperação após falha.

## Seleção opcional de comprovante

No pagamento, Escolher da galeria aceita JPG/PNG e Escolher arquivo/PDF aceita
PDF. Os seletores nativos não usam capture obrigatório; menus como Recentes,
Downloads e Fotos dependem do Android/navegador. A página não recebe acesso
livre à galeria e não registra o NextStock no compartilhamento de outros apps.

Após selecionar, aparecem nome/tamanho e prévia local para imagem. O cliente
pode trocar usando os mesmos botões ou remover o arquivo. Cancelar uma nova
seleção preserva o arquivo anterior. Selecionar não envia automaticamente.
Enviar exige um arquivo válido com conteúdo e até 5 MB. MIME ausente pode ser
inferido da extensão permitida; a validação de conteúdo no servidor permanece
obrigatória e inalterada. A prévia usa URL de objeto para PNG/JPEG, revogada ao
remover, trocar, enviar ou fechar o pedido. PDF é identificado pelo nome.

Cada seleção fica vinculada à referência aberta. Trocar ou fechar pedido limpa
a seleção para não anexar ao pedido errado. Durante envio, seletores e botão
ficam bloqueados; submits repetidos não geram outro upload. Falha preserva o
arquivo para repetir no mesmo pedido. Comprovante continua opcional e seu envio
não confirma pagamento automaticamente. Nenhuma regra Pix/backend foi alterada.

## Validação

QA Chromium mobile: armazenamento com referência duplicada e duas referências
distintas; atualização lenta sobreposta a novas atualizações; um cartão por
referência; consultas sem sobreposição entre ciclos; persistência normalizada;
seletor de imagem, prévia PNG, seleção cancelada, PDF, MIME inválido, tamanho
excedido, remoção, troca de pedido e submit duplo enviado uma vez ao pedido certo.
Os testes usam API local simulada; não enviam comprovantes ou pedidos reais.

Foi preparada uma demonstração privada separada usando os mesmos assets e um
adaptador local de API com pedidos fictícios. O adaptador intercepta todas as
requisições da demonstração; arquivos selecionados ficam no navegador e o envio
é simulado. Não usa dados de cliente, QR Pix real nem API de produção. A prévia
permite experimentar os seletores no próprio celular antes de fazer merge.
O fluxo real usa o endereço da loja após implantação do PR aprovado.

## Prévia de imagem robusta

A seleção anterior mostrava o elemento img antes do evento load e não tratava
error. Um endereço blob bloqueado pela hospedagem ou um arquivo que o navegador
não conseguisse decodificar deixava uma área vazia sem explicação. O arquivo
original do celular não está disponível para confirmar qual falha ocorreu nele.
Agora FileReader lê JPG/PNG localmente como data URL; a imagem só aparece depois
de load. Falhas de leitura/decodificação mostram aviso, mantendo o arquivo
selecionado disponível para envio ou troca. Nenhum arquivo é enviado para gerar
a prévia. Um identificador descarta leituras antigas após trocar/remover/fechar.
Tamanho continua limitado a 5 MB. CSS mantém proporção e altura automática.
QA verifica naturalWidth real de PNG e JPEG sob CSP que permite data e bloqueia
blob, além da seleção/PDF, troca de pedido e envio único já testados.
