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

Execução 2 pendente: catálogo automático de todos os produtos ativos (sem
seleção manual), atualização a partir do cadastro, quantidades fracionadas,
avisos e garantias da troca de Pix. Uma configuração Pix atual por filial;
pedidos anteriores mantêm seu snapshot e novos pedidos usam a configuração
vigente ao confirmar. Validar concorrência, exclusão, banco e fluxo completo.
