import { readFileSync } from 'fs';
import { join } from 'path';

function pageSource(root: string, file: string) {
  const html = readFileSync(join(root, 'public', file), 'utf8');
  const extracted = file.replace(/\.html$/, '-inline1.js');
  try {
    return `${html}\n${readFileSync(join(root, 'public', 'Js', 'csp-extracted', extracted), 'utf8')}`;
  } catch {
    return html;
  }
}

function publicFile(path: string) {
  return pageSource(join(__dirname, '..'), path);
}

describe('Product image upload frontend flow', () => {
  it('cadastro envia arquivos reais via multipart para o endpoint de upload', () => {
    const html = publicFile('cadastro.html');

    expect(html).toContain('new FormData()');
    expect(html).toContain('formData.append("file", imagem.arquivo, imagem.nome)');
    expect(html).toContain('/products/${productId}/images/upload');
    expect(html).not.toContain('function enviarMetadadosImagens');
  });

  it('aceita fotos do cadastroPet sem bloquear MIME informado pelo navegador', () => {
    const html = publicFile('clientePet.html');
    const script = readFileSync(
      join(__dirname, '..', 'public', 'Js', 'clientePet.js'),
      'utf8',
    );

    expect(html).toContain('accept="image/*"');
    expect(script).not.toContain("Use imagens JPEG, PNG ou WEBP.");
  });

  it('consulta produtos sem reutilizar resposta HTTP antiga', () => {
    const html = publicFile('produtos.html');

    expect(html).toContain('cache: "no-store"');
    expect(html).toContain('"Cache-Control": "no-cache"');
  });

  it('cadastro exibe estado da operacao e bloqueia duplo clique', () => {
    const html = publicFile('cadastro.html');

    expect(html).toContain('id="operacaoAlerta"');
    expect(html).toContain('executarAlteracao');
    expect(html).toContain('operacaoEmAndamento');
    expect(html).toContain('botao.disabled = emAndamento');
    expect(html).toContain('Cadastrando produto...');
    expect(html).toContain('Produto cadastrado com sucesso.');
  });

  it('cadastro reduz chamadas redundantes e evita tempestade de consultas', () => {
    const html = publicFile('cadastro.html');

    expect(html).toContain('sessaoValidacaoEmAndamento');
    expect(html).toContain('agora - sessaoValidadaEm < 30000');
    expect(html).toContain('consultaAbortController?.abort()');
    expect(html).toContain('setTimeout(async () =>');
    expect(html).toContain('for (const [index, imagem] of imagensParaUpload.entries())');
    expect(html).toContain('formData.append("file", imagem.arquivo, imagem.nome)');
    expect(html).not.toContain('Promise.all(imagensParaUpload.map');
  });

  it('produtos renderiza somente URLs validas e usa fallback', () => {
    const html = publicFile('produtos.html');

    expect(html).toContain('function isRenderableImageUrl');
    expect(html).toContain('image.fileUrl || image.signedUrl || image.url');
    expect(html).toContain('image.addEventListener("error"');
    expect(html).not.toContain(
      'image.fileUrl || image.storagePath || image.fileName',
    );
  });
});
