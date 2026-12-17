# Fotos do animal no cadastro de Clientes Pet

A lista continua usando uma miniatura por cartão. O modal carrega `GET /api/pets/:id` ao abrir para consultar todas as fotos atuais. Depois de salvar ou remover uma imagem, a tela atualiza o animal no cliente selecionado.

`POST /api/pets/:id/photos/batch` recebe até três fotos multipart, com uma chave UUID por arquivo. Uma transação curta confirma os metadados sob a trava do animal. O envio individual usa a mesma trava. Fotos já confirmadas podem ser retornadas pelo mesmo identificador sem repetir a gravação. Em falha parcial, o modal mantém o ID do animal criado e só reenvia as fotos pendentes. As imagens persistidas antes da migration continuam disponíveis.

Aplique a migration aditiva pelo fluxo normal de deploy. Para comparar desempenho no navegador, cadastre animais de teste no mesmo cliente Pet Shop com as mesmas fotos e compare as medidas `nextstock:pet:save` e `nextstock:pet:photo-batch` na aba Performance. Exemplo no console:

```js
performance.getEntriesByType('measure')
  .filter(({ name }) => name.startsWith('nextstock:pet:'))
  .map(({ name, duration }) => ({ name, duration }))
```

Quando habilitado para a conta de diagnóstico, o Server-Timing também inclui consulta, Storage e gravação do lote. As fases internas podem se sobrepor à medição da requisição.
