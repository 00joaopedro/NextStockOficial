import { readFileSync } from 'fs';
import { join } from 'path';
import { runInNewContext } from 'vm';
import { randomUUID } from 'crypto';
it('sends one batch, retains successes, and retries only unconfirmed images with the same key', async () => {
  const source = readFileSync(
    join(__dirname, '../public/Js/csp-extracted/cadastro-inline1.js'),
    'utf8',
  );
  const code = source.slice(
    source.indexOf('    async function enviarImagensProduto('),
    source.indexOf('    function obterProdutosFiltrados'),
  );
  const images: Array<{
    nome: string;
    arquivo: Blob;
    uploadKey?: string;
    id?: string;
  }> = [0, 1, 2].map((i) => ({
    nome: `${i}.png`,
    arquivo: new Blob(['photo']),
  }));
  let first = true;
  const apiFetch = jest.fn((_url: string, options: { body: FormData }) => {
    const keys = [...options.body.keys()];
    const results = keys.map((key, i) =>
      first && i === 1 ? { key, error: 'FAILED' } : { key, image: { id: key } },
    );
    first = false;
    return Promise.resolve({ results });
  });
  const ctx = {
    imagensSelecionadas: images,
    FormData,
    crypto: { randomUUID },
    mostrarAlertaOperacao: jest.fn(),
    apiFetch,
  };
  runInNewContext(code + '\nthis.upload = enviarImagensProduto;', ctx);
  const upload = (
    ctx as typeof ctx & {
      upload: (id: string) => Promise<{ falhas: unknown[] }>;
    }
  ).upload;
  expect((await upload('p')).falhas).toHaveLength(1);
  expect(images.filter((i) => i.id)).toHaveLength(2);
  const key = images[1].uploadKey;
  expect((await upload('p')).falhas).toHaveLength(0);
  expect([...apiFetch.mock.calls[1][1].body.keys()]).toEqual([key]);
  expect(apiFetch).toHaveBeenCalledTimes(2);
});
