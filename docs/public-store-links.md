# Loja pública — atualização em duas execuções

Execução 1: endereço amigável normalizado (espaços, acentos e maiúsculas),
prévia do link, criação a partir do nome, edição, aliases sem prazo e remoção
de endereço antigo. Excluir link desativa a loja e remove aliases sem apagar
produtos, pedidos, comprovantes ou Pix. Uma loja principal por filial.
A remoção não cancela pedidos; eles permanecem acessíveis ao administrador.
Ao recriar, os endereços excluídos não são reativados como aliases.
A mutation de namespace é serializada para impedir apropriação de aliases
de outra loja. Novos cadastros respeitam unicidade e nomes reservados.

Aplicar 20261202200000_permanent_storefront_links pelo job de migrations: aliases
existentes passam a não ter expiração. O link principal nunca teve expiração.

O Perfil informa disponibilidade considerando publicação, assinatura e modo.
A página pública mantém as verificações de assinatura/contexto e responde a
erros com título indisponível, mensagem e Tentar novamente; requests têm limite
de 20 segundos, incluindo leitura da resposta. Erros públicos não expõem dados
internos. O print de loja não encontrada não determina sozinho a causa; a
disponibilidade administrativa permite distinguir configuração de erro de rede.

Execução 2 implementada: catálogo automático de todos os produtos da filial,
sem seleção manual. Migration 20261202210000_automatic_public_catalog cria
registros para produtos existentes e triggers para produtos e lojas novos.
Nome, descrição, preço, imagens e estoque sempre vêm do cadastro do produto;
flags/nomes antigos de publicação deixam de restringir a vitrine. Produtos
sem estoque aparecem indisponíveis; remoção do produto segue as regras do
cadastro e a relação de catálogo é removida por FK cascade quando permitida.
Não há cópia de preços nem ação manual para atualizar o catálogo.

Produtos com isWeighable usam quantityDecimal, com compras em passos de 0,001,
valores em centavos arredondados por item e estoque decimal na reserva e no
cancelamento/expiração. Unidades comuns continuam exigindo quantidade inteira.
Pedido, venda e detalhes mostram a quantidade decimal; confirmação não baixa
estoque novamente.

Uma configuração Pix atual por filial; pedidos anteriores mantêm seu snapshot,
e novos pedidos usam a configuração vigente ao confirmar. Criação e alteração/
exclusão da configuração são serializadas por tenant/filial. O Perfil mostra
quantos pedidos Pix estão pendentes e avisa ao alterar/excluir que a chave antiga
deve continuar válida no banco até concluí-los. O NextStock não exclui chaves
bancárias. Remover configuração desliga Pix para novos pedidos, preservando os
QR Codes já emitidos. Se a opção ficou desatualizada em uma aba aberta, a API
recusa o Pix indisponível e a interface atualiza as opções para a nova tentativa.

O bloqueio de namespace da execução 1 foi corrigido para retornar coluna tipada,
evitar a falha de desserialização de void encontrada no CI #1055.
