# Diagnóstico temporário de cadastro e atualização

Ativação após deploy (sem migrations): PRODUCT_DIAGNOSTICS_ENABLED=true e
PRODUCT_DIAGNOSTIC_TENANT_ID=<UUID da empresa de testes confirmado pelo operador>.
Não inferir UUID pelo navegador, não criar conta nem usar tenant enviado em body.
Conta autorizada: 0oficialbills@gmail.com. A isenção requer o email armazenado no
banco e membership Admin em filial ativa da empresa configurada. Não altera
assinaturas, pagamentos ou acesso de outras empresas. Desativar a flag revoga a
isenção e a coleta. As demais permissões e cotas permanecem vigentes.

Na página cadastro.html, abaixo do aviso de operação e antes dos botões, aparece
“Baixar diagnóstico do cadastro” após validação do perfil autorizado. O arquivo
JSON contém até 30 operações da aba atual, sem campos do formulário, nomes de
arquivo ou conteúdo das fotos. Baixar antes de sair/recarregar. Não há envio de
telemetria do navegador a um novo endpoint.

Criar um produto com três imagens. Consultar o produto e atualizar com três
imagens NOVAS: imagens já anexadas não são reenviadas; remover as antigas se
necessário para respeitar o limite de três. Baixar JSON e enviar ao suporte.
Se possível comparar também um cadastro sem imagens. Duas operações dão uma
primeira amostra, não uma distribuição estatística.

Server-Timing inclui total desde onRequest (autenticação incluída), contexto de
escrita, persistência, processamento e armazenamento quando esses passos existem.
Os estágios podem ser aninhados: não somar storage e storageUpload como se fossem
independentes. total não separa sozinho rede/pool/execução SQL; investigação de
consultas exige métricas adicionais. Falhas anteriores à identificação do usuário
não expõem tempos. Exportação é apenas ao usuário/tenant autorizado, no-store.
Logs de correlação contêm apenas requestId, status e tempos.

Esta atualização mede, não otimiza ou muda concorrência/região. Após coletar,
identificar etapa dominante, propor correção e repetir cenários iguais.

Para descobrir candidatos sem alterar dados, no console do serviço execute
`node scripts/maintenance/product-diagnostic-account.cjs`. Retorna apenas os UUIDs
das empresas em que a conta é Admin em filial ativa. Se houver mais de uma,
confirmar a empresa correta antes de configurar a flag. A flag vem desativada.
