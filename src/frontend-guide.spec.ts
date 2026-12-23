import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';

const read = (path: string) =>
  readFileSync(join(process.cwd(), 'public', path), 'utf8');
const html = read('guia.html');
const script = read('Js/guide-search.js');

function makeGuide() {
  const sections = Array.from(
    html.matchAll(/<section class="guide-section"[^>]*>([\s\S]*?)<\/section>/g),
    ([, content]) => {
      const heading = {
        textContent: content.match(/<h2[^>]*>(.*?)<\/h2>/)![1],
      };
      const articles = Array.from(
        content.matchAll(
          /<details class="guide-article" data-keywords="([^"]+)">([\s\S]*?)<\/details>/g,
        ),
        ([, keywords, text]) => ({
          dataset: { keywords },
          textContent: text.replace(/<[^>]*>/g, ' '),
          hidden: false,
        }),
      );
      return {
        heading,
        articles,
        hidden: false,
        querySelector: () => heading,
        querySelectorAll: () => articles,
      };
    },
  );
  function control() {
    const listeners = new Map<string, () => void>();
    return {
      hidden: true,
      value: '',
      textContent: '',
      disabled: false,
      focus: jest.fn(),
      addEventListener: (name: string, handler: () => void) =>
        listeners.set(name, handler),
      dispatch: (name: string) => listeners.get(name)?.(),
    };
  }
  const form = control(),
    input = control(),
    clear = control(),
    empty = control(),
    results = control(),
    topics = control();
  const controls: Record<string, ReturnType<typeof control>> = {
    'guide-search': form,
    'guide-query': input,
    'guide-clear': clear,
    'guide-results': results,
    'guide-empty': empty,
    'guide-topics': topics,
  };
  runInNewContext(script, {
    document: {
      getElementById: (id: string) => controls[id],
      querySelectorAll: () => sections,
    },
  });
  const search = (query: string) => {
    input.value = query;
    input.dispatch('input');
    return sections.flatMap((section) =>
      section.articles
        .filter((article) => !article.hidden)
        .map((article) => article.textContent),
    );
  };
  return { form, input, clear, empty, results, sections, topics, search };
}

describe('Guia do NextStock', () => {
  it.each([
    ['Como faço para cadastrar um produto?', 'Cadastrar um produto'],
    ['FECHAMENTO DE CAIXA', 'Entender a tela de Fechamento'],
    ['vacinas animal', 'Cadastrar ou editar um animal'],
    ['nota fiscal SEFAZ', 'Preparar e emitir uma NF-e'],
    ['migracao CSV', 'Consultar a tela de migração'],
    ['login pagina inicial caixa', 'Entrar ou criar uma conta'],
    ['visualizacao pet shop caixa', 'Explorar o sistema sem alterar dados'],
    [
      'contratacao promocional pendente',
      'Escolher sistema e verificar uma promoção',
    ],
    [
      'permissoes cargo gerente caixa estoque',
      'Entender os cargos e permissões da equipe',
    ],
    ['comprador loja publica login', 'Comprar na loja pública'],
    [
      'por que fui direcionado para o Perfil?',
      'Por que só consigo acessar o Perfil?',
    ],
    ['meu teste acabou', 'Por que só consigo acessar o Perfil?'],
    ['assinatura vencida funcionario', 'Por que só consigo acessar o Perfil?'],
    ['mais de cinco animais', 'Consultar todos os animais de um cliente'],
    ['excluir animal lista agenda', 'Remover um registro do Pet Shop'],
  ])('encontra instruções para %s', (query, title) => {
    expect(
      makeGuide()
        .search(query)
        .some((text) => text.includes(title)),
    ).toBe(true);
  });

  it('distingue o contratante, a equipe interna e o consumidor público', () => {
    const guide = makeGuide();
    const login = guide
      .search('login pagina inicial caixa')
      .find((text) => text.includes('Entrar ou criar uma conta'))!;
    expect(login).toContain(
      'Quem contrata o NextStock é o administrador da própria empresa',
    );
    expect(login).toContain('Funcionário e Estoque iniciam em Produtos');
    const publicShop = guide
      .search('comprador loja publica login')
      .find((text) => text.includes('Comprar na loja pública'))!;
    expect(publicShop).toContain('não precisa criar conta interna');
    expect(publicShop).toContain('não acessa o login interno');
    const roles = guide
      .search('permissoes cargo gerente caixa estoque')
      .find((text) =>
        text.includes('Entender os cargos e permissões da equipe'),
      )!;
    expect(roles).toContain('Gerente e Caixa:');
    expect(roles).toContain('Funcionário e Estoque:');
    expect(roles).toContain('não operam o Caixa');
  });

  it('orienta sobre bloqueio da empresa sem autorizar funcionários a contratar', () => {
    const answer = makeGuide()
      .search('assinatura vencida funcionario')
      .find((text) => text.includes('Por que só consigo acessar o Perfil?'))!;
    expect(answer).toContain(
      'tanto administradores quanto funcionários serão direcionados ao Perfil',
    );
    expect(answer).toContain(
      'Funcionários podem consultar a situação, mas não contratar ou regularizar a assinatura',
    );
  });

  it('mantém a navegação por categorias e os artigos expansíveis sem abrir automaticamente', () => {
    const guide = makeGuide();
    expect(guide.sections).toHaveLength(7);
    const ids = Array.from(
      html.matchAll(/<section class="guide-section" id="([^"]+)"/g),
      (match) => match[1],
    );
    const topics = html.match(
      /<nav class="guide-topics"[^>]*>(.*?)<\/nav>/,
    )![1];
    expect(
      Array.from(topics.matchAll(/href="#([^"]+)"/g), (match) => match[1]),
    ).toEqual(ids);
    expect(html).not.toMatch(/<details[^>]*\sopen(?:\s|=|>)/);
  });

  it('explica ausência de resultados e volta aos assuntos ao limpar', () => {
    const guide = makeGuide();
    expect(guide.form.hidden).toBe(false);
    expect(guide.search('<script>não-existe-xyz</script>')).toHaveLength(0);
    expect(guide.sections.every((section) => section.hidden)).toBe(true);
    expect(guide.empty.hidden).toBe(false);
    expect(guide.results.textContent).toBe('0 orientações encontradas.');
    guide.clear.dispatch('click');
    expect(guide.sections.every((section) => !section.hidden)).toBe(true);
    expect(guide.topics.hidden).toBe(false);
    expect(guide.empty.hidden).toBe(true);
    expect(guide.input.focus).toHaveBeenCalled();
  });
});
